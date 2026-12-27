import { redis, type Point } from "./db.js";
export const channel = "tomato:updates";
const geo = "tomato:geo";
const key = (id: string) => "tomato:pos:" + id;
export async function ping(id: string, p: Point) {
  const location = JSON.stringify({ ...p, seen: Date.now() });
  const result = await redis
    .multi()
    .geoadd(geo, p.lng, p.lat, id)
    .zadd("tomato:seen", Date.now(), id)
    .set(key(id), location, "EX", 60)
    .publish(channel, JSON.stringify({ rider: id }))
    .exec();
  for (const [err] of result ?? []) if (err) throw err;
}
export async function position(id: string) {
  const raw = await redis.get(key(id));
  return raw ? (JSON.parse(raw) as Point & { seen: number }) : null;
}
// The expiry key is authoritative. Remove stale GEO members atomically
// so a concurrent ping cannot be erased by cleanup.
export async function nearby(p: Point, radius: number) {
  return (await redis.eval(
    `
 local riders=redis.call('GEOSEARCH',KEYS[1],'FROMLONLAT',ARGV[1],ARGV[2],'BYRADIUS',ARGV[3],'km','ASC')
 local online={}
 for _,id in ipairs(riders) do
 if redis.call('EXISTS',ARGV[4]..id)==1 then table.insert(online,id)
 else redis.call('ZREM',KEYS[1],id) end
 end
 return online`,
    1,
    geo,
    p.lng,
    p.lat,
    radius,
    key(""),
  )) as string[];
}
