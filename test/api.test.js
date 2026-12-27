import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import jwt from "jsonwebtoken";
import { client } from "../client.js";

let base;
const schema = "suite_" + randomUUID().replaceAll("-", "");
const db = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ||
    "postgres://postgres:postgres@127.0.0.1:5432/postgres",
});
const secret = randomUUID();
const servers = [];
async function launch(overrides = {}) {
  const child = spawn(process.execPath, ["dist/server.js"], {
    env: {
      ...process.env,
      PGOPTIONS: "-c search_path=" + schema,
      OPENAI_API_KEY: "",
      ENABLE_EVAL: "true",
      JWT_SECRET: secret,
      WEBHOOK_SECRET: process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test",
      PORT: "0",
      WORKERS: "4",
      RADIUS_KM: "5",
      HOST: "127.0.0.1",
      ...overrides,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  servers.push(child);
  return new Promise((resolve, reject) => {
    child.once("exit", () =>
      reject(new Error("Server stopped before listening")),
    );
    child.stdout.on("data", (b) => {
      const m = /Tomato listening on (\d+)/.exec(b.toString());
      if (m) resolve("http://127.0.0.1:" + m[1]);
    });
  });
}
let second;
before(async () => {
  await db.query("CREATE SCHEMA " + schema);
  base = await launch();
  second = await launch();
  assert(
    (await db.query("SELECT to_regclass($1) AS table", [schema + ".orders"]))
      .rows[0].table,
  );
});
after(async () => {
  await Promise.all(
    servers.map(async (c) => {
      if (c.exitCode === null && c.signalCode === null) {
        const done = once(c, "exit");
        c.kill();
        await done;
      }
    }),
  );
  await db.query("DROP SCHEMA " + schema + " CASCADE");
  await db.end();
});
const lat = Math.random() * 80 - 40;
const fixture = (i, url = base) => client(url, { lat: lat + i, lng: 34 });
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  do {
    const result = await fn();
    if (result) return result;
    await sleep(100);
  } while (Date.now() < end);
  assert.fail("Condition not met before timeout");
}
test("contract, ownership, concurrent retries and signed payments", async () => {
  const { api, actors, place, status, pay } = fixture(0);
  const {
    restaurants: [r],
    customers: [c, other],
  } = await actors(0, 1, 2);
  const docs = await fetch(base + "/docs");
  assert.match(await docs.text(), /SwaggerUI/);
  const spec = await (await fetch(base + "/openapi.json")).json();
  assert(spec.paths["/api/riders/{id}/offers/{offerId}/accept"]);
  await api("/orders", null, {}, {}, 401);
  await api("/orders", r, {}, {}, 403);
  await api("/orders", c, { restaurant_id: r.id, total: -1 }, {}, 400);
  await api("/orders", c, { restaurant_id: r.id, total: 5 }, {}, 400);
  const orders = await Promise.all(
    Array.from({ length: 16 }, (_, i) =>
      fixture(0, i % 2 ? base : second).place(c, r, "duplicate"),
    ),
  );
  assert.equal(new Set(orders.map((o) => o.id)).size, 1);
  const o = orders[0];
  await place(c, r, "duplicate", 101, 409);
  await api("/orders/" + o.id, other, undefined, {}, 403);
  await api(
    "/support/ask",
    other,
    { order_id: o.id, question: "where is my order?" },
    {},
    403,
  );
  await status(o, r, "READY", 409);
  await status(o, r, "ACCEPTED", 409);
  await status(o, c, "ACCEPTED", 403);
  await pay(o, 401, undefined, undefined, "forged");
  await pay(o, 401, undefined, 1);
  await pay({ ...o, total: 101 }, 409);
  await pay(o, 200, "evt1");
  await pay(o, 409, "evt1");
  await pay(o, 409, "evt2");
  await status(o, r, "ACCEPTED");
  await status(o, c, "CANCELLED", 409);
  await status(o, r, "CANCELLED");
  await status(o, r, "READY", 409);
  const another = await place(c, r);
  await pay(another, 409, "evt1");
  await status(another, c, "CANCELLED");
  const admin = {
    token: jwt.sign({ role: "admin", sub: "ops" }, secret, { expiresIn: 300 }),
  };
  await api("/admin/dispatch", c, undefined, {}, 403);
  assert.equal((await api("/admin/dispatch", admin)).active, 0);
});
test("eight workers respect reservations, unique assignment and batching", async () => {
  const { api, actors, place, ready, status, offers, accept } = fixture(1);
  const {
    restaurants: [r],
    customers: [c],
    riders: [a],
  } = await actors(1, 1, 1, 2);
  for (let trial = 0; trial < 5; trial++) {
    const orders = await Promise.all(
      Array.from({ length: 8 }, () => place(c, r)),
    );
    await Promise.all(orders.map((o) => ready(o, r)));
    const batch = await until(async () => {
      const b = await offers(a);
      return b.length === 2 && b;
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        fetch(
          (i % 4 < 2 ? base : second) +
            "/api/riders/" +
            a.id +
            "/offers/" +
            batch[i % 2].offer_id +
            "/accept",
          { method: "POST", headers: { Authorization: "Bearer " + a.token } },
        ),
      ),
    );
    assert.equal(results.filter((r) => r.ok).length, 2);
    assert.equal(results.filter((r) => r.status === 409).length, 18);
    const claimed = await Promise.all(
      batch.map((b) => api("/orders/" + b.order_id, c)),
    );
    assert(claimed[0].batch_id);
    assert.equal(claimed[0].batch_id, claimed[1].batch_id);
    assert.deepEqual(claimed.map((o) => o.stop_number).sort(), [1, 2]);
    await sleep(1200);
    assert.deepEqual(await offers(a), []);
    await accept(a, batch[0], 409);
    for (const o of orders) await status(o, r, "CANCELLED");
    assert.deepEqual(await offers(a), []);
  }
});
test("cross-instance SSE, changing ETA, grounded tool calls and delivery", async () => {
  const { api, actors, place, ready, status, offers, accept, move } =
    fixture(2);
  const {
    restaurants: [r],
    customers: [c],
    riders: [a, b],
  } = await actors(2, 1, 1);
  await move(a, 0.001);
  await move(b, 0.02);
  const o = await place(c, r);
  await ready(o, r);
  const offer = await until(async () => (await offers(a))[0]);
  await accept(b, offer, 409);
  const res = await fetch(second + "/api/orders/" + o.id + "/track", {
    headers: { Authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(12000),
  });
  assert.match(res.headers.get("content-type"), /event-stream/);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function next(predicate) {
    while (true) {
      while (buffer.includes("\n\n")) {
        const [line, ...rest] = buffer.split("\n\n");
        buffer = rest.join("\n\n");
        const data = JSON.parse(line.slice(6));
        if (predicate(data)) return data;
      }
      const chunk = await reader.read();
      assert(!chunk.done);
      buffer += chunk.value;
    }
  }
  try {
    await next((s) => !s.rider_id);
    await accept(a, offer);
    await next((s) => s.rider_id === a.id);
    await status(o, a, "PICKED_UP");
    const first = await next((s) => s.status === "PICKED_UP");
    await move(a, 0.009);
    const later = await next((s) => s.location?.lat === lat + 2 + 0.009);
    assert(later.eta_seconds < first.eta_seconds);
    for (const [question, tool] of [
      ["where is my order?", "track_order"],
      ["why is it late?", "explain_delay"],
    ]) {
      const ans = await api("/support/ask", c, { order_id: o.id, question });
      assert.equal(ans.tool, tool);
      assert.match(ans.answer, /PICKED_UP/);
      assert.equal(ans.delay_reason, "IN_TRANSIT");
    }
    await status(o, r, "CANCELLED", 409);
    await status(o, a, "DELIVERED");
    assert.equal((await next((s) => s.status === "DELIVERED")).eta_seconds, 0);
    await status(o, a, "DELIVERED", 409);
  } finally {
    await reader.cancel();
  }
});
test("surge expands radius only with a backlog, and cancellation revokes offers", async () => {
  const { actors, place, ready, offers, move, status, accept } = fixture(4);
  const {
    restaurants: [r],
    customers: [c],
    riders: [a],
  } = await actors(1, 1, 1);
  await move(a, 0.06);
  const orders = await Promise.all(
    Array.from({ length: 12 }, () => place(c, r)),
  );
  await ready(orders[0], r);
  await sleep(500);
  assert.deepEqual(await offers(a), []);
  await Promise.all(orders.slice(1).map((o) => ready(o, r)));
  const offer = await until(async () => (await offers(a))[0]);
  await Promise.all(orders.map((o) => status(o, r, "CANCELLED")));
  await accept(a, offer, 409);
});
test("support burst limit and error envelope", async () => {
  const { actors, api } = fixture(5);
  const {
    customers: [c],
  } = await actors(0, 0, 1);
  for (let i = 0; i < 60; i++) await api("/support/ask", c, {}, {}, 400);
  const result = await api("/support/ask", c, {}, {}, 429);
  assert.equal(result.error.code, "RATE_LIMITED");
});
test("priced items, invalid coordinates, ownership and rider capacity release", async () => {
  const { api, actors, ready, offers, accept, status } = fixture(6);
  const {
    restaurants: [r],
    customers: [c],
    riders: [a],
  } = await actors(1, 1, 1, 1);
  await api("/riders/" + a.id + "/location", a, { lat: 91, lng: 123 }, {}, 400);
  await api("/riders/not-me/offers", a, undefined, {}, 403);
  const items = [{ name: "Pizza", price: 111.11, quantity: 3 }];
  const create = (key) =>
    api(
      "/orders",
      c,
      { restaurant_id: r.id, items },
      { "Idempotency-Key": key },
    );
  const [o, p] = await Promise.all(["one", "two"].map(create));
  assert.equal(o.total, 333.33);
  await ready(o, r);
  const first = await until(async () => (await offers(a))[0]);
  await accept(a, first);
  await ready(p, r);
  await status(o, a, "PICKED_UP");
  await sleep(450);
  assert.deepEqual(await offers(a), []);
  await status(o, a, "DELIVERED");
  const other = await until(async () => (await offers(a))[0]);
  assert.equal(other.order_id, p.id);
  await status(p, r, "CANCELLED");
});
test(
  "real offer deadline, reassignment and 60-second silence",
  { timeout: 80000 },
  async () => {
    const { actors, place, ready, offers, accept, move, api, status } =
      fixture(3);
    const {
      restaurants: [r],
      customers: [c],
      riders: [a, b],
    } = await actors(2, 1, 1);
    await move(b, 0.02);
    const o = await place(c, r);
    await ready(o, r);
    const offer = await until(async () => (await offers(a))[0]);
    const remaining = Date.parse(offer.expires) - Date.now();
    assert(remaining > 25000 && remaining <= 30100);
    await sleep(remaining + 100);
    await accept(a, offer, 409);
    const other = await until(async () => (await offers(b))[0]);
    const assigned = await accept(b, other);
    assert.equal(assigned.rider_id, b.id);
    const answer = await api("/support/ask", c, {
      order_id: o.id,
      question: "why is it late?",
    });
    assert.equal(answer.delay_reason, "OFFER_TIMEOUT");
    assert.match(answer.answer, /1 rider offer expired/);
    await sleep(Math.max(0, assigned.location.seen + 60200 - Date.now()));
    const stale = await api("/orders/" + o.id, c);
    assert.equal(stale.rider_online, false);
    assert.equal(stale.eta_seconds, null);
    await status(o, r, "CANCELLED");
    const next = await place(c, r);
    await ready(next, r);
    await sleep(1200);
    assert.deepEqual(await offers(a), []);
    assert.deepEqual(await offers(b), []);
    await move(a, 0.001);
    await until(async () => (await offers(a))[0]);
    await status(next, r, "CANCELLED");
  },
);
test("admin dashboard streams actual GPS, events and ETAs without customer or payment identifiers", async () => {
  const c = fixture(8);
  const {
    restaurants: [shop],
    customers: [customer],
    riders: [rider],
  } = await c.actors(1, 1, 1);
  const o = await c.place(customer, shop);
  await c.ready(o, shop);
  const offer = await until(async () => (await c.offers(rider))[0]);
  await c.accept(rider, offer);
  await c.api("/admin/live", customer, undefined, {}, 403);
  const token = jwt.sign({ role: "admin", sub: "demo" }, secret, {
    expiresIn: 30,
  });
  const response = await fetch(second + "/api/admin/live", {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(7500),
  });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function read() {
    while (!buffer.includes("\n\n")) {
      const chunk = await reader.read();
      assert(!chunk.done);
      buffer += chunk.value;
    }
    const [frame, ...remaining] = buffer.split("\n\n");
    buffer = remaining.join("\n\n");
    return JSON.parse(frame.slice(6));
  }
  try {
    const first = await read();
    const selected = first.orders.find((item) => item.id === o.id);
    assert.equal(selected.rider_id, rider.id);
    assert.equal(typeof selected.eta_seconds, "number");
    assert(
      !(
        "customer_id" in selected ||
        "request" in selected ||
        "idem" in selected
      ),
    );
    assert(
      first.events.some((e) => e.order_id === o.id && e.kind === "ASSIGNED"),
    );
    await c.move(rider, 0.003);
    const secondFrame = await read();
    assert.equal(
      secondFrame.riders.find((r) => r.id === rider.id).lat,
      lat + 8 + 0.003,
    );
    assert(
      secondFrame.orders.find((item) => item.id === o.id).eta_seconds >
        selected.eta_seconds,
    );
  } finally {
    await reader.cancel();
    await c.status(o, shop, "CANCELLED");
  }
});
test("model cannot forge status or bypass authorization", async () => {
  const requests = [];
  const mock = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: "DELIVERED",
              tool_calls: [
                {
                  id: "a",
                  type: "function",
                  function: { name: "explain_delay", arguments: "{}" },
                },
              ],
            },
          },
        ],
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(mock, "listening");
  try {
    const url = await launch({
      OPENAI_BASE_URL: "http://127.0.0.1:" + mock.address().port + "/v1",
      OPENAI_API_KEY: "mock",
    });
    const c = fixture(7, url);
    const {
      restaurants: [r],
      customers: [a, b],
    } = await c.actors(0, 1, 2);
    const o = await c.place(a, r);
    const ask = { order_id: o.id, question: "Where is my order?" };
    await c.api("/support/ask", b, ask, {}, 403);
    assert.equal(requests.length, 0);
    const reply = await c.api("/support/ask", a, ask);
    assert.equal(requests.length, 1);
    assert.deepEqual(
      requests[0].tools.map((t) => t.function.name),
      ["track_order", "explain_delay"],
    );
    assert(!JSON.stringify(requests).includes(o.id));
    assert.equal(reply.tool, "explain_delay");
    assert.match(reply.answer, /PLACED/);
    assert(!reply.answer.includes("DELIVERED"));
  } finally {
    mock.close();
  }
});
