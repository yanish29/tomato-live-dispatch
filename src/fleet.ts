import type { Response } from "express";
import { pool, redis, type Actor, type Point, type Order } from "./db.js";
import { withETA } from "./orders.js";

// One shared, bounded feed per process. No customer IDs, payment data or tokens.
const clients = new Map<Response, number>();
export function stopFleet() {
  for (const res of clients.keys()) res.end();
  clients.clear();
}
let running = false;
async function frame() {
  const since = Date.now() - 60000;
  await redis.zremrangebyscore("tomato:seen", "-inf", since);
  const ids = await redis.zrevrange("tomato:seen", 0, 999);
  const coords = ids.length
    ? await redis.mget(ids.map((id) => "tomato:pos:" + id))
    : [];
  const locations = new Map<string, Point & { seen: number }>();
  coords.forEach((p, i) => {
    if (p) locations.set(ids[i], JSON.parse(p));
  });
  const [actors, orders, events, counts] = await Promise.all([
    pool.query(
      "SELECT id,capacity FROM actors WHERE id=ANY($1) AND role='rider'",
      [ids],
    ),
    pool.query<
      Order & { origin: Point; prior: Point | null; offer: string | null }
    >(`
    WITH recent AS (
     (SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY updated DESC LIMIT 300)
     UNION ALL
     (SELECT * FROM orders WHERE status IN ('DELIVERED','CANCELLED') ORDER BY updated DESC LIMIT 60)
    )
    SELECT o.id,o.restaurant_id,o.rider_id,o.status,o.lat,o.lng,o.paid,o.created,o.updated,o.batch_id,o.stop_number,
      json_build_object('lat',a.lat,'lng',a.lng) origin, f.rider offer,
      (SELECT json_build_object('lat',b.lat,'lng',b.lng) FROM orders b WHERE b.batch_id=o.batch_id AND b.stop_number<o.stop_number AND b.status IN ('READY','PICKED_UP') LIMIT 1) prior
    FROM recent o JOIN actors a ON a.id=o.restaurant_id LEFT JOIN offers f ON f.order_id=o.id AND f.expires>now() ORDER BY o.updated DESC`),
    pool.query(
      "SELECT id,order_id,at,kind FROM events ORDER BY id DESC LIMIT 100",
    ),
    pool.query(
      "SELECT count(*)::int AS delivered FROM orders WHERE status='DELIVERED' AND updated>=current_date",
    ),
  ]);
  return {
    riders: actors.rows
      .filter((a) => locations.has(a.id))
      .map((a) => ({ ...a, ...locations.get(a.id) })),
    orders: orders.rows.map((o) => ({
      ...o,
      eta_seconds: withETA(
        o,
        o.origin,
        o.prior,
        o.rider_id ? (locations.get(o.rider_id) ?? null) : null,
      ).eta_seconds,
    })),
    events: events.rows,
    delivered: counts.rows[0].delivered,
  };
}
async function stream() {
  if (!clients.size) {
    running = false;
    return;
  }
  running = true;
  try {
    const data = "data: " + JSON.stringify(await frame()) + "\n\n";
    for (const [res, expiry] of clients) {
      if (Date.now() >= expiry || res.writableNeedDrain) res.end();
      else res.write(data);
    }
  } catch (e) {
    console.error("Fleet feed interrupted", e);
    for (const res of clients.keys()) res.end();
  }
  if (clients.size) setTimeout(stream, 1000);
  else running = false;
}
export function watchFleet(user: Actor, res: Response) {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  clients.set(res, user.exp * 1000);
  res.on("close", () => clients.delete(res));
  if (!running) void stream();
}
