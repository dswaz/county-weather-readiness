/**
 * Tiny dependency-free SVG charts for the forecast panel.
 * 2px lines, 8px end markers with a surface ring, hairline grid, dashed
 * reference line with its name + value, hover tooltip on every mark.
 */

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

function niceTicks(min, max, count = 4) {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || step0;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  return { lo, hi, ticks };
}

function frame(container, { title, legend }) {
  container.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = "chart-wrap";
  if (legend?.length) {
    const lg = document.createElement("div");
    lg.className = "chart-legend";
    for (const l of legend) {
      const s = document.createElement("span");
      s.style.setProperty("--c", l.color);
      s.textContent = l.label;
      lg.appendChild(s);
    }
    wrap.appendChild(lg);
  }
  const W = 380, H = 170, m = { t: 12, r: 60, b: 22, l: 30 };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title });
  wrap.appendChild(svg);
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  wrap.appendChild(tip);
  container.appendChild(wrap);

  const showTip = (evt, html) => {
    const box = wrap.getBoundingClientRect();
    const p = evt.touches?.[0] || evt;
    tip.innerHTML = html;
    tip.style.left = `${p.clientX - box.left}px`;
    tip.style.top = `${p.clientY - box.top}px`;
    tip.style.display = "block";
  };
  const hideTip = () => (tip.style.display = "none");
  return { svg, W, H, m, showTip, hideTip };
}

/** Hover, touch and keyboard focus all show the same tooltip. */
function bindTip(hit, html, showTip, hideTip) {
  hit.setAttribute("aria-label", html.replace(/<br>/g, ". ").replace(/<[^>]+>/g, ""));
  hit.addEventListener("pointerenter", (e) => showTip(e, html));
  hit.addEventListener("pointerleave", hideTip);
  hit.addEventListener("focus", () => {
    const r = hit.getBoundingClientRect();
    showTip({ clientX: r.x + r.width / 2, clientY: r.y + 6 }, html);
  });
  hit.addEventListener("blur", hideTip);
}

const dayLabel = (d) => d.toLocaleDateString([], { weekday: "short" });

/**
 * Daily high/low lines.
 * @param days [{date, high, low}]
 * @param ref  {value, label}
 */
export function tempChart(container, days, ref) {
  if (!days.length) return container.replaceChildren();
  const cs = getComputedStyle(document.body);
  const cHigh = cs.getPropertyValue("--series-high").trim();
  const cLow = cs.getPropertyValue("--series-low").trim();
  const surf = cs.getPropertyValue("--chart-surface").trim();
  const { svg, W, H, m, showTip, hideTip } = frame(container, {
    title: "Forecast daily high and low temperature, °F",
    legend: [{ label: "High °F", color: cHigh }, { label: "Low °F", color: cLow }],
  });
  const vals = days.flatMap((d) => [d.high, d.low]).filter((v) => v != null);
  if (ref) vals.push(ref.value);
  const { lo, hi, ticks } = niceTicks(Math.min(...vals), Math.max(...vals));
  const x = (i) => m.l + (i * (W - m.l - m.r)) / Math.max(days.length - 1, 1);
  const y = (v) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);

  const g = el("g", { class: "grid" }, svg);
  const ax = el("g", { class: "axis" }, svg);
  for (const t of ticks) {
    el("line", { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }, g);
    el("text", { x: m.l - 6, y: y(t) + 4, "text-anchor": "end" }, ax).textContent = t;
  }
  days.forEach((d, i) => (el("text", { x: x(i), y: H - 6, "text-anchor": "middle" }, ax).textContent = dayLabel(d.date)));

  if (ref && ref.value >= lo && ref.value <= hi) {
    el("line", { class: "ref", x1: m.l, x2: W - m.r, y1: y(ref.value), y2: y(ref.value) }, svg);
    el("text", { class: "lbl", x: W - m.r + 4, y: y(ref.value) + 4 }, svg).textContent = `${ref.label} ${ref.value}°`;
  }

  for (const [key, color, name] of [["high", cHigh, "High"], ["low", cLow, "Low"]]) {
    const pts = days.map((d, i) => (d[key] == null ? null : [x(i), y(d[key]), d])).filter(Boolean);
    if (!pts.length) continue;
    el("polyline", {
      points: pts.map((p) => `${p[0]},${p[1]}`).join(" "),
      fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round",
    }, svg);
    pts.forEach(([px, py, d], i) => {
      const last = i === pts.length - 1;
      el("circle", { cx: px, cy: py, r: last ? 5 : 3.5, fill: color, stroke: surf, "stroke-width": 2 }, svg);
      const hit = el("circle", { cx: px, cy: py, r: 12, fill: "transparent", tabindex: 0 }, svg);
      const html = `<b>${d.date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })}</b><br>${name}: ${Math.round(d[key])}°F`;
      bindTip(hit, html, showTip, hideTip);
    });
  }
}

/**
 * Daily peak wind gust columns (single series, no legend).
 * @param days [{date, gust}]
 */
export function gustChart(container, days, ref) {
  if (!days.length) return container.replaceChildren();
  const cs = getComputedStyle(document.body);
  const c = cs.getPropertyValue("--series-gust").trim();
  const { svg, W, H, m, showTip, hideTip } = frame(container, { title: "Forecast daily peak wind gust, mph" });
  const max = Math.max(...days.map((d) => d.gust), ref?.value ?? 0, 10);
  const { hi, ticks } = niceTicks(0, max);
  const band = (W - m.l - m.r) / days.length;
  const bw = Math.min(24, band * 0.6);
  const y = (v) => H - m.b - (v / hi) * (H - m.t - m.b);

  const g = el("g", { class: "grid" }, svg);
  const ax = el("g", { class: "axis" }, svg);
  for (const t of ticks) {
    if (t) el("line", { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }, g);
    el("text", { x: m.l - 6, y: y(t) + 4, "text-anchor": "end" }, ax).textContent = t;
  }
  el("line", { class: "base", x1: m.l, x2: W - m.r, y1: y(0), y2: y(0) }, svg);

  days.forEach((d, i) => {
    const cx = m.l + band * i + band / 2;
    const top = y(d.gust), h = y(0) - top, r = Math.min(4, h);
    // 4px rounded data-end, square at the baseline
    el("path", {
      d: `M${cx - bw / 2},${y(0)} V${top + r} Q${cx - bw / 2},${top} ${cx - bw / 2 + r},${top} H${cx + bw / 2 - r} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + r} V${y(0)} Z`,
      fill: c,
    }, svg);
    el("text", { x: cx, y: H - 6, "text-anchor": "middle" }, ax).textContent = dayLabel(d.date);
    const hit = el("rect", { x: cx - band / 2, y: m.t, width: band, height: H - m.t - m.b, fill: "transparent", tabindex: 0 }, svg);
    const html = `<b>${d.date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })}</b><br>Peak gust: ${Math.round(d.gust)} mph`;
    bindTip(hit, html, showTip, hideTip);
  });
  // label only the extreme
  const iMax = days.reduce((b, d, i) => (d.gust > days[b].gust ? i : b), 0);
  el("text", { class: "end-lbl", x: m.l + band * iMax + band / 2, y: y(days[iMax].gust) - 5, "text-anchor": "middle" }, svg).textContent = Math.round(days[iMax].gust);

  if (ref && ref.value <= hi) {
    el("line", { class: "ref", x1: m.l, x2: W - m.r, y1: y(ref.value), y2: y(ref.value) }, svg);
    el("text", { class: "lbl", x: W - m.r + 4, y: y(ref.value) + 4 }, svg).textContent = `${ref.label} ${ref.value}`;
  }
}
