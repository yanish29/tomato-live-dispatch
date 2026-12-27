const pages = {
  dispatch: ["map", "Dispatch"],
  orders: ["package", "Orders"],
  riders: ["motorbike", "Riders"],
  events: ["activity", "Event log"],
};
const tags = {
  PLACED: ["New order", "blue", "shopping-bag"],
  ACCEPTED: ["Preparing", "orange", "cooking-pot"],
  READY: ["Ready", "orange", "package"],
  ASSIGNED: ["Assigned", "blue", "motorbike"],
  PICKED_UP: ["On delivery", "purple", "navigation"],
  DELIVERED: ["Delivered", "green", "circle-check"],
  CANCELLED: ["Cancelled", "red", "circle-x"],
  PAID: ["Paid", "green", "check-check"],
  BATCHED: ["Batched", "purple", "layers"],
  OFFERED: ["Offered", "blue", "send"],
  SURGE_OFFER: ["Surge offer", "orange", "zap"],
  OFFER_EXPIRED: ["Offer expired", "red", "timer"],
  OFFLINE: ["Offline", "gray", "circle-alert"],
  AVAILABLE: ["Available", "green", "motorbike"],
};
const verbs = {
  PLACED: "Order placed",
  ACCEPTED: "Restaurant accepted",
  READY: "Ready for pickup",
  ASSIGNED: "Rider assigned",
  PICKED_UP: "Order picked up",
  DELIVERED: "Order delivered",
  PAID: "Payment received",
  BATCHED: "Orders batched",
  OFFERED: "Offer sent",
  CANCELLED: "Order cancelled",
};
const alive = (o) => !["DELIVERED", "CANCELLED"].includes(o.status);
const code = (o) =>
  o.status === "READY" && o.rider_id ? "ASSIGNED" : o.status;
const badge = (key) =>
  '<span class="badge ' + tags[key][1] + '"><i></i>' + tags[key][0] + "</span>";
const short = (id) => (id.length > 12 ? id.slice(0, 7).toUpperCase() : id);
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const eta = (o) =>
  o.status === "DELIVERED"
    ? "Delivered"
    : o.eta_seconds == null
      ? "—"
      : Math.max(1, Math.ceil(o.eta_seconds / 60)) + " min";
const sim = simulation();
let state = sim.frame(),
  historyData = sim.history,
  liveMode = false,
  paused = false,
  view = "dispatch",
  page = 0,
  connection,
  toastTimer,
  runTime = 0;
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "America/Los_Angeles",
});
const timeAt = (t) =>
  clock.format(liveMode ? new Date(t) : new Date(sim.epoch + t * 1000));
const rider = (id) => state.riders.find((r) => r.id === id);
const order = (id) => state.orders.find((o) => o.id === id);
const riderName = (o) =>
  rider(o.rider_id)?.name ||
  (o.rider_id ? "Rider " + short(o.rider_id) : "Unassigned");
const empty = (msg) => '<div class="empty">' + msg + "</div>";
function notify(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}
function numbers() {
  const active = state.orders.filter(alive);
  const timed = active.filter((o) => o.eta_seconds != null);
  return [
    active.length,
    state.riders.filter((r) => !r.order).length,
    timed.length
      ? timed.reduce((n, o) => n + o.eta_seconds, 0) / timed.length / 60
      : 0,
    state.delivered,
  ];
}
function spark(index) {
  const values = historyData.slice(-26).map((row) => row[index]);
  if (values.length < 2) return "";
  const low = Math.min(...values),
    high = Math.max(...values);
  const pts = values.map((v, i) => [
    (i * 128) / (values.length - 1),
    high === low ? 23 : 40 - (34 * (v - low)) / (high - low),
  ]);
  let path = "M0 " + pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const x = (pts[i - 1][0] + pts[i][0]) / 2;
    path +=
      " C" +
      x +
      " " +
      pts[i - 1][1] +
      "," +
      x +
      " " +
      pts[i][1] +
      "," +
      pts[i].join(" ");
  }
  return (
    '<svg class="spark" viewBox="0 0 128 52" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="g' +
    index +
    '" x2="0" y2="1"><stop stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs><path d="' +
    path +
    'V52H0Z" fill="url(#g' +
    index +
    ')"/><path d="' +
    path +
    '" fill="none" stroke="var(--accent)" stroke-width="2.2" vector-effect="non-scaling-stroke"/></svg>'
  );
}
function metrics() {
  const n = numbers();
  const list = [
    ["Active orders", "package", "red"],
    ["Available riders", "motorbike", "green"],
    ["Avg. ETA", "clock", "blue"],
    [liveMode ? "Delivered today" : "Delivered", "circle-check", "purple"],
  ];
  $("stats").innerHTML = list
    .map(
      ([name, icon, color], i) =>
        '<div class="metric ' +
        color +
        '"><div class="flex"><span class="glyph">' +
        ico(icon, 19) +
        "</span>" +
        name +
        "</div><strong>" +
        (i === 2
          ? n[i]
            ? Math.ceil(n[i]) + " <small>min</small>"
            : "—"
          : n[i]) +
        (i === 1 ? " <small>/ " + state.riders.length + "</small>" : "") +
        "</strong>" +
        spark(i) +
        "</div>",
    )
    .join("");
}
function info(e) {
  const o = order(e.order_id);
  const [desc, color, icon] = tags[e.kind] || [
    "Order updated",
    "gray",
    "activity",
  ];
  const detail = o
    ? ["ASSIGNED", "PICKED_UP", "DELIVERED"].includes(e.kind)
      ? riderName(o)
      : o.shop.name
    : "";
  return { title: verbs[e.kind] || desc, detail, icon, color };
}
function log() {
  const div = $("log");
  const offset = div.scrollTop;
  if (offset > 2) return;
  div.innerHTML =
    state.events
      .slice(0, 30)
      .map((e) => {
        const { title, detail, icon, color } = info(e);
        return (
          '<div class="entry" tabindex="0" role="button" data-order="' +
          esc(e.order_id) +
          '"><span class="glyph ' +
          color +
          '">' +
          ico(icon, 16) +
          "</span><div><strong>" +
          esc(title) +
          "</strong><small>#" +
          esc(short(e.order_id)) +
          (detail ? " · " + esc(detail) : "") +
          "</small></div><time>" +
          timeAt(e.at) +
          "</time></div>"
        );
      })
      .join("") || empty("Waiting for dispatch events");
}
function rows() {
  const q = $("search").value.toLowerCase().trim(),
    filter = $("status").value;
  let titles, items;
  if (view === "riders") {
    titles = [
      "Rider",
      "Rider ID",
      "Status",
      "Current order",
      "Load",
      "Last ping",
    ];
    items = state.riders.map((r) => {
      const key = r.order ? "PICKED_UP" : "AVAILABLE";
      return [
        key,
        "rider",
        r.id,
        [
          esc(r.name),
          esc(short(r.id)),
          badge(key),
          r.order ? "#" + esc(short(r.order.id)) : "—",
          (r.load ?? Number(!!r.order)) + " / " + r.capacity,
          liveMode
            ? Math.max(0, Math.floor((Date.now() - r.seen) / 1000)) + "s ago"
            : "Just now",
        ],
      ];
    });
  } else if (view === "events") {
    titles = ["Time", "Event", "Order ID", "Details"];
    items = state.events.map((e) => {
      const d = info(e);
      return [
        e.kind,
        "order",
        e.order_id,
        [
          timeAt(e.at),
          esc(d.title),
          "#" + esc(short(e.order_id)),
          esc(d.detail || "—"),
        ],
      ];
    });
  } else {
    titles = [
      "Order ID",
      "Restaurant",
      "Rider",
      "Status",
      "ETA",
      "Last update",
    ];
    items = state.orders
      .filter((o) => view === "orders" || alive(o))
      .map((o) => [
        code(o),
        "order",
        o.id,
        [
          "#" + esc(short(o.id)),
          esc(o.shop.name),
          esc(riderName(o)),
          badge(code(o)),
          eta(o),
          timeAt(o.updated),
        ],
      ]);
  }
  const selected = items.filter(
    ([key, , id, cells]) =>
      (!filter || filter === key) &&
      (!q ||
        (id + " " + cells.join(" ").replace(/<[^>]+>/g, ""))
          .toLowerCase()
          .includes(q)),
  );
  $("count").textContent = selected.length;
  const size = view === "dispatch" ? 6 : 14,
    num = Math.ceil(selected.length / size);
  page = Math.max(0, Math.min(page, num - 1));
  $("table").innerHTML = selected.length
    ? "<table><thead><tr>" +
      titles.map((t) => "<th>" + t + "</th>").join("") +
      "<th></th></tr></thead><tbody>" +
      selected
        .slice(page * size, (page + 1) * size)
        .map(
          ([, type, id, cells]) =>
            '<tr tabindex="0" data-' +
            type +
            '="' +
            esc(id) +
            '">' +
            cells.map((t) => "<td>" + t + "</td>").join("") +
            "<td>" +
            ico("chevron-right", 15) +
            "</td></tr>",
        )
        .join("") +
      "</tbody></table>"
    : empty("No matching records");
  $("pages").hidden = num < 2;
  $("pages").innerHTML =
    '<button aria-label="Previous page" ' +
    (page === 0 ? "disabled" : "") +
    ' id="prev">' +
    ico("chevron-left", 15) +
    "</button>" +
    (page + 1) +
    " / " +
    num +
    '<button aria-label="Next page" id="next" ' +
    (page === num - 1 ? "disabled" : "") +
    ">" +
    ico("chevron-right", 15) +
    "</button>";
}
function refresh() {
  $("clock").innerHTML = clock.format(new Date()) + " <small>PT</small>";
  $("region").innerHTML =
    ico("map-pin", 16) + (local ? "San Francisco, CA" : "GPS overview");
  metrics();
  log();
  rows();
  paint(state);
}
function navigate() {
  view = Object.hasOwn(pages, location.hash.slice(1))
    ? location.hash.slice(1)
    : "dispatch";
  $("nav").innerHTML = Object.entries(pages)
    .map(
      ([key, [icon, text]]) =>
        '<a href="#' +
        key +
        '" class="' +
        (key === view ? "active" : "") +
        '">' +
        ico(icon, 17) +
        text +
        "</a>",
    )
    .join("");
  $("title").textContent =
    view === "dispatch" ? "Live dispatch" : pages[view][1];
  $("overview").hidden = view !== "dispatch";
  $("listTitle").textContent = {
    dispatch: "Active orders",
    orders: "All orders",
    riders: "Online riders",
    events: "Dispatch events",
  }[view];
  $("search").placeholder =
    "Search " + (view === "dispatch" ? "orders" : view) + "...";
  $("search").value = "";
  const filters =
    view === "riders"
      ? ["AVAILABLE", "PICKED_UP"]
      : view === "events"
        ? Object.keys(tags).slice(0, -2)
        : [
            "PLACED",
            "ACCEPTED",
            "READY",
            "ASSIGNED",
            "PICKED_UP",
            ...(view === "orders" ? ["DELIVERED", "CANCELLED"] : []),
          ];
  $("status").innerHTML =
    '<option value="">' +
    (view === "events" ? "All events" : "All statuses") +
    "</option>" +
    filters
      .map((k) => '<option value="' + k + '">' + tags[k][0] + "</option>")
      .join("");
  page = 0;
  refresh();
  window.scrollTo(0, 0);
}
function modal(title, html) {
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = html;
  $("modal").showModal();
}
const field = (label, value) =>
  '<div class="row"><span>' + label + "</span><b>" + value + "</b></div>";
function locate(p, id = null) {
  $("modal").close();
  focused = id;
  center = p;
  zoom = 1.65;
  if (view !== "dispatch") location.hash = "dispatch";
  window.scrollTo(0, 0);
  refreshMap();
}
function showOrder(id) {
  const o = order(id);
  const events = state.events.filter((e) => e.order_id === id);
  const name = liveMode ? "Order " + short(id) : "Order #" + id;
  modal(
    name,
    (o
      ? field("Status", badge(code(o))) +
        field("Restaurant", esc(o.shop.name)) +
        field("Rider", esc(riderName(o))) +
        field(
          "Destination",
          esc(
            local
              ? district(o.dest)
              : o.dest.map((x) => Math.round(x)).join(", ") + " m",
          ),
        ) +
        field("ETA", eta(o)) +
        (o.batch_id ? field("Batch stop", o.stop_number) : "")
      : "") +
      (liveMode ? field("Order ID", esc(id)) : "") +
      events
        .slice(0, 7)
        .map((e) => field(timeAt(e.at), esc(info(e).title)))
        .join("") +
      (alive(o || { status: "DELIVERED" })
        ? '<button class="primary" id="locate">Show on map</button>'
        : ""),
  );
  if ($("locate"))
    $("locate").onclick = () => {
      const r = rider(o.rider_id);
      locate(
        interpolate(
          r?.p || o.shop.p,
          o.status === "PICKED_UP" ? o.dest : o.shop.p,
          0.5,
        ),
        o.id,
      );
      zoom = 1;
      refreshMap();
    };
}
function showRider(id) {
  const r = rider(id);
  if (!r) return;
  const jobs = state.orders.filter((o) => alive(o) && o.rider_id === id);
  modal(
    r.name,
    field("Rider ID", esc(id)) +
      field("Status", badge(r.order ? "PICKED_UP" : "AVAILABLE")) +
      field("Capacity", jobs.length + " / " + r.capacity) +
      field(
        "Position",
        (37.782 - r.p[1] / 111320).toFixed(5) +
          ", " +
          (-122.42 + r.p[0] / 88000).toFixed(5),
      ) +
      jobs
        .map(
          (o) =>
            '<button data-order="' +
            esc(o.id) +
            '">Order #' +
            esc(short(o.id)) +
            " · " +
            eta(o) +
            "</button>",
        )
        .join("") +
      '<button class="primary" id="locate">Locate rider</button>',
  );
  $("locate").onclick = () => locate(r.p, r.order?.id);
}
function showShop(id) {
  const jobs = state.orders.filter((o) => alive(o) && o.shop.id === id);
  const shop = jobs[0]?.shop || shops.find((s) => s.id === id);
  modal(
    shop.name,
    field("Active orders", jobs.length) +
      jobs
        .map(
          (o) =>
            '<button data-order="' +
            esc(o.id) +
            '">#' +
            esc(short(o.id)) +
            " · " +
            tags[code(o)][0] +
            "</button>",
        )
        .join(""),
  );
}
function newOrder() {
  modal(
    "New demo order",
    '<form id="orderForm"><label>Restaurant<select name="shop">' +
      shops
        .map((s, i) => '<option value="' + i + '">' + s.name + "</option>")
        .join("") +
      '</select></label><label>Deliver to<select name="dest">' +
      districts
        .slice(0, 11)
        .map(([name], i) => '<option value="' + i + '">' + name + "</option>")
        .join("") +
      '</select></label><button class="primary">Place order</button></form>',
  );
  $("orderForm").onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    const o = sim.place(
      shops[+data.get("shop")],
      nearest(districts[+data.get("dest")].slice(1)),
    );
    $("modal").close();
    state = sim.frame();
    $("log").scrollTop = 0;
    refresh();
    notify("Order #" + o.id + " placed");
  };
}
function controls() {
  $("pause").disabled = false;
  $("source").innerHTML =
    ico("radio", 16) +
    (liveMode ? "Live API" : "Demo mode") +
    ico("chevron-down", 15);
  $("new").hidden = liveMode;
  $("pause").innerHTML = ico(paused ? "play" : "pause", 16);
  $("pause").title =
    (paused ? "Resume" : "Pause") + (liveMode ? " view" : " simulation");
  $("pause").setAttribute("aria-label", $("pause").title);
  $("live").innerHTML = paused ? "Paused" : "<i></i>Live";
  document.querySelector(".mapTitle").innerHTML = paused
    ? "Paused"
    : "<i></i>Live map";
  $("health").className = "badge " + (paused ? "orange" : "green");
  $("health").innerHTML =
    "<i></i>" +
    (paused ? "View paused" : liveMode ? "API connected" : "Demo running");
}
function showSource() {
  modal(
    "Dispatch source",
    "<p>Demo mode runs an accelerated street simulation on this device. Live API streams the latest 300 active orders, 60 closed orders, 1,000 online riders and 100 events from Tomato.</p>" +
      (liveMode ? '<button id="sandbox">Switch to demo mode</button>' : "") +
      (location.protocol === "file:"
        ? "<p>For live data, open /dashboard/ on the running API server.</p>"
        : '<form id="connect"><label>Admin token<input type="password" id="token" autocomplete="off" placeholder="Paste admin JWT" required></label><button class="primary">Connect to live API</button><p id="error"></p></form>'),
  );
  if ($("sandbox"))
    $("sandbox").onclick = () => {
      connection?.abort();
      liveMode = false;
      paused = false;
      state = sim.frame();
      historyData = sim.history;
      $("modal").close();
      controls();
      recenter();
      navigate();
    };
  if ($("connect"))
    $("connect").onsubmit = async (e) => {
      e.preventDefault();
      const controller = new AbortController();
      try {
        const res = await fetch("/api/admin/live", {
          headers: {
            Authorization:
              "Bearer " +
              $("token")
                .value.trim()
                .replace(/^Bearer /i, ""),
          },
          signal: controller.signal,
        });
        if (
          !res.ok ||
          !res.headers.get("content-type")?.includes("text/event-stream")
        )
          throw Error("Check your admin token and API connection.");
        connection?.abort();
        connection = controller;
        $("token").value = "";
        $("modal").close();
        liveMode = true;
        paused = false;
        historyData = [];
        $("log").scrollTop = 0;
        controls();
        let first = true;
        const reader = res.body
          .pipeThrough(new TextDecoderStream())
          .getReader();
        let buffer = "";
        while (true) {
          const chunk = await reader.read();
          if (chunk.done)
            throw Error("Stream ended. Reconnect with an admin token.");
          buffer += chunk.value;
          const frames = buffer.split("\n\n");
          buffer = frames.pop();
          for (const frame of frames) {
            if (!frame.startsWith("data: ") || paused) continue;
            const previous = state;
            state = remote(JSON.parse(frame.slice(6)), first ? null : previous);
            historyData.push(numbers());
            historyData = historyData.slice(-26);
            if (first || (!previous.riders.length && state.riders.length)) {
              recenter();
              navigate();
              first = false;
            }
            refresh();
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (controller === connection) {
          $("health").innerHTML = "Disconnected";
          $("health").className = "badge red";
          $("live").textContent = "Offline";
          document.querySelector(".mapTitle").textContent = "Offline";
          notify(err.message);
          $("pause").disabled = true;
        } else if ($("error")) $("error").textContent = err.message;
      }
    };
}
function remote(data, previous) {
  const orders = data.orders.map((o) => ({
    ...o,
    shop: {
      id: o.restaurant_id,
      name: "Kitchen " + short(o.restaurant_id),
      p: project(o.origin),
    },
    dest: project(o),
  }));
  const riders = data.riders.map((r) => {
    const jobs = orders.filter((o) => alive(o) && o.rider_id === r.id);
    const prev = previous?.riders.find((old) => old.id === r.id);
    const target = project(r);
    return {
      ...r,
      name: "Rider " + short(r.id),
      p: prev?.p || target,
      target,
      order: jobs[0],
      load: jobs.length,
    };
  });
  return { ...data, orders, riders };
}
for (const [id, icon] of Object.entries({
  in: "plus",
  out: "minus",
  center: "locate-fixed",
  layers: "layers",
  expand: "maximize-2",
  close: "x",
  full: "expand",
}))
  $(id).innerHTML = ico(icon);
$("new").innerHTML = ico("plus", 17) + "New order";
$("new").onclick = newOrder;
$("source").onclick = showSource;
$("pause").onclick = () => {
  paused = !paused;
  controls();
};
$("close").onclick = () => $("modal").close();
$("full").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    notify("Use your browser’s fullscreen shortcut.");
  }
};
document.onfullscreenchange = () => {
  $("full").innerHTML = ico(document.fullscreenElement ? "shrink" : "expand");
};
$("allEvents").onclick = () => (location.hash = "events");
$("query").insertAdjacentHTML("afterbegin", ico("search", 16));
$("filter").insertAdjacentHTML("afterbegin", ico("list-filter", 16));
$("filter").insertAdjacentHTML("beforeend", ico("chevron-down", 15));
$("search").oninput = $("status").onchange = () => {
  page = 0;
  rows();
};
document.addEventListener("click", (e) => {
  const target = e.target.closest("[data-order],[data-rider],#prev,#next");
  if (!target) return;
  if (target.dataset.order) showOrder(target.dataset.order);
  else if (target.dataset.rider) showRider(target.dataset.rider);
  else {
    page += target.id === "next" ? 1 : -1;
    rows();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches("tr,.entry")) e.target.click();
});
window.onhashchange = navigate;
controls();
initMap();
navigate();
let prev = performance.now(),
  last = 0;
function animate(now) {
  const dt = Math.min(0.25, (now - prev) / 1000);
  if (dt >= 0.024 && !paused) {
    prev = now;
    if (!liveMode) {
      sim.step(dt);
      runTime += dt;
    } else
      for (const r of state.riders)
        r.p = interpolate(r.p, r.target, 1 - Math.exp(-dt * 2));
    paint(state);
    if (now - last >= 1000) {
      last = now;
      if (!liveMode) {
        state = sim.frame();
        if (runTime > 4) {
          runTime = 0;
          historyData.push(numbers());
          historyData.shift();
        }
      }
      if (!liveMode) refresh();
    }
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
