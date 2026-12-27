# Tomato Live · judge walkthrough

## Start with the live map

Open [the offline presentation](Tomato-Live.html) or follow the [live API instructions](README.md#live-dispatch-dashboard). Use fullscreen. Point out the rider colors, choose a delivery from the log and select **Show on map**. Follow its remaining distance and ETA. Pause the view to explain assignment, then resume and show the delivery in **Event log**. Use **New order** in demo mode to choose a restaurant and destination on the spot.

## 1. Show the customer experience

Start the [evaluation stack](README.md#run-the-evaluation-stack). Open [Swagger](http://127.0.0.1:3000/docs). Run `node demo.js`.

Follow a single ID through order placement, signed payment, restaurant acceptance and pickup. The stream updates as the rider approaches. The demo asks both support questions, then confirms delivery. Read tools use the authenticated customer's order. A model can select a tool but cannot write free-form status into the answer.

## 2. Create pressure

Start the simulator in a fresh terminal. For PowerShell use the following commands.

```powershell
$env:AUDIT='true'
npm run simulate -- 300
```

100 riders have 200 slots. With 300 orders some capacity must be reused. The audit replays event history so a transient overbooking cannot hide behind a final load of zero.

### Observed local run

| Measurement                       |    Result |
| --------------------------------- | --------: |
| Delivered orders                  | 300 / 300 |
| Run duration                      |  16.178 s |
| READY to first offer, p95         |   2.661 s |
| Assignment or delivery violations |         0 |
| Capacity violations               |         0 |
| Two-order batches                 |       109 |

This was a Windows loopback run with Node 22.16, PostgreSQL 19 and Redis 8.12.2. Timing includes actor creation and accelerated mock deliveries. Results vary with workload and hardware. The Compose targets are PostgreSQL 17 and Redis 7. No sustained production throughput or public-network latency is inferred from this test.

## 3. Explain the hard cases

**What if two riders try to accept?** There is one live offer per order. Its owner is checked against the JWT. The transaction locks the unassigned order, then its rider. It checks capacity and consumes the matching, unexpired offer before setting the rider. A competing request must see either the consumed offer or the assigned order and returns 409. See [accept](src/dispatch.ts).

**What if two orders want the last slot?** A pending offer reserves a slot. Workers skip locked riders and read capacity again after obtaining the lock. Delivery and cancellation release the slot. Orders stay in the durable queue while all riders are full.

**What happens at second 31?** Acceptance tests the database clock. The elapsed deadline is sufficient to reject the request, even if every worker is down. A restarted worker reads the original due time and tries the next available rider.

**What happens if GPS stops?** Each update refreshes a 60-second Redis key and a GEO member. Searches exclude expired members. The next snapshot reports an offline rider and no ETA. Existing assignments remain intact. At 10,000 riders reporting every five seconds the expected input is 2,000 pings per second. This is a sizing estimate. The 100-rider test does not certify that throughput.

**What if AI gets it wrong?** The integration test injects a mock model response that claims an unpaid order was delivered. The API still answers PLACED. A second customer is denied before any model call.

## 4. Show the regression suite

Run `npm test`. The suite starts independent API instances sharing one isolated schema. Five rounds of 20 simultaneous accept calls contend for two offers on a single rider. Each round must yield two winners, 18 conflicts, one batch and no further offer until capacity is available. The timeout test uses actual wall-clock deadlines. See [the assertions](test/api.test.js).
