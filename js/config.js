/**
 * Weather Situational Awareness — configuration.
 *
 * Everything an administrator should need to change lives in this file.
 * The app runs as static files (no server code), so it can be hosted on the
 * same IIS/Apache server as your ArcGIS Enterprise Web Adaptor.
 */
export default {
  appTitle: "Weather Situational Awareness",

  // ---------------------------------------------------------------------------
  // Area of interest
  // ---------------------------------------------------------------------------
  // State + county FIPS. Users can switch counties in the header; the choice is
  // kept in the URL (?county=53011) so a link opens the same county.
  stateFips: "53", // Washington
  defaultCountyFips: "53011", // Clark County, Washington

  // NWS forecast points sampled across the county (worst case is used).
  samplePoints: 5,

  // ---------------------------------------------------------------------------
  // ArcGIS Enterprise
  // ---------------------------------------------------------------------------
  // Leave portalUrl empty to run with public data only.
  enterprise: {
    portalUrl: "", // e.g. "https://gis.example.org/portal"
    // OAuth app ID registered in your portal (Content > New item > Application
    // > Other application > Register). Only required if assetLayers or
    // webmapItemId are secured.
    appId: "",
    // Optional web map from your portal (basemap + any reference layers you
    // want under the hazard layers). If empty, the portal's default basemap is
    // used when portalUrl is set; otherwise Navigation is the default.
    webmapItemId: "",
  },

  // Your own operational layers (portal items or service URLs). The app adds
  // them to the map and counts features that fall inside active warnings,
  // the SPC fire weather outlook, and near active wildfires.
  //   category: "electric" | "water" | "other"
  //   critical: true  -> listed by name in the exposure report (use for
  //                      substations, pump stations, reservoirs, hospitals…)
  //   nameField: attribute used when listing critical features
  assetLayers: [
    // { itemId: "0123456789abcdef0123456789abcdef", title: "Substations", category: "electric", critical: true, nameField: "NAME" },
    // { url: "https://gis.example.org/server/rest/services/Electric/Distribution/MapServer/3", title: "Primary OH conductor", category: "electric" },
    // { itemId: "…", title: "Pump stations", category: "water", critical: true, nameField: "FACILITYID" },
  ],

  // ---------------------------------------------------------------------------
  // Readiness thresholds. Tune these with your own operating history.
  // Each rule produces Normal / Elevated / High.
  // ---------------------------------------------------------------------------
  thresholds: {
    // Electric — wind / fire
    gustElevatedMph: 35,
    gustHighMph: 50,
    minRhElevatedPct: 25, // low humidity + wind = fire spread potential
    minRhHighPct: 15,
    iceElevatedIn: 0.1,
    iceHighIn: 0.25,
    wildfireNearMiles: 10,

    // Heat / water demand
    hotDayF: 90, // a "hot day" for water demand
    veryHotDayF: 100,
    hotDaysElevated: 2, // hot days in the next 7
    hotDaysHigh: 4,
    heatRiskElevated: 2, // NWS HeatRisk 0–4 (2 = Moderate)
    heatRiskHigh: 3, // 3 = Major
    dryWeekPrecipIn: 0.1, // little or no rain in 7 days adds to irrigation demand

    // Flood
    precip72hElevatedIn: 1.0,
    precip72hHighIn: 2.0,
  },

  // Automatic refresh (minutes). 0 turns it off.
  refreshMinutes: 10,
};
