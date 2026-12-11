# Weather Situational Awareness

A browser app for electric and water utility preparedness, built with the **ArcGIS Maps SDK for JavaScript 5.2** (Map components) and **Calcite Design System**. It pulls live, official data from NOAA/NWS, FEMA, NIFC, WA DNR, WSDOT and the US Drought Monitor, rates county readiness for electric hazards, heat, flooding, and winter weather, and can count your own Enterprise assets inside current hazard areas.

It is a set of static files (HTML, CSS, JavaScript). There is no server code and nothing to build or install. It runs on the web server that already hosts your ArcGIS Enterprise Web Adaptor.

## What it shows

| Panel | Contents |
|---|---|
| **Readiness** | Electric Risk (wind, fire and ice), Heat, Flood, and Winter & cold ratings with supporting evidence and a copy button for email or Teams. |
| **Alerts** | Active NWS watches, warnings and advisories for the county, with the full text and NWS precautionary actions. |
| **Weather** | County temperature and wind charts, NWS forecast text, and future radar using NOAA HRRR simulated reflectivity from the Iowa Environmental Mesonet. |
| **Cameras** | Live WSDOT highway camera images in and near the county. Selecting a camera opens its image in the sidebar and zooms to its highlighted map location. |
| **Map details** | Click a camera for its image, or another location for a summary of the visible operational layers. The sidebar shows the AirNow category and the latest weekly drought classification for the selected location when those layers are on. |
| **Asset exposure** | Counts of *your* features (conductors, poles, substations, pump stations…) inside active NWS warnings, the SPC Day 1 fire weather area, and within 1 mile of active wildfire perimeters, clipped to the county. Critical facilities are listed by name. |
| **Layers / Legend** | Switch between Navigation and Hybrid Imagery, choose a Weather View, or control visibility and transparency for individual layers. Groups include Weather, Water, Flood & Drought, Fire Weather & Wildfire, Roads & Cameras, and Utility Assets. |

The app opens on Clark County, Washington. The county picker lists every county in the configured state. The selected county is kept in the URL (`?county=53011`), so a link opens the same view.

## How the readiness ratings work

Thresholds are configurable in `js/config.js`.

**Electric Risk**
- Red Flag Warning → High. Fire Weather Watch → Elevated.
- High Wind Warning → High. Wind Advisory → Elevated.
- Forecast peak gust in 72 h ≥ 50 mph → High; ≥ 35 mph → Elevated.
- Minimum humidity ≤ 15 % → High; ≤ 25 % → Elevated.
- SPC fire weather outlook Day 1 or Day 2: Critical or Extreme → High; Elevated → Elevated.
- WA DNR fire danger Very High or Extreme → High; High → Elevated. Burn bans are noted.
- Thunder chance ≥ 25 % → Elevated (dry lightning).
- Ice accretion ≥ 0.25 in → High; ≥ 0.1 in → Elevated.
- Active wildfire in the county, or within 5 miles → High; within 10 miles → Elevated. Prescribed burns and fires that are out or 100 % contained are ignored.

**Heat**
- Extreme Heat Warning → High. Heat Advisory → Elevated.
- NWS HeatRisk (0–4) in the next 7 days: ≥ 3 → High; ≥ 2 → Elevated.
- Hot days (≥ 90 °F) in the next 7 days: ≥ 4, or 2 or more days ≥ 100 °F → High; ≥ 2 → Elevated. The longest run of hot days is reported.

**Flood**
- Flood or Flash Flood Warning → High. Flood Watch or Advisory → Elevated.
- Rain in 72 h ≥ 2 in → High; ≥ 1 in → Elevated.
- NWS river gauges within 2 miles of the county at minor, moderate or major stage (observed or forecast) → High; action stage → Elevated.

**Winter & cold**
- Winter Storm, Ice Storm, Blizzard or Freeze Warning → High; advisories → Elevated.
- Snow in 72 h ≥ 6 in → High; ≥ 2 in → Elevated.
- Lows ≤ 10 °F → Elevated (main breaks, frozen services).

Forecast values come from the NWS gridded forecast at up to five points spread across the county, and the worst case is used.

## Data sources

All sources are official, public and keyless, and all allow browser (CORS) access. Each was requested live while building the app in December 2026. The URLs are in `js/sources.js`.

| Source | Used for |
|---|---|
| NOAA NWS API (`api.weather.gov`) | Alerts, forecast text, gridded gust / humidity / ice / snow / rain / temperature, NWS HeatRisk |
| NOAA map services (`mapservices.weather.noaa.gov`) | Watch/warning polygons, observed radar, SPC fire weather outlook, CPC 3–7 day hazards, NWS river gauges |
| FEMA NFHL (`hazards.fema.gov`) | Flood hazard zones (detail scale), plus Esri's copy of the same NFHL data for county scale |
| NIFC WFIGS | Active wildfire incidents and perimeters |
| NASA FIRMS via Esri Living Atlas | VIIRS satellite heat detections |
| US Drought Monitor via Esri Living Atlas | Current drought category |
| EPA AirNow | Air quality / smoke |
| WA DNR (`gis.dnr.wa.gov`) | Fire danger, burn bans, Industrial Fire Precaution Levels, wildland-urban interface |
| WSDOT Travel Center feeds (`data.wsdot.wa.gov/travelcenter`) | Cameras, road alerts and closures, mountain passes, road weather stations |
| US Census TIGERweb | County boundaries |

Notes on sources:
- **WSDOT feeds** are the files behind WSDOT's own travel map. They need no key, but WSDOT does not document them and could change them. WSDOT's official Traveler Information API needs an access code and does not allow browser access, so it would need a small server-side proxy. WSDOT's ArcGIS server (`data.wsdot.wa.gov/arcgis`) returned errors on every request during the build.
- **WA DNR, FEMA and NOAA** servers sometimes return a temporary error. The app rebuilds any layer that fails to load every minute and on each refresh, so it recovers on its own.
- **FEMA flood zones** only draw from FEMA's service at 1:36,000 and closer. The county-scale view uses Esri's copy of the same NFHL data and hands off to FEMA's service as you zoom in.
- **Power outages:** no official public live feed exists. Your outage management system is the right source; add it as an asset layer.

## Set up on ArcGIS Enterprise

### 1. Configure

Edit `js/config.js`:

```js
stateFips: "53",
defaultCountyFips: "53011",            // your county
enterprise: {
  portalUrl: "https://gis.example.org/portal",
  appId: "<OAuth app ID from step 3>",
  webmapItemId: "",                    // optional: your basemap web map
},
assetLayers: [
  { itemId: "<substations layer item>", title: "Substations", category: "electric", critical: true, nameField: "NAME" },
  { url: "https://gis.example.org/server/rest/services/Electric/Distribution/MapServer/3", title: "Primary OH conductor", category: "electric" },
  { itemId: "<pump stations item>", title: "Pump stations", category: "water", critical: true, nameField: "FACILITYID" },
],
```

With `portalUrl` set, the map uses your portal's default basemap unless you give `webmapItemId`.

### 2. Host the files

Copy the contents of the folder that contains `index.html` to an internal HTTPS site. On IIS, a typical location is `C:\inetpub\wwwroot\apps\weather-readiness\`, served at `https://gis.example.org/apps/weather-readiness/`. Keep `index.html`, `camera.svg`, `css/`, and `js/` in their existing layout. The app is static and has no build or server-side process.

For an internal-only URL, use your internal web host’s access controls. The team’s browsers also need access to the public data services and the ArcGIS CDN.

### 3. Share the app in Portal

In Portal, go to **Content → New item → Application → Web mapping**, enter the HTTPS URL, and share the item with your team’s group. Portal stores a link to the hosted app. The files live on the web server.

### 4. Configure sign-in for secured Enterprise layers

If the app uses secured web maps or asset layers, set `enterprise.portalUrl` in `js/config.js`. Register OAuth developer credentials in your Portal and add the deployed app URL as a redirect URL, including the trailing slash if used. Set `enterprise.appId` to the client ID. The app uses OAuth 2.0 authorization code with PKCE. The browser configuration needs the client ID only.

Add the secured content in `enterprise.webmapItemId` or `assetLayers` and share the underlying Portal items or services with the team. Use a team member’s account to verify that the app opens and the secured content loads. For the public weather and hazard feeds alone, Portal OAuth configuration is optional.

### ArcGIS Online (AGOL)

The same HTTPS deployment can be listed in both ArcGIS Online and ArcGIS Enterprise. In ArcGIS Online, go to **Content → My content → New item → Application → Web mapping**, enter the hosted URL, and share the item with your ArcGIS Online group. ArcGIS Online stores the URL reference. Team members opening an internal URL still need access to that network.

If the app only uses public weather feeds, listing it in ArcGIS Online needs no change to `js/config.js`. If it uses private ArcGIS Online items, register OAuth credentials for user sign-in in your ArcGIS Online organization and register the deployed HTTPS URL as a redirect URL. Set `enterprise.portalUrl` to your ArcGIS Online organization URL (for example, `https://yourorg.maps.arcgis.com`) and `enterprise.appId` to the ArcGIS Online client ID. Share the secured web map or layers with the intended group.

If ArcGIS Online is only where people find the app and the secured layers still live in ArcGIS Enterprise, keep the Enterprise Portal URL and client ID in the existing configuration. Access to those layers follows the Enterprise sharing settings.

[Esri instructions for adding and registering ArcGIS Online apps](https://doc.esri.com/en/arcgis-online/latest/manage-data/add-app-url.html)

### Disconnected deployment

The page loads the SDK from `https://js.arcgis.com/5.2/`. If your Enterprise users cannot reach the internet, they also cannot reach the live NOAA, FEMA and WSDOT data, so this app needs internet access from the browser. If only js.arcgis.com is blocked, host the SDK yourself: download the ArcGIS Maps SDK for JavaScript CDN build from Esri's downloads page and change the script URL in `index.html`.

## Files

```
index.html        Calcite shell, panels, map components
css/app.css       Layout and chart styles (light and dark)
js/config.js      Everything an administrator changes
js/sources.js     Every external data URL
js/app.js         Map, layers, county selection, refresh, rendering
js/nws.js         NWS API client and gridded-forecast summaries
js/risk.js        Readiness rules and the text briefing
js/charts.js      Small dependency-free SVG charts
js/wsdot.js       WSDOT Travel Center feed loader
```

Data refreshes every 10 minutes while the tab is visible (`refreshMinutes`). **Refresh** in the header forces it.

## Ideas for next steps

- **Scheduled briefing:** run the same rules in an ArcGIS Notebook (ArcGIS API for Python) each morning and email the briefing, or write it to a hosted table for a Dashboard.
- **Water demand model:** replace the hot-day rule with a regression of your daily production against forecast high, dew point and day of week.
- **PSPS planning:** intersect your high fire-threat circuits with Red Flag areas and the hourly gust grid by circuit, not just by county.
- **Outages:** add your OMS outage polygons as an asset layer so exposure and outages appear together.
- **Field crews:** add the AirNow layer to crew dispatch decisions during smoke events.

## Disclaimer

Ratings are screening aids built from public forecasts. Confirm with NWS products, your utility's operating procedures and your emergency management partners before acting.
