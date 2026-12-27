# Tomato Live

**Live:** [https://tomato-live-dfsz.onrender.com](https://tomato-live-dfsz.onrender.com) · [Dashboard](https://tomato-live-dfsz.onrender.com/dashboard/) · [Swagger UI (`/docs`)](https://tomato-live-dfsz.onrender.com/docs/) · [Health](https://tomato-live-dfsz.onrender.com/health) · [Architecture](ARCHITECTURE.md)

## Live dispatch dashboard

**Present offline** — Open [Tomato-Live.html](Tomato-Live.html) in a browser. The standalone presentation uses a labeled, accelerated simulation with 18 riders, seven restaurants and an offline San Francisco street graph. It needs no login, network connection, database or map API key. A new tab starts a fresh simulation. Rebuild it after UI edits with `npm run dashboard:export`.

**Present actual backend events** — Start the evaluation stack below, run `npm ci`, then open [the dashboard](http://127.0.0.1:3000/dashboard/). Start on an isolated instance without competing traffic. With the local evaluation defaults, run `npm run dashboard:token` off-screen to generate a 15-minute admin token. For a customized Docker stack issue the token from inside the container.

```sh
docker compose exec api node -e "console.log(require('jsonwebtoken').sign({sub:'judge-demo',role:'admin'},process.env.JWT_SECRET,{expiresIn:'15m'}))"
```

Select **Demo mode**, paste the token into the password field and choose **Connect to live API**. Run `npm run showcase` in a second terminal (or pass an order count, e.g. `npm run showcase -- 12`). It creates 48 test orders by default through HTTP, pays via signed webhooks, updates restaurant statuses, polls rider offers and sends GPS updates every second. Travel is accelerated. Ctrl+C stops new orders and lets current routes finish. Allow 60 seconds between runs for old riders to go offline. Use `BASE_URL` and `WEBHOOK_SECRET` for nondefault instances. The benchmark simulator remains separate.

In API mode the dashboard is read-only. **Pause** freezes this view while the backend keeps running. **Orders**, **Riders** and **Event log** have searchable, filterable rows. Click a row or a map marker to inspect it. Use **Show on map** to follow one order, and the crosshair to recenter. The expand button maximizes the map. New orders from the browser are confined to demo mode.

The admin-only `GET /api/admin/live` endpoint streams SSE snapshots about once per second. One poll is shared across connected viewers per server. Each snapshot covers the latest 300 active orders, 60 closed orders, 1,000 recently reporting riders and 100 events. Active counts and available riders describe this window. Available means online and without an active assignment in the window. Delivered today uses the database date. The clock and event times are Pacific time. Reconnect with a new token after expiry. Customer IDs, raw requests and webhook secrets are omitted. Keep admin access private.

The local map uses [DataSF street centerlines](https://data.sf.gov/d/3psu-pn9h) provided by the City and County of San Francisco under the Open Data Commons Public Domain Dedication and License. Streets are projected into local metres. Landmarks, parks and shoreline are illustrative. Offline routes follow a simplified undirected street graph. Live routes connect GPS positions to the next stop and do not predict turn-by-turn navigation. Locations outside the city use a coordinate grid. Fonts and icons are bundled with the [Inter](public/inter-license.txt) and [Lucide](public/lucide-license.txt) licenses.

[Architecture & trade-offs](ARCHITECTURE.md) · [Judge walkthrough and local benchmark](WALKTHROUGH.md) · [Race tests](test/api.test.js) · [Queue and assignment logic](src/dispatch.ts)

## Feature status

| Requirement | Status | Implementation / verification |
| --- | --- | --- |
| **M1** Auth, roles, validation, consistent errors, `/docs` | Complete | HS256 JWT + role/ownership guards, Zod schemas, `{"error":{"code"}}`, Swagger UI at `/docs` ([src/server.ts](src/server.ts), [src/docs.ts](src/docs.ts)) |
| **M2** Order state machine & idempotent creation | Complete | Legal transitions + cancellation rules, `UNIQUE(customer_id, idem)` + payload check ([src/orders.ts](src/orders.ts)) |
| **M3** Rider locations & 60s offline detection | Complete | Atomic Redis `MULTI` (`GEOADD`, `ZADD`, `SET ... EX 60`, `PUBLISH`), Lua stale cleanup ([src/location.ts](src/location.ts)) |
| **M4** Async queue dispatch, 30s timeout, race safety | Complete | PostgreSQL `FOR UPDATE SKIP LOCKED` queue, `clock_timestamp()` expiry, lock-ordered `accept()` ([src/dispatch.ts](src/dispatch.ts)) |
| **M5** Live tracking (SSE) & dynamic ETA | Complete | Cross-replica Redis Pub/Sub SSE streams at `/api/orders/:id/track` ([src/tracking.ts](src/tracking.ts), [src/orders.ts](src/orders.ts)) |
| **M6** Signed payment webhook & idempotency | Complete | HMAC-SHA256 `X-Signature` verification (`timingSafeEqual`, 5-min skew), transactional ledger ([src/orders.ts](src/orders.ts)) |
| **M7** Grounded AI support & delay classification | Complete | `track_order` / `explain_delay` tool selection via OpenAI (or local Naive Bayes fallback), server-rendered answers ([src/support.ts](src/support.ts)) |
| **G1** Integration tests for dispatch races | Complete | 5 rounds × 20 simultaneous accepts, expiry, replay, SSE across 2 API processes ([test/api.test.js](test/api.test.js)) |
| **G2** Simulator (200 default / 300 orders, 100 riders) | Complete | `npm run simulate` with optional `AUDIT=true` PostgreSQL event-replay audit ([simulate.js](simulate.js)) |
| **Bonus** 2-order batching | Complete | Batches two `READY` orders at same restaurant within 1 km with advisory stop ordering ([src/dispatch.ts](src/dispatch.ts)) |
| **Bonus** Surge-aware dispatch | Complete | Doubles `RADIUS_KM` when ≥ 10 queued jobs lack a live offer ([src/dispatch.ts](src/dispatch.ts)) |
| **Bonus** Rate limiting | Complete | Per-subject / per-IP `express-rate-limit` windows with configurable `TRUST_PROXY` ([src/server.ts](src/server.ts)) |

## Test logins & evaluation access

This API uses stateless HS256 JWTs — there are **no static username/password logins** or hardcoded user accounts.

- **Actors (riders, restaurants, customers):** Call `POST /api/eval/actors` (enabled when `ENABLE_EVAL=true`) to provision isolated actors and receive fresh 24-hour bearer tokens.
- **Dashboard / admin routes (`/api/admin/live`, `/api/admin/dispatch`):** Run `npm run dashboard:token` locally (or the `docker compose exec api node -e ...` snippet above) to mint a 15-minute admin JWT.
- **Offline demo dashboard:** Opening `/dashboard/` (or [Tomato-Live.html](Tomato-Live.html)) starts directly in labeled Demo mode with no login required.
- **Payment webhooks:** Sign requests to `POST /api/payments/webhook` using `WEBHOOK_SECRET` (`whsec_aiopen_r2_test` in evaluation environments).

A Node.js and TypeScript service for food delivery. PostgreSQL owns the order lifecycle, payment ledger and dispatch queue. Redis GEO indexes riders and Redis Pub/Sub connects live tracking across API instances. One image runs Express and a configurable set of asynchronous queue consumers.

## Run the evaluation stack

With Docker Compose v2 installed, run the following from the project root.

```sh
docker compose up --build --wait
```

Open [Swagger UI](http://127.0.0.1:3000/docs), [OpenAPI JSON](http://127.0.0.1:3000/openapi.json) or [health](http://127.0.0.1:3000/health). The Compose stack binds published ports to loopback. The default evaluation configuration has public test actor creation and known test secrets. Use a separate database and private network for evaluations.

With Node 22.16+ installed, try the single-order demo and load test against the running stack.

```sh
npm ci
node demo.js
npm run simulate
npm run simulate -- 300
npm test
```

The demo prints live SSE frames, status updates, ETA and two support answers. The simulator defaults to **200 orders and 100 moving riders**. Its optional numeric argument changes the number of orders. Run it on an isolated evaluation instance. Simulated travel takes two seconds and coordinates update every five seconds. The script asserts assignment identity, capacity and completion within two minutes. For a separate SQL audit, set `AUDIT=true` and point `DATABASE_URL` at the same database as the API.

```powershell
$env:AUDIT='true'
npm run simulate -- 300
```

```sh
AUDIT=true npm run simulate -- 300
```

The audit scopes queries to the generated order IDs. It checks there was exactly one assignment event per delivered order, reconstructs each rider's running load from assignment and delivery events, counts batches and computes the 95th percentile from READY to first offer. Review the query in [simulate.js](simulate.js).

### Run the API without a container

Use PostgreSQL 17+ and Redis 7+ locally, or start just these dependencies with `docker compose up -d --wait postgres redis`. Use free ports 5432, 6379 and 3000. Stop any previously running Compose API to avoid competing for port 3000.

```sh
npm ci
npm run build
node --env-file=.env.example dist/server.js
```

The server initializes its schema under an advisory lock. To use custom settings, copy [.env.example](.env.example) to an ignored `.env` and use `node --env-file=.env dist/server.js`. Scripts read the shell environment, including `BASE_URL` and `WEBHOOK_SECRET`. The default base URL is http://127.0.0.1:3000.

### Configuration

`ENABLE_EVAL` defaults to `false` in the server code and is enabled only in [.env.example](.env.example) and [compose.yaml](compose.yaml) for local/isolated evaluation. Keep `ENABLE_EVAL=false` outside test environments.

| Variable          | Default                                               | Purpose                                                               |
| ----------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`    | `postgres://postgres:postgres@127.0.0.1:5432/postgres` | PostgreSQL connection string (also used by `npm test` and `AUDIT=true`) |
| `REDIS_URL`       | `redis://127.0.0.1:6379`                              | Redis connection string (requires `GEOSEARCH`)                        |
| `JWT_SECRET`      | required (min 32 chars)                               | HS256 signing secret shared across API replicas                       |
| `WEBHOOK_SECRET`  | required (min 16 chars)                               | HMAC-SHA256 secret for `POST /api/payments/webhook`                   |
| `ENABLE_EVAL`     | `false` (`true` in `.env.example` / `compose.yaml`)   | Exposes public `POST /api/eval/actors` test actor creation when `true` |
| `PORT`            | `3000`                                                | HTTP listen port (`0` picks an ephemeral port)                        |
| `HOST`            | `127.0.0.1` (`0.0.0.0` in Docker image)               | Network interface to bind                                             |
| `RADIUS_KM`       | `5` (max `50`)                                        | Base Redis GEO search radius; doubles during citywide surge           |
| `WORKERS`         | `4` (1–16)                                            | Asynchronous dispatch queue consumers per API process                 |
| `TRUST_PROXY`     | `0` (0–10)                                            | Trusted reverse-proxy hop count for `express-rate-limit` (set `1` on Railway/Render/Fly) |
| `OPENAI_API_KEY`  | empty (optional)                                      | Enables OpenAI function calling for tool selection in support Q&A     |
| `OPENAI_MODEL`    | `gpt-4.1-mini`                                        | Model name when `OPENAI_API_KEY` is configured                        |
| `OPENAI_BASE_URL` | SDK default (optional)                                | Custom OpenAI-compatible endpoint (used by the mock support test)     |
| `BASE_URL`        | `http://127.0.0.1:3000`                               | Target API URL for `demo.js`, `simulate.js` and `showcase.js`         |
| `AUDIT`           | unset                                                 | Set to `true` with `simulate.js` to run the PostgreSQL replay audit   |

[.env.example](.env.example) contains only documented local test defaults and no real credentials. Never commit `.env` files.

## Walkthrough

1. Create independent actors with `POST /api/eval/actors`. Send the returned token in `Authorization: Bearer <token>`. In Swagger, use **Authorize** and enter only the JWT. Eval actors start at the exact requested location. Rider tokens expire after 24 hours, like other eval tokens. Initial rider locations expire after 60 seconds unless refreshed.

```json
{
  "riders": 2,
  "restaurants": 1,
  "customers": 1,
  "near": { "lat": 12.97, "lng": 77.59 },
  "rider_capacity": 2
}
```

2. As a customer, send `POST /api/orders` with an `Idempotency-Key` of up to 200 characters and the following body. Use a returned restaurant ID. Either supply a positive total or an array of priced items with quantity. If both are present they must agree. Prices are currency units with up to two decimals. The mock service trusts submitted prices. A production catalog would supply them. The customer location is the default destination.

```json
{
  "restaurant_id": "<restaurant-id>",
  "delivery_location": { "lat": 12.98, "lng": 77.59 },
  "items": [{ "name": "Pizza", "quantity": 1, "price": 350 }],
  "total": 350
}
```

A successful response includes `id`, `status` and `total`. The unique key is scoped to the customer. An identical retry returns the same order with its current status. Different content with that key yields HTTP 409.

3. Send the provider event to `POST /api/payments/webhook` as JSON. The header is `X-Signature: t=<unix seconds>,v1=<hex digest>`. Sign the timestamp, a literal period and the exact transmitted bytes with HMAC-SHA256 using `whsec_aiopen_r2_test`. [client.js](client.js) contains the working signer.

```json
{
  "id": "evt_1",
  "type": "payment.succeeded",
  "data": { "order_id": "<order-id>", "amount": 350 }
}
```

Verification uses a five-minute skew limit and a timing-safe comparison. A valid payment sets `paid=true`. The restaurant must still accept. Duplicate event IDs, duplicate payments, amount mismatches and closed orders receive 409. Invalid signatures receive 401. The event insert and payment state update share one transaction.

4. Send `POST /api/orders/:id/status` with e.g. `{"status":"ACCEPTED"}`. Status changes follow this table. An admin may perform any legal transition with the same payment and assignment checks.

| Current state     | Action                     | Caller                 |
| ----------------- | -------------------------- | ---------------------- |
| PLACED            | ACCEPTED after payment     | Owning restaurant      |
| ACCEPTED          | READY                      | Owning restaurant      |
| READY             | PICKED_UP after assignment | Assigned rider         |
| PICKED_UP         | DELIVERED                  | Assigned rider         |
| PLACED            | CANCELLED                  | Customer or restaurant |
| ACCEPTED or READY | CANCELLED                  | Restaurant             |

Cancellation removes queued work and outstanding offers and frees active capacity. DELIVERED and CANCELLED are terminal. Refunds are outside the mock provider contract.

5. As a rider, send `POST /api/riders/:id/location` with `{"lat":12.973,"lng":77.59}` every five seconds. Read `GET /api/riders/:id/offers` and send an empty POST to `/api/riders/:id/offers/:offerId/accept`. The accepted order stays READY with its assigned `rider_id` until pickup. A rider can only act for their own ID.

6. Read `GET /api/orders/:id` with a participant JWT. Customers and admins can open a stream at any stage.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" "$BASE_URL/api/orders/$ORDER_ID/track"
```

Each SSE `data:` frame is a complete order snapshot with `location`, `rider_online`, `status`, `eta_seconds` and optional route fields. Reconnect to get current state. The stream refreshes on order changes, assigned-rider pings and every 15 seconds to recover missed notifications. Browsers can use streaming fetch with a bearer header. Disable proxy buffering. The token must be valid throughout the subscription.

7. Ask `POST /api/support/ask` as the owning customer or an admin.

```json
{ "order_id": "<order-id>", "question": "Why is it late?" }
```

The two tools are `track_order` and `explain_delay`. Without a key, a local multinomial Naive Bayes classifier selects the tool. If configured, OpenAI function calling selects from the same two tools using the question only. It falls back locally on failure. The server controls the order ID, authorization and answer rendering. Verified facts include expired offers, preparation time, assignment wait, actual status and last reported location. The operations field `delay_reason` labels a measured delay or the current stage. The 30-minute target is a demo assumption. No traffic or weather source is connected.

### Admin and errors

`GET /api/admin/dispatch` provides unassigned, outstanding, active and delivered counts, surge jobs, batches, overloaded riders and first-offer p95 over the most recent 1,000 ready orders with observed offers. For local inspection, mint a 15-minute admin JWT from inside the API container.

```sh
docker compose exec api node -e "console.log(require('jsonwebtoken').sign({sub:'ops',role:'admin'},process.env.JWT_SECRET,{expiresIn:'15m'}))"
```

JWTs require HS256, a subject, expiry and a role. Actor creation is test-only. Outside eval mode provision actors and issue JWTs from a trusted identity service. Errors follow `{"error":{"code":"ILLEGAL_TRANSITION"}}` with optional validation issues. Expect 400 for invalid bodies, 401 for failed authentication, 403 for unauthorized roles or ownership, 404 for missing records, 409 for conflicts and 429 for throttling. Rate limits per minute per API process are 3,000 authenticated requests per subject, 60 support requests per subject, 30 actor requests per IP and 10,000 webhook requests per IP.

## Dispatch guarantees

- **Durable queue.** The READY transaction also inserts a job. Workers select due jobs in order with `FOR UPDATE OF o SKIP LOCKED`. If a consumer crashes, PostgreSQL releases the lock and rolls back incomplete writes. No HTTP request waits for dispatch. Jobs with no candidate retry after a second. Empty workers sleep 150 ms.
- **Nearest available rider.** Redis GEOSEARCH returns riders by distance to the restaurant. A location key lives for 60 seconds. The search script excludes offline riders and removes stale GEO entries atomically. Every ping is one Redis transaction with a GEO update, expiring exact coordinates and a notification. Storage tracks latest positions. PostgreSQL reads for streams are limited to subscribed riders. Redis latitude bounds are approximately ±85.05113°.
- **No overbooking.** An order has one rider column, one queue row and at most one outstanding offer. A worker locks the order and candidate rider and rechecks active orders plus unexpired reservations in a fresh READ COMMITTED statement. Acceptance locks in the same order, checks online status and capacity, consumes the unexpired offer and assigns in one transaction. A later request cannot reuse it.
- **Deadlines.** The conditional delete checks `expires > clock_timestamp()` after waiting for locks. A late request gets 409 even if the worker is delayed. Expiry releases the reservation. The next search prioritizes untried riders by distance, then the least recently offered rider.
- **Batching.** Two accepted orders awaiting pickup at the same restaurant with destinations at most 1 km apart share a batch ID. The nearer destination becomes stop 1. The second ETA includes the first stop and 90 seconds for handover while that stop is active. Stop order is advisory.
- **Surge.** With at least ten queued orders without a live offer and no local candidate, the worker doubles the default 5 km radius for that search. This is a citywide rule. The normal radius is configurable.
- **ETA.** Haversine distance times 1.25 estimates road distance at 20 km/h. Before pickup, include the restaurant leg and stage allowances. ETA is null for unpaid, cancelled or stale assigned orders and zero at delivery. This is an estimate without a live routing provider.

## Verification and deployment

Run `npm run format:check` to verify Prettier formatting and `npm test` to build the TypeScript sources, create a temporary PostgreSQL schema, launch two real HTTP processes and drop the schema afterward. Run on test infrastructure with schema creation privileges. Tests span five rounds of simultaneous accepts, payment replays, authorization, idempotency, SSE across processes, timed reassignment, stale locations, surge, batching, throttling and release of capacity. Allow about 90 seconds for real deadlines. [CI](.github/workflows/ci.yml) checks formatting and the build, starts Compose, runs the tests, executes `demo.js` and audits a 300-order simulation.

**Live evaluation deployment:** [https://tomato-live-dfsz.onrender.com](https://tomato-live-dfsz.onrender.com) — [Dashboard](https://tomato-live-dfsz.onrender.com/dashboard/) · [Swagger UI](https://tomato-live-dfsz.onrender.com/docs/) · [Health](https://tomato-live-dfsz.onrender.com/health) *(free tier sleeps after 15 min idle; first request wakes in ~30–50s)*.

[render.yaml](render.yaml) and [Dockerfile](Dockerfile) are configured for a **$0 free-tier** deployment (no credit card, no 30-day database expiry):

1. **PostgreSQL (Neon free tier, permanent):** Create a free project at neon.tech and copy its `DATABASE_URL` (`?sslmode=require`). Avoid Render's free Postgres, which expires after 30 days.
2. **Redis (Upstash free tier, permanent):** Create a free Redis database at upstash.com (supports `GEOSEARCH`, Lua `EVAL`, and TCP Pub/Sub) and copy its `rediss://...` URL as `REDIS_URL`.
3. **API (Render free Docker Blueprint):** Connect this repo on render.com as a **Blueprint** (reads [render.yaml](render.yaml)) and paste `DATABASE_URL` and `REDIS_URL`. `render.yaml` auto-generates `JWT_SECRET`, sets `WEBHOOK_SECRET=whsec_aiopen_r2_test`, `ENABLE_EVAL=true`, `TRUST_PROXY=1`, and enables `/health`.

When Render sleeps after 15 minutes of inactivity, background queue polling also pauses so Neon scales to zero and stays within its monthly compute allowance. Keep test and production environments separate.

- For **production** deployments, set `ENABLE_EVAL=false`, replace `WEBHOOK_SECRET` with a private 16+ char secret, and disable proxy buffering at ingress for SSE routes (`/api/orders/:id/track` and `/api/admin/live`).
- The API image runs as a non-root user. Every replica runs `WORKERS` consumers (default 4). The standalone process defaults to loopback (`127.0.0.1`). The container binds all interfaces (`0.0.0.0`) internally.

## AI usage log

- **Runtime AI (product feature):** `POST /api/support/ask` uses optional OpenAI function calling (`OPENAI_MODEL`, default `gpt-4.1-mini`) solely to choose between `track_order` and `explain_delay` from the user question. When `OPENAI_API_KEY` is unset or the provider errors, it falls back to a local multinomial Naive Bayes classifier. Order lookup, authorization, status, ETA, and answer rendering remain strictly server-side so no LLM can invent order state.
- **Development assistance:** AI coding assistants were used to assist with boilerplate drafting, code review, local run setup, documentation (`ARCHITECTURE.md`, `README.md` checklist sections), and deployment configuration (`render.yaml`, `TRUST_PROXY`). All behavior, concurrency guarantees, and API contracts are verified through [test/api.test.js](test/api.test.js), [demo.js](demo.js), and [simulate.js](simulate.js).

### Source map

| File                                                              | Responsibility                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| [server.ts](src/server.ts)                                        | Routes, JWT middleware, eval hooks, error handling            |
| [db.ts](src/db.ts)                                                | Service configuration, schema, transactions and event history |
| [orders.ts](src/orders.ts)                                        | Validation, state machine, payment verification and ETA       |
| [dispatch.ts](src/dispatch.ts)                                    | Queue, capacity reservation, assignment and batching          |
| [location.ts](src/location.ts) and [tracking.ts](src/tracking.ts) | GEO index, Pub/Sub and SSE                                    |
| [support.ts](src/support.ts)                                      | Tool selection and grounded response generation               |
| [api.test.js](test/api.test.js)                                   | Integration and concurrency tests                             |
