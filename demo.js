// Run against an isolated evaluation instance. No admin credential needed.
import { client } from "./client.js";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const base = process.env.BASE_URL || "http://127.0.0.1:3000";
const { actors, place, ready, offers, accept, move, status, api } = client(
  base,
  { lat: 18.52, lng: 73 + Math.random() * 4 },
);
const {
  riders: [r],
  restaurants: [kitchen],
  customers: [c],
} = await actors(1, 1, 1);
const order = await place(c, kitchen);
console.log("Order", order.id);
const abort = new AbortController();
const response = await fetch(base + "/api/orders/" + order.id + "/track", {
  headers: { Authorization: "Bearer " + c.token },
  signal: abort.signal,
});
assert(response.ok);
const stream = (async () => {
  let data = "";
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    data += chunk;
    const frames = data.split("\n\n");
    data = frames.pop();
    for (const frame of frames) {
      const o = JSON.parse(frame.slice(6));
      console.log(
        "SSE",
        o.status,
        o.paid ? "paid" : "unpaid",
        o.location?.lat ?? "",
        o.eta_seconds === null ? "" : o.eta_seconds + "s",
      );
    }
  }
})().catch((e) => {
  if (e.name !== "AbortError") console.error(e);
});
try {
  await ready(order, kitchen);
  let offer;
  for (let i = 0; i < 50 && !offer; i++) {
    await sleep(200);
    offer = (await offers(r)).find((f) => f.order_id === order.id);
  }
  assert(offer, "No offer after 10 seconds. Use an isolated eval location.");
  await accept(r, offer);
  await status(order, r, "PICKED_UP");
  for (const delta of [0.002, 0.004, 0.006, 0.008, 0.01]) {
    await sleep(700);
    await move(r, delta);
    if (delta === 0.006)
      for (const question of ["Where is my order?", "Why is it late?"]) {
        const reply = await api("/support/ask", c, {
          order_id: order.id,
          question,
        });
        console.log(reply.tool, reply.answer);
      }
  }
  await sleep(300);
  await status(order, r, "DELIVERED");
  await sleep(500);
} finally {
  abort.abort();
  await stream;
}
