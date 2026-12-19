# Tools and the MCP server

Tools answer questions from Osiris data for language-model clients.
They are defined once and exposed through adapters: the Model Context Protocol
(MCP) and function calling, which voice uses.

To use them from Claude or Codex, see [MCP setup](MCP_SETUP.md).

## Layers

| Owner                | Responsibility                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `src/tools/`         | Tool definitions, catalog composition, argument validation, shared `area` and result helpers      |
| `src/tools/queries/` | Queries, one file per domain, reading only portable source contracts                              |
| `src/tools/mcp/`     | MCP protocol (JSON-RPC) and a stateless HTTP transport; knows the catalog interface, not queries |
| `src/tools/functions.js` | Function-calling adapter: tool records and results for function-calling clients |
| `src/tools/services.js` | The default services: the layers' source factories and request services, given a resolving fetch |
| `server/mcp/`        | Node composition: points the sources at a running app's `/api` routes; serves stdio and `/mcp`  |
| `server/standalone/voiceTools.js`, `src/standalone/toolCatalog.js` | Standalone voice composition: the session's tool list and the browser catalog |

Dependencies point downward only. `osiris/tools` and
`osiris/tools/mcp` are portable exports: they reach no application,
rendering, Node, Cesium or browser-global code, which
`npm run check:boundaries` enforces. In the application, only voice reaches
them: `withToolCatalog` in `src/voice/gevRealtime.js` imports the
function-calling adapter, and the standalone entry supplies the catalog.

## Definitions and composition

`defineTool({ name, kind, title, description, inputSchema, requires, run })`
validates and freezes a tool. `kind` is `query` (answers from data, read-only)
or `action`. `inputSchema` uses a JSON Schema subset that `src/tools/schema.js`
checks completely; unsupported keywords are rejected at definition time.
`run(args, { services, signal })` resolves to `{ summary, data }`: one sentence
for people and a structured object for programs. A tool may also return `images`,
each `{ mimeType, data }` with base64 data; the MCP adapter sends them as image
content. MCP results carry the summary and the data as JSON text, plus the data
as `structuredContent`, for clients that read only one of them.

`composeCatalog({ tools, services, replace, interceptors })` builds a catalog:

- **Tools**: an application adds its own tools to `coreTools`. Reusing a name
  fails unless the name is listed in `replace`.
- **Services**: each tool names the services it reads in `requires`. Tools
  whose services are not supplied are left out.
- **Interceptors**: `(call, next) => next(call)` functions wrap every call,
  outermost first. They can observe, reject or change a call.
- **Composite tools**: `run` receives `tools`, with `has(name)` and
  `call(name, args)`, to call other tools through the same catalog, so
  replaced tools and interceptors apply. Interceptors see such calls with
  `parent`, the calling tool's name.

### Surfaces

`src/tools/surfaces.js` lists which tools MCP and voice offer. A tool is on
both unless `TOOL_SURFACES` turns it off; edit an entry to turn a tool on or
off for one surface. MCP leaves out place search, routing, plain
weather and wind, the regional brief, the HUD caption, radio, bike share and
transit, which assistants already cover or which add little without the
globe. `catalogForSurface(catalog, surface, overrides)` is the
view a surface exposes: it lists and calls only the tools it offers, while
composite tools still reach the whole catalog. `toolsForSurface` gives the
same selection as a list of definitions, such as for the voice session's tool
list. Voice leaves out tools that answer with images, link to the app, or
repeat what its app actions answer.

Expected failures throw `ToolError` with one of `invalid_arguments`,
`unavailable`, `unsupported`, `malformed` or `retry_later`. Other errors are
reported to clients without details.

## Services

`osiris/tools/services` builds the default set with
`createToolServices({ fetchImpl, appUrl })`. Services are the portable source factories the layers already use, such as
`createUsgsEarthquakeSource`, `createFirmsSource` and `createLaunchSource`,
plus a `places` service with `resolve(name, { signal })`. Sources request
relative `/api/...` paths through an injected `fetchImpl`, so the same tool
code runs wherever an application routes those paths.
The `weather`, `regional`, `terrain`, `summary` and `features` services are the
application request services from `osiris/application/requests`.
`situation_brief` and `military_awareness` run each section whose services are supplied and mark the
others unavailable. `live_ops_region` does the same for one region of the LIVE OPS
console: its cameras (`find_cctv_cameras` over the region's box), live
incidents (`get_incidents` for the region) and headlines (the `liveOps`
service, `/api/live-ops/headlines`). The view it suggests turns on cameras,
incidents, traffic and, for a region with a live vehicle feed (every region
has one), Transit (`liveOpsRegionLayers`). The regions and their boxes come from
`src/data/liveOpsRegions.js` (`gods-eye-view/sources/live-ops`); the
`incidents` service is the incidents layer's source over `/api/incidents`. The `alerts` service is the Alerts layer's source over `/api/alerts` (official alerts for the same regions, narrowed by region, kind and minimum severity) and `/api/alerts/airports` (FAA airport status), which `get_alerts` and `get_airport_status` read. The
`streams` service is the live-streams layer's source over `/api/streams`, and
`find_live_streams` answers from it with metadata only (a stream plays only when
it is opened in Osiris or on the provider's page). `app` is `{ baseUrl }`, the address links open. The `bikeshare` service is `{ systems, getStations }`: the system registry and
the GBFS source. `createGeocodePlaceService` resolves place names through `/api/geocode`;
`createPlaceSearchService` searches `/api/google/*` and reports when no search key
is configured; `createRouteService` plans routes through `/api/route`.

## Views

`osiris/view` (`src/view/index.js`) describes what the app shows,
independent of how it is shown: a camera (lat, lon, altitude, heading,
pitch), data layers, visual style, map imagery, and an aircraft, military
aircraft or satellite to follow. `createView` builds and bounds one,
`viewToParams` and `viewFromParams` write and read it in the share-link
format the app restores, and `viewUrl` gives the address that opens it. The
style names are the ones share links use; a retired style (`snow`) is read
as `normal`. Ships cannot be followed from a
link yet. An aircraft's `follow` may ask for its cockpit view
(`cockpit: true`); links cannot carry that and open the app following it.

A view can also carry `annotations`, the marks the app's `annotate_map`
action draws (pins, highlights, areas, arrows, routes and labels at a place
name or coordinates). Links carry them in the `an` parameter, and the app
draws them once the link has been restored.

Tools take a view as `VIEW_ARGUMENTS`: an `area` to frame from above, or a
`camera`, plus `layers`, `style`, `map`, `follow` and `annotations`. A
tilted camera over an area looks at its center from behind; camera fields
given with an area override its framing. `resolveViewArguments` turns them
into a view.

### The Osiris panel

`show_in_osiris` names an MCP Apps view (`io.modelcontextprotocol/ui`):
`_meta.ui.resourceUri` is `ui://osiris/globe`, a `text/html;profile=mcp-app`
resource from `createGlobePanelResource({ runtime })` in
`src/tools/globePanel.js`, with the panel's script from
`src/app/globePanelRuntime.js`. Clients that display apps render it inside
the conversation. The panel completes the MCP Apps handshake
(`ui/initialize`, `ui/notifications/initialized`,
`ui/notifications/size-changed`), and for each
`ui/notifications/tool-result` carrying a view it loads the app in inline
embed mode the first time and posts later views to that same app, so the
globe changes without reloading. Its "Open in Osiris" button asks
the host to open the link (`ui/open-link`).

The local MCP server (`server/mcp/server.js`) also answers the tool's former
name, `show_in_gods_eye_view`, as a hidden alias: it is not listed by
`tools/list`, but a `tools/call` with that name runs `show_in_osiris`. The
alias stays for one release so clients configured before the rename keep
working.

Hosts serve panels from their own sites and may refuse other addresses;
Codex, for one, refuses any address on the user's machine. So the panel
never requests the app's server itself. It loads everything from the app's
own paths through `panel_request`, a tool meant for the panel: it is
marked `_meta.ui.visibility: ["app"]`, and each call must carry the key the
MCP server puts in its panel page. Any client can read that page, so the key
keeps the tool from clients that only list it, and is not access control. The
MCP server requests the path from the app's server and returns the response,
compressed and in parts when large.
The same path works in every host. Only
map imagery, tiles and fonts load directly, from the providers the
resource's `csp` lists. `panel_request` refuses Provider Settings
(`/api/setup`), credential and model endpoints (`/api/realtime`,
`/api/openai`), `/mcp` and the development server's internal routes, in any
letter case, encoding or dot suffix.

The panel loads the app's panel build, which `npm run build:panel` writes to
`dist/panel` and the servers serve at `/panel/`: one app script, one
stylesheet, and Cesium's script, which carries its workers and starts them
from memory (`CESIUM_WORKERS`). Files those workers load themselves are
embedded in a prelude the panel runs ahead of them, since a worker's
requests reach the panel page's own site. Rebuild it after changing
the app.

Hosts differ in ways the panel works around, all inside the panel only:
images and stylesheet files arrive as `data:` URLs, since some hosts refuse
`blob:` images; code that needs an https address for the app gets
`GEV_APP_BASE_URL`, since some hosts serve the page from their own scheme;
the globe keeps drawing from a timer when the host reports the panel hidden
and stops animation frames; and 2D canvases are kept in memory
(`willReadFrequently`), since a host that treats the panel as off screen may
drop their GPU contents and show the overlays as black over the globe.

Tools declare a UI resource with `defineTool({ ui: { resourceUri } })`, and
an app-only tool with `ui: { visibility: ['app'] }`;
`createMcpServer({ resources })` serves `resources/list` and
`resources/read`.

### Embed mode

`?embed=1` shows only the globe: clean view, with the HUD, panels, welcome
and setup prompts hidden; provider attribution stays. A page that frames it
changes the view by posting `{ type: 'gev:view', id, view }` to the frame.
The app applies it through its own actions (style, map, exactly the view's
layers, annotations, then the followed entity, retried until its layer has
it, or the camera when nothing is followed or the entity is not there yet,
since a camera flight would end the follow; then cockpit view when asked) and
answers `{ type: 'gev:view-applied', id, ok, steps }` to the origin that
sent the view. It posts `{ type: 'gev:ready' }` once it can take views, and
only its parent page can send them. See `src/app/embed.js`.

No page may frame the app by default: every document keeps
`X-Frame-Options: DENY` and `frame-ancestors 'none'`. Setting
`GEV_EMBED_FRAME_ANCESTORS` lets the pages it names (CSP frame-ancestors
sources, or `*` for any page) frame embed-mode documents only. The MCP Apps
panel loads the app into its own page and needs no framing.

Answers that have something to show include `data.view`: the view that
shows them, with the matching layers on, an area framed from above, and a
single aircraft or satellite followed, plus `url` to open it (null when the
app's address is not configured). `suggestView` in `src/tools/views.js`
builds one.

## The `area` argument

Location-scoped tools take `area` as exactly one of a `place` name, a `bbox`
(`[west, south, east, north]`, crossing the antimeridian when west exceeds
east), or `lat`, `lon` and `radius_km`. Lists default to 25 rows, at most 200,
and report `total`, `returned` and `truncated`.

## MCP

`createMcpServer({ catalog, name, version, instructions, descriptions, decorate })`
implements `initialize`, `ping`, `tools/list` and `tools/call` for protocol
revisions 2025-11-25, 2025-06-18 and 2025-03-26. `descriptions` overrides a
tool's title or description for this surface; `decorate(definition, tool)`
merges extra fields into each listed definition. `createMcpHttpHandler(server)`
returns a `Request`-to-`Response` handler for stateless Streamable HTTP: one
JSON-RPC message per POST, answered with JSON. The host owns routing and any
access control in front of it.

## Voice

Voice offers the catalog's queries next to its app actions.
`toFunctionTools(tools, { exclude })` turns tools into
`{ type: 'function', name, description, parameters }` records, and
`toFunctionOutput(name, result)` turns a result into
`{ ok, tool, summary, data }`, counting images in `images_omitted` instead of
sending them.

The voice session token endpoint takes its tool list as `realtime.tools`.
`realtimeSessionTools(additional)` appends function tools to the app actions,
skipping names an action already uses, so `next_satellite_pass` stays the
action. The standalone server supplies the core queries that
`src/tools/surfaces.js` offers on voice, which leaves out tools that answer
with images, link to the app, or repeat what voice's app actions answer
(aircraft, ships, earthquakes, fires, datacenters, dams and satellites
overhead, which `analyst_query` covers).

In the browser, `initGevVoiceCommands({ toolCatalog })` takes a function that
resolves a catalog. App action names go to the action runner; other names the
catalog has go to `catalog.call` with the call's abort signal. The standalone
entry composes the catalog with `createToolServices` over the page's fetch and
loads it the first time voice calls a query.

## Running locally

Start the app (`npm run dev` or `npm run preview`), then register the stdio
server with an MCP client, for example Claude Code:

```bash
claude mcp add osiris -- npm --prefix /path/to/osiris run --silent mcp
```

`npm run mcp -- --api-base http://localhost:4173` selects another server.

`--edition poseidon` serves the sea edition instead: the server is named
`poseidon`, offers the [sea tools](#sea-tools-poseidon) with
`show_in_poseidon`, and reads the Poseidon app (`npm run poseidon`) on port
4180, or on the port `POSEIDON_PORT` names in the environment or in `.env`,
unless `--api-base` gives an address. `npm run poseidon:mcp` is that command:

```bash
claude mcp add poseidon -- npm --prefix /path/to/osiris run --silent poseidon:mcp
```

An edition that does not exist is refused. The flag is applied before the
server's modules load, because the layer registry lists the sea layers only
in a process started as the sea edition; `GEV_EDITION=poseidon` in the
environment does the same. The Poseidon development server's `/mcp` route
serves the same tools.

The development and preview servers also serve the same tools over HTTP at
`/mcp`, for clients that connect by URL:

```bash
claude mcp add --transport http osiris http://localhost:4173/mcp
```

The route accepts only requests from this machine that name a loopback host
on the port they reached and, when a browser sends an `Origin`, come from
that same host. It refuses requests a proxy forwarded and refuses all
requests while launcher sharing is on. This is local transport safety, not
authentication. The
local server's tools request the app's `/api` routes and the public feeds
the sources already use. The panel's `panel_request` also requests the app's
own files and data routes for the panel: it requires the key in the panel's
page, and refuses Provider Settings, credential and model endpoints, `/mcp`
and the development server's internal routes. See SECURITY.md.

## Tools

| Tool                  | Reads         | Returns                                                       |
| --------------------- | ------------- | ------------------------------------------------------------- |
| `get_earthquakes`     | `earthquakes` | USGS M2.5+ events in the last 24 hours, strongest first        |
| `get_active_fires`    | `fires`       | NASA FIRMS detections in an area, highest radiative power first |
| `get_recent_launches` | `launches`    | Launch Library 2 launches in the last 30 days, newest first    |
| `aircraft_in_area`    | `aircraft`    | Aircraft in an area, nearest first; `military: true` reads the `military` feed; `group_by` and `stats` count and summarize every match |
| `find_aircraft`       | `aircraft`    | Aircraft anywhere by callsign, ICAO address or registration    |
| `get_aircraft_track`  | `aircraft`    | Recent positions of one aircraft, thinned to 200 points        |
| `get_aircraft_info`   | `aircraft`    | Aircraft type and registration, and flight route, from adsbdb  |
| `vessels_in_area` | `vessels` | Ships reported by AIS in an area, nearest first, optionally by type or by `category` (`commercial`, `recreational`, `fishing`, `service`, `government`, or one kind such as `tanker`); `group_by` (type, category or destination) and `stats` count and summarize every match |
| `find_vessel` | `vessels` | Ships anywhere by MMSI, IMO number or name |
| `get_vessel_track` | `vessels` | Recent positions of one ship, thinned to 200 points |
| `next_satellite_pass` | `satellites` | Next pass over a place or point (default the ISS), with naked-eye visibility |
| `satellites_overhead` | `satellites` | Satellites in a CelesTrak group above a place or point now, highest first |
| `find_cctv_cameras` | `cctv` | Public cameras in an area, nearest first |
| `get_cctv_snapshot` | `cctv` | An image from one camera, returned as image content; Street View fallbacks are labelled historical |
| `find_alpr_cameras` | `alpr` | OpenStreetMap-mapped license plate readers in a US/Canadian area up to 3° |
| `find_radio_stations` | `radio` | Radio Browser stations by area and/or search terms, with stream URLs |
| `search_places` | `placeSearch` | Points of interest matching a query within an area (Google Places) |
| `places_nearby` | `placeSearch` | Notable places around a place or point (Google Places) |
| `plan_route` | `routing` | Walking, driving or cycling route over OpenStreetMap, with a simplified path |
| `get_bike_share` | `bikeshare` | Live GBFS stations in an area, with bikes and docks available |
| `get_transit_vehicles` | `transit` | Live GTFS-Realtime vehicle positions in an area, optionally one route |
| `get_traffic_flow` | `traffic` | TomTom flow in a city-sized area: speed vs free flow, congested and closed road |
| `get_weather` | `weather` | Current conditions at a place or point |
| `get_weather_map` | `weatherMaps` | The latest NOAA radar, satellite or lightning map image over an area |
| `get_wind` | `wind` | GFS or IFS model wind 10 m above ground at a location |
| `get_recent_imagery` | `imagery` | The most recent clear Landsat/Sentinel-2 image of an area (VIIRS fallback) |
| `find_submarine_cables` | `cables` | TeleGeography cables and landing points by area or name (CC BY-NC-SA 3.0) |
| `find_infrastructure` | `infrastructure` | OpenStreetMap datacenters or dams in an area, nearest first (ODbL) |
| `get_bhote_koshi_flood` | `events` | The 2026 Bhote Koshi flood: evidence trail in story order, flood path and imagery dates (CC BY-NC 4.0) |
| `get_regional_brief` | `regional` | What and where a location is, its weather and recent headlines |
| `get_cyclones` | `cyclones` | Active NHC/CPHC tropical cyclones, optionally in an area |
| `get_fire_perimeters` | `perimeters` | Mapped WFIGS wildfire perimeters in an area, largest first |
| `get_incidents` | `incidents` | Live police, fire, EMS and traffic incidents from public agency feeds (CHP CAD, DataSF, LAFD, CAL FIRE, Nevada 511) in the LIVE OPS regions, newest first; by region, area and type |
| `live_ops_region` | `liveOps` | One LIVE OPS region (Los Angeles, Sonoma County, San Francisco Bay Area, Las Vegas): its cameras, live incidents and latest headlines, with the view that opens it (cameras, incidents, traffic and live transit on) |
| `get_alerts` | `alerts` | Official alerts in the LIVE OPS regions, worst first: NWS warnings and advisories, CAL FIRE, Caltrans closures, FAA airport status, AirNow air quality, transit service alerts and agency bulletins; by area or region, kind and minimum severity, with each feed's state |
| `get_airport_status` | `alerts` | FAA closures and restrictions, ground stops, ground delay programs and delays for airport codes, an area or a region (default: the regions' airports) |
| `find_live_streams` | `streams` | Public live streams and webcams with a place on the map (curated 24/7 cameras, YouTube live discovery and Windy webcams when keyed, scanner directories as links) in the LIVE OPS regions; by region, area, kind and source |
| `get_terrain_height` | `terrain` | Ground, geoid and ellipsoid heights at up to 20 points; the ground is 0 over the sea |
| `find_military_installations` | `installations` | OpenStreetMap military sites in an area of at most 10° per side |
| `get_map_features` | `features` | Administrative areas, named places or monuments at a location (needs Overpass) |
| `situation_brief` | `weather` | Weather, earthquakes, fires, aircraft, ships and cyclones for an area, by section |
| `military_awareness` | `military` | Military and other aircraft, ships and military installations within 250 km of a point, by section |
| `get_hud_caption` | `weather`, `summary` | The app's heads-up display caption for an area |
| `show_in_osiris` | `app` | A view in Osiris: the live panel in clients with MCP Apps, and a link everywhere; takes another answer's view or an area or camera, layers, style, map, marks and something to follow |
| `panel_request` | `app` | Panel only: loads a path from the app's server for the Osiris panel |

## Sea tools (Poseidon)

Poseidon, the sea edition, offers the tools below in place of the table
above, with the Core tools that answer about the sea: `vessels_in_area`,
`find_vessel`, `get_vessel_track`, `find_submarine_cables`, `get_cyclones`,
`get_earthquakes`, `get_weather_map`, `get_recent_imagery`,
`get_terrain_height` and `panel_request`. They are Core's own but for
`get_cyclones`, which here names the basins it covers (the Atlantic and the
eastern and central North Pacific) and points to `get_marine_hazards` for the
others. `toolsForEdition({ edition })` in `src/tools/index.js` gives an
edition's list. The edition defaults to the one the process runs
(`activeEdition()` in `src/edition/index.js`), and the default edition's list
is `coreTools` itself, so nothing changes there.

The sea tools read the `marine` service, the sea layers' source
(`createMarineSource`) over `/api/marine/<dataset>`. A tool names sea layers,
and the layer catalog (`src/layers/marine/catalog.js`) names the datasets
behind each layer and how their repeats merge, so a dataset added to a layer
reaches the tool that reads it. Rows carry `id`, `name`, `kind`, `lat`, `lon`,
`distance_km` when there is an area, the fields their source records, `source`
and `url`. `data.view` turns the matching `sea-*` layers on.

An answer tells none from not known. `sources` lists every dataset asked with
its count and time, or why it gave nothing, and the summary names the ones that
did not answer. A dataset is waited for thirty seconds, and one that only adds
to an answer (one hazard list of several, the stations near a point) for eight.
When something is missing, a count of nothing is `total: null`, and any other
is the least there can be (`total_is_minimum: true`, "at least" in the
summary). A source may also be marked `stale` (a saved copy, because the feed
did not answer), `refreshing` (a copy more than three hours old while a newer
one is fetched), `partial` (some of its own sources did not answer),
`truncated` (the area holds more than one answer does: ask for a smaller one)
or `part_of_area` (one side of the antimeridian did not answer).

In this edition the names of more than 200 waters are looked up before the
geocoder is asked, which knows many of them as a point or not at all: oceans,
seas, gulfs, bays, straits, channels and canals, with their other names
(`src/tools/seaGazetteer.js`). Their boxes are approximate and the answer says
so: "in the Gulf of Mexico (approximate box)". For any other name, a result
that is only a point or a box all the way round the world is refused with
`invalid_arguments`, asking for a `bbox` or for `lat` and `lon` with
`radius_km`. Tools that show, frame or read one point still take a name that is
a point.

The app looks ships up exactly for one area at a time. `vessels_in_area` waits
a few seconds for the area it asked for; when more ships are still due after
that, the summary says so and `still_arriving` is true. Questions about several
areas asked at once are taken one after another. One that has waited twenty
seconds answers from the positions the app already holds and says that more
ships there are still being looked up. With no ship feed answering at all, the
ships there are unknown, not none.

| Tool | Reads | Returns |
| ---- | ----- | ------- |
| `find_ports` | `marine` | Ports in an area (nearest first), by name or UN/LOCODE, or the busiest worldwide: the NGA World Port Index record joined to IMF PortWatch's yearly cargo ship calls by ship type; `min_harbor_size` keeps the larger harbors |
| `get_chokepoints` | `marine` | IMF PortWatch's maritime chokepoints, busiest first: cargo ship transits on the latest day, the week's average and the change from it, by ship type; plus recent port disruption events; optionally by name |
| `find_offshore_infrastructure` | `marine` | Platforms, drilling rigs and subsea installations, wind farms and turbines, seabed pipelines, and power and telecom cables in an area, nearest first; `kinds` chooses among `platforms`, `wind`, `pipelines` and `cables`; `group_by` counts every match by operator, country or status |
| `find_wrecks` | `marine` | Charted wrecks (UK Hydrographic Office), heritage wrecks and dumped munitions (EMODnet) in an area, nearest first; by kind and name. The charted wrecks answer for an area of at most 30° per side; over a larger one the others still answer and the summary names what is left out |
| `find_undersea_features` | `marine` | GEBCO named seamounts, trenches, ridges, canyons, basins and plateaus, with their depths where the gazetteer records them (fewer than half), by area (nearest first), name or kind; without an area the deepest on record come first |
| `get_buoy_observations` | `marine` | Live NOAA NDBC buoy and coastal station readings in an area, nearest first: waves, wind, pressure, air and water temperature |
| `get_tides` | `marine` | A NOAA CO-OPS station by id, or the station nearest a place or point: live water level above MLLW and the next high and low waters; an IOC gauge's latest level where NOAA has no station; other stations nearby |
| `get_sea_conditions` | `marine` | The modelled sea at a place or point: waves, swell, surface current, sea surface temperature, wind, pressure, visibility and water depth, with the nearest reporting buoy and tide station; with an area, the range across it and where the sea is roughest |
| `get_navigational_warnings` | `marine` | NGA broadcast warnings in force, in an area (nearest first) or everywhere (newest first), by kind (`operations`, `security`, `drifting`, `ice`, `works`, `navaid`, `other`); one that names many places (rigs on station, reported shoals) is one row with up to 12 of them in `places` |
| `get_marine_hazards` | `marine` | What a vessel is warned about, each type as its own list: NWS marine weather warnings, Coast Guard local notices, NGA navigational warnings and tropical cyclones (GDACS) in force now; each US tsunami center's latest bulletin, whatever its age and the area; UKMTO security incidents and NOAA spill responses of the last 90 days or `days` (the two logs go back 365 and 1,095); by area and `types`; five rows a list unless `limit` asks for more |
| `find_sea_features` | `marine` | What any sea feature layer holds, for the layers without a tool of their own (right whale speed zones, routing measures, restricted areas, aids to navigation, lighthouses, marinas, lifeboat stations, icebergs): up to six `layers` at once, by area (nearest first), name (or a military area's use) or kind; a kind none of them draws is refused, with the ones they do |
| `list_sea_layers` | `marine` | The sea layer catalog: each layer's id, name, group, source, what it shows and the kinds it draws, optionally one group |
| `show_in_poseidon` | `app` | A view in Poseidon, as `show_in_osiris` shows one in Osiris, on the same panel; its `layers` are the ones the sea panel lists, and it has nothing to follow |
