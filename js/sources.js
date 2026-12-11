/**
 * Official data sources used by the app. Every URL here was requested live,
 * keyless, with a cross-origin check, while building the app (Dec 2026).
 * If an agency moves a service, fix the URL here — nothing else needs to change.
 */

const NOAA = "https://mapservices.weather.noaa.gov";
const LIVE = "https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services"; // Esri Living Atlas live feeds
const NIFC = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services";
const DNR = "https://gis.dnr.wa.gov/site3/rest/services";
const WSDOT_TC = "https://data.wsdot.wa.gov/travelcenter"; // WSDOT Travel Center feeds (Esri JSON, Web Mercator)

export const SOURCES = {
  // ---- NOAA / National Weather Service ------------------------------------
  nwsApi: "https://api.weather.gov", // alerts, forecasts, gridded data incl. HeatRisk
  nwsWarnings: `${NOAA}/eventdriven/rest/services/WWA/watch_warn_adv/FeatureServer/1`,
  hrrrMetadata: "https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_1080.json",
  hrrrTiles: "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0",
  radar: `${NOAA}/eventdriven/rest/services/radar/radar_base_reflectivity/MapServer`,
  spcFireWx: `${NOAA}/vector/rest/services/fire_weather/SPC_firewx/MapServer`, // 1 = Day 1, 4 = Day 2 (dn 5/8/10)
  cpcHazards: `${NOAA}/vector/rest/services/hazards/cpc_weather_hazards/MapServer`, // 1 = 3-7 day temp/wind hazards
  riverGauges: `${NOAA}/eventdriven/rest/services/water/riv_gauges/MapServer`, // 0 = observed, 15 = full forecast period

  // ---- Census (county boundaries, any state) -------------------------------
  tigerCounties: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1",

  // ---- FEMA ----------------------------------------------------------------
  femaNfhl: "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer",
  femaFloodZonesLayerId: 28, // S_FLD_HAZ_AR, draws at 1:36,000 and closer
  // Esri-maintained copy of NFHL that draws at county scale (to 1:1,000,000)
  femaFloodZonesCountyScale: "https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Flood_Hazard_Reduced_Set_gdb/FeatureServer/0",

  // ---- Wildfire (NIFC / Interagency) ---------------------------------------
  wfigsIncidents: `${NIFC}/WFIGS_Incident_Locations_Current/FeatureServer/0`,
  wfigsPerimeters: `${NIFC}/WFIGS_Interagency_Perimeters_Current/FeatureServer/0`,
  wfigsFields: { name: "IncidentName", acres: "IncidentSize", contained: "PercentContained" },
  // Active wildfires only: no prescribed burns, not declared out, not fully contained.
  wfigsActiveWhere: "IncidentTypeCategory = 'WF' AND FireOutDateTime IS NULL AND (PercentContained IS NULL OR PercentContained < 100)",
  wfigsPerimetersActiveWhere: "attr_IncidentTypeCategory = 'WF' AND attr_FireOutDateTime IS NULL AND (attr_PercentContained IS NULL OR attr_PercentContained < 100)",
  satelliteHotspots: `${LIVE}/Satellite_VIIRS_Thermal_Hotspots_and_Fire_Activity/FeatureServer/0`,

  // ---- Drought / air ---------------------------------------------------------
  droughtMonitor: `${LIVE}/US_Drought_Intensity_v1/FeatureServer/3`, // current week
  droughtField: "dm", // 0–4 = D0–D4
  airNowContours: "https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/AirNowLatestContoursCombined/FeatureServer/0", // EPA

  // ---- Washington State ------------------------------------------------------
  dnrFireDanger: `${DNR}/Public_Wildfire/WADNR_PUBLIC_WD_WildfireDanger/MapServer`, // 0 = fire danger, 1 = burn bans
  dnrIfpl: `${DNR}/Public_Wildfire/WADNR_PUBLIC_WD_IFPL/MapServer/0`, // Industrial Fire Precaution Levels
  dnrWui: `${DNR}/Public_Wildfire/WADNR_PUBLIC_WD_WUI/MapServer`, // Wildland-urban interface (raster)
  wsdot: {
    cameras: `${WSDOT_TC}/Cameras.json`,
    roadAlertPoints: `${WSDOT_TC}/CurrentRoadAlertPoint.json`,
    roadAlertLines: `${WSDOT_TC}/CurrentRoadAlertLine.json`,
    roadClosures: `${WSDOT_TC}/CurrentRoadClosureLine.json`,
    passes: `${WSDOT_TC}/MountainPasses.json`,
    weatherStations: `${WSDOT_TC}/WeatherStations.json`,
  },
};

/** Human-readable list for the "Sources" panel. */
export const SOURCE_LIST = [
  ["NOAA HRRR via Iowa Environmental Mesonet", "Simulated future radar reflectivity."],
  ["NOAA National Weather Service", "Active alerts, 7-day forecast, gridded wind gust / humidity / ice / precipitation, NWS HeatRisk (api.weather.gov); watches & warnings polygons, observed radar, river gauge stages (mapservices.weather.noaa.gov)."],
  ["NOAA Storm Prediction Center", "Day 1–2 fire weather outlooks (Elevated / Critical / Extreme)."],
  ["NOAA Climate Prediction Center", "3–7 day hazards outlook (heat, high wind, cold)."],
  ["FEMA", "National Flood Hazard Layer, flood hazard zones (S_FLD_HAZ_AR). County-scale view uses Esri's copy of the same NFHL data."],
  ["NIFC / Wildland Fire Interagency Geospatial Services", "Current wildfire incidents and perimeters."],
  ["NASA FIRMS via Esri Living Atlas", "VIIRS satellite heat detections."],
  ["US Drought Monitor (NDMC/USDA/NOAA) via Esri Living Atlas", "Current drought intensity."],
  ["US EPA AirNow", "Current air quality (smoke) contours."],
  ["WA Department of Natural Resources", "Fire danger rating, burn bans, Industrial Fire Precaution Levels, wildland-urban interface."],
  ["WA State Department of Transportation", "Highway cameras, road alerts & closures, mountain passes, road weather stations (Travel Center feeds)."],
  ["US Census Bureau TIGERweb", "County boundaries."],
];
