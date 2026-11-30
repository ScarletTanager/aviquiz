# Homepage coverage map

The collection contains a bundled, static SVG with Natural Earth outlines. There
is no tile server, geolocation permission, API key, third-party script or runtime
map request. The map is release planning information, not a species-distribution
map or a guarantee that every hotspot has observations. Existing collection
counts still come from the installed serving catalog.

Current roadmap: North Carolina and Colombia available; Ecuador, Brazil and Peru
coming soon; the Americas, including Central America/Caribbean, planned for public
beta; every country worldwide at general availability. Only the North Carolina
state outline is green, not the entire US. French/Dutch/British territory polygons
in the Americas are included in beta shading without coloring their European
territory. Plans do not imply launch dates.

Update the roadmap colors and localized legend together when new geographies
ship. `scripts/build-coverage-map.py` contains the country/state classification.
Visible and accessible text lives in `locales/{en,es-CO}/page-index.json`.
`pages/partials/coverage-map.html` is embedded during the normal i18n build.
Mobile users can pan the map inside a keyboard-focusable horizontal viewport;
the full coverage legend and text alternative remain readable without panning.

## Outline provenance and regeneration

Source: Natural Earth public-domain data, downloaded November 30, 2026:

- https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson
  SHA-256: `3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb`
- https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_1_states_provinces.geojson
  SHA-256: `0067dec6a2c4f9c7a644bf7a9a46163d8d881595953326d0c67d89934190aefe`

License/terms: https://www.naturalearthdata.com/about/terms-of-use/
The source URLs can change; compare hashes before reproducing this exact geometry.
Outlines are simplified for an illustrative world map, use an equirectangular
projection and omit Antarctica. They are not authoritative political boundaries.

From the repository, with those downloads stored outside Git:

```sh
python3 scripts/build-coverage-map.py \
  --countries /path/to/ne_50m_admin_0_countries.geojson \
  --states /path/to/ne_110m_admin_1_states_provinces.geojson \
  --output pages/partials/coverage-map.html
node scripts/build-worker.mjs
node test-i18n.mjs
```

The generator replaces only the marked geometry within the existing partial.
Commit the generated partial and English/Spanish pages with their source edits.
No dependencies or downloads are needed for normal application builds.
