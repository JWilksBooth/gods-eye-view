# Poseidon, the sea edition

Poseidon is the sea-only edition of this project: the same globe, engine, sources and tools as Osiris, with a catalog that holds only what happens on, under and beside the sea. It has its own name, mark, palette, home view, welcome card, port and MCP server, and it runs from the same checkout and the same `.env`.

![Poseidon over the North Atlantic: live ships, ports and chokepoints](media/poseidon/01-world.jpg)

"The sea at every level" is its tagline and its brief: the ships on the surface, the cables, pipelines, platforms and wrecks on the seabed, the shape and names of the seafloor, the harbors and marks along the coast, the water itself (waves, currents, temperature, tides, ice) and the weather and warnings above it.

## Start it

```bash
npm ci
npm run poseidon            # dev server on http://localhost:4180
npm run poseidon:build      # production build into dist-poseidon/
npm run poseidon:preview    # serve that build on http://localhost:4180
npm run poseidon:mcp        # MCP server for AI clients (reads the running app)
```

Osiris keeps `npm run dev` on port 4173. The two editions can run side by side: each has its own port, Vite cache and build folder. `POSEIDON_PORT`, in the environment or in `.env`, moves Poseidon's port, and its MCP server follows; `PORT` is left to Osiris.

Everything on the globe works without an API key. Keys you already have in `.env` (Google 3D Tiles, Cesium ion, AISStream) are used the same way Osiris uses them.

## What is on the globe

49 sea layers, plus the Osiris layers that belong at sea (live vessels, submarine cables, cyclone advisories, earthquakes, GNSS integrity, wind, radar, satellite, lightning and recent imagery). The panel groups them like this.

### The layers

#### Vessels

| Layer | What it shows | Source |
|---|---|---|
| Live vessels | Ships reporting over AIS, coloured by what they are: cargo, tanker, passenger, fishing, recreational, tugs and service craft, military and patrol, high-speed craft. | AIS, [several networks](#where-the-positions-come-from) |
| Shipping lanes | The main routes merchant ships follow between the oceans, drawn in three ranks. | Global Shipping Lanes (Benden) |
| Shipping density | Where ships spend their time, averaged from a year of AIS: European seas by kind of vessel, and US waters. | EMODnet (EMSA AIS) · NOAA |

#### Ports & navigation

| Layer | What it shows | Source |
|---|---|---|
| Ports | Every port in the World Port Index: harbor size, depths, facilities and services. | NGA World Port Index |
| Port traffic | Commercial ports ranked by the ships that called there in a year, from AIS. | IMF PortWatch |
| Chokepoints & disruptions | The straits and canals world trade squeezes through, with daily ship transits, and events that have disrupted ports. | IMF PortWatch |
| Marinas | Recreational harbors and their berths (Europe). | EMODnet |
| Lighthouses | Lighthouses of the world with the reach and height of their lights, from Wikidata. | Wikidata |
| Aids to navigation | Every light, buoy, daybeacon and range in the US Coast Guard light list. Zoom in to a harbor or coast to load them. | US Coast Guard · NOAA |
| Traffic lanes & anchorages | Traffic separation schemes, fairways, areas to be avoided, anchorages and pilot boarding areas in US waters. | NOAA Marine Cadastre |
| Seamarks | Buoys, beacons, lights and harbor marks from OpenSeaMap. Zoom in to a coast or harbor to see them. | OpenSeaMap |
| Nautical charts (US) | NOAA electronic navigational charts drawn in paper-chart style: soundings, channels, hazards and aids to navigation in US waters. | NOAA ENC |

#### Undersea & offshore

| Layer | What it shows | Source |
|---|---|---|
| Submarine cables | The world telecom cable map with landing stations. | TeleGeography |
| Power & telecom cables | Charted routes of seabed power interconnectors and telecom cables from national hydrographic offices (Europe). The Submarine Cables layer shows the world’s telecom systems. | EMODnet |
| Seabed pipelines | Oil, gas and service pipelines on the seabed: Europe, the UK and Norwegian shelves and the US Gulf and Pacific. | EMODnet · BOEM · NSTA · Sodir |
| Offshore platforms | Oil and gas platforms, floating production units, subsea installations and mobile drilling rigs. | EMODnet · BOEM · NSTA · Sodir · NGA |
| Offshore wind | Offshore wind farms, lease areas and individual turbines. | EMODnet · BOEM · Marine Cadastre |
| Wrecks & seabed hazards | Charted shipwrecks worldwide, protected heritage wrecks and dumped munitions. | UKHO · EMODnet · OSPAR |
| Famous shipwrecks | Shipwrecks with a Wikipedia article, coloured by the age they were lost in. The best known are labelled first. | Wikidata |

#### Ocean

| Layer | What it shows | Source |
|---|---|---|
| Sea probe | Click anywhere on the water for the depth below and the waves, swell, current, sea temperature and wind at that point. | Open-Meteo · NOAA NCEI |
| Sea state | Wave height, swell, surface current and sea temperature from ocean models, sampled across the view. | Open-Meteo marine |
| Buoys & coastal stations | Live wind, waves, pressure and water temperature from moored buoys, coastal stations and tsunami buoys. | NOAA NDBC |
| Ocean observing network | Every drifting buoy, mooring, ship, float and ice buoy that reported from the ocean in the last six hours. | NOAA OSMC |
| Tide stations | Tide gauges around the world. Select a US station for its live level and the next high and low waters. | NOAA CO-OPS · IOC |
| Sea surface temperature | Yesterday’s sea surface temperature at 1 km from the multi-sensor MUR analysis. | NASA GIBS · MUR |
| Temperature anomaly | How far the sea surface is from its normal temperature for the date: marine heatwaves show red. | NASA GIBS · MUR |
| Ocean currents | Surface current speed and direction from the Copernicus global ocean forecast. | Copernicus Marine |
| Wave height | Significant wave height across every ocean from the Copernicus global wave forecast. | Copernicus Marine |
| Sea surface height | The height of the sea surface above the geoid: eddies, gyres and the paths of the great currents. | Copernicus Marine |
| Salinity | Surface salinity: fresh river plumes and melt water against the salty subtropical gyres. | Copernicus Marine |
| Chlorophyll | Phytoplankton at the sea surface from NASA’s PACE satellite: blooms, upwelling and river plumes. | NASA GIBS · PACE |
| Sea ice | Yesterday’s sea ice concentration around both poles. | NASA GIBS · MUR |
| Giant icebergs | The named Antarctic icebergs the US National Ice Center tracks by satellite, with their size and last fixed position. | US National Ice Center |
| Marine life sightings | Where whales, sharks, turtles, seals, seabirds and corals have been recorded, from every dataset shared through GBIF. | GBIF |

#### Seafloor

| Layer | What it shows | Source |
|---|---|---|
| Bathymetry | Shaded relief of the whole ocean floor from the GEBCO grid: trenches, ridges and shelves. | GEBCO · NOAA NCEI |
| Depth contours | Labelled depth contours of the ocean floor. | GEBCO · NOAA NCEI |
| Seafloor features | Named seamounts, ridges, trenches, canyons and basins of the deep ocean. | GEBCO Gazetteer |

#### Hazards & safety

| Layer | What it shows | Source |
|---|---|---|
| Navigational warnings | In-force broadcast warnings to mariners: rocket and gunnery areas, drifting hazards, cable and survey work, failed lights and buoys. | NGA Maritime Safety |
| Local notices to mariners (US) | What the US Coast Guard is telling mariners now: wrecks and shoaling, dredging and construction, safety zones, rocket launch areas, bridge work, and lights and buoys that are missing, damaged or dark. Zoom in to a coast to load them. | US Coast Guard |
| Marine weather warnings (US) | Gale, storm and small craft warnings, hazardous seas, high surf and coastal flood alerts in force over US coastal waters. Select one for what the forecasters expect. | NOAA National Weather Service |
| Security incidents | Attacks, hijackings, boardings and suspicious approaches reported by merchant ships to UK Maritime Trade Operations in the last year. | UKMTO |
| Cyclone advisories | Official Atlantic and eastern/central Pacific advisories: track, cone, watches and warnings. | NOAA NHC / CPHC |
| Cyclones worldwide | Every current tropical cyclone in every ocean basin: its centre, track, forecast cone and the areas inside each wind speed. | GDACS |
| Storm surge forecast | How far wind and pressure are pushing the sea above or below the tide along every coast, from the Canadian global storm surge forecast. | Environment and Climate Change Canada |
| Tsunami bulletins | The latest messages from the US National and Pacific tsunami warning centers. | NOAA tsunami warning centers |
| Earthquakes | Recent quakes, the trigger for most tsunami bulletins. | USGS |
| Spill responses | Oil and chemical spills, sinkings and groundings NOAA responded to in the last three years. | NOAA IncidentNews |
| Military & danger areas | Charted military exercise, firing and submarine practice areas in European seas, and danger zones and restricted areas in US waters. | EMODnet · NOAA |
| Whale speed zones (US) | Where vessels are asked or required to slow to 10 knots for North Atlantic right whales, and the buoys listening for their calls. | NOAA Fisheries |
| Lifeboat stations | The RNLI lifeboat stations around the coasts of the UK and Ireland and the boats they launch. | RNLI |
| GNSS integrity | Where satellite navigation is being jammed or spoofed, inferred from aircraft. | adsb.lol derived |

#### Marine weather

| Layer | What it shows | Source |
|---|---|---|
| Wind | Animated global wind field. | NOAA GFS / ECMWF |
| Weather radar | Observed precipitation. | NOAA nowCOAST |
| Weather satellite | Cloud imagery. | NOAA nowCOAST |
| Lightning | Lightning density. | NOAA nowCOAST |

#### Boundaries & names

| Layer | What it shows | Source |
|---|---|---|
| Maritime boundaries | Exclusive economic zone limits, territorial seas at 12 nautical miles and the high seas. | Marine Regions |
| Marine protected areas | Marine and coastal protected areas from the World Database on Protected Areas. The service draws slowly over crowded coasts. | Protected Planet (UNEP-WCMC, IUCN) |
| Ocean place names | Names of seas, straits, basins and coasts, with depth soundings as you zoom in. | Esri Ocean Reference |

#### Imagery

| Layer | What it shows | Source |
|---|---|---|
| Recent imagery | Daily satellite imagery of any coast or sea. | NASA GIBS |

Layers marked (US) or described as European cover those waters only, because that is where the open data is. Everything else is worldwide.

### Reading a feature

Select anything on the map for its card: up to nine lines of what the source says about it, then the source's name and the position. Selecting the card opens the record at its source. Cards are deliberately short so they fit between the HUD's panels; long text wraps to at most three lines.

Three kinds of layer behave differently from a plain overlay:

- **Zoom-scoped layers** (aids to navigation, pipelines, seabed cables, wrecks, local notices, traffic lanes, military areas) hold too many records to draw for the whole world. They say "Zoom in to load this layer" until the view is regional, then load what is in view and reload when the camera settles somewhere new. Sea state instead samples its models across whatever is in view, more finely as you zoom in.
- **The sea probe** answers for one point: turn it on and select any spot of water for the depth below it and the waves, swell, current, sea temperature and wind there, with the highest waves expected in the next 24 hours.
- **Layers with live detail** (US tide stations, US marine weather warnings) fetch more when you select a feature: the next high and low waters, or what the forecasters expect and for which waters.

Where two sources describe the same thing (a US tide gauge that NOAA and the IOC both list, a North Sea platform in both the national and the European register), the national record is drawn and the duplicate dropped, and the card's last line names the source that record came from.

### Live vessels

Live vessels come from AIS, the position reports ships broadcast over VHF radio. Each vessel is a chevron pointing where it is heading, colored by what it is:

| Category | Filter group | What it takes in |
| --- | --- | --- |
| Cargo | Commercial | Container ships, bulk carriers, general cargo |
| Tanker | Commercial | Oil, chemical and gas tankers |
| Passenger | Commercial | Ferries and cruise ships |
| High-speed craft | Commercial | Fast ferries and other high-speed craft |
| Fishing | Fishing | Fishing vessels and trawlers |
| Recreational | Recreational | Sailing yachts and pleasure craft, and Class B vessels that report no type |
| Tugs & service | Service | Tugs, pilot boats, supply vessels, dredgers, tenders, dive and anti-pollution craft |
| Military & patrol | Government | Naval ships, coast guard, law enforcement, search and rescue |
| Other / unknown | Other | Everything else, and Class A vessels that report no type |

The vessel row in the panel has one switch per group (Commercial, Fishing, Recreational, Service, Government, Other). Switching a group off hides its vessels on the map and takes them out of the row's count; the legend under the row keeps counting every vessel received, and a note says how many the filter hides. Recreational craft mostly carry Class B transponders, which report less often and with less power than the Class A sets on commercial ships, so they appear near the coast and near receivers rather than mid-ocean.

Select a vessel for its card: type, speed and heading; what it is doing in words (under way, at anchor, moored, engaged in fishing and so on); length, beam and draught; call sign and AIS class; destination and ETA; MMSI and the time of the position; and the feed it was heard through. A selected vessel stays pinned and shows the track the server has recorded for it since it started.

#### Where the positions come from

Poseidon runs every vessel source that needs no key, and adds the keyed ones when their settings are in `.env`. A ship heard by two sources is one vessel on the map: the newest exact position wins, and a coarse position never replaces an exact one.

| Source (`AIS_SOURCES` id) | What it covers | Needs | Terms |
| --- | --- | --- | --- |
| **Open Waters** (`openwaters`) | A worldwide community network that also relays AISHub, aisstream.io, BarentsWatch and Digitraffic. The world picture is read from its map tiles about once a minute: positions rounded to roughly a kilometre, crowded water thinned. Once the view is regional the area in view (up to about 10 by 10 degrees around its centre) is asked for exactly, with each vessel's full details: within a few seconds of arriving there, then every ten seconds. | Nothing | **Non-commercial use only.** From 1 February 2027 it asks clients like this one for a contact in the User-Agent: see `AIS_CONTACT` below |
| **Digitraffic** (`digitraffic`) | The Finnish coastal network: the Gulf of Finland, the Archipelago Sea and the Gulf of Bothnia. Class A only, and the provider leaves fishing vessels out | Nothing | CC BY 4.0 |
| **Ferries** (`ferries`) | Washington State Ferries (Puget Sound) and Entur (ferries all along Norway), from the operators' own feeds | Nothing | Public feeds; read the operators' terms before reusing the data |
| **AISStream** (`aisstream`) | Worldwide terrestrial AIS over a websocket | `AISSTREAM_API_KEY` (free) | **The service closes on 31 December 2026** |
| **BarentsWatch** (`barentswatch`) | The Norwegian Coastal Administration's shore, offshore and satellite receivers over the Norwegian economic zone | `BARENTSWATCH_CLIENT_ID` and `BARENTSWATCH_CLIENT_SECRET` (free registration at barentswatch.no) | NLOD |
| **NMEA receiver** (`nmea`) | Whatever your own AIS receiver hears, read as `!AIVDM` sentences over TCP or UDP | `AIS_NMEA_SOURCES` | Yours |

Unset, `AIS_SOURCES` means `aisstream,openwaters,digitraffic,ferries` in Poseidon, plus `nmea` and `barentswatch` when they are configured. Osiris runs `aisstream` only, as before. The extra sources start with the first request for vessels from this app (its page, or an AI client reading from it) and stop when the server closes or this app has not asked for half an hour; another website's page cannot set them going.

```bash
# .env
AIS_SOURCES=openwaters,digitraffic,ferries   # pick the sources yourself
AIS_CONTACT=https://example.org/about        # sent to openwaters.io with every request; unset sends nothing about you
AIS_NMEA_SOURCES=tcp://192.168.1.50:10110    # your receiver; udp://0.0.0.0:10110 listens instead
BARENTSWATCH_CLIENT_ID=...
BARENTSWATCH_CLIENT_SECRET=...
```

`GET /api/vessels` answers with the same rows as before and adds `sources`, one line per source with its state (`live`, `connecting`, `failing`, `unconfigured`, `idle`), its last error and, for every source but AISStream, how many vessels it is holding. Each row's `source` names the feed it came from.

How quickly ships appear: the globe fills in over the first minute after a start. Fly somewhere and the ships there appear within a few seconds of the camera coming to rest; while you stay, they are refreshed about every twelve seconds, and the world once a minute. (The answer's `askAgainMs` is how the server says that more is on its way. The AI tools wait a few seconds for an area that is still being looked up, too, and say so when ships are still arriving after that. The exact look-up follows one area at a time, so they take questions about several areas asked at once one after another.) Poseidon draws up to 30,000 vessels, where Osiris draws 12,000: the ones in the area you are looking at first, then the most recently heard. Set `VITE_AIS_LIVE_MAX_ROWS` in `.env` to draw fewer on a slower machine.

What to expect: with no key at all, coverage is good along the coasts of Europe, North America and East Asia and thin in mid-ocean and around much of Africa and South America, because every source here listens from shore. No free feed carries satellite AIS for the open ocean.

## Talking to it

The voice agent and the HUD summary know which edition they are in: in Poseidon they describe themselves as a maritime watch, answer from the sea layers and steer by sea names.

AI clients reach Poseidon through its own MCP server:

```bash
npm run poseidon            # leave the app running: the tools read from it
claude mcp add poseidon -- npm --prefix /path/to/osiris run --silent poseidon:mcp
```

The server is called `poseidon` and can be registered beside `osiris`. It reads the app on port 4180, or on `POSEIDON_PORT`; `--api-base http://host:port` names any other address. Clients that connect by URL use `http://localhost:4180/mcp` while the app runs.

| Ask about | Tools |
| --- | --- |
| Ships | `vessels_in_area` (by type or category, with counts), `find_vessel`, `get_vessel_track` |
| Ports and trade | `find_ports`, `get_chokepoints` |
| What is under the sea | `find_offshore_infrastructure`, `find_submarine_cables`, `find_wrecks`, `find_undersea_features`; `get_sea_conditions` for the depth at a point |
| The water | `get_sea_conditions`, `get_buoy_observations`, `get_tides` |
| Warnings | `get_marine_hazards` (every kind at once), `get_navigational_warnings`, `get_cyclones` (the Atlantic and the eastern and central North Pacific), `get_earthquakes`, `get_weather_map` |
| Anything else on the globe | `find_sea_features` reads any feature layer and `list_sea_layers` names them; `get_recent_imagery` finds recent satellite images; `get_terrain_height` gives the height of land (0 over the sea); `show_in_poseidon` opens an answer on the globe |

Most tools take an area: a place name, a box, or a point with a radius. More than 200 named waters, from the oceans to the straits and canals ships pass through, are known by name, each as an approximate box, and the answer says which water it looked in. A place that turns out to be only a point, or a box all the way round the world, is refused with a request for a box or a radius rather than searched as next to nothing.

The tools tell "none" from "not known". A source that does not answer in time (half a minute, or eight seconds when it only adds to what the others say) is named in the answer; what it would have added is unknown, and a count is then left open or given as "at least".

Every tool only reads. [TOOLS.md](TOOLS.md#sea-tools-poseidon) has the parameters and what each answer holds.

## How it is built

One engine, two editions. An edition is chosen once per process and never changes while it runs.

| Piece | Where | What it does |
| --- | --- | --- |
| Edition data | `src/edition/index.js` | Name, wordmark, tagline, palette, port, MCP name, HUD wording. `activeEdition()`, `isSeaEdition()`. Portable: no DOM, no Cesium. |
| Build side | `build/edition.js`, `vite.poseidon.config.js` | Sets `GEV_EDITION=poseidon`, rewrites the document (title, icons, wordmark, `data-edition` on `<html>`), adds `src/ui/styles/poseidon.css`, swaps the welcome template. |
| Sea datasets | `server/providers/marine.js`, `server/providers/marine/` | `GET /api/marine/<dataset>`: one adapter per public feed, normalized to one feature record and cached on its own cadence. |
| Sea layers | `src/layers/marine/` | `catalog.js` describes every layer as data; `featureLayer.js` and `imageryLayer.js` draw any descriptor; `panel.js` orders the panel. |
| Registration | `src/app/layers/marine.js`, `src/app/constructCatalog.js` | Sea layers are constructed only in the sea edition. Osiris builds none of them. |
| Credits | `src/data/seaDataCredits.js` | The attribution popover's sea entries. |
| Share links | `SEA_LAYER_STATE_TOKENS` in `src/data/layerState.js` | Two-character tokens for sea layers, kept apart from the shared ledger. |

### The marine API

```text
GET /api/marine                          every dataset: label, attribution, cadence, last fetch, count, error
GET /api/marine/<dataset>                a whole-world dataset
GET /api/marine/<dataset>?bbox=w,s,e,n   the part of it inside a box
GET /api/marine/sea-point?lat=..&lon=..  the sea at one point
GET /api/marine/coops-station?id=..      one NOAA tide station
GET /api/marine/nws-alert?id=..&lat=..&lon=..  one marine alert's own words, for the place it was drawn at
```

Five datasets answer only for a box: `ukho-wrecks`, `boem-pipelines` and `nsta-pipelines` (at most 30 degrees a side), `us-aids-to-navigation` (at most 4) and `sea-state`, which samples any box. Across the 180 degree meridian a whole-world dataset takes a box whose west edge lies east of its east edge (`170,-20,-170,-10`) and `sea-state` one whose east edge runs past 180 (`170,-20,190,-10`); the other four need a request for each side. A box that cannot be read, a missing one where it is needed, and one that is too large are answered with 400 and a code (`bbox_invalid`, `bbox_required`, `bbox_too_large`), never with the whole world.

An answer is `{dataset, label, attribution, refreshMs, fetchedAt, stale, ok, error, meta, features}`. Every feature has the same shape whichever feed it came from:

```json
{
  "id": "iceberg:A81",
  "kind": "giant",
  "name": "Iceberg A81",
  "lat": -52.65,
  "lon": -37.39,
  "time": 1797552000000,
  "url": "https://usicecenter.gov/Products/AntarcIcebergs",
  "props": { "lengthNm": 28, "widthNm": 25, "areaKm2": 1151.47 }
}
```

Lines and areas add `geometry: {type: "lines", paths}` or `{type: "areas", rings}`. A feed that fails keeps serving its last good answer marked `stale`, and the layer row says so. A refresh belongs to the cache, not to the request that started it: a browser that navigates away does not cancel a download the next visitor needs.

Three marks appear only when they are true. `partial`: some of the dataset's sources did not answer, and what is there is real. `refreshing`: a newer answer is still being fetched, and this is the one in hand. `meta.truncated`: the box holds more than one answer does (6,000 wrecks or marks, the 2,500 longest pipelines), so a smaller box shows more. A load that suddenly holds nothing does not replace what is in hand, nor does a partial one while the whole answer is recent. Where the sources can be told apart (tsunami centers, weather warnings, broadcast warnings, Coast Guard notices), the news of one is served at once beside what the silent one said last. A host that answers "too many requests" is asked nothing more, by any dataset, for as long as it says, fifteen minutes at most.

Requests to the feeds identify themselves as `poseidon-marine/1.0` and carry nothing about you or your machine.

### The datasets

52 adapters. "Refreshed" is how long an answer is served before the feed is asked again.

| Dataset | Feed | Refreshed |
|---|---|---|
| `nga-wpi` | NGA World Port Index (Pub 150) | 7 d |
| `portwatch-ports` | IMF PortWatch (UN Global Platform; AIS-derived) | 1 d |
| `portwatch-chokepoints` | IMF PortWatch (UN Global Platform; AIS-derived) | 6 h |
| `portwatch-disruptions` | IMF PortWatch · GDACS | 3 h |
| `emodnet-marinas` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `shipping-lanes` | Benden, P. (2022) Global Shipping Lanes (CC BY 4.0) | 90 d |
| `wikidata-lighthouses` | Wikidata (CC0) | 30 d |
| `us-aids-to-navigation` | US Coast Guard Light List via NOAA Office for Coastal Management, Marine Cadastre | 7 d |
| `us-routing-measures` | NOAA Office for Coastal Management, Marine Cadastre | 14 d |
| `us-anchorages` | NOAA Office for Coastal Management, Marine Cadastre | 14 d |
| `us-pilot-boarding` | NOAA Office for Coastal Management, Marine Cadastre | 14 d |
| `rnli-lifeboat-stations` | RNLI Open Data | 30 d |
| `emodnet-platforms` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `boem-platforms` | US BOEM / BSEE | 7 d |
| `nsta-surface` | UK North Sea Transition Authority (OGL v3) | 7 d |
| `sodir-facilities` | Norwegian Offshore Directorate (NLOD) | 7 d |
| `nga-modu` | NGA Maritime Safety Information | 1 d |
| `emodnet-wind-farms` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `us-wind-turbines` | NOAA / BOEM Marine Cadastre | 7 d |
| `us-wind-leases` | US BOEM | 7 d |
| `emodnet-pipelines` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `boem-pipelines` | US BOEM / BSEE | 7 d |
| `nsta-pipelines` | UK North Sea Transition Authority (OGL v3) | 7 d |
| `sodir-pipelines` | Norwegian Offshore Directorate (NLOD) | 7 d |
| `emodnet-telecom-cables` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `emodnet-power-cables` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `ukho-wrecks` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `emodnet-heritage-wrecks` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `emodnet-munitions` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `wikidata-wrecks` | Wikidata (CC0) | 30 d |
| `emodnet-military-areas` | EMODnet Human Activities (CC BY 4.0) | 7 d |
| `us-danger-zones` | NOAA Office for Coastal Management, Marine Cadastre | 14 d |
| `gebco-undersea-features` | GEBCO Gazetteer of Undersea Feature Names (IHO-IOC) | 30 d |
| `ndbc-buoys` | NOAA National Data Buoy Center | 10 min |
| `coops-stations` | NOAA Center for Operational Oceanographic Products and Services | 1 d |
| `coops-station` | NOAA Center for Operational Oceanographic Products and Services | 6 min |
| `ioc-sea-level` | IOC Sea Level Station Monitoring Facility, VLIZ (non-commercial use) | 15 min |
| `osmc-platforms` | NOAA Observing System Monitoring Center (CC0) | 20 min |
| `usnic-icebergs` | U.S. National Ice Center | 12 h |
| `sea-state` | Open-Meteo marine models (CC BY 4.0) | 30 min |
| `sea-point` | Open-Meteo marine models (CC BY 4.0) · NOAA NCEI global relief | 20 min |
| `nws-marine-hazards` | NOAA National Weather Service | 5 min |
| `nws-alert` | NOAA National Weather Service | 5 min |
| `uscg-local-notices` | US Coast Guard Navigation Center | 30 min |
| `noaa-whale-slow-zones` | NOAA Fisheries (not for navigational purposes) | 30 min |
| `noaa-whale-seasonal-areas` | NOAA Fisheries (not for navigational purposes) | 12 h |
| `noaa-whale-listening` | NOAA Fisheries · Woods Hole Oceanographic Institution | 15 min |
| `gdacs-cyclones` | GDACS, the Global Disaster Alert and Coordination System (United Nations and European Commission) | 30 min |
| `tsunami-bulletins` | NOAA / NWS tsunami warning centers | 5 min |
| `nga-nav-warnings` | NGA Maritime Safety Information (in-force broadcast warnings) | 1 h |
| `noaa-spill-incidents` | NOAA Office of Response and Restoration | 6 h |
| `ukmto-incidents` | Contains public sector information from UKMTO, licensed under the Open Government Licence v3.0 | 15 min |

## Adding a sea layer

1. **Dataset.** Add an adapter to the matching file in `server/providers/marine/datasets/` (or a new file) and list it in `datasets/index.js`. An adapter is `{id, label, attribution, refreshMs, load({fetchUpstream, signal, args})}` and returns features built with `marineFeature()` from `server/providers/marine/common.js`, or `{features, meta, partial}` when it reads several sources and one of them did not answer. Raise its `version` when the meaning of its features changes: a copy on disk with another version is not read. Make ids with `sourceId()`, which drops a record its source did not identify, and pass the list through `distinctFeatures()` when a source repeats its own numbers: the globe draws one feature per id. A dataset too large for one answer takes a `query(params)` that validates a `bbox` or an id.
2. **Layer.** Describe it in `src/layers/marine/catalog.js`: `id` (starting `sea-`), `name`, `blurb`, `source`, `datasets`, the `kinds` it draws (label, color, size) and the `fields` its card shows. Imagery layers give a tile or WMS template instead of datasets.
3. **Panel.** Add the id to a group in `src/layers/marine/panel.js`. A layer that is not listed does not appear.
4. **Share-link token.** Append the id to `SEA_LAYER_STATE_TOKENS` in `src/data/layerState.js` with the value `nextSeaLayerStateToken()` returns. Sea tokens count down from `zz` and are never reused or reordered; the shared ledger in `src/data/layerStateTokenReservations.json` is not touched.
5. **Credit.** Add the provider to `src/data/seaDataCredits.js` and the licence to `DATA_SOURCES.md`.
6. **Words.** Every label is marked with `msg()`. Run `npm run i18n -- --missing <locale>` and translate the new strings in all ten catalogs. A label whose English already means something else in the app gets its own entry (see `seaLabel` in `featureLayer.js`).
7. **Ownership and tests.** New modules need a row in `scripts/package-boundaries.json`. Adapters are tested against a recorded sample of the feed, never the live one.

## Checking it in a browser

`npm run qa:poseidon` (`scripts/qa-poseidon.mjs`) drives a real Chrome against the running app and the real feeds. From a fresh profile it picks "Ships & ports" on the welcome card, then turns on the ships of a busy strait, the seabed of the North Sea, currents and buoys with the sea probe, and the warnings in force, clicking something in each and reading the card that opens. Last it narrows to a phone and opens every tab. `FAIL` means the app is broken; `WARN` names a feed that was not answering. `QA_BASE_URL` points it at another server, such as `npm run poseidon:preview`. Its pictures are the ones in `docs/media/poseidon/`:

| Picture | Shows |
| --- | --- |
| [01-world.jpg](media/poseidon/01-world.jpg) | The first view: ships, ports and chokepoints around the North Atlantic |
| [02-strait.jpg](media/poseidon/02-strait.jpg) | Ships, harbors and lighthouses in the Dover Strait |
| [03-seabed.jpg](media/poseidon/03-seabed.jpg) | Platforms, pipelines, cables, wind farms and wrecks in the southern North Sea |
| [04-water.jpg](media/poseidon/04-water.jpg) | The Gulf Stream, buoys, and the sea probe's reading at one point |
| [05-warnings.jpg](media/poseidon/05-warnings.jpg) | Navigational warnings, security incidents, cyclones and the storm surge forecast |

## Data and licences

Every feed is a public service. The datasets are read through this app's own server; the imagery layers load their tiles straight from the provider to your browser, as the base maps do. Most are open government data; several are licensed for non-commercial use only, and some may not be redistributed. [DATA_SOURCES.md](../DATA_SOURCES.md#sea-edition-poseidon-sources) lists each one with its terms. None of this is for navigation: charts, notices and warnings shown here are a picture of public data, not an official product.

## Known limits

- Coverage follows the open data. Platforms, pipelines, wind farms and seabed cables are detailed for Europe, the UK, Norway and the US and sparse elsewhere; aids to navigation, routing measures, local notices, marine weather warnings and whale zones are US only.
- Live vessels are what the configured AIS sources hear. See [Where the positions come from](#where-the-positions-come-from) for what each source covers.
- A layer's own switches (vessel categories, hidden kinds, imagery opacity and variant) start over with each page load and are not part of a share link.
- Ocean model layers (waves, currents, salinity, sea surface height) are forecasts, drawn by the provider's own tile service; when that service is slow the layer is slow.
- Marine protected areas draw slowly over crowded coasts: that service renders each tile on request.
