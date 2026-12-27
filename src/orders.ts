import { randomUUID, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  tx,
  check,
  pool,
  km,
  event,
  config,
  type Actor,
  type Order,
  type Client,
  type Status,
  type Point,
} from "./db.js";
import { clearDispatch } from "./dispatch.js";
import { position } from "./location.js";

export const point = z.object({
  lat: z.number().min(-85.05112878).max(85.05112878),
  lng: z.number().min(-180).max(180),
});
export const id = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\x00]+$/);
const money = z.number().positive().max(1e9).multipleOf(0.01);
export const placement = z
  .object({
    restaurant_id: id,
    total: money.optional(),
    delivery_location: point.optional(),
    items: z
      .array(
        z.object({
          name: id.optional(),
          item_id: id.optional(),
          quantity: z.int().positive().max(1000),
          price: money,
        }),
      )
      .min(1)
      .max(100)
      .optional(),
  })
  .strict()
  .refine((o) => o.total || o.items);
export const payment = z.object({
  id,
  type: z.literal("payment.succeeded"),
  data: z.object({ order_id: id, amount: money }),
});
export async function create(
  customer: string,
  key: string | undefined,
  body: z.infer<typeof placement>,
) {
  check(key && key.trim() && key.length <= 200, 400, "INVALID_IDEMPOTENCY_KEY");
  const { restaurant_id, items, delivery_location } = body;
  const total = items
    ? items.reduce((s, i) => s + i.quantity * Math.round(i.price * 100), 0) /
      100
    : body.total;
  check(
    total && total <= 1e9 && (!body.total || total === body.total),
    400,
    "INVALID_TOTAL",
  );
  return tx(async (c) => {
    const {
      rows: [dest],
    } = await c.query<Point>(
      `SELECT c.lat,c.lng FROM actors c,actors r WHERE c.id=$1 AND c.role='customer' AND r.id=$2 AND r.role='restaurant'`,
      [customer, restaurant_id],
    );
    check(dest, 404, "ACTOR_NOT_FOUND");
    const target = delivery_location || dest;
    const oid = randomUUID();
    const result = await c.query(
      `INSERT INTO orders(id,customer_id,restaurant_id,total,lat,lng,idem,request) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
 ON CONFLICT(customer_id,idem) DO NOTHING`,
      [oid, customer, restaurant_id, total, target.lat, target.lng, key, body],
    );
    if (result.rowCount) {
      await event(c, oid, "PLACED");
      return oid;
    }
    const {
      rows: [existing],
    } = await c.query(
      "SELECT id FROM orders WHERE customer_id=$1 AND idem=$2 AND request=$3::jsonb",
      [customer, key, body],
    );
    check(existing, 409, "IDEMPOTENCY_CONFLICT");
    return existing.id as string;
  });
}
export function authorize(user: Actor, o: Order) {
  check(
    user.role === "admin" ||
      (user.role === "rider"
        ? o.rider_id
        : user.role === "restaurant"
          ? o.restaurant_id
          : o.customer_id) === user.sub,
    403,
    "FORBIDDEN",
  );
}
async function lock(c: Client, id: string) {
  const {
    rows: [o],
  } = await c.query<Order>("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [id]);
  check(o, 404, "ORDER_NOT_FOUND");
  return o;
}
const rules = {
  ACCEPTED: ["PLACED", "restaurant"],
  READY: ["ACCEPTED", "restaurant"],
  PICKED_UP: ["READY", "rider"],
  DELIVERED: ["PICKED_UP", "rider"],
};
export async function transition(
  user: Actor,
  id: string,
  next: Exclude<Status, "PLACED">,
) {
  await tx(async (c) => {
    const o = await lock(c, id);
    authorize(user, o);
    if (next === "CANCELLED") {
      check(user.role !== "rider", 403, "FORBIDDEN");
      check(
        (user.role === "customer"
          ? ["PLACED"]
          : ["PLACED", "ACCEPTED", "READY"]
        ).includes(o.status),
        409,
        "CANNOT_CANCEL",
      );
      await clearDispatch(c, id);
    } else {
      const [from, role] = rules[next];
      check(o.status === from, 409, "ILLEGAL_TRANSITION");
      check(user.role === role || user.role === "admin", 403, "FORBIDDEN");
      check(o.paid, 409, "PAYMENT_REQUIRED");
      if (next === "PICKED_UP") check(o.rider_id, 409, "UNASSIGNED");
      if (next === "READY")
        await c.query("INSERT INTO jobs(order_id) VALUES($1)", [id]);
    }
    await c.query(
      "UPDATE orders SET status=$1,updated=clock_timestamp(),ready_at=CASE WHEN $1='READY' THEN clock_timestamp() ELSE ready_at END WHERE id=$2",
      [next, id],
    );
    await event(c, id, next);
  });
}
export function verify(raw: Buffer | undefined, header: string | undefined) {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/i.exec(header || "");
  check(
    m && raw && Math.abs(Date.now() / 1000 - Number(m[1])) <= 300,
    401,
    "INVALID_SIGNATURE",
  );
  const expected = createHmac("sha256", config.WEBHOOK_SECRET)
    .update(m[1] + ".")
    .update(raw)
    .digest();
  check(
    timingSafeEqual(expected, Buffer.from(m[2], "hex")),
    401,
    "INVALID_SIGNATURE",
  );
}
export async function pay({ id, data }: z.infer<typeof payment>) {
  await tx(async (c) => {
    const o = await lock(c, data.order_id);
    check(!o.paid, 409, "DUPLICATE_PAYMENT");
    check(
      o.status === "PLACED" && o.total === data.amount,
      409,
      "PAYMENT_MISMATCH",
    );
    const result = await c.query(
      "INSERT INTO payments VALUES($1,$2) ON CONFLICT DO NOTHING",
      [id, o.id],
    );
    check(result.rowCount, 409, "DUPLICATE_PAYMENT");
    await c.query(
      "UPDATE orders SET paid=true,updated=clock_timestamp() WHERE id=$1",
      [o.id],
    );
    await event(c, o.id, "PAID");
  });
  return data.order_id;
}
export async function snapshot(id: string, user?: Actor) {
  const {
    rows: [row],
  } = await pool.query<
    Order & {
      origin: Point;
      idem: string;
      request: unknown;
      prior: Point | null;
    }
  >(
    `
 SELECT o.*,json_build_object('lat',a.lat,'lng',a.lng) origin,
 (SELECT json_build_object('lat',b.lat,'lng',b.lng) FROM orders b WHERE b.batch_id=o.batch_id AND b.stop_number<o.stop_number AND b.status IN ('READY','PICKED_UP') LIMIT 1) prior
 FROM orders o JOIN actors a ON a.id=o.restaurant_id WHERE o.id=$1`,
    [id],
  );
  check(row, 404, "ORDER_NOT_FOUND");
  if (user) authorize(user, row);
  const { request, idem, origin, prior, ...o } = row;
  const closed = ["DELIVERED", "CANCELLED"].includes(o.status);
  const p = !closed && o.rider_id ? await position(o.rider_id) : null;
  return withETA(o, origin, prior, p);
}
export function withETA(
  o: Order,
  origin: Point,
  prior: Point | null,
  p: (Point & { seen: number }) | null,
) {
  let eta = null;
  if (o.status === "DELIVERED") eta = 0;
  else if (o.status !== "CANCELLED" && o.paid && (!o.rider_id || p)) {
    const mins = {
      PLACED: 18,
      ACCEPTED: 12,
      READY: p ? 2 : 5,
      PICKED_UP: 0,
      CANCELLED: 0,
    };
    const start = o.status === "PICKED_UP" ? p! : origin;
    const distance =
      (prior ? km(start, prior) + km(prior, o) : km(start, o)) +
      (p && o.status === "READY" ? km(p, origin) : 0);
    eta = Math.ceil(
      mins[o.status] * 60 + distance * 1.25 * 180 + (prior ? 90 : 0),
    );
  }
  return { ...o, location: p, rider_online: Boolean(p), eta_seconds: eta };
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;
