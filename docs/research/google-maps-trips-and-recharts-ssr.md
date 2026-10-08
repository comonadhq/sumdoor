# R7 — Google Maps feasibility for the trips map + Recharts responsive SSR

**What**: can Google Maps draw the B28 trips map (monochrome per-country choropleth, clustered merchants, globe-like view), what are the cost caps, how do the React wrappers behave under Next 16 Turbopack, and what does Recharts `responsive` render on the server?
**Why**: D33 chose Google Maps over the researched MapLibre stack; B28 and the B15 chart shells cannot be specced until this is settled.
**How**: primary sources only (Google docs, release notes, pricing; npm registry; library source; maintainer comments on GitHub), plus a keyless spike: a Next 16.4.0 (Turbopack) production build with Recharts 3.10.1 and both Maps wrappers, with server HTML inspected and hydration checked in Playwright. All sources read on 2026-10-08.

## Answer

**The flat map is feasible; the globe is not on GA Google.** On a 2D Google map, the Data layer's `setStyle(fn)` styles each country from its properties, `@googlemaps/markerclusterer` clusters `AdvancedMarkerElement`s, and a Map ID with cloud styling (light + dark) gives the monochrome basemap.

The 2D map is Mercator only. Google's only globe, 3D Maps (`gmp-map-3d`), does not fit: GA modes are photoreal satellite/hybrid (roadmap is alpha), it is light-only, it has no Data layer, GeoJSON loader or clustering, and it bills on a separate Pro SKU.

**Cost is £0 in practice.** A single user stays far inside the free cap of 10,000 map loads a month.

**Decision for Nech:**
- **D33 holds for a 2D Mercator trips map.** Drop "globe-like" from B28 or push it into the fog; the MapLibre + OpenFreeMap fallback is needed only if the owner insists on a globe (see Unresolved).
- **Amend D33's library:** use `@vis.gl/react-google-maps`, not `@react-google-maps/api`, which is stale (Finding 7).
- **Change the join key** from `ISO_A3_EH` to `ISO_A2_EH`, and either use Natural Earth 50m or Google's own country boundaries. The 110m file is missing 15 microstates, including Singapore, Hong Kong and Malta.

**Recharts never server-renders the chart.** Recharts 3.x emits no `<svg>` on the server in any sizing mode, `responsive` included: only a sized wrapper `<div>`, with the chart drawn after hydration. Importing it into a Server Component breaks the build. B15 chart shells are therefore `"use client"` islands with a fixed height, which prevents layout shift but gives no server-rendered pixels.

## Findings

1. **The Data layer can style each country.** `loadGeoJson()` loads the polygons, and `setStyle()` accepts a function that reads `feature.getProperty()` and returns `fillColor`/`strokeColor`. `overrideStyle()`/`revertStyle()` handle hover. The Data layer is not deprecated, although KML, Heatmap and Drawing are. ([Data layer](https://developers.google.com/maps/documentation/javascript/datalayer); [deprecations](https://developers.google.com/maps/deprecations), 2026-10-08)
2. **Google's own country boundaries are an alternative** (data-driven styling for boundaries). A `COUNTRY` feature layer keyed by place ID, documented for choropleths, needs a Map ID that "uses the JavaScript vector map" with the layer enabled on a light style (dark styles inherit it). Coverage marks `COUNTRY` for all 15 microstates missing from Natural Earth 110m (SG, HK, MT, BH, MU, MV, AD, MC, BB, SC, LI, SM, VA, MO, GI) and for Kosovo (XK); Western Sahara, Somaliland and Northern Cyprus are not in the coverage table. "Usage of the Text Search (New) API to request place IDs only will incur no charge" (billed separately from Maps JS). ([overview](https://developers.google.com/maps/documentation/javascript/dds-boundaries/overview), [start](https://developers.google.com/maps/documentation/javascript/dds-boundaries/start), [coverage](https://developers.google.com/maps/documentation/javascript/dds-boundaries/coverage), [Places/Geocoding](https://developers.google.com/maps/documentation/javascript/dds-boundaries/dds-use-maps-places-apis), 2026-10-08)
3. **Monochrome basemap and dark mode.** Cloud-based styling covers about 100 feature types. A Map ID holds one light and one dark style, and roadmap supports both. `colorScheme` (LIGHT/DARK/FOLLOW_SYSTEM) "can only be set when the map is initialized", so changing theme means re-creating the map, which is another map load. Google's own docs conflict on whether custom Map ID styles work in dark mode. ([cloud styling](https://developers.google.com/maps/documentation/javascript/cloud-customization), [modes](https://developers.google.com/maps/documentation/javascript/cloud-customization/modes-and-types), [color scheme](https://developers.google.com/maps/documentation/javascript/mapcolorscheme), 2026-10-08)
4. **Clustering.** `@googlemaps/markerclusterer` 2.6.2 works with `AdvancedMarkerElement` and supports a custom renderer. Advanced markers need a Map ID and work on raster and vector maps. The legacy `google.maps.Marker` has been deprecated since February 2024, with no removal date. ([clustering](https://developers.google.com/maps/documentation/javascript/marker-clustering), [advanced markers](https://developers.google.com/maps/documentation/javascript/advanced-markers/overview), 2026-10-08)
5. **There is no globe on the 2D map.** "The API uses the Mercator projection", and imagery is cut at about ±85°. The release notes from 2025 to 2026 contain no globe entry. 3D Maps (`Map3DElement`) went GA on 2025-10-30, but `ROADMAP` mode is alpha-only (3.64.7d, 1 Apr 2026), 3D styles are light-only ("Dark mode isn't supported"; 3D cloud styling was still Preview at GA), polygons must be hand-built as `Polygon3DElement`s (288 outer rings for 110m, spike count), and there is no GeoJSON loader or clustering, only marker `collisionBehavior`. ([coordinates](https://developers.google.com/maps/documentation/javascript/coordinates), [releases](https://developers.google.com/maps/documentation/javascript/releases), [3D reference](https://developers.google.com/maps/documentation/javascript/reference/3d-map), [3D draw](https://developers.google.com/maps/documentation/javascript/reference/3d-map-draw), [3D styling](https://developers.google.com/maps/documentation/javascript/3d/customize-maps), [GA blog](https://mapsplatform.google.com/resources/blog/build-immersive-real-world-map-experiences-3d-maps-now-generally-available-for-web/), 2026-10-08)
6. **Pricing and caps.**
   - **Dynamic Maps** (Essentials): 10,000 free events a month, then US$7.00 per 1,000. The billable event is a "Successful map load … with or without a map ID".
   - **Immersive Maps** (3D, Pro): 5,000 free, then US$7.00 per 1,000.
   - I found no separate SKU for the Data layer, cloud styling, data-driven styling or advanced markers.
   - Default quotas: 30,000 map loads/min per project, 300/min per IP; quotas can be lowered. Budgets do **not** cap spending ("Setting a budget does not automatically cap … usage or spending").
   - EEA terms apply only to EEA billing addresses (not the UK); Maps JavaScript API is not on the changed list.

   ([pricing](https://developers.google.com/maps/billing-and-pricing/pricing), [SKU details](https://developers.google.com/maps/billing-and-pricing/sku-details), [usage](https://developers.google.com/maps/documentation/javascript/usage-and-billing), [manage costs](https://developers.google.com/maps/billing-and-pricing/manage-costs), [EEA FAQ](https://developers.google.com/maps/comms/eea/faq), 2026-10-08)
7. **`@react-google-maps/api` is stale.**
   - Last release 2.20.8 on 2025-12-16; pins `@googlemaps/js-api-loader` 1.16.8 (v2.0.0, a breaking rewrite, shipped 2025-09-29) and `@types/google.maps` 3.58.1.
   - No AdvancedMarker component; its `MarkerF` triggers the `google.maps.Marker` deprecation warning (seen in the spike).
   - Still exports `HeatmapLayer` and `DrawingManager`, decommissioned by Google in May 2026.

   `@vis.gl/react-google-maps` 1.10.1 (2026-09-21) exports `AdvancedMarker`, `ColorScheme`, `RenderingType`, `Map3D`, `useMap` and `useMapsLibrary`. Google lists it on its open-source libraries page; `@react-google-maps/api` is not listed. ([npm registry](https://registry.npmjs.org/@react-google-maps/api), [releases](https://github.com/googlemaps/js-api-loader/releases/tag/v2.0.0), [Google OSS libraries](https://developers.google.com/maps/documentation/javascript/react-map), 2026-10-08)
8. **Both wrappers work under Next 16 Turbopack (spike).** `next build` under Next 16.4.0 (Turbopack is the default bundler) compiled and type-checked both wrappers cleanly. Neither ships `"use client"`, so both must sit in client components; each server-renders only a placeholder `<div>`. Both hydrated and loaded Maps JS 3.66.7, failing only on the missing key (`ApiProjectMapError`). ([Next 16](https://nextjs.org/blog/next-16), 2026-10-08)
9. **Natural Earth 110m does not fit as the join source** (spike analysis of the `master` GeoJSON, last changed 2022-05-13):
   - 110m: 177 features, ~10.7k vertices, 820 KB raw; lacks SGP, HKG, MLT, BHR, MUS, MDV, AND, MCO, BRB, SYC, LIE, SMR, VAT, MAC, GIB.
   - `ISO_A3_EH` is `-99` for N. Cyprus, Somaliland and Kosovo; Kosovo has `ISO_A2_EH = XK`.
   - 50m: 242 features, ~99.6k vertices, 3.0 MB raw; lacks only GIB. `ISO_A3_EH = -99` for Somaliland, Kosovo, N. Cyprus and Siachen Glacier. Public domain, no attribution needed.

   ([NE repo](https://github.com/nvkelso/natural-earth-vector/tree/master/geojson), [terms](https://www.naturalearthdata.com/about/terms-of-use/), 2026-10-08)
10. **Recharts 3.10.1 server output.** Prerendered HTML from Next 16.4 contained **no `<svg>`** in any mode: numeric `width`/`height`; `responsive` with `style={{width:'100%',height:300}}`; `responsive width="100%" height={300}`; `ResponsiveContainer` with and without `initialDimension`. Only empty sized wrapper divs were emitted: `<div class="recharts-wrapper" style="…width:100%;height:300px">` for numeric, `responsive` and `ResponsiveContainer`+`initialDimension`; `ResponsiveContainer` without `initialDimension` emits only `.recharts-responsive-container` around a zero-size inner `<div>` (no `.recharts-wrapper`). In the source, `ReportChartSize` dispatches the size inside `useEffect` and `MainChartSurface` returns `null` until the size is positive. After hydration the SVG drew at container size (800×300, 1200×300), with no console errors. A maintainer says SSR "has never been explicitly supported" (#5997, still open). Importing Recharts in a Server Component failed the build with `createContext is not a function`. ([`responsive` guide](https://recharts.github.io/en-US/guide/sizes/), [v3.3.0](https://github.com/recharts/recharts/releases/tag/v3.3.0), [#5997](https://github.com/recharts/recharts/issues/5997), [#6139](https://github.com/recharts/recharts/issues/6139), 2026-10-08)
11. **shadcn's ChartContainer** is `"use client"` and wraps `ResponsiveContainer` with `initialDimension {320×200}`, so it also emits no server SVG. Maintainers ask that `react-is` match React exactly (#7284). ([chart.tsx](https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/ui/chart.tsx), [#7284](https://github.com/recharts/recharts/issues/7284), 2026-10-08)
12. **The MapLibre fallback still holds.** MapLibre 6.13.0 supports `projection: {type:'globe'}`. OpenFreeMap is free, keyless and uncapped, requires attribution and has no SLA. ([globe example](https://maplibre.org/maplibre-gl-js/docs/examples/display-a-globe-with-a-vector-map/), [OpenFreeMap](https://openfreemap.org/), 2026-10-08)

## Implications for Nech

- **D33 / ADR 0007:** wrapper → `@vis.gl/react-google-maps` (midday files importing `@react-google-maps/api` are rewritten, not ported); 2D vector map + Map ID + light/dark cloud style + `AdvancedMarker` + `@googlemaps/markerclusterer`; record "no globe on Google GA" and keep the MapLibre fallback in the ADR.
- **B28 acceptance:** replace "globe-like" with a 2D world view (Mercator, `minZoom` ≈ 1, restricted bounds). Choropleth on the **boundaries `COUNTRY` layer** (complete microstate coverage, borders match the basemap); fallback is the Data layer with Natural Earth **50m**, simplified, keyed on `ISO_A2_EH`, with `XK`/`-99` handled explicitly. A theme toggle re-creates the map.
- **`packages/geo` / `countries` seed:** add `google_place_id` (seeded once via free IDs-only Text Search) and a Natural Earth alias; map transaction alpha-2 codes, including XK.
- **T7:** create the Map ID and both styles and enable the `COUNTRY` layer; restrict the browser key to HTTP referrers (app.nech.ai, previews) and the Maps JavaScript API only; run the one-off place-ID seed with a separate server key restricted to Places API (New); lower map-load quotas and add a budget alert (budgets do not cap).
- **B15 / B06 chart shells:** `"use client"` files using `responsive` with a fixed CSS height (CLS stays zero) and a skeleton until hydration; lint rule banning `recharts` in server files; tests assert `.recharts-wrapper` with explicit height in server HTML for `responsive` charts, never SVG; server-side images (emails, digest, OG) need a separate SVG path; pin `react-is` to React's exact version.
- **Programme:** update plan line 102 (viz stack) to "Google Maps 2D + vis.gl". R7 unblocks B28 and B15, subject to the HITL item below.

## Unresolved

- **Owner (HITL):** is a globe a must-have? If yes, B28 uses MapLibre + OpenFreeMap for the trips view (D33 reversed for B28 only), or a 3D Maps hero in satellite mode billed on the Immersive SKU.
- **Needs a key or Map ID (after T7):** a one-hour visual spike to compare boundary styling with the Data layer for monochrome quality, check that dark mode works with a custom Map ID style (Google's docs conflict), and see how disputed areas render (Kosovo, N. Cyprus, Somaliland, W. Sahara). W. Sahara, Somaliland and N. Cyprus have no `COUNTRY` entry in Google's coverage table, so decide which country a transaction coded `EH` is attributed to.
- No doc states outright that the Data layer works on vector maps with a Map ID. It is expected to; confirm in the same spike.
- **Needs console access:** whether a *per-day* map-load quota can be set for the Maps JavaScript API; the docs list per-minute quotas only.
- Recharts may add SSR support later (#5997 is open); recheck at the next Recharts minor.

## Sources

- https://developers.google.com/maps/documentation/javascript/datalayer
- https://developers.google.com/maps/documentation/javascript/dds-boundaries/overview
- https://developers.google.com/maps/documentation/javascript/dds-boundaries/start
- https://developers.google.com/maps/documentation/javascript/dds-boundaries/coverage
- https://developers.google.com/maps/documentation/javascript/dds-boundaries/dds-use-maps-places-apis
- https://developers.google.com/maps/documentation/javascript/cloud-customization
- https://developers.google.com/maps/documentation/javascript/cloud-customization/modes-and-types
- https://developers.google.com/maps/documentation/javascript/mapcolorscheme
- https://developers.google.com/maps/documentation/javascript/marker-clustering
- https://developers.google.com/maps/documentation/javascript/advanced-markers/overview
- https://developers.google.com/maps/deprecations
- https://developers.google.com/maps/documentation/javascript/coordinates
- https://developers.google.com/maps/documentation/javascript/releases
- https://developers.google.com/maps/documentation/javascript/reference/3d-map
- https://developers.google.com/maps/documentation/javascript/reference/3d-map-draw
- https://developers.google.com/maps/documentation/javascript/3d/customize-maps
- https://mapsplatform.google.com/resources/blog/build-immersive-real-world-map-experiences-3d-maps-now-generally-available-for-web/
- https://developers.google.com/maps/billing-and-pricing/pricing
- https://developers.google.com/maps/billing-and-pricing/sku-details
- https://developers.google.com/maps/documentation/javascript/usage-and-billing
- https://developers.google.com/maps/billing-and-pricing/manage-costs
- https://developers.google.com/maps/comms/eea/faq
- https://developers.google.com/maps/documentation/javascript/react-map
- https://github.com/googlemaps/js-api-loader/releases/tag/v2.0.0
- https://registry.npmjs.org/@react-google-maps/api · https://registry.npmjs.org/@vis.gl/react-google-maps
- https://nextjs.org/blog/next-16
- https://github.com/nvkelso/natural-earth-vector/tree/master/geojson · https://www.naturalearthdata.com/about/terms-of-use/
- https://recharts.github.io/en-US/guide/sizes/ · https://github.com/recharts/recharts/releases/tag/v3.3.0
- https://github.com/recharts/recharts/issues/5997 · https://github.com/recharts/recharts/issues/6139 · https://github.com/recharts/recharts/issues/7284
- https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/ui/chart.tsx
- https://maplibre.org/maplibre-gl-js/docs/examples/display-a-globe-with-a-vector-map/ · https://openfreemap.org/
- Spike (local, not committed): scratchpad/r7/spike (Next 16.4.0 + Recharts 3.10.1 + both wrappers), scratchpad/r7/ne (NE analysis)

## Verification

**Date:** 2026-10-08. An adversarial re-check opened every cited primary source again, and for the spike claims re-ran the work independently.
- Fresh `recharts@3.10.1` + React 19.3 `renderToString` in five sizing modes.
- `node --conditions=react-server` import of Recharts.
- Rebuild of the Next 16.4.0 spike, plus a temporary Server Component page that imports Recharts.
- Fresh download and analysis of the Natural Earth GeoJSON.
- npm tarballs of both wrappers, with their exports inspected.

**Result:** 13 verified, 1 corrected (detail only), 0 refuted. The Answer is unchanged.

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | Data layer `setStyle(fn)` per feature; not deprecated | Verified | Datalayer page: setStyle "takes either a StyleOptions object literal, or a function that computes the style for each feature"; `overrideStyle`/`revertStyle` documented. The deprecations page has no Data layer entry. |
| 2 | 2D map is Mercator only, no globe | Verified | Coordinates page: "The API uses the Mercator projection"; cut at about ±85°. No globe entry in the release notes. |
| 3 | 3D Maps GA 2025-10-30; ROADMAP alpha (3.64.7d, 1 Apr 2026); 3D styles light-only; Polygon3DElement; no GeoJSON or clustering | Verified | GA blog dated 2025-10-30. Release notes 3.64.7d: "`ROADMAP` map mode … in the `alpha` channel". 3D customize page: "Dark mode isn't supported". `Polygon3DElement` is in the 3D draw reference, with no GeoJSON loader or clustering; markers have `collisionBehavior` only. |
| 4 | Dynamic Maps 10k free, then US$7.00/1k; Immersive Maps (Pro) 5k free, then US$7.00/1k | Verified | Pricing rows FAF4-3B2D-51B2 and 4816-83A2-9059. SKU details: Immersive Maps covers "3D Maps in Maps JavaScript API". The GA blog's "up to 10,000 free calls per SKU" is generic; the pricing table governs. |
| 5 | Billable event is a successful map load with or without a map ID; no separate SKU for Data layer, styling, DDS or advanced markers | Verified | SKU details, full page read. |
| 6 | Budgets do not cap spending; quotas do | Verified | "Setting a budget does not automatically cap Google Cloud or Google Maps Platform usage or spending". Quotas: 30,000/min per project, 300/min per IP, no per-day quota listed. |
| 7 | DDS boundaries need a JS vector Map ID with feature layers on a light style; COUNTRY covers SG, MT, HK, MC | Verified, extended | The start page says so, and dark styles inherit the enabled layers. Coverage includes all 15 NE-110m microstates and XK. W. Sahara, Somaliland and N. Cyprus are absent (added to Finding 2 and Unresolved). |
| 8 | `colorScheme` can be set only at initialisation | Verified | "The `colorScheme` option can only be set when the map is initialized". The page conflicts with itself on Map ID styles in dark mode, as the finding says. |
| 9 | `@react-google-maps/api` is stale; vis.gl is current | Verified | Registry: 2.20.8 on 2025-12-16, depends on js-api-loader 1.16.8 and @types/google.maps 3.58.1. No AdvancedMarker export: the only references are inside the bundled clusterer. `MarkerF` calls `new google.maps.Marker`. vis.gl 1.10.1 on 2026-09-21 exports AdvancedMarker, ColorScheme, RenderingType, Map3D, useMap and useMapsLibrary. Google's React page lists vis.gl, not `@react-google-maps/api`. Heatmap and Drawing are "unavailable as of May 2026". |
| 10 | Both wrappers build under Next 16.4.0 Turbopack and server-render placeholders only | Verified | Spike rebuilt cleanly. Server HTML has an empty `data-testid="map"` div (vis.gl) and the app's own loading div (rgm). Neither package has a `"use client"` directive. The Next 16 blog: Turbopack is "the default bundler for all apps". |
| 11 | NE 110m lacks 15 microstates; -99 cases; 50m lacks only GIB | Verified | Fresh download: 177 and 242 features, 10,654 and 99,613 vertices, the same 15 codes missing, Kosovo `ISO_A2_EH=XK`, last commit 2022-05-13, 288 outer rings in 110m. The 50m file also has Siachen Glacier at -99 (added). |
| 12 | Recharts 3.10.1 emits no SVG on the server in any mode; size is dispatched in `useEffect`; #5997 open | Corrected (detail) | Independent `renderToString`: no `<svg>` in any of the five modes. `ReportChartSize` dispatches `setChartSize` in `useEffect`, and `MainChartSurface` returns `null` while the size is not positive. #5997 is open; the maintainer said SSR "has never been explicitly supported". **Corrected:** Finding 10 said only `.recharts-wrapper` is emitted, but `ResponsiveContainer` without `initialDimension` emits no `.recharts-wrapper` at all. The conclusion is unchanged. |
| 13 | Importing Recharts in a Server Component fails the build | Verified | A temporary RSC page in the spike gave "Failed to collect page data … TypeError: (0 , n.createContext) is not a function". The same error reproduces in plain Node under the `react-server` condition. |
| 14 | EEA terms apply only to EEA billing addresses; UK excluded; Maps JS not on the changed list | Verified | EEA FAQ: "All projects linked to billing accounts with an address in the EEA". The UK is not on the country list, and Maps JavaScript API is not among the changed services. |

**What changed in this document:**
- **Finding 2:** COUNTRY coverage now covers all 15 microstates plus XK, and notes the three disputed areas are absent. The "free" wording is now quoted from the source.
- **Finding 5:** quoted "Dark mode isn't supported" and added that 3D styling was Preview at GA (new source).
- **Finding 9:** added Siachen Glacier at -99 in 50m.
- **Finding 10:** server output stated per mode.
- **Implications:** a separate server key, restricted to Places API (New), for the one-off place-ID seed, because the browser key is Maps-JS-only. The B15 test assertion is scoped to `responsive` charts.
- **Unresolved:** added how `EH` (W. Sahara) transactions are attributed, since Google's COUNTRY layer has no entry for it.
