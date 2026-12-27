import pg from "pg";
import { Redis } from "ioredis";
import { z } from "zod";
export const config = z
  .object({
    DATABASE_URL: z
      .string()
      .default("postgres://postgres:postgres@127.0.0.1:5432/postgres"),
    REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    JWT_SECRET: z.string().min(32),
    WEBHOOK_SECRET: z.string().min(16),
    ENABLE_EVAL: z.stringbool().default(false),
    RADIUS_KM: z.coerce.number().positive().max(50).default(5),
    WORKERS: z.coerce.number().int().min(1).max(16).default(4),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  })
  .parse(process.env);
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: config.WORKERS + 16,
  connectionTimeoutMillis: 15000,
});
pool.on("error", (e) => console.error(e.message));
export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 1,
  commandTimeout: 5000,
});
export type Client = pg.PoolClient;
export type Point = { lat: number; lng: number };
export type Actor = {
  sub: string;
  role: "rider" | "customer" | "restaurant" | "admin";
  exp: number;
};
export type Status =
  "PLACED" | "ACCEPTED" | "READY" | "PICKED_UP" | "DELIVERED" | "CANCELLED";
export interface Order extends Point {
  id: string;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  status: Status;
  paid: boolean;
  total: number;
  created: Date;
  updated: Date;
  ready_at: Date | null;
  batch_id: string | null;
  stop_number: number | null;
}
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
export function check(ok: unknown, status: number, code: string): asserts ok {
  if (!ok) throw new Fault(status, code);
}
export async function tx<T>(fn: (c: Client) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}
export async function init() {
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(871413)");
    await c.query(`
 CREATE TABLE IF NOT EXISTS actors(
 id text PRIMARY KEY, role text NOT NULL CHECK(role IN ('rider','restaurant','customer','admin')),
 capacity int, lat float8 NOT NULL,lng float8 NOT NULL,
 CHECK(role!='rider' OR (capacity IS NOT NULL AND capacity>0)));
 CREATE TABLE IF NOT EXISTS orders(
 id text PRIMARY KEY,customer_id text NOT NULL REFERENCES actors,restaurant_id text NOT NULL REFERENCES actors,
 rider_id text REFERENCES actors,total float8 NOT NULL CHECK(total>0),status text NOT NULL DEFAULT 'PLACED'
 CHECK(status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 paid boolean NOT NULL DEFAULT false,lat float8 NOT NULL,lng float8 NOT NULL,
 created timestamptz NOT NULL DEFAULT now(),updated timestamptz NOT NULL DEFAULT now(),ready_at timestamptz,
 idem text NOT NULL,request jsonb NOT NULL,batch_id text,stop_number int,
 UNIQUE(customer_id,idem), CHECK(status IN ('PLACED','CANCELLED') OR paid),
 CHECK(status NOT IN ('PICKED_UP','DELIVERED') OR rider_id IS NOT NULL));
 CREATE INDEX IF NOT EXISTS active ON orders(rider_id) WHERE status IN ('READY','PICKED_UP');
 CREATE INDEX IF NOT EXISTS routes ON orders(batch_id,stop_number) WHERE batch_id IS NOT NULL;
 CREATE TABLE IF NOT EXISTS payments(id text PRIMARY KEY,order_id text UNIQUE NOT NULL REFERENCES orders);
 CREATE TABLE IF NOT EXISTS jobs(order_id text PRIMARY KEY REFERENCES orders,due timestamptz NOT NULL DEFAULT now(),surge boolean DEFAULT false);
 CREATE INDEX IF NOT EXISTS scheduled ON jobs(due);
 CREATE TABLE IF NOT EXISTS offers(offer_id text PRIMARY KEY,order_id text UNIQUE NOT NULL REFERENCES orders,rider text NOT NULL REFERENCES actors,expires timestamptz NOT NULL);
 CREATE INDEX IF NOT EXISTS reservations ON offers(rider,expires);
 CREATE TABLE IF NOT EXISTS attempts(order_id text REFERENCES orders,rider text REFERENCES actors,last_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(order_id,rider));
 CREATE TABLE IF NOT EXISTS events(id bigserial PRIMARY KEY, order_id text NOT NULL REFERENCES orders,kind text NOT NULL,at timestamptz NOT NULL DEFAULT clock_timestamp());
 CREATE INDEX IF NOT EXISTS history ON events(order_id,id);
 CREATE INDEX IF NOT EXISTS fleet_updates ON orders(updated DESC);
 CREATE INDEX IF NOT EXISTS fleet_active ON orders(updated DESC) WHERE status NOT IN ('DELIVERED','CANCELLED');
 CREATE INDEX IF NOT EXISTS recent_orders ON orders(ready_at DESC) WHERE ready_at IS NOT NULL;
 `);
  });
  await redis.ping();
}
export async function event(c: Client, id: string, kind: string) {
  await c.query("INSERT INTO events(order_id,kind) VALUES($1,$2)", [id, kind]);
}
export function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
