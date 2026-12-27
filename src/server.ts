import express, {
  type Request,
  type Response,
  type ErrorRequestHandler,
} from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { z } from "zod";
import swagger from "swagger-ui-dist";
import { randomUUID } from "node:crypto";
import { init, check, config, pool, redis, Fault, type Actor } from "./db.js";
import {
  create,
  transition,
  pay,
  verify,
  snapshot,
  point,
  id,
  placement,
  payment,
} from "./orders.js";
import { ask } from "./support.js";
import { accept, run } from "./dispatch.js";
import { ping } from "./location.js";
import { track, publish, listen, closeStreams } from "./tracking.js";
import { responses } from "./docs.js";
import { watchFleet, stopFleet } from "./fleet.js";

declare global {
  namespace Express {
    interface Request {
      user: Actor;
      raw?: Buffer;
    }
  }
}
const app = express();
app.disable("x-powered-by");
if (config.TRUST_PROXY) app.set("trust proxy", config.TRUST_PROXY);
app.get("/", (_, res) => res.redirect("/dashboard/"));
app.use("/dashboard", express.static("public"));
const spec = {
  openapi: "3.1.0",
  info: { title: "Tomato Live", version: "1.0.0" },
  components: {
    securitySchemes: {
      jwt: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
  paths: {} as Record<string, unknown>,
};
app.get("/openapi.json", (req, res) => res.json(spec));
app.get(["/docs", "/docs/"], (req, res) =>
  res
    .type("html")
    .send(
      `<!doctype html><title>Tomato Live</title><link rel="stylesheet" href="/docs/swagger-ui.css"><div id="ui"></div><script src="/docs/swagger-ui-bundle.js"></script><script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#ui'})</script>`,
    ),
);
app.use("/docs", express.static(swagger.getAbsoluteFSPath()));

app.get("/health", async (_, res) => {
  await Promise.all([pool.query("SELECT 1"), redis.ping()]);
  res.json({ ok: true });
});
const limit = (n: number, authenticated = false) =>
  rateLimit({
    limit: n,
    windowMs: 60000,
    ...(authenticated ? { keyGenerator: (r: Request) => r.user.sub } : {}),
    handler: () => check(false, 429, "RATE_LIMITED"),
  });
const perUser = limit(3000, true),
  publicLimit = limit(10000),
  evalLimit = limit(30),
  supportLimit = limit(60, true);
const parse = express.json({
  limit: "64kb",
  inflate: false,
  verify(req: Request, res, buf) {
    req.raw = buf;
  },
});
function route<T extends z.ZodType | null>(
  method: "get" | "post",
  path: string,
  summary: string,
  roles: string[] | null,
  schema: T,
  handler: (
    r: Request,
    b: T extends z.ZodType ? z.infer<T> : undefined,
    res: Response,
  ) => unknown,
  header?: string,
) {
  const params = [...path.matchAll(/:(\w+)/g)].map((m) => ({
    name: m[1],
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  if (header)
    params.push({
      name: header,
      in: "header",
      required: true,
      schema: { type: "string" },
    });

  const status = path === "/orders" ? 201 : 200;
  spec.paths["/api" + path.replace(/:(\w+)/g, "{$1}")] = {
    [method]: {
      summary,
      description: roles
        ? "Allowed roles are " + roles.join(", ")
        : "Public endpoint",
      security: roles ? [{ jwt: [] }] : [],
      parameters: params,
      requestBody: schema
        ? {
            required: true,
            content: {
              "application/json": {
                schema: z.toJSONSchema(schema, { io: "input" }),
              },
            },
          }
        : undefined,

      responses: responses(path, status),
    },
  };
  app[method](
    "/api" + path,
    (req: Request, res, next) => {
      if (!roles)
        return (path === "/eval/actors" ? evalLimit : publicLimit)(
          req,
          res,
          next,
        );
      try {
        req.user = jwt.verify(
          /^Bearer (.+)$/i.exec(req.get("authorization") || "")?.[1] || "",
          config.JWT_SECRET,
          { algorithms: ["HS256"] },
        ) as Actor;
      } catch {
        throw new Fault(401, "INVALID_TOKEN");
      }
      check(
        typeof req.user.sub === "string" && req.user.sub && req.user.exp,
        401,
        "INVALID_TOKEN",
      );
      check(roles.includes(req.user.role), 403, "FORBIDDEN");
      return (path === "/support/ask" ? supportLimit : perUser)(req, res, next);
    },
    parse,
    async (req: Request, res) => {
      if (header === "X-Signature") verify(req.raw, req.get(header));
      const data = schema?.parse(req.body) as T extends z.ZodType
        ? z.infer<T>
        : undefined;
      const result = await handler(req, data, res);
      if (result !== undefined) res.status(status).json(result);
    },
  );
}
const count = z.int().min(0).max(1000);
if (config.ENABLE_EVAL)
  route(
    "post",
    "/eval/actors",
    "Create test actors",
    null,
    z.object({
      riders: count,
      customers: count,
      restaurants: count,
      near: point,
      rider_capacity: z.int().min(1).max(20).default(2),
    }),
    async (_, body) => {
      const result: Record<
        string,
        { id: string; token: string; capacity?: number }[]
      > = {};
      const rows = [];
      for (const role of ["rider", "restaurant", "customer"] as const) {
        const list = (result[`${role}s`] = [] as (typeof result)[string]);
        for (let i = 0; i < body[`${role}s`]; i++) {
          const id = randomUUID(),
            capacity = role === "rider" ? body.rider_capacity : undefined;
          rows.push({ id, role, capacity, ...body.near });
          list.push({
            id,
            capacity,
            token: jwt.sign({ sub: id, role }, config.JWT_SECRET, {
              expiresIn: "24h",
            }),
          });
        }
      }
      await pool.query(
        "INSERT INTO actors SELECT * FROM jsonb_to_recordset($1) AS x(id text,role text,capacity int,lat float8,lng float8)",
        [JSON.stringify(rows)],
      );
      await Promise.all(result.riders.map((r) => ping(r.id, body.near)));
      return result;
    },
  );
route(
  "get",
  "/admin/live",
  "Stream fleet snapshots and dispatch events",
  ["admin"],
  null,
  (req, _, res) => watchFleet(req.user, res),
);
const readers = ["customer", "restaurant", "rider", "admin"];
const viewers = ["customer", "admin"];
const param = (req: Request, key = "id") => id.parse(req.params[key]);
function own(req: Request) {
  check(param(req) === req.user.sub, 403, "FORBIDDEN");
  return req.user.sub;
}
route(
  "post",
  "/orders",
  "Place order with total or priced items",
  ["customer"],
  placement,
  async (req, b) =>
    snapshot(await create(req.user.sub, req.get("Idempotency-Key"), b)),
  "Idempotency-Key",
);
route(
  "post",
  "/payments/webhook",
  "Verify signed payment event",
  null,
  payment,
  async (_, b) => {
    await publish(await pay(b));
    return { received: true };
  },
  "X-Signature",
);
route(
  "post",
  "/orders/:id/status",
  "Advance or cancel an order",
  readers,
  z.object({
    status: z.enum([
      "ACCEPTED",
      "READY",
      "PICKED_UP",
      "DELIVERED",
      "CANCELLED",
    ]),
  }),
  async (req, b) => {
    await transition(req.user, param(req), b.status);
    return publish(param(req));
  },
);
route(
  "get",
  "/orders/:id",
  "Read order and current ETA",
  readers,
  null,
  (req) => snapshot(param(req), req.user),
);
route(
  "post",
  "/riders/:id/location",
  "Record coordinates",
  ["rider"],
  point,
  async (req, b) => {
    await ping(own(req), b);
    return { ok: true };
  },
);
route(
  "get",
  "/riders/:id/offers",
  "List live offers",
  ["rider"],
  null,
  async (req) => ({
    offers: (
      await pool.query(
        "SELECT offer_id,order_id,expires FROM offers WHERE rider=$1 AND expires>clock_timestamp() ORDER BY expires",
        [own(req)],
      )
    ).rows,
  }),
);
route(
  "post",
  "/riders/:id/offers/:offerId/accept",
  "Claim a reserved slot",
  ["rider"],
  null,
  async (req) => publish(await accept(own(req), param(req, "offerId"))),
);
route(
  "get",
  "/orders/:id/track",
  "Stream full order snapshots via SSE",
  viewers,
  null,
  (req, _, res) => track(param(req), req.user, res),
);
route(
  "post",
  "/support/ask",
  "Ask about location or delays",
  viewers,
  z.object({ order_id: id, question: z.string().trim().min(1).max(500) }),
  (req, b) => ask(req.user, b.order_id, b.question),
);
route(
  "get",
  "/admin/dispatch",
  "Inspect dispatch backlog and active load",
  ["admin"],
  null,
  async () =>
    (
      await pool.query(`SELECT
 (SELECT count(*)::int FROM jobs) AS unassigned,
 (SELECT count(*)::int FROM offers WHERE expires>now()) AS offered,
 (SELECT count(*)::int FROM jobs WHERE surge) AS surge_jobs,
 (SELECT count(*)::int FROM orders WHERE rider_id IS NOT NULL AND status IN ('READY','PICKED_UP')) AS active,
 (SELECT count(*)::int FROM orders WHERE status='DELIVERED') AS delivered,
 (SELECT count(DISTINCT batch_id)::int FROM orders WHERE batch_id IS NOT NULL) AS batches,
 (SELECT count(*)::int FROM (SELECT rider_id FROM orders JOIN actors ON rider_id=actors.id WHERE status IN ('READY','PICKED_UP') GROUP BY rider_id,capacity HAVING count(*)>capacity) overloaded) AS overloaded_riders,
 (SELECT round(percentile_cont(0.95) WITHIN GROUP(ORDER BY extract(epoch FROM (first_offer-ready_at))*1000))::int
 FROM (SELECT o.ready_at,(SELECT min(at) FROM events e WHERE e.order_id=o.id AND e.kind IN ('OFFERED','SURGE_OFFER')) AS first_offer
 FROM orders o WHERE ready_at IS NOT NULL ORDER BY ready_at DESC LIMIT 1000) recent) AS p95_first_offer_ms`)
    ).rows[0],
);
app.use(() => {
  throw new Fault(404, "NOT_FOUND");
});
const errors: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof z.ZodError ? 400 : err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    error: {
      code:
        err instanceof Fault
          ? err.code
          : status === 500
            ? "INTERNAL_ERROR"
            : "INVALID_REQUEST",
      issues: err.issues,
    },
  });
};
app.use(errors);
await init();
await listen();
const controller = new AbortController();
const workers = Array.from({ length: config.WORKERS }, () =>
  run(controller.signal),
);
const server = app.listen(config.PORT, process.env.HOST || "127.0.0.1", () => {
  const a = server.address();
  if (a && typeof a === "object") console.log("Tomato listening on " + a.port);
});
async function shutdown() {
  controller.abort();
  closeStreams();
  stopFleet();
  server.close();
  await Promise.all(workers);
  await pool.end();
  redis.disconnect();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
