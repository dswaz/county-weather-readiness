/**
 * WSDOT Travel Center feeds (the data behind wsdot.com's real-time travel map).
 * Keyless, CORS-enabled, Esri FeatureSet JSON in Web Mercator. Rebuilt every
 * few minutes by WSDOT. Some files contain Windows-1252 characters, so decode
 * carefully.
 */

export async function fetchEsriJson(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const buf = await res.arrayBuffer();
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder("windows-1252").decode(buf);
  }
  return JSON.parse(text);
}

const R = 6378137;
export const mercToLonLat = (x, y) => [((x / R) * 180) / Math.PI, ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI];

/** Camera list: [{id, title, direction, imageUrl, lon, lat}] */
export async function loadCameras(url) {
  const d = await fetchEsriJson(url);
  return d.features
    .filter((f) => f.geometry && f.attributes.ImageURL)
    .map((f) => {
      const [lon, lat] = mercToLonLat(f.geometry.x, f.geometry.y);
      const a = f.attributes;
      return { id: a.CameraID, title: a.CameraTitle, direction: a.CompassDirection, imageUrl: a.ImageURL, lon, lat };
    });
}

const GEOM = { esriGeometryPoint: "point", esriGeometryPolyline: "polyline", esriGeometryPolygon: "polygon" };

/**
 * Build a client-side FeatureLayer from a Travel Center feed. The feed is
 * fetched first because a client-side layer's schema must be set before it
 * loads. layer.reloadFeed() swaps in fresh features later.
 */
export async function feedLayer({ FeatureLayer, Graphic, Field }, url, props) {
  const d = await fetchEsriJson(url);
  const fields = d.fields.map((f) => Field.fromJSON({ ...f, type: f.type === "esriFieldTypeOID" ? "esriFieldTypeInteger" : f.type }));
  const layer = new FeatureLayer({
    ...props,
    source: toGraphics(Graphic, d),
    objectIdField: "__oid",
    fields: [new Field({ name: "__oid", type: "oid" }), ...fields],
    geometryType: GEOM[d.geometryType],
    spatialReference: { wkid: 102100 },
  });
  layer.reloadFeed = async () => {
    const fresh = await fetchEsriJson(url);
    const { features } = await layer.queryFeatures();
    await layer.applyEdits({ deleteFeatures: features, addFeatures: toGraphics(Graphic, fresh) });
  };
  return layer;
}

function toGraphics(Graphic, d) {
  return d.features
    .filter((f) => f.geometry)
    .map((f, i) => {
      const g = Graphic.fromJSON({ geometry: { ...f.geometry, spatialReference: d.spatialReference }, attributes: { ...f.attributes, __oid: i + 1 } });
      return g;
    });
}
