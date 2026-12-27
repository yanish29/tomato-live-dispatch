// Local projection in metres, with y increasing southward.
const project = ({ lat, lng }) => [
  (lng + 122.42) * 88000,
  (37.782 - lat) * 111320,
];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const interpolate = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const graph = new Map(),
  nodes = new Map();
for (const [kind, ...points] of streets) {
  if (![2, 3, 4, 5].includes(kind)) continue;
  let previous;
  for (const p of points) {
    const key = p.join();
    if (!nodes.has(key)) {
      nodes.set(key, p);
      graph.set(p, []);
    }
    const node = nodes.get(key);
    if (previous && previous !== node) {
      graph.get(previous).push(node);
      graph.get(node).push(previous);
    }
    previous = node;
  }
}
const nearest = (p) => {
  let best,
    score = Infinity;
  for (const q of nodes.values()) {
    if (Math.abs(p[0] - q[0]) > score) continue;
    const d = distance(q, p);
    if (d < score) {
      score = d;
      best = q;
    }
  }
  return best;
};
function roadPath(from, to) {
  const a = nearest(from),
    b = nearest(to);
  if (distance(a, from) > 400 || distance(b, to) > 400) return [from, to];
  const open = new Set([a]),
    scores = new Map([[a, 0]]),
    parent = new Map();
  while (open.size) {
    let q,
      low = Infinity;
    for (const p of open) {
      const f = scores.get(p) + distance(p, b);
      if (f < low) {
        q = p;
        low = f;
      }
    }
    if (q === b) {
      const path = [to];
      while (q) {
        path.push(q);
        q = parent.get(q);
      }
      return path.concat([from]).reverse();
    }
    open.delete(q);
    for (const next of graph.get(q)) {
      const cost = scores.get(q) + distance(q, next);
      if (cost < (scores.get(next) ?? Infinity)) {
        scores.set(next, cost);
        parent.set(next, q);
        open.add(next);
      }
    }
  }
  return [from, to];
}
const shops = [
  ["Sunset Pizza", -2350, -960],
  ["Pacific Bowl", -460, -1150],
  ["Market Sushi", 1680, -1000],
  ["Bayside Tacos", 2320, 480],
  ["Mission Burger", 160, 1250],
  ["Nori Kitchen", -2190, 740],
  ["Civic Deli", 400, 40],
].map(([name, x, y], i) => ({ id: "K" + i, name, p: nearest([x, y]) }));
const districts = [
  ["Pacific Heights", -1650, -1280],
  ["Nob Hill", 675, -1160],
  ["Chinatown", 1450, -1400],
  ["Hayes Valley", -930, 540],
  ["SoMa", 1640, 570],
  ["Mission Bay", 2400, 1640],
  ["Lower Haight", -1850, 1250],
  ["Western Addition", -1940, -195],
  ["Civic Center", 20, 340],
  ["Union Square", 1110, -520],
  ["South Beach", 2870, 320],
  ["Japantown", -940, -490],
  ["Marina", -1510, -2230],
  ["North Beach", 1240, -2260],
  ["Mission", -90, 2280],
  ["Castro", -1320, 2400],
  ["Haight-Ashbury", -2400, 1590],
  ["Presidio", -4070, -1920],
  ["Financial District", 1970, -1010],
  ["Russian Hill", 305, -1950],
  ["Tenderloin", 615, -130],
];
function district(p) {
  return districts.reduce((a, b) =>
    distance(a.slice(1), p) < distance(b.slice(1), p) ? a : b,
  )[0];
}
const people =
  "Alex Kim,Jamie Lee,Jordan Diaz,Sam Patel,Riley Park,Leo Torres,Avery Chen,Noah Davis,Mia Lin,Eli Cruz,Zoe Martin,Chris Cole,Ash Singh,Luca Reed,Ava Garcia,Jon Reyes,Theo Nguyen,Robin Li".split(
    ",",
  );
globalThis.tomatoCity = { roadPath, nearest, shops, distance, interpolate };
