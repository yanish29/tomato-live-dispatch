import { client } from "./client.js";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const { actors, place, ready, status, offers, accept, move } = client(
  process.env.BASE_URL || "http://127.0.0.1:3000",
  { lat: 12.97, lng: 77.59 + Math.random() * 3 },
);
const n = Number(process.argv[2] || 200);
assert(Number.isInteger(n) && n > 0, "Provide a positive order count");
const start = Date.now();
const { riders, customers, restaurants } = await actors(100, 10, 20);
const assigned = new Set(),
  active = new Map(),
  orders = new Set();
async function pool(values, fn) {
  const queue = [...values];
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}
let step = 0;
const ping = () => pool(riders, (r) => move(r, 0.004 * Math.sin(++step / 100)));
await ping();
const timer = setInterval(ping, 5000);
const onRoute = new Set();
const completed = new Set();
async function deliver(r, offer) {
  const o = await accept(r, offer);
  assert.equal(o.rider_id, r.id);
  assert.equal(o.id, offer.order_id);
  assert(orders.has(o.id) && !assigned.has(o.id));
  assigned.add(o.id);
  active.set(r.id, (active.get(r.id) || 0) + 1);
  assert(active.get(r.id) <= r.capacity);
  // Allow a second compatible offer to arrive before pickup.
  await sleep(750);
  await status(o, r, "PICKED_UP");
  await sleep(1250);
  await status(o, r, "DELIVERED");
  active.set(r.id, active.get(r.id) - 1);
  completed.add(o.id);
}
async function generate() {
  await pool(
    Array.from({ length: n }, (_, i) => i),
    async (i) => {
      // A lunch rush at each of ten restaurants.
      const restaurant = restaurants[Math.floor((i * restaurants.length) / n)];
      const o = await place(customers[i % 20], restaurant);
      orders.add(o.id);
      await ready(o, restaurant);
    },
  );
  assert.equal(orders.size, n);
}
async function dispatch() {
  let failure;
  while (completed.size < n) {
    if (failure) throw failure;
    assert(Date.now() - start < 120000, "Dispatch timed out");
    await pool(riders, async (r) => {
      const batch = await offers(r);
      assert(batch.length <= r.capacity);
      for (const offer of batch) {
        if (onRoute.has(offer.offer_id)) continue;
        onRoute.add(offer.offer_id);
        deliver(r, offer).catch((e) => {
          failure = e;
        });
      }
    });
    console.log(
      "Placed",
      orders.size,
      "assigned",
      assigned.size,
      "delivered",
      completed.size,
    );
    await sleep(400);
  }
  assert([...active.values()].every((v) => v === 0));
}
try {
  await Promise.all([generate(), dispatch()]);
  assert(Date.now() - start < 120000, "Exceeded two-minute budget");
  console.log(
    "Delivered",
    completed.size,
    "orders with 100 riders in",
    (Date.now() - start) / 1000,
    "seconds",
  );
  if (process.env.AUDIT === "true") {
    const { default: pg } = await import("pg");
    const db = new pg.Client({
      connectionString:
        process.env.DATABASE_URL ||
        "postgres://postgres:postgres@127.0.0.1:5432/postgres",
    });
    await db.connect();
    try {
      const {
        rows: [audit],
      } = await db.query(
        `
 WITH outcomes AS (
 SELECT o.id,o.status,o.batch_id,count(*) FILTER(WHERE e.kind='ASSIGNED') AS assignments,
 min(e.at) FILTER(WHERE e.kind IN ('OFFERED','SURGE_OFFER'))-o.ready_at AS lag
 FROM orders o JOIN events e ON e.order_id=o.id WHERE o.id=ANY($1) GROUP BY o.id
 ), loads AS (
 SELECT a.capacity,sum(CASE WHEN e.kind='ASSIGNED' THEN 1 ELSE -1 END)
 OVER (PARTITION BY o.rider_id ORDER BY e.id) AS used
 FROM orders o JOIN events e ON e.order_id=o.id JOIN actors a ON a.id=o.rider_id
 WHERE o.id=ANY($1) AND e.kind IN ('ASSIGNED','DELIVERED')
 )
 SELECT count(*)::int orders,count(*) FILTER(WHERE assignments<>1 OR status<>'DELIVERED')::int assignment_violations,
 (SELECT count(*)::int FROM loads WHERE used>capacity OR used<0) AS capacity_violations,
 count(distinct batch_id)::int batches,round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch from lag)*1000))::int p95_first_offer_ms
 FROM outcomes`,
        [[...orders]],
      );
      console.table(audit);
      assert.equal(audit.orders, n);
      assert.equal(audit.assignment_violations + audit.capacity_violations, 0);
    } finally {
      await db.end();
    }
  }
} finally {
  clearInterval(timer);
}
