import { createHmac, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
export function client(base, near = { lat: 12.97, lng: 77.59 }) {
  async function api(
    path,
    actor,
    body,
    headers = {},
    expected = path === "/orders" ? 201 : 200,
  ) {
    const request = () =>
      fetch(base + "/api" + path, {
        signal: AbortSignal.timeout(15000),
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          ...(actor ? { Authorization: "Bearer " + actor.token } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    const res = await request().catch((error) => {
      // Pooled sockets can close between location ticks. Only retry safe reads,
      // keyed creates and replacement GPS updates.
      if (
        error.cause?.code === "ECONNRESET" &&
        (!body || headers["Idempotency-Key"] || path.endsWith("/location"))
      )
        return request();
      throw error;
    });
    const value = await res.json();
    assert.equal(res.status, expected, path + " " + JSON.stringify(value));
    return value;
  }
  const actors = (riders, restaurants, customers, rider_capacity = 2) =>
    api("/eval/actors", null, {
      riders,
      restaurants,
      customers,
      rider_capacity,
      near,
    });
  const place = (
    customer,
    restaurant,
    key = randomUUID(),
    total = 100,
    expected,
  ) =>
    api(
      "/orders",
      customer,
      {
        restaurant_id: restaurant.id,
        total,
        delivery_location: { lat: near.lat + 0.01, lng: near.lng },
      },
      { "Idempotency-Key": key },
      expected,
    );
  function pay(
    o,
    expected = 200,
    event = randomUUID(),
    t = Math.floor(Date.now() / 1000),
    secret = process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test",
  ) {
    const body = {
      id: event,
      type: "payment.succeeded",
      data: { order_id: o.id, amount: o.total },
    };
    const signature = createHmac("sha256", secret)
      .update(t + "." + JSON.stringify(body))
      .digest("hex");
    return api(
      "/payments/webhook",
      null,
      body,
      { "X-Signature": "t=" + t + ",v1=" + signature },
      expected,
    );
  }
  const status = (o, a, status, expected) =>
    api("/orders/" + o.id + "/status", a, { status }, {}, expected);
  async function ready(o, r) {
    await pay(o);
    await status(o, r, "ACCEPTED");
    await status(o, r, "READY");
  }
  const offers = async (r) =>
    (await api("/riders/" + r.id + "/offers", r)).offers;
  const accept = (r, offer, expected) =>
    api(
      "/riders/" + r.id + "/offers/" + offer.offer_id + "/accept",
      r,
      {},
      {},
      expected,
    );
  const move = (r, offset) =>
    api("/riders/" + r.id + "/location", r, {
      ...near,
      lat: near.lat + offset,
    });
  return { api, actors, place, pay, status, ready, offers, accept, move };
}
