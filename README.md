# findabeach

A free, non-commercial beach finder for **Puerto Rico and the Virgin Islands**. It covers:

- **Puerto Rico:** the main island plus Culebra, Vieques, Isla de Mona, Desecheo, Caja de Muertos and the La Cordillera cays.
- **U.S. Virgin Islands:** St. Thomas, St. John, St. Croix, Water Island and Buck Island.
- **British Virgin Islands:** Tortola, Jost Van Dyke, Virgin Gorda, Anegada and the southern islands.

The site finds the beaches nearest you and checks current conditions. Then it ranks them for swimming, snorkeling, surfing, or sun and relaxing, and explains each score.

This is a prototype. It's static files with no backend, made to be hosted on Cloudflare.

## How it works

| Piece | Source |
|---|---|
| Beach locations | `public/data/beaches.json`, built from OpenStreetMap by `scripts/build-beaches.ts` |
| Weather, wind, UV, waves, swell, water temperature, tide | [Open-Meteo](https://open-meteo.com/) forecast and marine APIs, called from the browser |
| Rip current, surf and storm alerts | [NWS](https://api.weather.gov) active alerts for PR and VI, matched to beaches by forecast zone |
| Water quality | Links to DRNA (PR), DPNR (USVI) and the BVI government, because there's no reliable live feed |
| Map | Leaflet with OpenStreetMap tiles |

### Ranking (`src/rank.ts`)

1. Take the 20 nearest beaches.
2. Remove beaches with serious hazards from the top picks and list them under "Not recommended right now". Hazards include:
   - an NWS alert that applies to the beach
   - thunderstorms
   - gusts of 60 km/h or more
   - rough surf for swimming or snorkeling
   - closed or private access in OpenStreetMap
3. Score the rest from 0 to 100 for the chosen activity, then subtract a small distance penalty. Beaches on another island lose extra points, because you'd need a ferry, boat or flight.
4. List the reasons for each score. Missing data counts as middling and is shown as "unknown".

**Which way each beach faces.** The build script works out the direction each beach faces from the nearest OSM coastline segment. OSM draws coastlines with the land on the left, so the seaward direction is the segment's bearing plus 90°. The app then uses that direction in two ways:

- **Waves at the beach.** It scales the coarse offshore wave forecast by how directly the swell hits the beach. A north swell doesn't reach a south-facing beach.
- **Matching NWS alerts.** Alerts cover a whole zone, but their WHERE text usually names the coasts at risk, such as "Northern exposed beaches of Culebra…". An alert only removes a beach whose direction matches. Other beaches in the zone get a caution note instead.

## Develop

You need Node 22.6 or later, or Deno 2.

```sh
npm install
npm run dev          # http://localhost:5173
npm run build        # type-check and build to dist/
```

With Deno, run `deno install`, then `deno run -A npm:vite`.

### Refresh the beach data

```sh
npm run data         # or: deno run -A scripts/build-beaches.ts
```

The script makes one Overpass query for beaches and named bays. Which way a beach faces and its NWS zone almost never change, so the script reuses those from the existing `public/data/beaches.json`. It computes them only for new or moved beaches, downloading coastline just around those beaches. Run `npm run data -- --full` to recompute everything.

The whole refresh has a 4-minute budget (set `FAB_DATA_BUDGET_S` to change it). Public Overpass servers are often busy, so the script retries and switches between mirrors within that budget.

Unnamed OSM beaches inside a named bay get that bay's name, for example "Magens Bay beach". The detail panel says when a name was made this way.

## Deploy (Cloudflare)

`wrangler.jsonc` sets up a static-assets-only Worker, so no Worker code runs and asset requests are free. The site starts on a `*.workers.dev` address. You can add `findabeach.org` later as a custom domain if it's available.

**Deploy from your machine:**

```sh
npx wrangler login
npm run deploy       # refreshes the beach list, builds, then uploads dist/
```

**Deploy from Git (Workers Builds).** In the Cloudflare dashboard, go to Workers & Pages → Create → Import a repository, then set:

| Setting | Value |
|---|---|
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy` |

Every deploy then pulls a fresh beach list from OpenStreetMap. `.node-version` pins Node 22.

**If the refresh fails.** The refresh is best-effort. If Overpass is down, or a new list has more than 20% fewer beaches than the committed one, the build keeps the committed `public/data/beaches.json` and deploys anyway. Commit the refreshed file from time to time, so that fallback stays current.

## Versioning

The app shows its version in the header and footer, and links it to the GitHub release page or commit. The build works it out in `vite.config.ts`, in this order:

1. A git tag on the commit being built, such as `v0.1.0`.
2. If the clone has no tags, which can happen on Cloudflare, it asks the GitHub API which tag points at that commit. Set a `GITHUB_TOKEN` build variable if the API's rate limit becomes a problem.
3. Otherwise it shows `v<package.json version>-dev+<short commit>`.

To release:

```sh
npm version 0.2.0 --no-git-tag-version         # keep package.json in step
git commit -am "Release v0.2.0"
git tag -a v0.2.0 -m "v0.2.0"
git push origin main --follow-tags              # pushes the commit and its tag together
```

## Limitations

- **Wave forecasts are coarse near shore.** The "at the beach" figure is an estimate based on which way the beach faces, not a measurement.
- **Beach facing comes from a model.** It can be wrong at headlands, jetties and small coves.
- **Tides are modelled.** They come from Open-Meteo's `sea_level_height_msl`, not a tide station.
- **NWS doesn't cover the BVI.** BVI beaches show "check local notices" instead of alerts.
- **Coverage depends on OpenStreetMap.** Beaches that are missing or unnamed in OSM don't appear, and BVI coverage is thin. You can fix this in OSM, then rerun `npm run data`.
- **Open-Meteo's free plan is for non-commercial use only.** Adding ads or subscriptions would require a paid plan.
- **This site doesn't replace lifeguards or posted flags.**

## Credits

Beach data © OpenStreetMap contributors (ODbL). Weather and marine data by Open-Meteo (CC BY 4.0). Alerts from the U.S. National Weather Service.
