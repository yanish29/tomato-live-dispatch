import type { Response } from "express";
import { redis, type Actor } from "./db.js";
import { channel } from "./location.js";
import { snapshot } from "./orders.js";

const subscriber = redis.duplicate();
type Stream = { rider: string | null; refresh: () => void; res: Response };
const streams = new Map<string, Set<Stream>>();
const byRider = new Map<string, Set<Stream>>();
function indexRider(client: Stream, rider: string | null) {
  if (client.rider === rider) return;
  if (client.rider) {
    const previous = byRider.get(client.rider);
    previous?.delete(client);
    if (!previous?.size) byRider.delete(client.rider);
  }
  client.rider = rider;
  if (rider) {
    const group = byRider.get(rider) ?? new Set<Stream>();
    group.add(client);
    byRider.set(rider, group);
  }
}
export async function listen() {
  subscriber.on("message", (_, raw) => {
    const { id, rider } = JSON.parse(raw);
    const targets = new Set(streams.get(id));
    for (const client of byRider.get(rider) ?? []) targets.add(client);
    for (const client of targets) client.refresh();
  });
  await subscriber.subscribe(channel);
}
export function closeStreams() {
  for (const group of streams.values())
    for (const client of group) client.res.end();
  subscriber.disconnect();
}
export async function publish(id: string) {
  const o = await snapshot(id);
  await redis
    .publish(channel, JSON.stringify({ id, rider: o.rider_id }))
    .catch(() => console.warn("Tracking refresh deferred"));
  return o;
}
export async function track(id: string, user: Actor, res: Response) {
  await snapshot(id, user);
  if (res.destroyed) return;
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let busy = false,
    dirty = false;
  const client: Stream = {
    res,
    rider: null,
    async refresh() {
      if (res.destroyed || res.writableEnded) return;
      if (Date.now() >= user.exp * 1000 || res.writableNeedDrain) {
        res.end();
        return;
      }
      if (busy) {
        dirty = true;
        return;
      }
      busy = true;
      try {
        const o = await snapshot(id, user);
        if (res.destroyed || res.writableEnded) return;
        indexRider(
          client,
          ["DELIVERED", "CANCELLED"].includes(o.status) ? null : o.rider_id,
        );
        if (!res.destroyed && !res.writableEnded)
          res.write("data: " + JSON.stringify(o) + "\n\n");
      } catch {
        res.end();
      } finally {
        busy = false;
        if (dirty) {
          dirty = false;
          client.refresh();
        }
      }
    },
  };
  const group = streams.get(id) || new Set<Stream>();
  group.add(client);
  streams.set(id, group);
  const timer = setInterval(client.refresh, 15000);
  res.on("close", () => {
    clearInterval(timer);
    indexRider(client, null);
    group.delete(client);
    if (!group.size) streams.delete(id);
  });
  client.refresh();
}
