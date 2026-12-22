# findabeach

A free, non-commercial beach finder for **the United States and its territories**. It covers:

- **The 50 states and DC:** ocean beaches, plus lake and river beaches.
- **The territories:** Puerto Rico (including Culebra, Vieques, Mona and the other outlying islands), the U.S. Virgin Islands, Guam, the Northern Mariana Islands, American Samoa, and Midway, Wake and Palmyra.
- **The British Virgin Islands,** carried over from the first, Caribbean-only version.

Only beaches with a name in OpenStreetMap are included.

The site finds the beaches nearest you and checks current conditions. Then it ranks them for swimming, snorkeling, surfing, or sun and relaxing, and explains each score.

This is a prototype. It's static files with no backend, made to be hosted on Cloudflare.

## How it works

| Piece | Source |
|---|---|
| Beach locations | `public/data/beaches.json`: every *named* `natural=beach` in OpenStreetMap, built by `scripts/build-beaches.ts` |
| Weather, wind, UV, waves, swell, water temperature, tide | [Open-Meteo](https://open-meteo.com/) forecast and marine APIs, called from the browser. Lake and river beaches get weather only. |
| Place search | Open-Meteo geocoding, limited to the U.S., its territories and the BVI |
| Rip current, surf and storm alerts | [NWS](https://api.weather.gov) active alerts for the states and territories near you, matched to beaches by NWS public forecast zone |
| Water quality | Links to the EPA's beach program and Swim Guide, and to DRNA (PR), DPNR (USVI) and the BVI government, because there's no reliable live feed |
| Map | Leaflet with OpenStreetMap tiles |

### Ranking (`src/rank.ts`)

1. Take the 20 nearest beaches. For surfing, only sea beaches count.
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
- **Lake and river beaches.** A beach with no sea coastline within 1.5 km is marked as a lake or river beach. It gets no ocean wave or tide data, and it's left out of surfing rankings.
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

The script makes one Overpass query for every named beach in the US and its territories. For each new or moved beach it then:
- downloads the coastline around it, to work out which way it faces (or that it's on a lake or river)
- asks the NWS which public forecast zone it's in, stepping inland when the beach point sits in the water, which also gives its state

Those results almost never change, so they're reused from the existing `public/data/beaches.json` on later runs. Run `npm run data -- --full` to recompute everything.

The first full build takes a long time, because thousands of beaches each need a coastline and zone lookup. Progress is saved to `scripts/.cache/` after every batch of 80 beaches, so an interrupted run picks up where it stopped. Give it a long time budget:

```sh
FAB_DATA_BUDGET_S=10800 npm run data
```

Refreshes on deploy have a 5-minute budget (set `FAB_DATA_BUDGET_S` to change it). Public Overpass servers are often busy, so the script retries and switches between mirrors within that budget.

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
- **The Great Lakes count as lakes.** OpenStreetMap doesn't draw them as sea coastline, so Great Lakes beaches get no wave forecast and aren't ranked for surfing.
- **NWS doesn't cover the BVI or the minor outlying islands.** Beaches there show "check local notices" instead of alerts.
- **Coverage depends on OpenStreetMap.** Beaches that are missing or unnamed in OSM don't appear. You can fix this in OSM, then rerun `npm run data`.
- **Open-Meteo usage grows with traffic.** Each search fetches forecasts for 20 beaches. If the site gets busy, add a small caching Cloudflare Worker in front of Open-Meteo.
- **Open-Meteo's free plan is for non-commercial use only.** Adding ads or subscriptions would require a paid plan.
- **This site doesn't replace lifeguards or posted flags.**

## Credits

Beach data © OpenStreetMap contributors (ODbL). Weather and marine data by Open-Meteo (CC BY 4.0). Alerts from the U.S. National Weather Service.
