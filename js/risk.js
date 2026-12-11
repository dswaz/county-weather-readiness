/**
 * Readiness rules. Deliberately simple and transparent: every rating comes with
 * the reasons that produced it, so an operator can see why and disagree.
 * Thresholds live in config.js.
 */

export const LEVEL = { normal: 0, elevated: 1, high: 2 };
export const LEVEL_LABEL = ["Normal", "Elevated", "High"];
export const LEVEL_KIND = ["success", "warning", "danger"]; // calcite "kind"

const fmt = (n, d = 0) => (n === null || n === undefined || Number.isNaN(n) ? "—" : n.toFixed(d));

function rate(reasons) {
  const level = reasons.reduce((m, r) => Math.max(m, r.level), 0);
  return { level, label: LEVEL_LABEL[level], kind: LEVEL_KIND[level], reasons: reasons.sort((a, b) => b.level - a.level) };
}

const alertMatch = (alerts, re) => alerts.filter((a) => re.test(a.event));

/** Worst-case across sample points in the county. */
export function combineSummaries(list) {
  const ok = list.filter(Boolean);
  const pick = (k, f) => {
    const v = ok.map((s) => s[k]).filter((x) => x !== null && x !== undefined);
    return v.length ? f(...v) : null;
  };
  // Hot days: use the sample point with the most hot days (warmest part of the county).
  const highs = ok.map((s) => s.dailyHighsF).sort((a, b) => maxHigh(b) - maxHigh(a))[0] || [];
  return {
    maxGustMph: pick("maxGustMph", Math.max),
    maxGustAt: ok.find((s) => s.maxGustMph === pick("maxGustMph", Math.max))?.maxGustAt ?? null,
    minRh: pick("minRh", Math.min),
    ice72In: pick("ice72In", Math.max),
    snow72In: pick("snow72In", Math.max),
    precip72In: pick("precip72In", Math.max),
    precip7dIn: pick("precip7dIn", Math.min),
    dailyHighsF: highs,
    dailyLowsF: ok.flatMap((s) => s.dailyLowsF || []),
    maxHeatRisk: pick("maxHeatRisk", Math.max),
    maxThunderPct: pick("maxThunderPct", Math.max) ?? 0,
    points: ok.length,
  };
}
const maxHigh = (h) => (h.length ? Math.max(...h.map((d) => d.f)) : -999);

export function assess(wx, alerts, ctx, t) {
  return {
    electric: electric(wx, alerts, ctx, t),
    heat: assessHeat(wx, alerts, t),
    flood: flood(wx, alerts, ctx, t),
    winter: winter(wx, alerts, t),
  };
}

const FIRE_CAT = { 5: "Elevated", 8: "Critical", 10: "Extreme" };

function electric(wx, alerts, ctx, t) {
  const r = [];
  const rfw = alertMatch(alerts, /Red Flag Warning/i);
  const fww = alertMatch(alerts, /Fire Weather Watch/i);
  const wind = alertMatch(alerts, /High Wind|Extreme Wind|Wind Advisory/i);
  if (rfw.length) r.push({ level: 2, text: "Red Flag Warning in effect — consider PSPS / fast-trip settings" });
  if (fww.length) r.push({ level: 1, text: "Fire Weather Watch issued" });
  for (const a of wind) r.push({ level: /High|Extreme/.test(a.event) ? 2 : 1, text: `${a.event} in effect` });

  if (wx.maxGustMph !== null) {
    const g = wx.maxGustMph;
    const when = wx.maxGustAt ? ` (${wx.maxGustAt.toLocaleString([], { weekday: "short", hour: "numeric" })})` : "";
    if (g >= t.gustHighMph) r.push({ level: 2, text: `Gusts to ${fmt(g)} mph forecast in 72 h${when}` });
    else if (g >= t.gustElevatedMph) r.push({ level: 1, text: `Gusts to ${fmt(g)} mph forecast in 72 h${when}` });
    else r.push({ level: 0, text: `Peak gust ${fmt(g)} mph in 72 h` });
  }
  if (wx.minRh !== null) {
    if (wx.minRh <= t.minRhHighPct) r.push({ level: 2, text: `Humidity as low as ${fmt(wx.minRh)}%` });
    else if (wx.minRh <= t.minRhElevatedPct) r.push({ level: 1, text: `Humidity as low as ${fmt(wx.minRh)}%` });
  }
  const d1 = ctx.fireOutlook?.day1 || 0;
  const d2 = ctx.fireOutlook?.day2 || 0;
  if (d1) r.push({ level: d1 >= 8 ? 2 : 1, text: `SPC Day 1 fire weather outlook: ${FIRE_CAT[d1]}` });
  if (d2) r.push({ level: d2 >= 8 ? 2 : 1, text: `SPC Day 2 fire weather outlook: ${FIRE_CAT[d2]}` });
  // WA DNR fire danger rating (Low / Moderate / High / Very High / Extreme)
  const DNR_LEVEL = { High: 1, "Very High": 2, Extreme: 2 };
  for (const d of ctx.dnr || []) {
    const lvl = DNR_LEVEL[d.level];
    r.push({ level: lvl ?? 0, text: `DNR fire danger ${d.level} — ${d.area}${d.burnBan && !/No Burn Ban/i.test(d.burnBan) ? ` · ${d.burnBan}` : ""}` });
  }
  if (wx.maxThunderPct >= 25) r.push({ level: 1, text: `Thunder chance up to ${fmt(wx.maxThunderPct)}% — lightning / dry-strike risk` });
  if (wx.ice72In >= t.iceHighIn) r.push({ level: 2, text: `Ice accretion ${fmt(wx.ice72In, 2)} in forecast — line/tree loading` });
  else if (wx.ice72In >= t.iceElevatedIn) r.push({ level: 1, text: `Ice accretion ${fmt(wx.ice72In, 2)} in forecast` });

  for (const f of ctx.fires || []) {
    const inside = f.miles === 0;
    r.push({
      level: inside || f.miles <= t.wildfireNearMiles / 2 ? 2 : 1,
      text: `Wildfire: ${f.name}${f.acres ? ` (${Math.round(f.acres).toLocaleString()} ac` : ""}${f.contained != null ? `, ${f.contained}% contained` : ""}${f.acres ? ")" : ""} — ${inside ? "in county" : `${fmt(f.miles, 1)} mi away`}`,
    });
  }
  return ratingWithCoverage(r, wx.points);
}

function ratingWithCoverage(reasons, forecastPoints) {
  if (!forecastPoints && !reasons.some((reason) => reason.level > 0)) {
    return { level: null, label: "Unavailable", reasons };
  }
  return rate(reasons);
}

export function assessHeat(wx, alerts, t) {
  const r = [];
  for (const a of alertMatch(alerts, /Heat/i)) r.push({ level: /Warning/.test(a.event) ? 2 : 1, text: `${a.event} in effect` });

  const hr = wx.maxHeatRisk;
  const hrLabel = ["None", "Minor", "Moderate", "Major", "Extreme"][hr] ?? "—";
  if (hr >= t.heatRiskHigh) r.push({ level: 2, text: `NWS HeatRisk ${hrLabel} (${hr}/4) in next 7 days` });
  else if (hr >= t.heatRiskElevated) r.push({ level: 1, text: `NWS HeatRisk ${hrLabel} (${hr}/4) in next 7 days` });
  else if (hr != null) r.push({ level: 0, text: `NWS HeatRisk peak: ${hrLabel}` });

  const highs = wx.dailyHighsF || [];
  const hot = highs.filter((d) => d.f >= t.hotDayF);
  const veryHot = highs.filter((d) => d.f >= t.veryHotDayF);
  const peak = highs.length ? Math.max(...highs.map((d) => d.f)) : null;
  const streak = longestStreak(highs.map((d) => d.f >= t.hotDayF));
  if (hot.length >= t.hotDaysHigh || veryHot.length >= 2) r.push({ level: 2, text: `${hot.length} day(s) ≥ ${t.hotDayF}°F (peak ${fmt(peak)}°F, ${streak}-day run)` });
  else if (hot.length >= t.hotDaysElevated || veryHot.length) r.push({ level: 1, text: `${hot.length} day(s) ≥ ${t.hotDayF}°F (peak ${fmt(peak)}°F)` });
  else if (peak !== null) r.push({ level: 0, text: `Peak forecast high ${fmt(peak)}°F` });

  if (!r.length) return { level: null, label: "Unavailable", reasons: [] };
  return rate(r);
}

function longestStreak(bools) {
  let best = 0, cur = 0;
  for (const b of bools) { cur = b ? cur + 1 : 0; best = Math.max(best, cur); }
  return best;
}

function flood(wx, alerts, ctx, t) {
  const r = [];
  for (const a of alertMatch(alerts, /Flood|Hydrologic/i)) {
    r.push({ level: /Warning|Emergency/.test(a.event) ? 2 : 1, text: `${a.event} in effect` });
  }
  if (wx.precip72In !== null) {
    if (wx.precip72In >= t.precip72hHighIn) r.push({ level: 2, text: `${fmt(wx.precip72In, 2)} in of rain forecast in 72 h` });
    else if (wx.precip72In >= t.precip72hElevatedIn) r.push({ level: 1, text: `${fmt(wx.precip72In, 2)} in of rain forecast in 72 h` });
    else r.push({ level: 0, text: `${fmt(wx.precip72In, 2)} in of rain forecast in 72 h` });
  }
  const STAGE = { action: 1, minor: 2, moderate: 2, major: 2 };
  for (const g of ctx.gauges || []) {
    if (STAGE[g.status] !== undefined) r.push({ level: STAGE[g.status], text: `River gauge ${g.name}: ${g.status} stage${g.forecast ? " (forecast)" : ""}` });
  }
  return ratingWithCoverage(r, wx.precip72In !== null);
}

function winter(wx, alerts, t) {
  const r = [];
  for (const a of alertMatch(alerts, /Winter|Ice Storm|Blizzard|Freeze|Frost|Cold|Snow/i)) {
    r.push({ level: /Warning/.test(a.event) ? 2 : 1, text: `${a.event} in effect` });
  }
  if (wx.snow72In >= 6) r.push({ level: 2, text: `${fmt(wx.snow72In, 1)} in snow forecast in 72 h` });
  else if (wx.snow72In >= 2) r.push({ level: 1, text: `${fmt(wx.snow72In, 1)} in snow forecast in 72 h` });
  const lows = wx.dailyLowsF || [];
  const minLow = lows.length ? Math.min(...lows.map((d) => d.f)) : null;
  if (minLow !== null && minLow <= 10) r.push({ level: 1, text: `Lows to ${fmt(minLow)}°F — main breaks / frozen services likely` });
  else if (minLow !== null) r.push({ level: 0, text: `Coldest low ${fmt(minLow)}°F` });
  return ratingWithCoverage(r, wx.snow72In !== null || minLow !== null);
}

/** Plain-text briefing for email / Teams. */
export function briefingText({ countyName, updated, assessment, alerts, errors = [] }) {
  const lines = [];
  lines.push(`${countyName} — Weather readiness briefing`);
  lines.push(`Updated ${updated.toLocaleString()}`);
  lines.push("");
  const sections = [
    ["Electric Risk", assessment.electric],
    ["Heat", assessment.heat],
    ["Flood", assessment.flood],
    ["Winter / cold", assessment.winter],
  ];
  for (const [name, a] of sections) {
    lines.push(`${name}: ${a.label.toUpperCase()}`);
    for (const reason of a.reasons) lines.push(`  - ${reason.text}`);
  }
  lines.push("");
  if (alerts) lines.push(`Active NWS alerts (${alerts.length}):`);
  for (const a of alerts || []) lines.push(`  - ${a.event} until ${new Date(a.ends || a.expires).toLocaleString()}`);
  if (alerts?.length === 0) lines.push("  - none");
  lines.push("");
  lines.push(...errors);
  lines.push("Sources: NOAA/NWS, Storm Prediction Center, NIFC and WA DNR.");
  return lines.join("\n");
}
