const [IdentifyParameters, { identify }, Graphic, Point] = await $arcgis.import([
  "@arcgis/core/rest/support/IdentifyParameters.js",
  "@arcgis/core/rest/identify.js",
  "@arcgis/core/Graphic.js",
  "@arcgis/core/geometry/Point.js",
]);

function visibleLeaves(layers, scale) {
  const leaves = [];
  for (const layer of layers) {
    if (!layer.visible || (layer.minScale && scale > layer.minScale) || (layer.maxScale && scale < layer.maxScale)) continue;
    const children = layer.type === "group" ? layer.layers : layer.sublayers;
    if (children?.length && layer.type !== "map-image") leaves.push(...visibleLeaves(children, scale));
    else leaves.push(layer);
  }
  return leaves;
}

const displayRasterIds = new Set(["weather-radar", "wildland-interface-raster"]);
const displayRasterTypes = new Set(["imagery", "imagery-tile", "tile", "web-tile", "vector-tile", "wms"]);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function cameraCard({ title, direction, imageUrl }) {
  const card = document.createElement("article");
  card.append(element("h4", title || "Highway camera"));
  if (direction) card.append(element("p", `Facing ${direction}`));
  const unavailable = () => element("p", "Camera image unavailable.");
  if (/^https?:\/\//i.test(imageUrl)) {
    const img = document.createElement("img");
    img.className = "cam-full";
    img.alt = title || "WSDOT highway camera";
    img.addEventListener("error", () => img.replaceWith(unavailable()), { once: true });
    img.src = imageUrl.replace(/^http:/i, "https:");
    card.append(img);
  } else card.append(unavailable());
  return card;
}

function mapImageMatch(result) {
  const attributes = result.feature.attributes || {};
  const danger = attributes.FIRE_DANGER_LEVEL_NM;
  const burnBan = attributes.BURN_BAN_LEVEL_NM;
  const value = attributes[result.displayFieldName] ?? attributes["Pixel Value"] ?? attributes["Raster.Value"];
  const parts = danger || burnBan
    ? [attributes.FIREDANGER_AREA_NM, danger && `${danger} fire danger`, burnBan]
    : [result.layerName, value];
  return { label: parts.filter((part) => part != null && part !== "").join(" · "), attributes };
}

function floodZoneMatches(labels) {
  return [...new Set(labels.map((label) => label?.trim() || "Flood hazard classification unavailable."))]
    .map((summary) => ({ summary }));
}

const airQualityLabels = ["Good", "Moderate", "Unhealthy for Sensitive Groups", "Unhealthy", "Very Unhealthy", "Hazardous"];
const droughtLabels = [
  "No drought reported. Abnormally dry (D0)",
  "Moderate drought (D1)", "Severe drought (D2)", "Extreme drought (D3)", "Exceptional drought (D4)",
];

function weeklyDrought(features) {
  if (!features.length) return "No drought area mapped here in the latest weekly report.";
  // Intensity polygons can overlap. Use the most severe class at the clicked point.
  const ranked = features.map((f) => f.attributes)
    .filter(({ dm }) => Number.isInteger(dm) && dm >= 0 && dm < droughtLabels.length)
    .sort((a, b) => b.dm - a.dm);
  if (!ranked.length) return "Drought classification unavailable.";
  const { dm, ddate } = ranked[0];
  const date = new Date(ddate);
  const asOf = ddate != null && Number.isFinite(date.getTime())
    ? " as of " + date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
  return droughtLabels[dm] + asOf + ".";
}

async function queryLayer(layer, context, cameraLayer) {
  const { view, point, screen, scale, extent, width, height, resolution, signal } = context;
  await layer.load();
  if (signal.aborted) return [];
  if (layer.type === "map-image") {
    const ids = visibleLeaves(layer.sublayers, scale)
      .filter((sublayer) => !/raster|mosaic/i.test(sublayer.sourceJSON?.type || ""))
      .map((sublayer) => sublayer.id);
    if (!ids.length) return [];
    const params = new IdentifyParameters({
      geometry: point, mapExtent: extent, width, height, tolerance: layer.id === "flood-zones-detail" ? 0 : 3,
      sublayers: layer.sublayers, layerIds: ids, layerOption: "all", returnFieldName: layer.id === "flood-zones-detail",
    });
    const response = await identify(layer.url, params, { signal });
    const matches = response.results.filter((result) => {
      const attributes = result.feature.attributes || {};
      return ids.includes(result.layerId) && !("Pixel Value" in attributes || "Raster.Value" in attributes);
    });
    if (layer.id === "flood-zones-detail" && matches.length) {
      const sublayer = layer.findSublayerById(matches[0].layerId);
      await sublayer.load();
      // The FEMA detail service stores the description in the renderer, not an attribute.
      const classes = await Promise.all(matches.map(({ feature }) => sublayer.renderer.getUniqueValueInfo(feature)));
      return floodZoneMatches(classes.map((entry) => entry?.label));
    }
    return matches.map(mapImageMatch);
  }
  if (layer === cameraLayer || layer.type === "graphics") {
    const hits = await view.hitTest(screen, { include: [layer] });
    return hits.results.filter((r) => r.type === "graphic").map(({ graphic }) => ({ graphic }));
  }
  if (!layer.createQuery || !layer.queryFeatures) throw new Error("Layer does not support location queries");
  const query = layer.createQuery();
  // Give lines and point symbols a click target while sampling polygons at the exact location.
  const pad = resolution * 6;
  query.geometry = layer.geometryType === "polygon" ? point : {
    type: "extent", xmin: point.x - pad, xmax: point.x + pad, ymin: point.y - pad, ymax: point.y + pad,
    spatialReference: point.spatialReference,
  };
  query.spatialRelationship = "intersects";
  const airQuality = layer.id === "airnow";
  const drought = layer.id === "weekly-drought";
  const floodZones = layer.id === "flood-zones-county";
  query.outFields = airQuality ? ["gridcode"] : drought ? ["dm", "ddate"] : floodZones ? ["esri_symbology"] : ["*"];
  query.returnGeometry = !(airQuality || drought || floodZones);
  const { features } = await layer.queryFeatures(query, { signal });
  if (floodZones) return floodZoneMatches(features.map(({ attributes }) => attributes.esri_symbology));
  if (drought) return [{ summary: weeklyDrought(features) }];
  if (airQuality) {
    const categories = features.map(({ attributes }) => airQualityLabels[attributes.gridcode - 1] || "Category unavailable");
    return [...new Set(categories)].map((summary) => ({ summary }));
  }
  return features.map((graphic) => ({ graphic }));
}

function renderMatch(match, layer, cameraLayer, mapEl) {
  if (match.summary) return element("p", match.summary);
  const { graphic } = match;
  const attrs = graphic?.attributes || match.attributes || {};
  if (layer === cameraLayer) return cameraCard({
    title: attrs.CameraTitle, direction: attrs.CompassDirection, imageUrl: attrs.ImageURL,
  });
  const details = document.createElement("details");
  const display = attrs[layer.displayField];
  const idField = /(?:id|code|number|key|value)$/i.test(layer.displayField || "");
  const named = !idField && typeof display === "string" && /[a-z]/i.test(display);
  const gaugeName = attrs.waterbody && attrs.location ? attrs.waterbody + " at " + attrs.location : null;
  const label = match.label || gaugeName || attrs.prod_type || attrs.IncidentName || attrs.poly_IncidentName
    || attrs.PassName || attrs.HeadlineMessage || (named ? display : "Details");
  details.append(element("summary", String(label)));
  if (graphic && (layer.popupTemplate || graphic.popupTemplate || layer.createPopupTemplate)) {
    const feature = document.createElement("arcgis-feature");
    feature.referenceElement = mapEl;
    feature.defaultPopupTemplateEnabled = true;
    feature.hideAttachmentsContent = !layer.capabilities?.data?.supportsAttachment;
    feature.graphic = graphic;
    details.append(feature);
  } else {
    const fields = document.createElement("dl");
    fields.className = "sources";
    for (const [key, value] of Object.entries(attrs)) {
      if (value != null && value !== "") fields.append(element("dt", key), element("dd", String(value)));
    }
    details.append(fields);
  }
  return details;
}

export function setupMapDetails(mapEl, countyOverlay, cameraLayer, openPanel) {
  const view = mapEl.view;
  const panel = document.querySelector("#location-panel");
  const host = document.querySelector("#identify-results");
  const status = document.querySelector("#identify-status");
  let pending;
  let selection = [];

  function markCamera(point) {
    const ring = new Graphic({
      geometry: point,
      symbol: { type: "simple-marker", style: "circle", size: "36px", color: [255, 255, 255, 0.85],
        outline: { color: "#007ac2", width: "3px" } },
    });
    const icon = new Graphic({
      geometry: point,
      symbol: { type: "picture-marker", url: new URL("../camera.svg", import.meta.url).href, width: "22px", height: "22px" },
    });
    selection = [ring, icon];
    view.graphics.addMany(selection);
  }

  function clear() {
    view.graphics.removeMany(selection);
    selection = [];
    pending?.abort();
    host.replaceChildren();
    panel.description = "";
    status.textContent = "Select a location on the map to see details from visible layers.";
  }

  view.on("click", async (event) => {
    const point = event.mapPoint;
    if (!point) return;
    clear();
    pending = new AbortController();
    const { signal } = pending;
    const { scale, extent, width, height, resolution } = view;
    const context = { view, point, screen: { x: event.x, y: event.y }, scale, extent, width, height, resolution, signal };
    const layers = visibleLeaves(mapEl.map.layers, scale).filter((layer) => layer !== countyOverlay &&
      !displayRasterIds.has(layer.id) && !displayRasterTypes.has(layer.type));
    openPanel();
    if (Number.isFinite(point.latitude) && Number.isFinite(point.longitude)) {
      panel.description = `${point.latitude.toFixed(4)}°, ${point.longitude.toFixed(4)}°`;
    }
    status.textContent = "Checking visible layers…";
    let matches = 0;
    let missed = 0;
    await Promise.all(layers.map(async (layer) => {
      const section = document.createElement("section");
      try {
        const rows = await queryLayer(layer, context, cameraLayer);
        if (signal.aborted || !rows.length) return;
        if (layer === cameraLayer) markCamera(rows[0].graphic.geometry);
        section.append(element("h3", rows.length === 1 ? layer.title : `${layer.title} (${rows.length})`));
        for (const row of rows) section.append(renderMatch(row, layer, cameraLayer, mapEl));
        const details = section.querySelector("details");
        if (rows.length === 1 && rows[0].graphic && details) details.open = true;
        matches += rows.length;
      } catch (error) {
        if (signal.aborted) return;
        console.warn("Map details unavailable", layer.title, error);
        section.append(element("p", `${layer.title} — details unavailable.`));
        missed++;
      }
      if (layer === cameraLayer) host.prepend(section);
      else host.append(section);
    }));
    if (signal.aborted) return;
    const summary = matches ? `${matches} ${matches === 1 ? "result" : "results"} at this location.` :
      (missed === layers.length && missed ? "Layer details unavailable." : "No matching features at this location.");
    status.textContent = layers.length ? summary : "No operational layers are visible at this scale.";
  });

  function showCamera(camera) {
    clear();
    openPanel();
    status.textContent = "WSDOT highway camera";
    host.append(cameraCard(camera));
    const point = new Point({ longitude: camera.lon, latitude: camera.lat });
    markCamera(point);
    const selected = selection;
    view.goTo({ target: point, zoom: Math.max(view.zoom, 15) }).catch((error) => {
      if (error.name !== "AbortError" && selection === selected) {
        status.textContent = "Camera selected. The map could not zoom to it.";
      }
    });
  }
  return { clear, showCamera };
}
