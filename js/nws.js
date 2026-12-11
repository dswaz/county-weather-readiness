/**
 * National Weather Service API (api.weather.gov) helpers.
 * Official NOAA source, keyless, CORS enabled.
 * Docs: https://www.weather.gov/documentation/services-web-api
 */

const API = "https://api.weather.gov";
const cache = new Map();

async function getJSON(url, { ttlMs = 5 * 60 * 1000, retries = 2 } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.t < ttlMs) return hit.data;
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/geo+json" } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`);
      const data = await res.json();
      cache.set(url, { t: Date.now(), data });
      return data;
    } catch (e) {
      lastErr = e;
      // NWS occasionally returns 500/503 on gridpoints; back off and retry.
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  throw lastErr;
}

export async function getAlertReport(capId) {
  const alert = await getJSON(`${API}/alerts/${encodeURIComponent(capId)}`, { retries: 0 });
  return alert.properties;
}

export function clearCache() {
  cache.clear();
}

/** Grid point metadata for a lat/lon (forecast URLs, zones, office). Cached for a day. */
export async function getPoint(lat, lon) {
  const url = `${API}/points/${lat.toFixed(4)},${lon.toFixed(4)}`;
  const d = await getJSON(url, { ttlMs: 24 * 3600 * 1000 });
  return d.properties;
}

export async function getForecast(point) {
  const d = await getJSON(point.forecast);
  return d.properties.periods;
}

export async function getHourly(point) {
  const d = await getJSON(point.forecastHourly);
  return d.properties.periods;
}

export async function getGridData(point) {
  const d = await getJSON(point.forecastGridData);
  return d.properties;
}

const STATE_ABBR = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE",
  "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA",
  "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
  "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM",
  "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI",
  "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
  "54": "WV", "55": "WI", "56": "WY", "72": "PR",
};
export const stateAbbr = (fips) => STATE_ABBR[fips];

/**
 * Active alerts touching a county. NWS alerts carry SAME codes ("0" + county
 * FIPS) for every county they cover, including zone-based alerts that have no
 * polygon, so this is more complete than a spatial query.
 */
export async function getCountyAlerts(countyFips) {
  const area = stateAbbr(countyFips.slice(0, 2));
  const d = await getJSON(`${API}/alerts/active?area=${area}`, { ttlMs: 60 * 1000 });
  const same = "0" + countyFips;
  const seen = new Set();
  return d.features
    .map((f) => f.properties)
    .filter((p) => (p.geocode?.SAME || []).includes(same))
    .filter((p) => (seen.has(p.id) ? false : seen.add(p.id)))
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || new Date(a.onset) - new Date(b.onset));
}

const SEV = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };
export const severityRank = (s) => SEV[s] ?? 0;

// ---------------------------------------------------------------------------
// Gridded forecast time series
// ---------------------------------------------------------------------------

/** Parse an ISO-8601 duration like PT6H, P1DT3H into hours. */
function durationHours(dur) {
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(dur);
  if (!m) return 1;
  return (+m[1] || 0) * 24 + (+m[2] || 0) + (+m[3] || 0) / 60;
}

/** Expand a gridpoint layer into [{start: Date, hours, value}] limited to `withinHours` from now. */
export function series(grid, key, withinHours = 168) {
  const layer = grid?.[key];
  if (!layer?.values) return [];
  const now = Date.now();
  const end = now + withinHours * 3600 * 1000;
  return layer.values
    .map(({ validTime, value }) => {
      const [iso, dur] = validTime.split("/");
      const start = new Date(iso);
      const hours = durationHours(dur);
      return { start, end: new Date(start.getTime() + hours * 3600 * 1000), hours, value };
    })
    .filter((s) => s.value !== null && s.end.getTime() > now && s.start.getTime() < end);
}

export const unit = {
  cToF: (c) => (c * 9) / 5 + 32,
  kmhToMph: (k) => k * 0.621371,
  mmToIn: (mm) => mm / 25.4,
};

export function maxOf(arr, f = (x) => x.value) {
  return arr.length ? Math.max(...arr.map(f)) : null;
}
export function minOf(arr, f = (x) => x.value) {
  return arr.length ? Math.min(...arr.map(f)) : null;
}
export function sumOf(arr, f = (x) => x.value) {
  return arr.reduce((t, x) => t + f(x), 0);
}

/**
 * Summarise gridpoint data for the next 7 days into the numbers the readiness
 * rules use. All values converted to US units.
 */
export function summarizeGrid(grid) {
  const gust72 = series(grid, "windGust", 72);
  const rh72 = series(grid, "relativeHumidity", 72);
  const ice72 = series(grid, "iceAccumulation", 72);
  const snow72 = series(grid, "snowfallAmount", 72);
  const qpf72 = series(grid, "quantitativePrecipitation", 72);
  const qpf7d = series(grid, "quantitativePrecipitation", 168);
  const maxT = series(grid, "maxTemperature", 168);
  const minT = series(grid, "minTemperature", 168);
  const heatRisk = series(grid, "heatRisk", 168);
  const thunder72 = series(grid, "probabilityOfThunder", 72);

  return {
    maxGustMph: gust72.length ? unit.kmhToMph(maxOf(gust72)) : null,
    maxGustAt: gust72.length ? gust72.reduce((a, b) => (b.value > a.value ? b : a)).start : null,
    minRh: minOf(rh72),
    ice72In: unit.mmToIn(sumOf(ice72)),
    snow72In: snow72.length ? unit.mmToIn(sumOf(snow72)) : null,
    precip72In: qpf72.length ? unit.mmToIn(sumOf(qpf72)) : null,
    precip7dIn: unit.mmToIn(sumOf(qpf7d)),
    dailyHighsF: maxT.map((s) => ({ date: s.start, f: unit.cToF(s.value) })),
    dailyLowsF: minT.map((s) => ({ date: s.start, f: unit.cToF(s.value) })),
    maxHeatRisk: maxOf(heatRisk),
    maxThunderPct: maxOf(thunder72) ?? 0,
  };
}
