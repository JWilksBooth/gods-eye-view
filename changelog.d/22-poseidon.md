- Add Poseidon, a sea-only edition of the app: `npm run poseidon`, port 4180,
  beside Osiris from the same checkout. 49 sea layers draw 52 public datasets
  through one `/api/marine` route, plus the providers' own map tiles: ports and
  chokepoints, platforms, pipelines, cables and wrecks, bathymetry and seafloor
  names, buoys, tides, currents and sea state, navigational and weather
  warnings, cyclones, spills and security incidents. Live vessels can come from
  six AIS sources there, and in both editions they are colored and filtered by
  category: commercial, fishing, recreational, service, government. AI clients
  get a `poseidon` MCP server with 12 sea tools. Osiris builds none of the sea
  layers. `docs/POSEIDON.md` is the guide (JWilksBooth, #22).
