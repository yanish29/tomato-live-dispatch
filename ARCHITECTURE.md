# Architecture — Tomato Live

Tomato Live is a single-deployable Node.js/TypeScript backend designed for high-reliability food-delivery dispatch, real-time tracking, signed payment webhooks, and grounded AI support. Multiple stateless API replicas share PostgreSQL (source of truth and durable dispatch queue) and Redis (ephemeral geospatial index and Pub/Sub fanout).

## System Diagram

```mermaid
flowchart LR
    Client["Customers / Restaurants / Riders / Evaluators"]
    Admin["Admin Dashboard (SSE /demo)"]
    Webhook["Mock Payment Provider"]
    OpenAI["OpenAI API (optional)"]

    subgraph API["Node.js / Express Replicas (each runs WORKERS=4 consumers)"]
        HTTP["REST & SSE Gateway<br/>(src/server.ts, src/tracking.ts, src/fleet.ts)"]
        Support["AI Support Tool Selector<br/>(src/support.ts)"]
        Worker["Async Dispatch Workers<br/>(src/dispatch.ts)"]
    end

    PG[("PostgreSQL 17+<br/>Orders, Payments, Jobs,<br/>Offers, Attempts, Events")]
    Redis[("Redis 7+<br/>GEO Index, 60s TTL Positions,<br/>Pub/Sub Channel")]

    Client -->|"JWT REST + SSE /track"| HTTP
    Admin -->|"Admin JWT SSE /admin/live"| HTTP
    Webhook -->|"HMAC-SHA256 X-Signature"| HTTP
    HTTP --> Support
    Support -.->|"Function calling (fallback: Naive Bayes)"| OpenAI
    HTTP -->|"Transactions & SELECT"| PG
    HTTP -->|"GEOADD / GET / PUBLISH"| Redis
    Redis -->|"SUBSCRIBE tomato:updates"| HTTP
    Worker -->|"FOR UPDATE SKIP LOCKED"| PG
    Worker -->|"GEOSEARCH + EXISTS Lua"| Redis
```

## Module Layout

| File | Responsibility |
| --- | --- |
| [src/server.ts](src/server.ts) | Express routes, OpenAPI schema assembly (`/docs`, `/openapi.json`), HS256 JWT + role middleware, rate limits, `trust proxy`, eval hook, unified error handler |
| [src/db.ts](src/db.ts) | Env validation (`zod`), PostgreSQL pool, Redis client, advisory-locked schema initialization, transaction helper, Haversine distance |
| [src/orders.ts](src/orders.ts) | Input validation, idempotent order creation, legal state machine transitions, HMAC-SHA256 payment verification, ETA calculation |
| [src/dispatch.ts](src/dispatch.ts) | Durable queue workers, candidate selection with lock-and-recheck capacity, 30s offer deadlines, surge radius expansion, 2-order batching |
| [src/location.ts](src/location.ts) | Atomic Redis GPS writes, 60s offline expiry, atomic `GEOSEARCH` + stale-entry pruning Lua script |
| [src/tracking.ts](src/tracking.ts) | Cross-replica SSE tracking streams subscribed to Redis Pub/Sub (`tomato:updates`), 15s recovery refresh, token-expiry shutdown |
| [src/fleet.ts](src/fleet.ts) | Shared admin SSE snapshot loop (`/api/admin/live`) stripping customer IDs, raw payloads, and tokens |
| [src/support.ts](src/support.ts) | Grounded support Q&A with `track_order` and `explain_delay` read tools (OpenAI function calling or local Naive Bayes fallback) |

## Data Model

### PostgreSQL (durable source of truth)

```mermaid
erDiagram
    actors ||--o{ orders : "customer / restaurant / rider"
    orders ||--o| payments : "paid by"
    orders ||--o| jobs : "queued for dispatch"
    orders ||--o| offers : "active offer"
    orders ||--o{ attempts : "tried riders"
    orders ||--o{ events : "audit trail"
    actors ||--o{ offers : "reserved rider"
    actors ||--o{ attempts : "previously offered"

    actors {
        text id PK
        text role "rider|restaurant|customer|admin"
        int capacity "NOT NULL & >0 for riders"
        float8 lat
        float8 lng
    }
    orders {
        text id PK
        text customer_id FK
        text restaurant_id FK
        text rider_id FK "nullable"
        float8 total "CHECK total > 0"
        text status "PLACED|ACCEPTED|READY|PICKED_UP|DELIVERED|CANCELLED"
        boolean paid "DEFAULT false"
        float8 lat
        float8 lng
        timestamptz created
        timestamptz updated
        timestamptz ready_at
        text idem "UNIQUE(customer_id, idem)"
        jsonb request
        text batch_id "nullable"
        int stop_number "nullable"
    }
    payments {
        text id PK "provider event id"
        text order_id UK
    }
    jobs {
        text order_id PK
        timestamptz due
        boolean surge
    }
    offers {
        text offer_id PK
        text order_id UK
        text rider FK
        timestamptz expires
    }
    attempts {
        text order_id PK
        text rider PK
        timestamptz last_at
    }
    events {
        bigserial id PK
        text order_id FK
        text kind "PLACED|PAID|...|OFFERED|ASSIGNED|BATCHED|..."
        timestamptz at
    }
```

Key database invariants and indexes:
- `CHECK (status IN ('PLACED', 'CANCELLED') OR paid)` prevents unpaid orders from entering preparation or delivery.
- `CHECK (status NOT IN ('PICKED_UP', 'DELIVERED') OR rider_id IS NOT NULL)` prevents unassigned pickups.
- `UNIQUE (customer_id, idem)` enforces idempotent order placement; payload equality is checked on conflict (`409 IDEMPOTENCY_CONFLICT` on mismatch).
- `UNIQUE (order_id)` on `offers` and `payments` ensures at most one active offer and one payment record per order.
- Partial/targeted indexes: `active` on `orders(rider_id) WHERE status IN ('READY','PICKED_UP')`, `routes` on `orders(batch_id, stop_number)`, `scheduled` on `jobs(due)`, `reservations` on `offers(rider, expires)`, `history` on `events(order_id, id)`, `fleet_active` on `orders(updated DESC)`.

### Redis (ephemeral location & realtime fanout)

| Key / Channel | Type | Purpose |
| --- | --- | --- |
| `tomato:geo` | Sorted Set (GEO) | Spatial index of riders queried via `GEOSEARCH ... BYRADIUS ... ASC` |
| `tomato:pos:<riderId>` | String (JSON, `EX 60`) | Authoritative latest `{lat, lng, seen}`; expiry marks the rider offline |
| `tomato:seen` | Sorted Set | Timestamp-scored index of recently reporting riders for the admin feed |
| `tomato:updates` | Pub/Sub channel | Broadcasts `{id, rider}` updates across API replicas to refresh SSE streams |

## Dispatch & Acceptance Sequence

```mermaid
sequenceDiagram
    participant C as Customer
    participant Rst as Restaurant
    participant API as Express API
    participant PG as PostgreSQL
    participant W as Async Worker
    participant Rd as Redis
    participant Rdr as Rider

    C->>API: POST /api/orders (Idempotency-Key)
    API->>PG: INSERT orders + events(PLACED)
    API-->>C: 201 Created

    API->>PG: POST /api/payments/webhook (HMAC verified)<br/>INSERT payments + UPDATE paid=true + events(PAID)
    Rst->>API: POST /api/orders/:id/status (ACCEPTED → READY)
    API->>PG: UPDATE status='READY' + INSERT jobs(order_id)

    loop Background poll (150ms idle backoff)
        W->>PG: SELECT due job FOR UPDATE OF o SKIP LOCKED
        W->>Rd: Lua: GEOSEARCH + EXISTS (prune stale GEO)
        W->>PG: Lock candidate rider (SKIP LOCKED), recheck active + live offers < capacity
        W->>PG: INSERT offers (expires = clock_timestamp() + 30s) + attempts + events(OFFERED)
    end

    Rdr->>API: GET /api/riders/:id/offers
    Rdr->>API: POST /api/riders/:id/offers/:offerId/accept
    API->>PG: Lock order → lock rider → recheck capacity & online
    API->>PG: DELETE offers WHERE expires > clock_timestamp()
    API->>PG: UPDATE orders SET rider_id=... + optional 2-order batch + events(ASSIGNED)
    API->>Rd: PUBLISH tomato:updates
    Rd-->>C: SSE snapshot with live location & ETA
```

## Concurrency & Correctness Guarantees

1. **Zero double assignment:** Each ready order has one row in `jobs` and at most one row in `offers`. Both dispatch workers and `accept()` lock the **order first, then the rider** (deadlock-free lock ordering) and consume the offer atomically inside the same transaction.
2. **No capacity overbooking:** Both active assignments (`READY`/`PICKED_UP`) and unexpired offers (`expires > clock_timestamp()`) count against `actors.capacity`. Workers use `FOR UPDATE OF a SKIP LOCKED` and re-read load in a fresh `READ COMMITTED` statement after obtaining the lock.
3. **Strict 30-second offer expiry:** Acceptance checks `expires > clock_timestamp()` after acquiring locks, so late accepts return `409 OFFER_UNAVAILABLE` even if dispatch workers are delayed or paused.
4. **Offline rider handling:** Every GPS ping executes one Redis `MULTI` (`GEOADD` + `ZADD` + `SET ... EX 60` + `PUBLISH`). There is zero PostgreSQL write per ping. `GEOSEARCH` checks `EXISTS tomato:pos:<id>` inside an atomic Lua script and removes expired GEO members without racing against concurrent pings.
5. **Grounded AI support:** The LLM (or local Naive Bayes fallback) only selects between `track_order` and `explain_delay` from the user question. Authorization, order lookup, status, ETA, and answer text are rendered strictly server-side from PostgreSQL/Redis snapshots, so the model can never invent an order status or read another customer's order.

## Key Trade-offs & Scaling Notes

| Decision | Benefit | Trade-off / Next Step |
| --- | --- | --- |
| **PostgreSQL durable queue (`SKIP LOCKED`)** instead of Kafka/RabbitMQ | Atomic enqueue with `status='READY'`, zero extra infra, crash-safe row locks | Poll interval (150ms idle) adds slight latency; partition or move to dedicated queue workers at very high multi-city scale |
| **Redis GEO + 60s TTL** instead of PostGIS | Sub-millisecond nearest-rider reads and zero DB write load from 5s GPS pings | Ephemeral state (riders re-register on next ping if Redis restarts); 10k riders @ 5s ≈ 2,000 pings/sec (sizing estimate; tested locally at 100 riders) |
| **SSE + Redis Pub/Sub** instead of WebSockets | Simpler HTTP/TLS/proxy compatibility, automatic reconnect, zero sticky sessions | Unidirectional server → client (sufficient for tracking; GPS pings use HTTP POST) |
| **Haversine × 1.25 @ 20 km/h ETA** | Deterministic, zero external API cost or failure mode | No live traffic or turn-by-turn routing; swap for OSRM/Google Routes in production |
| **Advisory 2-order batching (≤ 1 km)** | Improves rider utilization with minimal detour logic | Only batches two `READY` orders at the same restaurant before pickup |
| **Citywide surge (≥ 10 unoffered jobs)** | Doubles search radius automatically when local capacity saturates | Global threshold; upgrade to H3/geohash cell-based surge zones for multi-city deployment |
| **Local Naive Bayes fallback for support** | Works deterministically with no API key and zero external flakiness | Less nuanced intent classification than OpenAI function calling when `OPENAI_API_KEY` is unset |
