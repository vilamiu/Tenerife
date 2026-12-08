# Tenerife

Hiking trails and beaches of Tenerife on one map, with my own ratings.

**Live:** https://vilamiu.github.io/Tenerife/

## What it does

- **Trails:** the Cabildo's signposted network (PR-TF, SL-TF, GR and the Teide National Park trails) with distance, highest and lowest point, height difference, natural areas and municipalities. Codes are drawn like the painted waymarks: GR red/white, PR yellow/white, SL green/white. Bike, horse and motor routes are hidden unless switched on.
- **Beaches:** every named beach in OpenStreetMap, with municipality, surface, dogs, lifeguards and wheelchair access where mapped.
- **Map:** one Leaflet map with Terrain (OpenTopoMap) and Streets (OpenStreetMap) backgrounds; tap a line or dot to open it.
- **My rating:** a 1–10 score and notes on every trail and beach, kept in this browser for now.

## Sign-in

Only two Google accounts can open the app, the same two as in Cinema. `data/access.json` holds Cinema's Google client id (both apps live on `https://vilamiu.github.io`, which is the origin Google checks) and the two accounts as salted SHA-256 hashes of their emails, never the emails themselves. Roles as in Cinema: **admin** sees everything; **viewer** browses trails, beaches and the map but has no rating. A sign-in lasts 60 days per device; "Sign out" is in the footer. To change who gets in, run `node tools/access.mjs --client-id <id> --user admin:… --user viewer:…`. Without `data/access.json` the gate is off.

It is a client-side gate: it keeps other people out of the app, but on GitHub Pages the code and the data files (all public open data) can still be downloaded directly. Ratings never leave the device.

## Google Maps

Picnic and beach pages show Google's live place card (photos, reviews), (rating, reviews, photos, hours) through the Places UI Kit, the form Google's EEA terms allow next to a non-Google map. `data/google.json` holds a browser Maps key; it is public by design and protected by its restrictions in Google Cloud: websites `https://vilamiu.github.io/*`, APIs Maps JavaScript API and Places API (New). Place IDs are looked up once per device with a free IDs-only search and cached. Lists show each place's Google score (stars and review count), fetched once and saved on the phone for 30 days (about 200 lookups per phone a month, under Google's 1,000 free); only opening a place loads live Google content.

## Data

`.github/workflows/data.yml` runs every Monday, whenever the data tools change, and on demand (Actions → Update data → Run workflow):

1. `tools/fetch_data.py` downloads OpenStreetMap hiking routes, beaches and municipalities (Overpass API) and the Cabildo's *Itinerarios de la isla de Tenerife* CSV and GeoJSON from datos.tenerife.es.
2. `tools/build_data.py` builds `data/trails.json`, `data/trails.geojson`, `data/beaches.json` and `data/meta.json`, and keeps a copy of the Cabildo CSV in `data/raw/`.

Municipalities come from `data/municipalities.geojson`: OpenStreetMap's boundaries whenever a run downloads them, otherwise the last saved ones (first built from IGN's boundaries with `tools/make_municipalities.mjs`), so a slow OpenStreetMap server can't leave beaches or campsites without a town.

The Cabildo GeoJSON has its values shifted against the field names after the third column, so attributes come from the CSV and only the lines from the GeoJSON. If the Cabildo files can't be downloaded, the last Cabildo-based trail files are kept; with none yet, trails come from OpenStreetMap routes. `data/meta.json` records what each run downloaded and how the Cabildo columns were read.

## Tech

Static site, no build step: `index.html`, `css/app.css`, ES modules in `js/`, Leaflet 1.9.4 in `vendor/`. Before each commit run `python3 tools/stamp.py` so browsers never keep stale code.

## Credits

Trail data © Cabildo de Tenerife, [datos.tenerife.es](https://datos.tenerife.es/) (CC BY 4.0). Beaches, routes and map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Terrain map style © [OpenTopoMap](https://opentopomap.org) (CC-BY-SA). [Leaflet](https://leafletjs.com) (BSD-2-Clause).
