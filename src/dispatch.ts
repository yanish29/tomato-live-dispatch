import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  check,
  config,
  tx,
  event,
  km,
  type Order,
  type Point,
  type Client,
} from "./db.js";
import { nearby, position } from "./location.js";

export async function clearDispatch(c: Client, id: string) {
  for (const table of ["jobs", "offers", "attempts"])
    await c.query("DELETE FROM " + table + " WHERE order_id=$1", [id]);
}
async function candidate(c: Client, id: string, riders: string[]) {
  // Lock exactly one candidate, then read its load again with a new
  // READ COMMITTED snapshot. Other workers can skip this rider.
  const {
    rows: [a],
  } = await c.query<{ id: string; capacity: number }>(
    `
 SELECT a.id,a.capacity FROM unnest($1::text[]) WITH ORDINALITY AS d(id,rank)
 JOIN actors a ON a.id=d.id
 LEFT JOIN attempts t ON t.rider=a.id AND t.order_id=$2
 WHERE a.capacity > (SELECT count(*) FROM orders WHERE rider_id=a.id AND status IN ('READY','PICKED_UP'))
 + (SELECT count(*) FROM offers WHERE rider=a.id AND expires>clock_timestamp())
 ORDER BY t.last_at NULLS FIRST,d.rank LIMIT 1 FOR UPDATE OF a SKIP LOCKED`,
    [riders, id],
  );
  if (!a) return;
  const {
    rows: [{ used }],
  } = await c.query(
    `SELECT
 (SELECT count(*) FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP'))
 + (SELECT count(*) FROM offers WHERE rider=$1 AND expires>clock_timestamp()) AS used`,
    [a.id],
  );
  if (Number(used) < a.capacity && (await position(a.id))) return a.id;
}
export async function dispatch() {
  return tx(async (c) => {
    const {
      rows: [o],
    } = await c.query<Point & { id: string }>(`
 SELECT o.id,a.lat,a.lng FROM jobs j JOIN orders o ON o.id=j.order_id
 JOIN actors a ON a.id=o.restaurant_id
 WHERE j.due<=now() AND o.status='READY' AND o.rider_id IS NULL
 ORDER BY j.due,o.ready_at LIMIT 1 FOR UPDATE OF o SKIP LOCKED`);
    if (!o) return false;
    const due = await c.query(
      "SELECT 1 FROM jobs WHERE order_id=$1 AND due<=clock_timestamp()",
      [o.id],
    );
    if (!due.rowCount) return false;
    const old = await c.query(
      "DELETE FROM offers WHERE order_id=$1 AND expires<=clock_timestamp()",
      [o.id],
    );
    if (old.rowCount) await event(c, o.id, "OFFER_EXPIRED");
    const ids = await nearby(o, config.RADIUS_KM);
    let rider = ids.length ? await candidate(c, o.id, ids) : undefined;
    // When a backlog forms, widen the search only if local capacity is exhausted.
    let surge = false;
    if (!rider) {
      const backlog = await c.query(
        "SELECT 1 FROM jobs j WHERE NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id=j.order_id AND f.expires>now()) OFFSET 9 LIMIT 1",
      );
      if (backlog.rowCount) {
        surge = true;
        const extended = await nearby(o, config.RADIUS_KM * 2);
        if (extended.length) rider = await candidate(c, o.id, extended);
      }
    }
    if (rider) {
      await c.query(
        `INSERT INTO offers VALUES($1,$2,$3,clock_timestamp()+interval '30 seconds')`,
        [randomUUID(), o.id, rider],
      );
      await c.query(
        `INSERT INTO attempts(order_id,rider) VALUES($1,$2) ON CONFLICT(order_id,rider) DO UPDATE SET last_at=clock_timestamp()`,
        [o.id, rider],
      );
      await event(c, o.id, surge ? "SURGE_OFFER" : "OFFERED");
    }
    await c.query(
      `UPDATE jobs SET due=coalesce((SELECT expires FROM offers WHERE order_id=$1),clock_timestamp()+interval '1 second'),surge=$2 WHERE order_id=$1`,
      [o.id, surge],
    );
    return true;
  });
}
export async function run(signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      if (!(await dispatch())) await sleep(150);
    } catch (e) {
      console.error("Dispatch retry", e);
      await sleep(1000);
    }
  }
}

export async function accept(rider: string, offer: string) {
  return tx(async (c) => {
    // Every mutation locks the order before the rider. Never trust an
    // earlier availability read or a delayed queue wake-up for expiry.
    const {
      rows: [o],
    } = await c.query<Order & { pickup_lat: number; pickup_lng: number }>(
      `
 SELECT o.*,a.lat AS pickup_lat,a.lng AS pickup_lng FROM orders o
 JOIN offers f ON f.order_id=o.id JOIN actors a ON a.id=o.restaurant_id
 WHERE f.offer_id=$1 AND f.rider=$2 AND o.status='READY' AND o.rider_id IS NULL FOR UPDATE OF o`,
      [offer, rider],
    );
    check(o, 409, "OFFER_UNAVAILABLE");
    const {
      rows: [a],
    } = await c.query("SELECT capacity FROM actors WHERE id=$1 FOR UPDATE", [
      rider,
    ]);
    const { rows: active } = await c.query<Order>(
      "SELECT * FROM orders WHERE rider_id=$1 AND status IN ('READY','PICKED_UP')",
      [rider],
    );
    check(
      active.length < a.capacity && (await position(rider)),
      409,
      "RIDER_UNAVAILABLE",
    );
    const valid = await c.query(
      "DELETE FROM offers WHERE offer_id=$1 AND rider=$2 AND expires>clock_timestamp() RETURNING order_id",
      [offer, rider],
    );
    check(valid.rowCount, 409, "OFFER_UNAVAILABLE");
    await c.query(
      "UPDATE orders SET rider_id=$1,updated=clock_timestamp() WHERE id=$2",
      [rider, o.id],
    );
    await clearDispatch(c, o.id);
    await event(c, o.id, "ASSIGNED");
    const first = active[0];
    if (
      active.length === 1 &&
      first.status === "READY" &&
      !first.batch_id &&
      first.restaurant_id === o.restaurant_id &&
      km(o, first) <= 1
    ) {
      // Wait out stale retries. An already assigned sibling can only advance
      // or cancel, neither of which needs the rider lock. Recheck after waiting.
      const locked = await c.query(
        "SELECT id FROM orders WHERE id=$1 AND rider_id=$2 AND status='READY' AND batch_id IS NULL FOR UPDATE",
        [first.id, rider],
      );
      if (locked.rowCount) {
        const origin = { lat: o.pickup_lat, lng: o.pickup_lng };
        const closer = km(first, origin) <= km(o, origin) ? first : o;
        await c.query(
          "UPDATE orders SET batch_id=$1,stop_number=CASE WHEN id=$2 THEN 1 ELSE 2 END WHERE id IN ($3,$4)",
          [randomUUID(), closer.id, first.id, o.id],
        );
        await event(c, first.id, "BATCHED");
        await event(c, o.id, "BATCHED");
      }
    }
    return o.id;
  });
}
