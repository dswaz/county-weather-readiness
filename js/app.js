import config from "./config.js";
import { SOURCES, SOURCE_LIST } from "./sources.js";
import { setupMapDetails } from "./identify.js";
import * as nws from "./nws.js";
import { assess, combineSummaries, briefingText } from "./risk.js";
import { tempChart, gustChart } from "./charts.js";
import { loadCameras, feedLayer } from "./wsdot.js";

// ArcGIS Maps SDK for JavaScript 5.2 (CDN) — modules loaded with $arcgis.import
const [
  esriConfig, OAuthInfo, esriId, Portal, WebMap, EsriMap, Basemap, Layer, FeatureLayer, MapImageLayer, WebTileLayer,
  GroupLayer, GraphicsLayer, Graphic, Field, Polygon, Point, Extent, SpatialReference, Viewpoint,
  unionOperator, containsOperator, centroidOperator, geodeticDistanceOperator, geodesicBufferOperator, projectOperator, intersectionOperator,
] = await $arcgis.import([
  "@arcgis/core/config.js",
  "@arcgis/core/identity/OAuthInfo.js",
  "@arcgis/core/identity/IdentityManager.js",
  "@arcgis/core/portal/Portal.js",
  "@arcgis/core/WebMap.js",
  "@arcgis/core/Map.js",
  "@arcgis/core/Basemap.js",
  "@arcgis/core/layers/Layer.js",
  "@arcgis/core/layers/FeatureLayer.js",
  "@arcgis/core/layers/MapImageLayer.js",
  "@arcgis/core/layers/WebTileLayer.js",
  "@arcgis/core/layers/GroupLayer.js",
  "@arcgis/core/layers/GraphicsLayer.js",
  "@arcgis/core/Graphic.js",
  "@arcgis/core/layers/support/Field.js",
  "@arcgis/core/geometry/Polygon.js",
  "@arcgis/core/geometry/Point.js",
  "@arcgis/core/geometry/Extent.js",
  "@arcgis/core/geometry/SpatialReference.js",
  "@arcgis/core/Viewpoint.js",
  "@arcgis/core/geometry/operators/unionOperator.js",
  "@arcgis/core/geometry/operators/containsOperator.js",
  "@arcgis/core/geometry/operators/centroidOperator.js",
  "@arcgis/core/geometry/operators/geodeticDistanceOperator.js",
  "@arcgis/core/geometry/operators/geodesicBufferOperator.js",
  "@arcgis/core/geometry/operators/projectOperator.js",
  "@arcgis/core/geometry/operators/intersectionOperator.js",
]);

await Promise.all([geodesicBufferOperator.geodesicBufferLoad(), projectOperator.projectLoad()]);

const $ = (sel) => document.querySelector(sel);
const t = config.thresholds;
const state = { county: null, alerts: [], assessment: null, wx: null, updated: null, centroid: null, assetLayers: [] };

esriConfig.applicationName = config.appTitle;

// ---------------------------------------------------------------------------
// ArcGIS Enterprise portal + OAuth 2.0 user sign-in (private, internal app)
// ---------------------------------------------------------------------------
const ent = config.enterprise || {};
if (ent.portalUrl) {
  esriConfig.portalUrl = ent.portalUrl;
  if (ent.appId) {
    // Authorization-code flow with PKCE (no secret in the browser).
    esriId.registerOAuthInfos([new OAuthInfo({ appId: ent.appId, portalUrl: ent.portalUrl, flowType: "authorization-code", popup: false })]);
    const signin = $("#signin");
    signin.hidden = false;
    const sharing = `${ent.portalUrl}/sharing`;
    esriId.checkSignInStatus(sharing).then(setSignedIn, () => {});
    signin.addEventListener("click", async () => {
      if (signin.dataset.signedIn) {
        esriId.destroyCredentials();
        location.reload();
      } else {
        setSignedIn(await esriId.getCredential(sharing));
      }
    });
  }
}
function setSignedIn(cred) {
  const signin = $("#signin");
  signin.dataset.signedIn = "1";
  signin.text = `Sign out ${cred.userId}`;
  signin.icon = "sign-out";
}

// ---------------------------------------------------------------------------
// Map and layers
// ---------------------------------------------------------------------------
const mapEl = $("arcgis-map");
const countyLayer = new GraphicsLayer({ title: "County Boundary", listMode: "hide" });
const L = {};
const factories = {};

/** Create a service layer through a factory, so a layer that fails to load can be rebuilt later. */
function make(key, factory) {
  factories[key] = factory;
  return (L[key] = factory());
}

/** Public servers sometimes return a transient error; replace any layer that failed to load with a fresh one. */
function healLayers() {
  for (const [key, factory] of Object.entries(factories)) {
    const old = L[key];
    if (old?.loadStatus !== "failed") continue;
    const fresh = factory();
    fresh.visible = old.visible;
    fresh.opacity = old.opacity;
    const parent = old.parent;
    if (parent?.layers) {
      const i = parent.layers.indexOf(old);
      parent.layers.remove(old);
      parent.layers.add(fresh, i);
    }
    L[key] = fresh;
  }
}

async function buildMap() {
  if (ent.portalUrl && ent.webmapItemId) return new WebMap({ portalItem: { id: ent.webmapItemId } });
  if (ent.portalUrl) {
    const portal = Portal.getDefault();
    await portal.load().catch(() => {});
    const basemap = portal.useVectorBasemaps ? portal.defaultVectorBasemap : portal.defaultBasemap;
    if (basemap) return new EsriMap({ basemap });
  }
  return new EsriMap({ basemap: Basemap.fromId("streets-navigation-vector") });
}

const weatherViews = {
  rain: ["radar", "gauges", "gaugesFcst"],
  fire: ["fireDay1", "fireDay2", "dnrDanger", "incidents", "perimeters", "airnow"],
  winter: ["radar", "cpcTemp", "stations", "passes", "closures", "alertLines", "alertPoints"],
};

function setupMapControls(map) {
  const basemapSelect = $("#basemap-select");
  const initialBasemap = map.basemap;
  if (!ent.portalUrl && !ent.webmapItemId) {
    basemapSelect.value = "navigation";
    basemapSelect.querySelector('[value="configured"]').remove();
  }
  const basemaps = {
    configured: initialBasemap,
    navigation: Basemap.fromId("streets-navigation-vector"),
    imagery: Basemap.fromId("hybrid"),
  };
  let basemapRequest = 0;
  let activeBasemap = basemapSelect.value;
  basemapSelect.addEventListener("calciteSelectChange", async () => {
    const request = ++basemapRequest;
    const next = basemaps[basemapSelect.value];
    try {
      await next.loadAll();
      if (request !== basemapRequest) return;
      map.basemap = next;
      activeBasemap = basemapSelect.value;
    } catch {
      if (request !== basemapRequest) return;
      basemapSelect.value = activeBasemap;
      toast("The selected basemap could not load.", "danger");
    }
  });

  const weatherView = $("#weather-view");
  const managedKeys = [...new Set([...Object.values(weatherViews).flat(), "cpcTemp", "femaCounty", "femaOfficial"])];
  let savedVisibility;
  weatherView.addEventListener("calciteSelectChange", () => {
    const selected = weatherViews[weatherView.value];
    if (futureRadar && selected?.includes("radar")) futureRadar.visible = false;
    if (!selected) {
      if (savedVisibility) {
        for (const [key, visible] of savedVisibility.layers) {
          if (L[key]) L[key].visible = visible;
        }
        for (const [group, visible] of savedVisibility.groups) group.visible = visible;
        savedVisibility = undefined;
      }
      return;
    }

    savedVisibility ??= {
      layers: managedKeys.filter((key) => L[key]).map((key) => [key, L[key].visible]),
      groups: new Map(),
    };
    for (const [group, visible] of savedVisibility.groups) group.visible = visible;
    for (const key of managedKeys) {
      const layer = L[key];
      if (!layer) continue;
      layer.visible = selected.includes(key);
      if (!layer.visible) continue;
      for (let group = layer.parent; group?.type === "group"; group = group.parent) {
        if (!savedVisibility.groups.has(group)) savedVisibility.groups.set(group, group.visible);
        group.visible = true;
      }
    }
  });
}

const opacityLayerTypes = new Set(["map-image", "imagery", "imagery-tile", "tile", "web-tile", "wms"]);

$("arcgis-layer-list").listItemCreatedFunction = async ({ item }) => {
  const layer = item.layer;
  if (!opacityLayerTypes.has(layer.type)) {
    if (layer.type !== "feature") return;
    await layer.load().catch(() => {});
    if (layer.geometryType !== "polygon") return;
  }
  const content = document.createElement("label");
  content.className = "layer-opacity";
  const caption = document.createElement("span");
  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "100";
  input.value = Math.round((1 - layer.opacity) * 100);
  input.setAttribute("aria-label", layer.title + " transparency slider");
  const showValue = () => { caption.textContent = "Transparency " + input.value + "%"; };
  showValue();
  input.addEventListener("input", () => {
    layer.opacity = 1 - Number(input.value) / 100;
    showValue();
  });
  content.append(caption, input);
  item.panel = { content, icon: "sliders-horizontal", title: "Transparency" };
};

const dateFmt = (f) => ({ fieldName: f, format: { dateFormat: "short-date-short-time" } });

function weatherLayers() {
  make("warnings", () => new FeatureLayer({
    url: SOURCES.nwsWarnings,
    title: "NWS Watches, Warnings & Advisories",
    displayField: "prod_type",
    outFields: ["prod_type", "expiration", "cap_id"],
    opacity: 0.55,
    refreshInterval: 2,
    popupTemplate: {
      title: "{prod_type}",
      outFields: ["prod_type", "expiration", "cap_id"],
      content: warningContent,
    },
  }));
  make("radar", () => new MapImageLayer({
    id: "weather-radar", url: SOURCES.radar, title: "Current NWS Radar", visible: false,
    opacity: 0.7, refreshInterval: 5,
  }));
  make("cpcTemp", () => new FeatureLayer({
    url: `${SOURCES.cpcHazards}/1`,
    title: "CPC Days 3–7 Hazards (Heat, Wind, Cold)",
    visible: false,
    opacity: 0.5,
    outFields: ["label", "start_date", "end_date"],
    popupTemplate: { title: "{label}", content: "{start_date} – {end_date}", fieldInfos: [dateFmt("start_date"), dateFmt("end_date")] },
  }));
  make("airnow", () => new FeatureLayer({ id: "airnow", url: SOURCES.airNowContours, title: "Air Quality (EPA AirNow)", visible: false, opacity: 0.45 }));
  return new GroupLayer({ title: "Weather", layers: [L.airnow, L.cpcTemp, L.radar, L.warnings], visibilityMode: "independent" });
}

function fireLayers() {
  const spc = (id, title, visible) =>
    new FeatureLayer({
      url: `${SOURCES.spcFireWx}/${id}`, title, visible, opacity: 0.45, definitionExpression: "dn >= 5", outFields: ["dn", "valid", "expire"],
      popupTemplate: { title, content: "Category code {dn} (5 Elevated · 8 Critical · 10 Extreme)<br>Valid {valid} – {expire} UTC" },
    });
  make("fireDay2", () => spc(4, "SPC fire weather outlook — Day 2", false));
  make("fireDay1", () => spc(1, "SPC fire weather outlook — Day 1", true));
  make("dnrDanger", () => new MapImageLayer({
    url: SOURCES.dnrFireDanger,
    title: "WA DNR Fire Danger & Burn Bans",
    opacity: 0.4,
    sublayers: [
      { id: 1, title: "Burn Bans", visible: false },
      { id: 0, title: "Fire Danger Rating", visible: true },
    ],
  }));
  make("dnrQuery", () => new FeatureLayer({ url: `${SOURCES.dnrFireDanger}/0` })); // query only, not added to the map
  make("ifpl", () => new FeatureLayer({ url: SOURCES.dnrIfpl, title: "WA DNR Industrial Fire Precaution Level", visible: false, opacity: 0.4 }));
  make("wui", () => new MapImageLayer({ id: "wildland-interface-raster", url: SOURCES.dnrWui, title: "Wildland–Urban Interface (WA DNR)", visible: false, opacity: 0.5 }));
  make("hotspots", () => new FeatureLayer({ url: SOURCES.satelliteHotspots, title: "Satellite Heat Detections (VIIRS)", visible: false }));
  make("perimeters", () => new FeatureLayer({
    url: SOURCES.wfigsPerimeters,
    title: "Wildfire Perimeters (NIFC)",
    definitionExpression: SOURCES.wfigsPerimetersActiveWhere,
    outFields: ["poly_IncidentName", "poly_GISAcres", "attr_PercentContained", "poly_DateCurrent"],
    refreshInterval: 10,
    popupTemplate: {
      title: "{poly_IncidentName}",
      content: "{poly_GISAcres} acres mapped · {attr_PercentContained}% contained<br>Perimeter as of {poly_DateCurrent}",
      fieldInfos: [{ fieldName: "poly_GISAcres", format: { digitSeparator: true, places: 0 } }, dateFmt("poly_DateCurrent")],
    },
  }));
  make("incidents", () => new FeatureLayer({
    url: SOURCES.wfigsIncidents,
    title: "Wildfire Incidents (NIFC)",
    definitionExpression: SOURCES.wfigsActiveWhere,
    outFields: ["IncidentName", "IncidentSize", "PercentContained", "FireDiscoveryDateTime", "POOCounty"],
    refreshInterval: 10,
    popupTemplate: {
      title: "{IncidentName}",
      content: "{IncidentSize} acres · {PercentContained}% contained<br>Discovered {FireDiscoveryDateTime} · {POOCounty} County",
      fieldInfos: [{ fieldName: "IncidentSize", format: { digitSeparator: true, places: 0 } }, dateFmt("FireDiscoveryDateTime")],
    },
  }));
  return new GroupLayer({
    title: "Fire Weather & Wildfire",
    layers: [L.wui, L.ifpl, L.dnrDanger, L.fireDay2, L.fireDay1, L.hotspots, L.perimeters, L.incidents],
    visibilityMode: "independent",
  });
}

// The official NFHL service starts displaying flood polygons at this scale.
const floodDetailScale = 36111.909643;
const floodColors = {
  "1% Annual Chance Flood Hazard": "#378ed0",
  "Regulatory Floodway": "#09538d",
  "Special Floodway": "#124979",
  "Area of Undetermined Flood Hazard": "#adcfdf",
  "0.2% Annual Chance Flood Hazard": "#83c8ee",
  "Future Conditions 1% Annual Chance Flood Hazard": "#569bb7",
  "Area with Reduced Risk Due to Levee": "#a2d4df",
  "Area with Risk Due to Levee": "#367da4",
};

function waterLayers() {
  make("drought", () => new FeatureLayer({ id: "weekly-drought", url: SOURCES.droughtMonitor, title: "U.S. Drought Monitor (Current Week)", visible: false, opacity: 0.5 }));
  // FEMA NFHL only draws at 1:36,000 and closer; Esri's copy of the same NFHL
  // data fills in at county scale, then hands off to FEMA's official service.
  make("femaCounty", () => new FeatureLayer({
    id: "flood-zones-county",
    url: SOURCES.femaFloodZonesCountyScale,
    title: "Flood Zones — County View (NFHL via Esri)",
    definitionExpression: "SFHA_TF = 'T'",
    minScale: 1000000,
    maxScale: floodDetailScale,
    opacity: 0.65,
    renderer: { type: "simple", label: "Special flood hazard area", symbol: {
      type: "simple-fill", color: "#378ed0", outline: { color: "#176399", width: 0.65 },
    } },
  }));
  make("femaOfficial", () => {
    const detail = new MapImageLayer({
      id: "flood-zones-detail",
      url: SOURCES.femaNfhl,
      title: "Flood Zones — Detail (FEMA NFHL)",
      minScale: floodDetailScale,
      opacity: 0.65,
      sublayers: [{ id: SOURCES.femaFloodZonesLayerId, title: "Flood Hazard Zones" }],
    });
    const zones = detail.sublayers.at(0);
    zones.load().then(() => {
      // Retain FEMA's zone/subtype combinations and hatch patterns. Its service
      // lists the same hazard class many times, once per matching combination.
      const renderer = zones.renderer.clone();
      const classes = new Map();
      for (const group of renderer.uniqueValueGroups) {
        for (const entry of group.classes) {
          const existing = classes.get(entry.label);
          if (existing) existing.values.push(...entry.values);
          else {
            const symbol = entry.symbol.clone();
            symbol.color = floodColors[entry.label] || "#579aca";
            classes.set(entry.label, { label: entry.label, symbol, values: [...entry.values] });
          }
        }
      }
      renderer.uniqueValueGroups = [{ heading: "Flood hazard", classes: [...classes.values()] }];
      zones.renderer = renderer;
    }).catch((error) => console.warn("FEMA flood-zone styling unavailable", error));
    return detail;
  });
  const fema = new GroupLayer({ title: "FEMA Flood Hazard Zones (Static)", layers: [L.femaCounty, L.femaOfficial], visible: false });
  make("gaugesFcst", () => new FeatureLayer({
    url: `${SOURCES.riverGauges}/15`,
    title: "River Gauges — Forecast Flood Stage (NWS)",
    visible: false,
    outFields: ["location", "waterbody", "status", "url"],
    definitionExpression: "status IN ('action','minor','moderate','major')",
    popupTemplate: { title: "{waterbody} at {location}", content: "Forecast: <b>{status}</b><br><a href='{url}' target='_blank' rel='noopener'>NWS hydrograph</a>" },
  }));
  make("gauges", () => new FeatureLayer({
    url: `${SOURCES.riverGauges}/0`,
    title: "River Gauges — Observed (NWS)",
    outFields: ["*"],
    refreshInterval: 15,
    popupTemplate: {
      title: "{waterbody} at {location}",
      content: "Status: <b>{status}</b><br>Observed {observed} {units} at {obstime}<br>Action {action} · Flood {flood} · Moderate {moderate} · Major {major}<br><a href='{url}' target='_blank' rel='noopener'>NWS hydrograph</a>",
    },
  }));
  return new GroupLayer({ title: "Water, Flood & Drought", layers: [L.drought, fema, L.gaugesFcst, L.gauges], visibilityMode: "independent" });
}

async function transportLayers() {
  const deps = { FeatureLayer, Graphic, Field };
  const W = SOURCES.wsdot;
  const marker = (color, style = "circle", size = 8) => ({ type: "simple", symbol: { type: "simple-marker", style, size, color, outline: { color: "white", width: 1 } } });
  const alertPopup = {
    title: "{Road} {RoadDirection} — {EventCategoryDescription}",
    content: "{HeadlineMessage}<br><span style='opacity:.7'>Updated {LastModifiedDate}</span>",
    fieldInfos: [dateFmt("LastModifiedDate")],
  };
  const specs = [
    ["stations", W.weatherStations, {
      title: "Road Weather Stations (WSDOT)", visible: false, renderer: marker([0, 121, 193], "diamond", 8),
      popupTemplate: { title: "{WeatherStationDescription}", content: "Air {TemperatureFarhenheit}°F · Surface {SurfaceTemperature} · Wind {WindSpeed} mph<br>Visibility {Visibility} mi · {WeatherReportDateTime}", fieldInfos: [dateFmt("WeatherReportDateTime")] },
    }],
    ["passes", W.passes, {
      title: "Mountain Passes (WSDOT)", renderer: marker([90, 90, 90], "triangle", 11),
      popupTemplate: { title: "{PassName}", content: "{Temperature}°F · {Weather}<br>Road: {RoadCondition}<br>{TravelDirection1}: {PublicMessage1}<br>{TravelDirection2}: {PublicMessage2}" },
    }],
    ["closures", W.roadClosures, { title: "Road Closures (WSDOT)", renderer: { type: "simple", symbol: { type: "simple-line", color: [200, 30, 30], width: 4 } }, popupTemplate: alertPopup }],
    ["alertLines", W.roadAlertLines, { title: "Road Alerts — Segments (WSDOT)", renderer: { type: "simple", symbol: { type: "simple-line", color: [230, 120, 0], width: 3 } }, popupTemplate: alertPopup }],
    ["alertPoints", W.roadAlertPoints, { title: "Road Alerts (WSDOT)", renderer: marker([230, 120, 0], "circle", 9), popupTemplate: alertPopup }],
    ["cameraLayer", W.cameras, {
      title: "Highway Cameras (WSDOT)", renderer: { type: "simple", symbol: { type: "picture-marker", url: new URL("../camera.svg", import.meta.url).href, width: "22px", height: "22px" } }, outFields: ["*"], minScale: 1500000,
      popupTemplate: { title: "{CameraTitle}", content: "<img src='{ImageURL}' alt='Camera image' style='width:100%'>" },
    }],
  ];
  const layers = await Promise.all(
    specs.map(([key, url, props]) => feedLayer(deps, url, props).then((l) => (L[key] = l)).catch((e) => console.warn("WSDOT feed failed", url, e))),
  );
  return new GroupLayer({ title: "Roads & Cameras (WSDOT)", layers: layers.filter(Boolean), visibilityMode: "independent" });
}

async function assetLayers() {
  const out = [];
  for (const a of config.assetLayers || []) {
    try {
      const lyr = a.itemId ? await Layer.fromPortalItem({ portalItem: { id: a.itemId } }) : new FeatureLayer({ url: a.url });
      if (a.title) lyr.title = a.title;
      lyr.assetConfig = a;
      out.push(lyr);
    } catch (e) {
      console.warn("Asset layer failed to load", a, e);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// County (Census TIGERweb — works for any US county)
// ---------------------------------------------------------------------------
async function tigerQuery(params) {
  const res = await fetch(`${SOURCES.tigerCounties}/query?${new URLSearchParams({ f: "json", ...params })}`);
  if (!res.ok) throw new Error(`County service ${res.status}`);
  return res.json();
}

async function loadCountyList() {
  const d = await tigerQuery({ where: `STATE='${config.stateFips}'`, outFields: "NAME,GEOID", returnGeometry: "false", orderByFields: "NAME" });
  $("#county-select").replaceChildren(
    ...d.features.map((f) => {
      const o = document.createElement("calcite-option");
      o.value = f.attributes.GEOID;
      o.textContent = f.attributes.NAME.replace(/ County$/, "");
      return o;
    }),
  );
}

async function loadCounty(fips) {
  if (!/^\d{5}$/.test(fips)) throw new Error(`"${fips}" is not a 5-digit county FIPS code`);
  const d = await tigerQuery({ where: `GEOID='${fips}'`, outFields: "NAME,GEOID", returnGeometry: "true", outSR: "102100", maxAllowableOffset: "60" });
  if (!d.features.length) throw new Error(`County ${fips} not found`);
  const f = d.features[0];
  const geometry = new Polygon({ rings: f.geometry.rings, spatialReference: { wkid: 102100 } });
  return { fips, name: f.attributes.NAME.replace(/ County$/, ""), geometry, geometry4326: projectOperator.projectExecute(geometry, SpatialReference.WGS84) };
}

function drawCounty() {
  countyLayer.removeAll();
  const g = state.county.geometry;
  const world = Polygon.fromExtent(new Extent({ xmin: -20037508, ymin: -20037508, xmax: 20037508, ymax: 20037508, spatialReference: { wkid: 102100 } }));
  countyLayer.addMany([
    // soft mask outside the county keeps the eye on the service area
    // county rings reversed so they cut holes in the world polygon
    new Graphic({ geometry: new Polygon({ rings: [...world.rings, ...g.rings.map((r) => [...r].reverse())], spatialReference: g.spatialReference }), symbol: { type: "simple-fill", color: [30, 30, 30, 0.16], outline: { width: 0 } } }),
    new Graphic({ geometry: g, symbol: { type: "simple-fill", color: [0, 0, 0, 0], outline: { color: [0, 97, 155, 1], width: 2.5 } } }),
  ]);
}

/** Centroid plus up to n-1 more points inside the county, for NWS gridpoint sampling. */
function samplePoints(poly, n = config.samplePoints ?? 5) {
  const pts = [centroidOperator.centroidExecute(poly)];
  const e = poly.extent;
  for (const [fx, fy] of [[0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25], [0.5, 0.2], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5]]) {
    if (pts.length >= n) break;
    const p = new Point({ x: e.xmin + e.width * fx, y: e.ymin + e.height * fy, spatialReference: SpatialReference.WGS84 });
    if (containsOperator.containsExecute(poly, p)) pts.push(p);
  }
  return pts;
}

const bufferedCounty = (miles) => geodesicBufferOperator.geodesicBufferExecute(state.county.geometry, miles, { unit: "miles" });

// ---------------------------------------------------------------------------
// Data refresh
// ---------------------------------------------------------------------------
const inCounty = () => ({ geometry: state.county.geometry, spatialRelationship: "intersects", returnGeometry: false });

async function maxFireCategory(layer) {
  const r = await layer.queryFeatures({ ...inCounty(), where: "dn >= 5", outFields: ["dn"] });
  return r.features.reduce((m, f) => Math.max(m, f.attributes.dn), 0);
}

async function nearbyFires() {
  const countyGeometry = state.county.geometry;
  const f = SOURCES.wfigsFields;
  const r = await L.incidents.queryFeatures({
    // A plain queryFeatures() call does not apply the layer's definitionExpression, so pass it as where.
    where: SOURCES.wfigsActiveWhere,
    geometry: bufferedCounty(t.wildfireNearMiles), spatialRelationship: "intersects", outSpatialReference: countyGeometry.spatialReference, outFields: [f.name, f.acres, f.contained], returnGeometry: true,
  });
  await geodeticDistanceOperator.geodeticDistanceLoad();
  return r.features
    .map((g) => ({
      name: g.attributes[f.name] || "Unnamed fire",
      acres: g.attributes[f.acres],
      contained: g.attributes[f.contained],
      miles: geodeticDistanceOperator.geodeticDistanceExecute(countyGeometry, g.geometry, { unit: "miles" }),
    }))
    .sort((a, b) => a.miles - b.miles)
    .slice(0, 8);
}

async function gaugeStatus() {
  const q = { geometry: bufferedCounty(2), spatialRelationship: "intersects", where: "status IN ('action','minor','moderate','major')", outFields: ["location", "waterbody", "status"], returnGeometry: false };
  const [obs, fc] = await Promise.all([L.gauges.queryFeatures(q), L.gaugesFcst.queryFeatures(q)]);
  const name = (a) => `${a.waterbody} at ${a.location}`;
  return [
    ...obs.features.map((f) => ({ name: name(f.attributes), status: f.attributes.status })),
    ...fc.features.map((f) => ({ name: name(f.attributes), status: f.attributes.status, forecast: true })),
  ];
}

async function dnrDanger() {
  if (config.stateFips !== "53") return [];
  const r = await L.dnrQuery.queryFeatures({ ...inCounty(), outFields: ["FIREDANGER_AREA_NM", "FIRE_DANGER_LEVEL_NM", "BURN_BAN_LEVEL_NM"] });
  return r.features.map((f) => ({ area: f.attributes.FIREDANGER_AREA_NM, level: f.attributes.FIRE_DANGER_LEVEL_NM, burnBan: f.attributes.BURN_BAN_LEVEL_NM }));
}

async function weatherSummary() {
  const results = await Promise.allSettled(
    samplePoints(state.county.geometry4326).map(async (p) => {
      const meta = await nws.getPoint(p.y, p.x);
      const grid = await nws.getGridData(meta);
      return { meta, grid, summary: nws.summarizeGrid(grid) };
    }),
  );
  const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
  if (!ok.length) throw new Error("forecast grid unavailable — try Refresh in a minute");
  return { combined: combineSummaries(ok.map((o) => o.summary)), centroid: ok[0] };
}

async function refresh() {
  if (!state.county) return;
  setBusy(true);
  healLayers();
  const errors = [];
  const guard = (p, label, fallback) => p.catch((e) => (console.warn(label, e), errors.push(`${label}: ${e.message}`), fallback));
  const county = state.county;
  loadForecastText(county);
  const [alerts, wxAll, day1, day2, fires, gauges, dnr] = await Promise.all([
    guard(countyAlerts(county), "NWS alerts", null),
    guard(weatherSummary(), "NWS forecast", null),
    guard(maxFireCategory(L.fireDay1), "SPC Day 1", 0),
    guard(maxFireCategory(L.fireDay2), "SPC Day 2", 0),
    guard(nearbyFires(), "Wildfires", []),
    guard(gaugeStatus(), "River gauges", []),
    guard(dnrDanger(), "WA DNR fire danger", []),
  ]);
  if (state.county !== county) return;
  state.alerts = alerts ?? [];
  state.wx = wxAll?.combined ?? combineSummaries([]);
  state.assessment = assess(state.wx, state.alerts, { fireOutlook: { day1, day2 }, fires, gauges, dnr }, t);
  state.briefingAlerts = alerts;
  state.briefingErrors = errors;
  state.updated = new Date();

  renderBriefing(errors);
  renderAlerts();
  if (wxAll) {
    state.centroid = wxAll.centroid;
    renderForecastCharts(wxAll.centroid.grid);
  } else if (!state.centroid) {
    $("#chart-temp").textContent = "Temperature forecast unavailable.";
    $("#chart-gust").textContent = "Wind forecast unavailable.";
  }
  renderExposure().catch((e) => console.warn(e));
  for (const k of ["alertPoints", "alertLines", "closures", "passes", "stations"]) L[k]?.reloadFeed?.().catch(() => {});
  if (state.county === county) setBusy(false);
}

function setBusy(b) {
  $("#refresh").loading = b;
  $("#updated-chip").textContent = state.updated ? `Updated ${state.updated.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Loading…";
}

// ---------------------------------------------------------------------------
// Briefing
// ---------------------------------------------------------------------------
const TILES = [
  ["electric", "Electric Risk", "flash"],
  ["heat", "Heat", "thermometer"],
  ["flood", "Flood", "water-drop"],
  ["winter", "Winter & cold", "snow"],
];
const LEVEL_ICON = ["check-circle", "exclamation-mark-triangle", "exclamation-mark-circle"];

function renderBriefing(errors) {
  const a = state.assessment;
  $("#briefing-panel").description = `${state.county.name} County`;
  const grid = $("#risk-grid");
  grid.replaceChildren();
  for (const [key, name, icon] of TILES) {
    const r = a[key];
    const b = document.createElement("button");
    b.className = "risk-tile";
    b.dataset.level = r.level;
    b.setAttribute("aria-label", `${name}: ${r.label}. Show reasons.`);
    b.innerHTML = `<div class="t-name"><calcite-icon icon="${icon}" scale="s"></calcite-icon>${name}</div>
      <div class="t-level"><calcite-icon icon="${(LEVEL_ICON[r.level] ?? "question")}" scale="s"></calcite-icon>${r.label}</div>`;
    b.addEventListener("click", () => {
      const blk = $(`#block-${key}`);
      blk.expanded = true;
      blk.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    grid.appendChild(b);

    const blk = $(`#block-${key}`);
    blk.description = r.label;
    blk.iconStart = (LEVEL_ICON[r.level] ?? "question");
    blk.querySelector("ul").replaceChildren(
      ...r.reasons.map((x) => {
        const li = document.createElement("li");
        li.dataset.level = x.level;
        li.textContent = x.text;
        return li;
      }),
    );
  }
  const notice = $("#briefing-errors");
  notice.open = errors.length > 0;
  notice.querySelector("[slot=message]").textContent = errors.join(" · ");
  $("#updated-text").textContent = `Updated ${state.updated.toLocaleString()} · ${state.wx.points || 0} NWS forecast points sampled across the county`;

  const alertAction = $('calcite-action[data-panel="alerts"]');
  alertAction.indicator = state.alerts.length > 0;
  alertAction.text = `Alerts (${state.alerts.length})`;
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------
async function countyAlerts(county) {
  const layer = L.warnings;
  const query = layer.createQuery();
  query.geometry = county.geometry;
  query.spatialRelationship = "intersects";
  query.outFields = ["cap_id", "prod_type", "expiration"];
  query.returnGeometry = false;
  const sources = await Promise.allSettled([nws.getCountyAlerts(county.fips), layer.queryFeatures(query)]);
  const [countyFeed, mappedFeed] = sources;
  const alertKey = (id) => decodeURIComponent(id.split("/").at(-1));
  const alerts = new Map((countyFeed.value || []).map((alert) => [alertKey(alert.id), alert]));
  const now = Date.now();
  for (const { attributes } of mappedFeed.value?.features || []) {
    const { cap_id: id, prod_type: event, expiration: expires } = attributes;
    if (!id || !event || !(new Date(expires).getTime() > now)) continue;
    const key = alertKey(id);
    if (alerts.has(key)) continue;
    alerts.set(key, { id, event, expires, severity: "Unknown", mapped: true });
  }
  if (!alerts.size && sources.some((source) => source.status === "rejected")) {
    throw new Error("A county alert source did not respond");
  }
  return [...alerts.values()].sort((a, b) => nws.severityRank(b.severity) - nws.severityRank(a.severity));
}

function renderAlerts() {
  const list = $("#alert-list");
  list.replaceChildren();
  const empty = state.alerts.length === 0;
  const unavailable = state.briefingAlerts === null;
  $("#alerts-empty").hidden = !empty;
  const notice = $("#alerts-empty-notice");
  notice.open = empty;
  notice.kind = unavailable ? "warning" : "success";
  notice.querySelector("[slot=message]").textContent = unavailable
    ? "County alert status is unavailable. Use Refresh to try again."
    : "No active NWS alerts found for the selected county. Map warnings may cover neighboring areas.";
  const status = unavailable ? "alert status unavailable" : state.alerts.length + " active";
  $("#alerts-panel").description = state.county.name + " County " + status;
  for (const a of state.alerts) {
    const severe = a.severity === "Extreme" || a.severity === "Severe";
    const item = document.createElement("calcite-list-item");
    item.label = a.event;
    item.description = (a.mapped ? "NWS map warning" : a.severity) + " until " + fmtDate(a.ends || a.expires);
    const icon = document.createElement("calcite-icon");
    icon.slot = "content-start";
    icon.icon = severe ? "exclamation-mark-circle" : "exclamation-mark-triangle";
    icon.style.color = severe ? "var(--calcite-color-status-danger)" : "var(--calcite-color-status-warning)";
    item.appendChild(icon);
    item.addEventListener("calciteListItemSelect", () => openAlert(a));
    list.appendChild(item);
  }
}

const fmtDate = (d) => new Date(d).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function appendAlertReport(body, a) {
  const headline = document.createElement("p");
  headline.className = "small";
  headline.textContent = a.headline || a.event;
  const report = document.createElement("div");
  report.className = "alert-text";
  report.textContent = [a.description, a.instruction && `Precautions\n${a.instruction}`].filter(Boolean).join("\n\n");
  body.append(headline, report);
  if (a.areaDesc) {
    const areas = document.createElement("p");
    areas.className = "muted";
    areas.textContent = `Affected areas: ${a.areaDesc}`;
    body.append(areas);
  }
}

function warningContent({ graphic }) {
  const { expiration, cap_id: capId } = graphic.attributes;
  const body = document.createElement("div");
  if (expiration) {
    const expires = document.createElement("p");
    expires.textContent = `Bulletin expires ${fmtDate(expiration)}`;
    body.append(expires);
  }
  if (!capId) {
    body.append("NWS bulletin unavailable.");
    return body;
  }
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Read NWS bulletin";
  const report = document.createElement("div");
  report.setAttribute("aria-live", "polite");
  details.append(summary, report);
  body.append(details);
  let bulletinRequested = false;
  details.addEventListener("toggle", async () => {
    if (!details.open || bulletinRequested) return;
    bulletinRequested = true;
    report.textContent = "Loading bulletin…";
    try {
      const alert = await nws.getAlertReport(capId);
      report.replaceChildren();
      appendAlertReport(report, alert);
    } catch {
      report.textContent = "The bulletin could not be loaded. Close and reopen it to retry.";
      bulletinRequested = false;
    }
  });
  return body;
}

function openAlert(a) {
  if (!a.mapped) {
    openDialog(a.event, a.senderName, (body) => appendAlertReport(body, a));
    return;
  }
  openDialog(a.event, "National Weather Service", (body) => {
    body.textContent = "Loading NWS bulletin…";
    nws.getAlertReport(a.id).then((report) => {
      if (body.firstChild !== loading) return;
      body.replaceChildren();
      appendAlertReport(body, report);
    }).catch(() => {
      if (body.firstChild === loading) body.textContent = "NWS bulletin unavailable. Expires " + fmtDate(a.expires) + ".";
    });
    const loading = body.firstChild;
  });
}

function openDialog(heading, description, fill) {
  const dlg = $("#dialog");
  dlg.heading = heading;
  dlg.description = description || "";
  const body = $("#dialog-body");
  body.replaceChildren();
  fill(body);
  dlg.open = true;
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------
const dayKey = (d) => d.toLocaleDateString("en-CA");

function renderForecastCharts(grid) {
  const days = new Map();
  for (const s of nws.series(grid, "maxTemperature", 168)) days.set(dayKey(s.start), { date: s.start, high: nws.unit.cToF(s.value), low: null });
  for (const s of nws.series(grid, "minTemperature", 168)) {
    const k = dayKey(new Date(s.end.getTime() - 3600 * 1000)); // overnight low belongs to the morning it ends
    if (days.has(k)) days.get(k).low = nws.unit.cToF(s.value);
  }
  tempChart($("#chart-temp"), [...days.values()].slice(0, 7), { value: t.hotDayF, label: "Hot day" });

  const gust = new Map();
  for (const s of nws.series(grid, "windGust", 168)) {
    const k = dayKey(s.start);
    const v = nws.unit.kmhToMph(s.value);
    if (!gust.has(k) || gust.get(k).gust < v) gust.set(k, { date: s.start, gust: v });
  }
  gustChart($("#chart-gust"), [...gust.values()].slice(0, 7), { value: t.gustElevatedMph, label: "Watch" });

}

let forecastRequest = 0;
async function loadForecastText(county) {
  const request = ++forecastRequest;
  const status = $("#forecast-status");
  const list = $("#forecast-list");
  try {
    const point = samplePoints(county.geometry4326, 1)[0];
    const meta = await nws.getPoint(point.y, point.x);
    const periods = await nws.getForecast(meta);
    if (request !== forecastRequest || state.county !== county) return;
    list.replaceChildren(...periods.slice(0, 14).map((period) => {
      const item = document.createElement("calcite-list-item");
      item.label = period.name;
      item.description = period.shortForecast;
      if (period.icon) {
        const icon = document.createElement("img");
        icon.alt = "";
        icon.width = 36;
        icon.height = 36;
        icon.slot = "content-start";
        icon.className = "fc-icon";
        icon.addEventListener("error", () => icon.remove(), { once: true });
        icon.src = period.icon;
        item.append(icon);
      }
      const temperature = document.createElement("span");
      temperature.slot = "content-end";
      temperature.className = "fc-temp";
      temperature.textContent = period.temperature + "°" + period.temperatureUnit;
      item.append(temperature);
      return item;
    }));
    status.textContent = periods.length ? "" : "NWS returned no forecast periods.";
  } catch {
    if (request === forecastRequest && state.county === county && !list.childElementCount) {
      status.textContent = "NWS forecast unavailable. Use Refresh to try again.";
    }
  }
}

const radarStep = $("#radar-step");
const radarPlay = $("#radar-play");
const radarStatus = $("#radar-status");
let radarFrames = [];
let radarTimer;
let radarExpiry;
let radarRequest = 0;
let futureRadar;

function pauseRadar() {
  clearInterval(radarTimer);
  radarTimer = undefined;
  radarPlay.textContent = "Play";
  radarPlay.iconStart = "play";
}

function showRadarFrame() {
  clearTimeout(radarExpiry);
  const frame = radarFrames[Number(radarStep.value)];
  if (!frame || frame.validAt <= Date.now()) {
    pauseRadar();
    if (futureRadar) futureRadar.visible = false;
    radarStatus.textContent = "This frame has expired. Reload the future radar.";
    return;
  }
  if (L.radar.visible) L.radar.visible = false;
  if (!futureRadar) {
    futureRadar = new WebTileLayer({
      id: "future-radar", urlTemplate: frame.url, title: "Future Radar (HRRR)",
      opacity: 0.72, minScale: 100000000, copyright: "NOAA HRRR via Iowa Environmental Mesonet",
    });
    L.radar.parent.add(futureRadar);
  } else {
    if (futureRadar.urlTemplate !== frame.url) {
      futureRadar.urlTemplate = frame.url;
      futureRadar.refresh();
    }
    futureRadar.visible = true;
  }
  futureRadar.parent.visible = true;
  const label = new Date(frame.validAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  radarStatus.textContent = "Forecast valid " + label;
  radarStep.setAttribute("aria-valuetext", label);
  radarExpiry = setTimeout(showRadarFrame, Math.max(0, frame.validAt - Date.now()));
}

async function loadFutureRadar() {
  const request = ++radarRequest;
  pauseRadar();
  clearTimeout(radarExpiry);
  $("#radar-controls").hidden = true;
  if (futureRadar) futureRadar.visible = false;
  radarStatus.textContent = "Loading the latest HRRR run…";
  try {
    const response = await fetch(SOURCES.hrrrMetadata, { cache: "no-store" });
    if (!response.ok) throw new Error("HRRR metadata unavailable");
    const { model_init_utc: run } = await response.json();
    const runTime = Date.parse(run);
    if (!Number.isFinite(runTime)) throw new Error("Invalid HRRR run");
    if (request !== radarRequest) return;
    const runId = new Date(runTime).toISOString().slice(0, 16).replace(/\D/g, "");
    const now = Date.now();
    radarFrames = Array.from({ length: 18 }, (_, i) => {
      const minutes = (i + 1) * 60;
      const lead = String(minutes).padStart(4, "0");
      return {
        validAt: runTime + minutes * 60 * 1000,
        url: SOURCES.hrrrTiles + "/hrrr::REFD-F" + lead + "-" + runId + "/{level}/{col}/{row}.png",
      };
    }).filter(({ validAt }) => validAt > now && validAt <= now + 12 * 60 * 60 * 1000);
    if (!radarFrames.length) throw new Error("No future HRRR frames");
    radarStep.max = radarFrames.length - 1;
    radarStep.value = 0;
    radarPlay.disabled = radarFrames.length < 2;
    $("#radar-controls").hidden = false;
    showRadarFrame();
  } catch {
    if (request === radarRequest) radarStatus.textContent = "Future radar unavailable. Try loading it again.";
  }
}

radarStep.addEventListener("input", () => {
  pauseRadar();
  showRadarFrame();
});
radarPlay.addEventListener("click", () => {
  if (radarTimer) {
    pauseRadar();
    return;
  }
  radarPlay.textContent = "Pause";
  radarPlay.iconStart = "pause";
  radarTimer = setInterval(() => {
    if (!futureRadar?.visible) {
      pauseRadar();
      return;
    }
    const firstFuture = radarFrames.findIndex((frame) => frame.validAt > Date.now());
    const next = Number(radarStep.value) + 1;
    radarStep.value = next < radarFrames.length ? next : Math.max(0, firstFuture);
    showRadarFrame();
  }, 1800);
});
$("#radar-load").addEventListener("click", loadFutureRadar);

// ---------------------------------------------------------------------------
// Asset exposure (your Enterprise layers)
// ---------------------------------------------------------------------------
async function hazardAreas() {
  const q = { geometry: state.county.geometry, spatialRelationship: "intersects", returnGeometry: true, outSpatialReference: { wkid: 102100 } };
  const areas = [];
  const warn = await L.warnings.queryFeatures({ ...q, outFields: ["prod_type"] }).catch(() => ({ features: [] }));
  const byType = Map.groupBy ? Map.groupBy(warn.features, (f) => f.attributes.prod_type) : groupBy(warn.features, (f) => f.attributes.prod_type);
  for (const [name, feats] of byType) areas.push({ name, geometry: unionOperator.unionExecuteMany(feats.map((f) => f.geometry)) });

  const fire = await L.fireDay1.queryFeatures({ ...q, where: "dn >= 5", outFields: ["dn"] }).catch(() => ({ features: [] }));
  if (fire.features.length) areas.push({ name: "SPC Day 1 fire weather (Elevated or higher)", geometry: unionOperator.unionExecuteMany(fire.features.map((f) => f.geometry)) });

  const per = await L.perimeters.queryFeatures({ ...q, where: SOURCES.wfigsPerimetersActiveWhere, geometry: bufferedCounty(t.wildfireNearMiles), outFields: [] }).catch(() => ({ features: [] }));
  if (per.features.length) {
    const near = geodesicBufferOperator.geodesicBufferExecuteMany(per.features.map((f) => f.geometry), per.features.map(() => 1), { unit: "miles", union: true });
    areas.push({ name: "Within 1 mile of a wildfire perimeter", geometry: near[0] });
  }
  // Only the part of each hazard area inside the county counts.
  return areas
    .map((a) => ({ ...a, geometry: a.geometry && intersectionOperator.intersectionExecute(a.geometry, state.county.geometry) }))
    .filter((a) => a.geometry && !a.geometry.isEmpty);
}
function groupBy(arr, fn) {
  const m = new Map();
  for (const x of arr) m.set(fn(x), [...(m.get(fn(x)) || []), x]);
  return m;
}

async function renderExposure() {
  const host = $("#exposure-body");
  const assets = state.assetLayers;
  if (!assets.length) {
    host.innerHTML = `<calcite-notice open icon="information" width="full"><div slot="title">Connect your utility layers</div>
      <div slot="message">List your electric and water layers (portal item IDs or service URLs) under <code>assetLayers</code> in <code>js/config.js</code>.
      The app then counts conductors, poles, substations, pump stations and reservoirs inside active NWS warnings, SPC fire weather areas and near wildfire perimeters.</div></calcite-notice>`;
    return;
  }
  host.innerHTML = `<calcite-loader label="Counting assets in hazard areas" inline></calcite-loader>`;
  const areas = await hazardAreas();
  if (!areas.length) {
    host.innerHTML = `<calcite-notice open kind="success" icon="check-circle" width="full"><div slot="message">No warning, fire-weather or wildfire areas intersect ${escapeHtml(state.county.name)} County right now.</div></calcite-notice>`;
    return;
  }
  const table = document.createElement("table");
  table.className = "expo";
  table.innerHTML = `<caption class="muted">Features of each layer inside each hazard area</caption><thead><tr><th scope="col">Hazard area</th>${assets.map((a) => `<th scope="col" class="n">${escapeHtml(a.title)}</th>`).join("")}</tr></thead>`;
  const tbody = document.createElement("tbody");
  const critical = [];
  for (const area of areas) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<th scope="row">${escapeHtml(area.name)}</th>`;
    for (const lyr of assets) {
      const td = document.createElement("td");
      td.className = "n";
      try {
        const n = await lyr.queryFeatureCount({ geometry: area.geometry, spatialRelationship: "intersects" });
        td.textContent = n.toLocaleString();
        if (n && lyr.assetConfig?.critical) {
          const nf = lyr.assetConfig.nameField;
          const r = await lyr.queryFeatures({ geometry: area.geometry, spatialRelationship: "intersects", outFields: nf ? [nf] : [], returnGeometry: false, num: 50 });
          for (const f of r.features) critical.push(`${lyr.title}: ${decodeEntities(nf ? f.attributes[nf] : f.getObjectId())} — ${area.name}`);
        }
      } catch (e) {
        td.textContent = "n/a";
        console.warn(e);
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  host.replaceChildren(table);
  if (critical.length) {
    const h = Object.assign(document.createElement("h4"), { textContent: "Critical facilities in hazard areas" });
    const ul = Object.assign(document.createElement("ul"), { className: "reason-list" });
    for (const c of critical) ul.appendChild(Object.assign(document.createElement("li"), { textContent: c }));
    host.append(h, ul);
  }
}

/** Some services return HTML entities in text (e.g. "Coeur d&#039;Alene"). */
const decodeEntities = (s) => new DOMParser().parseFromString(`<p>${String(s)}</p>`, "text/html").body.textContent;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeUrl = (u) => (/^https:\/\//i.test(u) ? encodeURI(decodeURI(u)) : "");

// ---------------------------------------------------------------------------
// Cameras
// ---------------------------------------------------------------------------
let allCameras = null;
async function renderCameras() {
  const host = $("#camera-grid");
  const status = $("#camera-status");
  host.replaceChildren();
  if (config.stateFips !== "53") {
    status.textContent = "Highway cameras are available for Washington counties (WSDOT).";
    return;
  }
  status.textContent = "Loading cameras…";
  try {
    allCameras ??= await loadCameras(SOURCES.wsdot.cameras);
    const area = projectOperator.projectExecute(bufferedCounty(2), SpatialReference.WGS84);
    const cams = allCameras.filter((c) => containsOperator.containsExecute(area, new Point({ x: c.lon, y: c.lat, spatialReference: SpatialReference.WGS84 })));
    $("#cameras-panel").description = `${cams.length} in or near ${state.county.name} County`;
    status.textContent = cams.length ? "Select a camera to view its image and highlight its location on the map." : `No WSDOT cameras in ${state.county.name} County.`;
    for (const c of cams) {
      const src = safeUrl(c.imageUrl);
      if (!src) continue;
      const b = document.createElement("button");
      b.className = "cam";
      b.setAttribute("aria-label", `Camera: ${c.title}`);
      const thumb = Object.assign(document.createElement("img"), { loading: "lazy", alt: "", src });
      const caption = Object.assign(document.createElement("div"), { className: "cap", textContent: c.title });
      b.append(thumb, caption);
      b.querySelector("img").addEventListener("error", (e) => e.target.classList.add("broken"), { once: true });
      b.addEventListener("click", () => mapDetails.showCamera(c));
      host.appendChild(b);
    }
  } catch (e) {
    status.textContent = `Cameras unavailable: ${e.message}`;
    console.warn(e);
  }
}

// ---------------------------------------------------------------------------
// Panels and header actions
// ---------------------------------------------------------------------------
function showPanel(name) {
  document.querySelectorAll("calcite-action[data-panel]").forEach((a) => (a.active = a.dataset.panel === name));
  document.querySelectorAll("calcite-panel[data-panel]").forEach((p) => {
    // closed alone leaves the panel in the layout; hidden removes it
    p.closed = p.hidden = p.dataset.panel !== name;
  });
  $("#start-panel").collapsed = false;
  if (name !== "weather") pauseRadar();
}
document.querySelectorAll("calcite-action[data-panel]").forEach((a) =>
  a.addEventListener("click", () => {
    const sp = $("#start-panel");
    if (a.active && !sp.collapsed) {
      if (a.dataset.panel === "weather") pauseRadar();
      sp.collapsed = true;
    }
    else showPanel(a.dataset.panel);
  }),
);

$("#refresh").addEventListener("click", () => {
  nws.clearCache();
  refresh();
});

// Small screens: float the panel over the map instead of docking it beside the
// map, so the map keeps its size (a map with no width never becomes ready).
const narrow = matchMedia("(max-width: 760px)");
const applyLayout = () => {
  $("calcite-shell").contentBehind = narrow.matches;
  $("#start-panel").displayMode = narrow.matches ? "float-content" : "dock";
};
narrow.addEventListener("change", applyLayout);
applyLayout();

// Light / dark: calcite-mode-auto follows the OS until the user chooses.
const prefersDark = () => matchMedia("(prefers-color-scheme: dark)").matches;
function setMode(dark) {
  document.body.classList.remove("calcite-mode-auto", "calcite-mode-light", "calcite-mode-dark");
  document.body.classList.add(dark ? "calcite-mode-dark" : "calcite-mode-light");
  $("#theme").icon = dark ? "brightness" : "moon";
  $("#theme").text = dark ? "Light mode" : "Dark mode";
  localStorage.setItem("cwr-mode", dark ? "dark" : "light");
}
$("#theme").addEventListener("click", () => setMode(!document.body.classList.contains("calcite-mode-dark") && !(document.body.classList.contains("calcite-mode-auto") && prefersDark())));
const savedMode = localStorage.getItem("cwr-mode");
if (savedMode) setMode(savedMode === "dark");

$("#copy-briefing").addEventListener("click", async () => {
  if (!state.assessment) return;
  const text = briefingText({ countyName: `${state.county.name} County`, updated: state.updated, assessment: state.assessment, alerts: state.briefingAlerts, errors: state.briefingErrors });
  try {
    await navigator.clipboard.writeText(text);
    toast("Briefing copied. Paste it into email or Teams.");
  } catch {
    openDialog("Briefing", "Select and copy", (body) => body.append(Object.assign(document.createElement("pre"), { className: "alert-text", textContent: text })));
  }
});

function toast(msg, kind = "brand") {
  const a = $("#toast");
  a.kind = kind;
  a.querySelector("[slot=message]").textContent = msg;
  a.open = true;
}

$("#county-select").addEventListener("calciteSelectChange", (e) => selectCounty(e.target.value));

let countyRequest = 0;
async function selectCounty(fips) {
  const request = ++countyRequest;
  setBusy(true);
  try {
    const county = await loadCounty(fips);
    if (request !== countyRequest) return;
    state.county = county;
    state.assessment = null;
    state.alerts = [];
    state.centroid = null;
    $("#chart-temp").textContent = "Loading temperature forecast…";
    $("#chart-gust").textContent = "Loading wind forecast…";
    $("#forecast-list").replaceChildren();
    $("#forecast-status").textContent = "Loading NWS forecast…";
    state.briefingAlerts = null;
    $("#alert-list").replaceChildren();
    $("#alerts-panel").description = county.name + " County";
    $("#alerts-empty").hidden = true;
    $("#alerts-empty-notice").open = false;
    mapDetails.clear();
    $("#briefing-panel").description = `${county.name} County`;
    $("#risk-grid").textContent = "Loading readiness assessments…";
    for (const [key] of TILES) {
      const block = $(`#block-${key}`);
      block.description = "";
      block.iconStart = undefined;
      block.querySelector("ul").replaceChildren();
    }
    $("#briefing-errors").open = false;
    $("#updated-text").textContent = "";
  } catch (e) {
    toast(e.message, "danger");
    setBusy(false);
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set("county", fips);
  history.replaceState(null, "", url);
  $("#county-select").value = fips;
  document.title = `${state.county.name} County — ${config.appTitle}`;
  drawCounty();
  const extent = state.county.geometry.extent.clone().expand(1.15);
  mapEl.goTo(extent, { animate: false }).catch(() => {});
  $("arcgis-home").viewpoint = new Viewpoint({ targetGeometry: extent });
  await Promise.all([refresh(), renderCameras()]);
}

function renderSources() {
  $("#source-list").innerHTML = SOURCE_LIST.map(([n, d]) => `<dt>${escapeHtml(n)}</dt><dd>${escapeHtml(d)}</dd>`).join("");
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
$("#app-title").heading = config.appTitle;
renderSources();
const map = await buildMap();
const [transport, assets] = await Promise.all([transportLayers(), assetLayers()]);
state.assetLayers = assets;
map.addMany([waterLayers(), fireLayers(), weatherLayers(), transport]);
if (assets.length) map.add(new GroupLayer({ title: "Utility Assets", layers: assets, visibilityMode: "independent" }));
map.add(countyLayer);
mapEl.map = map;
setupMapControls(map);
await mapEl.viewOnReady();

const mapDetails = setupMapDetails(mapEl, countyLayer, L.cameraLayer, () => showPanel("location"));
showPanel("briefing");
const initialFips = new URL(location.href).searchParams.get("county") || config.defaultCountyFips;
await Promise.all([
  selectCounty(initialFips),
  loadCountyList().then(() => { $("#county-select").value = state.county?.fips || initialFips; })
    .catch((e) => toast(`County list unavailable: ${e.message}`, "danger")),
]);

setInterval(healLayers, 60 * 1000);
if (config.refreshMinutes > 0) {
  setInterval(() => document.visibilityState === "visible" && refresh(), config.refreshMinutes * 60 * 1000);
}
