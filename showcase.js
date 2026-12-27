// Accelerated city traffic, using only the public evaluation contract.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { client } from "./client.js";
import "./public/streets.js";
import "./public/city.js";

const { roadPath, nearest, shops, distance, interpolate } =
  globalThis.tomatoCity;
const url = process.env.BASE_URL || "http://127.0.0.1:3000";
const { api, pay, offers, accept, status } = client(url);
const count = Number(process.argv[2] || 48);
if (!Number.isInteger(count) || count < 1 || count > 500)
  throw Error("Expected 1–500 orders");
const gps = ([x, y]) => ({
  lat: 37.782 - y / 111320,
  lng: -122.42 + x / 88000,
});
const randomPoint = () =>
  nearest([Math.random() * 5100 - 2500, Math.random() * 2900 - 1450]);
const riders = [];
for (const [i, s] of shops.entries()) {
  const group = await client(url, gps(s.p)).actors(i < 4 ? 3 : 2, 1, 2, 1);
  s.restaurant = group.restaurants[0];
  s.customer = group.customers[0];
  riders.push(
    ...group.riders.map((r) => ({ ...r, p: randomPoint(), path: [] })),
  );
}
const jobs = new Map();
let delivered = 0,
  started = 0,
  stop = false;
process.once("SIGINT", () => {
  stop = true;
  console.log("Finishing outstanding routes…");
});
async function place() {
  const s = shops[started % shops.length],
    dest = randomPoint();
  const order = await api(
    "/orders",
    s.customer,
    {
      restaurant_id: s.restaurant.id,
      total: 20 + (started % 25),
      delivery_location: gps(dest),
    },
    { "Idempotency-Key": randomUUID() },
  );
  await pay(order);
  await status(order, s.restaurant, "ACCEPTED");
  jobs.set(order.id, {
    s,
    dest,
    order,
    ready: Date.now() + 2300 + Math.random() * 4000,
  });
  started++;
}
function advance(r, amount) {
  while (r.path.length) {
    const d = distance(r.p, r.path[0]);
    if (amount < d) {
      r.p = interpolate(r.p, r.path[0], amount / d);
      break;
    }
    r.p = r.path.shift();
    amount -= d;
  }
}
async function step(r) {
  if (!r.job) {
    const offer = (await offers(r)).find((o) => jobs.has(o.order_id));
    if (offer) {
      try {
        await accept(r, offer);
      } catch (error) {
        // A delayed poll or a paused laptop can outlive an offer.
        if (
          error.message.includes("OFFER_UNAVAILABLE") ||
          error.message.includes("RIDER_UNAVAILABLE")
        ) {
          await api("/riders/" + r.id + "/location", r, gps(r.p));
          return;
        }
        throw error;
      }
      r.job = jobs.get(offer.order_id);
      r.path = roadPath(r.p, r.job.s.p).slice(1);
    } else if (!r.path.length) r.path = roadPath(r.p, randomPoint()).slice(1);
  }
  advance(r, r.job ? 132 : 45);
  await api("/riders/" + r.id + "/location", r, gps(r.p));
  if (r.job && !r.path.length) {
    if (!r.job.picked) {
      await status(r.job.order, r, "PICKED_UP");
      r.job.picked = true;
      r.path = roadPath(r.p, r.job.dest).slice(1);
    } else {
      await status(r.job.order, r, "DELIVERED");
      jobs.delete(r.job.order.id);
      r.job = null;
      delivered++;
    }
  }
}
console.log(
  "Dashboard at " + url + "/dashboard/ • Select Live API using an admin token.",
);
const deadline = Date.now() + 120000 + count * 6000;
let tick = 0;
while ((!stop && started < count) || jobs.size) {
  if (Date.now() > deadline)
    throw Error(
      "Dispatch stalled. Check for other active simulators on this instance.",
    );
  const t = Date.now();
  if (!stop && started < count && tick % 3 === 0) await place();
  for (const job of jobs.values())
    if (t >= job.ready) {
      await status(job.order, job.s.restaurant, "READY");
      job.ready = Infinity;
    }
  await Promise.all(riders.map(step));
  if (tick++ % 5 === 0)
    console.log({ placed: started, active: jobs.size, delivered });
  await sleep(Math.max(0, 1000 - (Date.now() - t)));
}
console.log("Delivered", delivered, "orders");
