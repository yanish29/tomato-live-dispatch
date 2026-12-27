// A separate, accelerated presentation sandbox. No writes to the order service.
function simulation() {
  let seed = 31;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const roam = () => nearest([rand() * 5500 - 2600, rand() * 3020 - 1500]);
  const state = {
    orders: [],
    events: [],
    riders: people.map((name, i) => ({
      name,
      id: "R-" + (141 + i),
      p: roam(),
      path: [],
      capacity: 1,
    })),
    delivered: 0,
  };
  let counter = 4020,
    time = -300,
    next = time;
  const log = (o, kind) => {
    o.updated = time;
    state.events.unshift({ order_id: o.id, kind, at: time });
    state.events.length = Math.min(state.events.length, 120);
  };
  function place(shop = pick(shops), dest = roam()) {
    const o = {
      id: "TM-" + ++counter,
      shop,
      dest,
      status: "PLACED",
      due: time + 1.7,
      created: time,
    };
    state.orders.unshift(o);
    log(o, "PLACED");
    return o;
  }
  function step(dt) {
    time += dt;
    if (time >= next) {
      place();
      next = time + 3 + rand() * 2.6;
    }
    for (const o of state.orders) {
      if (o.status === "DELIVERED" || o.due > time) continue;
      if (o.status === "PLACED") {
        o.status = "ACCEPTED";
        o.due = time + 5 + rand() * 6;
        log(o, "ACCEPTED");
      } else if (o.status === "ACCEPTED") {
        o.status = "READY";
        log(o, "READY");
      } else if (o.status === "READY" && !o.rider_id) {
        const r = state.riders
          .filter((r) => !r.order)
          .sort((a, b) => distance(a.p, o.shop.p) - distance(b.p, o.shop.p))[0];
        if (r) {
          o.rider_id = r.id;
          r.order = o;
          r.path = roadPath(r.p, o.shop.p).slice(1);
          log(o, "ASSIGNED");
        }
      }
    }
    for (const r of state.riders) {
      let travel = dt * (r.order ? 102 : 50);
      if (!r.path.length && !r.order) r.path = roadPath(r.p, roam()).slice(1);
      while (r.path.length && travel > 0) {
        const d = distance(r.p, r.path[0]);
        if (travel >= d) {
          travel -= d;
          r.p = r.path.shift();
        } else {
          r.p = interpolate(r.p, r.path[0], travel / d);
          break;
        }
      }
      const o = r.order;
      if (!o) continue;
      if (!r.path.length) {
        if (o.status === "READY") {
          o.status = "PICKED_UP";
          log(o, "PICKED_UP");
          r.path = roadPath(r.p, o.dest).slice(1);
        } else {
          o.status = "DELIVERED";
          state.delivered++;
          log(o, "DELIVERED");
          r.order = null;
        }
      }
    }
    state.orders = state.orders.filter(
      (o) => o.status !== "DELIVERED" || time - o.updated < 300,
    );
  }
  function frame() {
    for (const o of state.orders) {
      const r = state.riders.find((r) => r.order === o);
      o.eta_seconds =
        o.status === "DELIVERED"
          ? 0
          : Math.ceil(
              (o.status === "PICKED_UP"
                ? distance(r.p, o.dest)
                : distance(o.dest, o.shop.p) +
                  (r ? distance(o.shop.p, r.p) : 0)) *
                0.22 +
                (o.status === "PLACED"
                  ? 780
                  : o.status === "ACCEPTED"
                    ? 600
                    : o.status === "READY"
                      ? 120
                      : 0),
            );
    }
    state.time = time;
    return state;
  }
  const history = [];
  while (time < 0) {
    step(0.5);
    if (time % 4 === 0 && time >= -120) {
      const active = frame().orders.filter((o) => o.status !== "DELIVERED");
      history.push([
        active.length,
        state.riders.filter((r) => !r.order).length,
        active.reduce((s, o) => s + o.eta_seconds, 0) / 60 / active.length,
        state.delivered,
      ]);
    }
  }
  return { step, frame, history, place, epoch: Date.now() };
}
