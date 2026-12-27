const $ = (id) => document.getElementById(id);
function ico(name, size = 18) {
  return (
    '<svg aria-hidden="true" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    icons[name] +
    "</svg>"
  );
}
const colors = {
  available: "#10ab78",
  busy: "#fa5038",
  shop: "#313e58",
  home: "#8260ed",
};
const layers = {
  available: "Available",
  busy: "On delivery",
  shop: "Restaurant",
  home: "Drop-off",
  routes: "Routes",
};
const visible = new Set(Object.keys(layers));
let width,
  height,
  scale,
  zoom = 1,
  center = [350, 0],
  focused = null,
  local = true;
const markers = new Map();
const screen = (p) => [
  (p[0] - center[0]) * scale + width / 2,
  (p[1] - center[1]) * scale + height / 2,
];
function line(ctx, path) {
  ctx.beginPath();
  path.forEach((p, i) => {
    const [x, y] = screen(p);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
}
function canvas(id) {
  const c = $(id),
    ratio = Math.min(window.devicePixelRatio || 1, 2);
  c.width = width * ratio;
  c.height = height * ratio;
  const ctx = c.getContext("2d");
  ctx.scale(ratio, ratio);
  return ctx;
}
function background() {
  width = $("map").clientWidth;
  height = $("map").clientHeight;
  if (!width || !height) return;
  scale = Math.min(width / 7260, height / 3550) * zoom;
  if (width < 600)
    scale =
      Math.max(width / 5500, Math.min(height / 4200, width / 4650)) * zoom;
  const ctx = canvas("base");
  canvas("routes");
  ctx.fillStyle = "#e9eae6";
  ctx.fillRect(0, 0, width, height);
  if (!local) {
    ctx.fillStyle = "#f3f6f9";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#c3cfde";
    for (let i = 0; i < width; i += 23)
      for (let j = 0; j < height; j += 23) ctx.fillRect(i, j, 1.5, 1.5);
    ctx.font = "12px Inter";
    ctx.fillStyle = "#697988";
    ctx.fillText(
      "GPS positions · Street layer unavailable outside San Francisco",
      18,
      81,
    );
    return;
  }
  const polygon = (pts, fill) => {
    line(ctx, pts);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const bay = "#aad9f3";
  polygon(
    [
      [-20000, -18000],
      [18000, -18000],
      [18000, 20000],
      [3970, 20000],
      [3560, 3870],
      [3410, 3000],
      [2950, 2750],
      [2950, 1650],
      [2580, 1330],
      [2740, 1130],
      [3070, 890],
      [2640, 490],
      [3020, 90],
      [2410, -645],
      [2410, -1130],
      [2570, -1460],
      [1910, -2210],
      [1660, -2730],
      [1200, -2960],
      [340, -2860],
      [-340, -2700],
      [-1230, -2830],
      [-2000, -2640],
      [-2800, -2560],
      [-4700, -3200],
      [-20000, -2800],
    ],
    bay,
  );
  for (let n = 0; n < 21; n++) {
    const x = 2550 - n * 54,
      y = -1450 - n * 63;
    polygon(
      [
        [x - 60, y],
        [x + 145, y - 145],
        [x + 176, y - 115],
        [x - 40, y + 35],
      ],
      "#e1e5e1",
    );
  }
  polygon(
    [
      [3100, 1590],
      [2900, 1400],
      [2500, 1250],
      [2070, 1510],
      [1210, 1460],
      [1180, 1350],
      [2060, 1410],
      [2490, 1160],
      [3060, 1430],
    ],
    bay,
  );
  const park = "#b9dfbc";
  for (const p of [
    [
      [-9000, -3600],
      [-3650, -3020],
      [-3280, -2060],
      [-3570, -1190],
      [-4010, -900],
      [-5100, -1110],
      [-5700, -1740],
      [-9000, -1400],
    ],
    [
      [-8200, 950],
      [-3110, 1230],
      [-2970, 1450],
      [-3370, 1700],
      [-3310, 2180],
      [-8200, 1990],
    ],
    [
      [-4920, -1120],
      [-3940, -929],
      [-4280, -490],
      [-4850, -485],
    ],
    [
      [-3070, -500],
      [-2730, -425],
      [-2840, 23],
      [-3130, 56],
    ],
    [
      [-2300, 1250],
      [-1940, 1250],
      [-2010, 1560],
      [-2260, 1710],
      [-2370, 1560],
    ],
    [
      [-2520, 2320],
      [-2300, 1670],
      [-1810, 1810],
      [-1870, 2380],
    ],
    [
      [-2740, 650],
      [-2580, 450],
      [-2170, 650],
      [-2370, 950],
    ],
    [
      [-2980, -1870],
      [-2590, -1590],
      [-2810, -1280],
      [-3120, -1370],
    ],
    [
      [-1750, -2800],
      [-560, -2800],
      [-470, -2240],
      [-1670, -2390],
    ],
  ])
    polygon(p, park);
  function block(x, y, w, h, angle = -0.14, fill = park) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    polygon(
      [
        [-w, -h],
        [w, -h],
        [w, h],
        [-w, h],
      ].map(([a, b]) => [x + c * a - s * b, y + c * b + s * a]),
      fill,
    );
  }
  for (const p of [
    [-1350, 655, 135, 155],
    [-603, -1090, 157, 120],
    [-1880, -1070, 125, 135],
    [-607, 2360, 122, 236, -0.05],
    [-1090, 995, 110, 66],
    [-2170, -128, 110, 135],
    [785, -2030, 110, 93],
    [1530, -2110, 85, 120],
    [1220, -650, 78, 68],
    [1510, -365, 132, 85, -0.75],
    [2500, 730, 105, 130, -0.75],
    [2020, -719, 77, 98, -0.75],
    [640, 826, 77, 77, -0.75],
    [1610, 1760, 183, 100],
    [2450, 1980, 84, 180],
    [-2220, -1930, 112, 161],
    [-60, 307, 82, 121],
    [-180, 1150, 98, 53],
    [-1570, -980, 80, 77],
    [112, -1940, 105, 69],
    [-580, -1600, 66, 120],
    [-1690, 1630, 64, 170],
  ])
    block(...p);
  const paths = Array.from({ length: 7 }, () => new Path2D());
  for (const [kind, ...pts] of streets) {
    const [x, y] = screen(pts[0]);
    if (x < -500 || x > width + 500 || y < -500 || y > height + 500) continue;
    const path = paths[kind];
    path.moveTo(x, y);
    for (let i = 1; i < pts.length; i++) path.lineTo(...screen(pts[i]));
  }
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const k of [0, 5, 4, 3, 2, 6, 1]) {
    const weight =
      [0.8, 5.6, 4.7, 3.7, 2.8, 2.15, 2.8][k] * Math.pow(scale / 0.123, 0.67);
    if (k && k !== 5) {
      ctx.strokeStyle = k === 1 ? "#decdb4" : "#d7dcd9";
      ctx.lineWidth = weight + 1.5;
      ctx.stroke(paths[k]);
    }
    ctx.strokeStyle = k === 1 ? "#ffe5ac" : k === 2 ? "#fff5d8" : "#fff";
    ctx.lineWidth = weight;
    ctx.stroke(paths[k]);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const label = (text, x, y, size, rot = 0, color = "#738092") => {
    ctx.save();
    ctx.translate(...screen([x, y]));
    ctx.rotate(rot);
    ctx.font = "600 " + size + "px Inter,Arial";
    ctx.strokeStyle = "#ffffffcf";
    ctx.lineWidth = 3;
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };
  for (const [name, x, y] of districts)
    if (scale > 0.09 || districts.findIndex((d) => d[0] === name) % 2 === 0)
      label(
        name.toUpperCase().split("").join(" "),
        x,
        y,
        Math.max(9, Math.min(13, scale * 85)),
      );
  if (scale > 0.092)
    for (const [x, y, a, name] of [
      [-1830, -339, 0.15, "Geary Blvd"],
      [-1830, -666, 0.14, "California St"],
      [-790, 746, 0.14, "Fell St"],
      [975, 140, -0.79, "Market St"],
      [1680, 16, 0.79, "4th St"],
      [1730, 950, -0.78, "Bryant St"],
      [3610, 16, 0.32, "Bay Bridge"],
      [-100, 1080, 1.5, "Mission St"],
      [-1830, 535, 1.71, "Divisadero St"],
      [58, -920, 1.7, "Van Ness Ave"],
      [-410, -1820, 0.13, "Broadway"],
      [2150, -1630, 0.84, "The Embarcadero"],
    ])
      label(name, x, y, 10, a, "#8893a1");
}
function paint(state) {
  if (!width || !height || $("overview").hidden) return;
  const ctx = $("routes").getContext("2d");
  ctx.clearRect(0, 0, width, height);
  const keep = new Set();
  function mark(type, id, p, text, action, chosen = false) {
    if (!visible.has(type)) return;
    const [x, y] = screen(p);
    if (x < -18 || x > width + 18 || y < -18 || y > height + 18) return;
    const key = type + id;
    let marker = markers.get(key);
    if (!marker) {
      marker = document.createElement("button");
      marker.className =
        "marker " + (type === "shop" || type === "home" ? type : "rider");
      marker.innerHTML =
        type === "home"
          ? ""
          : ico(
              type === "shop" ? "utensils" : "motorbike",
              type === "shop" ? 15 : 20,
            );
      marker.style.setProperty("--c", colors[type]);
      marker.title = text;
      marker.setAttribute("aria-label", text);
      markers.set(key, marker);
      $("markers").append(marker);
    }
    marker.onclick = action;
    marker.classList.toggle("chosen", chosen);
    marker.style.transform =
      "translate(" + x + "px," + y + "px) translate(-50%,-50%)";
    keep.add(key);
  }
  const active = state.orders.filter(alive);
  const tracked = active.find((o) => o.id === focused);
  if (focused && !tracked) {
    focused = null;
    notify("Tracking ended · Showing the full fleet");
  }
  $("focus").hidden = !tracked;
  if (tracked) {
    const caption =
      "#" +
      short(tracked.id) +
      " · " +
      tags[code(tracked)][0] +
      " · " +
      eta(tracked);
    if ($("focus").dataset.label !== caption) {
      $("focus").dataset.label = caption;
      $("focus").innerHTML = caption + ico("x", 14);
    }
  }
  const restaurants = liveMode
    ? [...new Map(active.map((o) => [o.shop.id, o.shop])).values()]
    : shops;
  for (const s of restaurants)
    mark("shop", s.id, s.p, s.name, () => showShop(s.id));
  for (const o of active) {
    const chosen = focused === o.id;
    if (o.rider_id && visible.has("routes") && (!focused || chosen)) {
      const r = state.riders.find((r) => r.id === o.rider_id);
      if (r) {
        const path = liveMode
          ? o.path?.length
            ? [r.p, ...o.path]
            : [r.p, o.status === "PICKED_UP" ? o.dest : o.shop.p]
          : [r.p, ...r.path];
        line(ctx, path);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = "white";
        ctx.lineWidth = chosen ? 7 : 5;
        ctx.stroke();
        ctx.strokeStyle = chosen ? "#ee3924" : "#fa6348";
        ctx.lineWidth = chosen ? 4.5 : 3;
        ctx.stroke();
      }
    }
    if (!focused || chosen)
      mark(
        "home",
        o.id,
        o.dest,
        "Drop-off · " + short(o.id),
        () => showOrder(o.id),
        chosen,
      );
  }
  for (const r of state.riders)
    mark(
      r.order ? "busy" : "available",
      r.id,
      r.p,
      r.name,
      () => showRider(r.id),
      !!focused && r.order?.id === focused,
    );
  for (const [key, marker] of markers)
    if (!keep.has(key)) {
      marker.remove();
      markers.delete(key);
    }
}
function refreshMap() {
  background();
  paint(state);
}
function recenter() {
  focused = null;
  const pts = [
    ...state.riders.map((r) => r.p),
    ...state.orders.filter(alive).flatMap((o) => [o.shop.p, o.dest]),
  ];
  local =
    !pts.length ||
    pts.every(([x, y]) => Math.abs(x) < 9000 && Math.abs(y) < 5800);
  center = [350, 0];
  zoom = 1;
  if (pts.length && liveMode) {
    const extent = [0, 1].map((k) => [
      Math.min(...pts.map((p) => p[k])),
      Math.max(...pts.map((p) => p[k])),
    ]);
    center = extent.map(([a, b]) => (a + b) / 2);
    zoom = Math.min(
      2,
      5750 / (extent[0][1] - extent[0][0]),
      2730 / (extent[1][1] - extent[1][0]),
    );
  }
  refreshMap();
}
function initMap() {
  $("focus").onclick = recenter;
  $("legend").innerHTML = Object.entries(colors)
    .map(
      ([k, c]) => '<span style="--c:' + c + '"><i></i>' + layers[k] + "</span>",
    )
    .join("");
  $("layerMenu").innerHTML = Object.entries(layers)
    .map(
      ([k, v]) =>
        '<label><input type="checkbox" value="' +
        k +
        '" checked>' +
        v +
        "</label>",
    )
    .join("");
  $("layerMenu").onchange = (e) => {
    visible[e.target.checked ? "add" : "delete"](e.target.value);
    paint(state);
  };
  $("layers").onclick = () => ($("layerMenu").hidden = !$("layerMenu").hidden);
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#layerMenu,#layers")) $("layerMenu").hidden = true;
  });
  const expand = () => {
    $("expand").innerHTML = ico(
      $("mapPanel").classList.toggle("big") ? "minimize-2" : "maximize-2",
    );
  };
  $("expand").onclick = expand;
  document.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      $("mapPanel").classList.contains("big") &&
      !$("modal").open
    )
      expand();
  });
  const enlarge = (k) => {
    zoom = Math.min(8, Math.max(0.000001, zoom * k));
    refreshMap();
  };
  $("in").onclick = () => enlarge(1.35);
  $("out").onclick = () => enlarge(1 / 1.35);
  $("center").onclick = recenter;
  let drag;
  const map = $("map");
  map.onpointerdown = (e) => {
    if (e.target.closest("button")) return;
    map.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, ...center];
  };
  map.onpointermove = (e) => {
    if (drag) {
      center = [
        drag[2] - (e.clientX - drag[0]) / scale,
        drag[3] - (e.clientY - drag[1]) / scale,
      ];
      refreshMap();
    }
  };
  map.onlostpointercapture = () => (drag = null);
  new ResizeObserver(refreshMap).observe(map);
  document.fonts.ready.then(refreshMap);
}
