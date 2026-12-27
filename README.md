# findabeach

Beach finder for the US and its territories (PR, USVI, GU, MP, AS, UM), plus the BVI, and any other country built into the data (see [Adding countries](#adding-countries)). It ranks the 20 nearest named OSM beaches for swimming, snorkeling, surfing or relaxing, using live Open-Meteo weather and marine data, plus NWS alerts in the US. It's a static site on Cloudflare with no backend. GPL-3.0.

## Commands (Deno)

```sh
deno install                                               # node_modules
deno run -A node_modules/vite/bin/vite.js                  # dev server, :5173
deno run -A node_modules/vite/bin/vite.js build            # build to dist/
deno run -A node_modules/typescript/bin/tsc --noEmit -p .  # type-check
deno run -A scripts/build-beaches.ts                       # refresh every region's beach data
```

Node equivalents: `npm run dev | build | data | deploy`. Node must be 22.6 or later.

## Accounts (Firebase)

Optional sign-in (Google, email/password) syncs saved lists (`users/{uid}`) and lets visitors with a confirmed email post star ratings and condition reports:

- `beaches/{beach}/reviews/{id}`: `stars` 1–5, optional `name`. Kept indefinitely.
- `beaches/{beach}/reports/{id}`: optional `clean`, `amenities`, `water` (1–5), `parking` (spots, 0 = none), `tags` from a fixed set, one `rate_swim|rate_snorkel|rate_surf|rate_relax` (1–5, how good it was for what they did), `name`; `observed` is when they were there (up to 7 days back) and `day` that date (`YYYY-MM-DD`, must match `observed`). Shown for 7 days from `observed`.
- `users/{uid}/reviews/{beach}` and `users/{uid}/reports/{beach}~{day}` = `{ id }`: private pointers to the user's posts, so one rating per beach and one report per beach per day. Public ids are random, so anonymous posts can't be linked to an account or to each other. Reports from before `day` existed have a pointer keyed by the beach alone; editing one moves it to a day key.

Firebase loads when a beach is opened (to read ratings), when sign-in is opened, or for signed-in visitors. Ratings don't affect the score.

- **Dev** (`vite` dev server) uses the Auth and Firestore emulators under the `demo-findabeach` project, which can't reach the live project. `localhost` is deliberately **not** an authorized domain on the live project.
- **Prod** uses project `findabeach` with App Check (reCAPTCHA Enterprise, bound to findabeach.org). The web config and site key in `src/firebase.ts` are public by design.
- The emulators need Java 25+ and `firebase-tools` (run through `npx` or `deno`, not a dependency).

```sh
deno run -A npm:firebase-tools@16 emulators:start --only auth,firestore --project demo-findabeach   # emulators; UI on :4000
deno run -A npm:firebase-tools@16 emulators:exec --only firestore --project demo-findabeach \
  "deno run -A tests/rules.test.ts"                                                              # rules tests
deno run -A npm:firebase-tools@16 deploy --only firestore:rules --project findabeach              # publish firestore.rules
```

Node equivalents: `npm run emulators | test:rules | deploy:rules`. `firestore.rules` and `tests/rules.test.ts` are gitignored: keep them locally, and deploy it with `deploy:rules`. Pushing the site doesn't deploy it. Without the file, the emulators and `test:rules` won't start.

The About page's site-wide stats use collection-group queries, which need the indexes in `firestore.indexes.json` (committed). Deploy them once, and after any change, with `npm run deploy:indexes`; building them takes a few minutes. The rules only allow those queries with a `stars >= 1` (reviews) or `created >= 2000-01-01` (reports) filter, so they can never return the private `users/{uid}/{reviews,reports}` pointers.

## Beach data: `scripts/build-beaches.ts`

The data is one file per region, `public/data/beaches/<region>.json`, plus `public/data/index.json` listing the regions (name, countries, count, bounds) and the names of subdivision codes. The app reads the index, then loads every region file.

```sh
deno run -A scripts/build-beaches.ts                               # refresh every region in the index, 300 s budget
deno run -A scripts/build-beaches.ts us                            # just the US
FAB_DATA_BUDGET_S=10800 deno run -A scripts/build-beaches.ts ca mx # first or large build of new regions
deno run -A scripts/build-beaches.ts us --full                     # ignore cache, redo every beach
deno run -A scripts/build-beaches.ts us --force                    # allow >20% drop in beach count
```

- **Regions:** `us` is the 50 states, DC, the territories and the BVI. Any other region is a country, named by its ISO 3166-1 code (`ca`, `mx`, `fr`…).
- **Source, US:** one Overpass query for `nwr[natural=beach][name]` in `area["ISO3166-1"="US"]` plus the territory boxes in `src/regions.ts`.
- **Source, other countries:** one Overpass query for the country's named beaches, plus, for each `admin_level=4` boundary with an `ISO3166-2` code (provinces, states), the ids of the beaches inside it. Areas are ISO 3166-2 codes (`CA-ON`, `MX-ROO`); a beach outside every subdivision takes the nearest beach's, and a country without subdivisions uses `<country>-` (e.g. `BM-`).
- **Per new or moved beach:**
  - **facing:** from `natural=coastline` within 1.6 km. OSM keeps land on the left, so facing is the segment bearing + 90°. No coastline means `inland: true`.
  - **NWS zone and state (US only):** from `api.weather.gov/zones?type=public&point=`, stepping 0.4, 1.2 and 3 km landward if the point is in the water.
  - **territory and island:** from the boxes in `src/regions.ts`.
- **Reuse:** facing, zone and area are reused when the OSM id matches and the beach moved less than 150 m, or when the name matches within 400 m. They come from the committed region files and `scripts/.cache/derived.json`, a gitignored cache written every 80 beaches. Interrupted runs resume.
- **Duplicates:** beaches with the same name within 400 m are merged.
- **Writing:** each region's file is written when that region finishes, and the index after all of them. The script refuses to write a region whose count drops more than 20% (override with `--force`). A region that fails or runs out of budget keeps its committed file; the script then exits non-zero.
- **Timing:** about 1 hour for a full US build of ~4,900 beaches, limited by Overpass and the per-beach NWS lookups. Other countries skip NWS, so they're mostly Overpass time: a few hundred beaches take under a minute when Overpass isn't busy. An incremental run takes 1–3 minutes per region.
- **Moving a run to another machine:** copy `scripts/.cache/derived.json` across, and run on one machine at a time.
- **Before merging to main:** commit `public/data/index.json` and `public/data/beaches/`. Deploys refresh every region in the index within a 300 s budget.

### Adding countries

```sh
FAB_DATA_BUDGET_S=10800 deno run -A scripts/build-beaches.ts ca mx
git add public/data && git commit -m "Add Canada and Mexico beaches"
```

The new regions appear in the index, so the app picks them up with no code change: place search accepts those countries, the Jump to menu gets an entry per region, beaches show "Province, Country", and the About page adds a table per country. Things that are US-only:

- **Overseas parts:** build them with their parent country. `fr` brings in Guadeloupe, Martinique, Saint-Martin, Réunion and the rest; `nl` brings in Aruba, Curaçao, Sint Maarten and the Caribbean Netherlands. Codes like `gp` or `aw` alone fail, because OSM has no national boundary for them. Each part gets its own name and Jump to entry, and stays out of the country's own Jump to box.
- **Alerts:** NWS covers the US only. Elsewhere a beach notes that official alerts aren't included.
- **Water quality:** `COUNTRIES` in `src/regions.ts` has a link for Canada and Mexico; other countries get Swim Guide.
- **Ferry islands:** add them to `ISLANDS` in `src/regions.ts` (small islands first). Canada and Mexico have a few.
- **Size:** every region file loads at startup. That's fine for the Americas (a few MB before compression); a much larger build would need regions loaded as the map moves.

### Full rebuild from a fresh clone

```sh
git clone git@github.com:jackrschumacher/findabeach.git && cd findabeach
FAB_DATA_BUDGET_S=10800 deno run -A scripts/build-beaches.ts us --full   # expect "reusing facing/zone for 0"
```

- **Resuming:** if the run is interrupted, rerun *without* `--full`. Rerunning with `--full` discards the progress saved in `scripts/.cache/`.
- **Stale results when resuming:** a resumed run also reuses entries from the committed region file for beaches the full run hadn't reached. To avoid that, delete the file before resuming, e.g. `rm public/data/beaches/us.json`. The app has no data for that region until the run writes a new one.
- **When it finishes:** `git add public/data && git commit -m "Rebuild US beach data" && git push`

## Deploy

Cloudflare Workers Builds, static assets only (`wrangler.jsonc`).

| Setting | Value |
|---|---|
| Build command | `npm run build:cf` (best-effort data refresh, then build) |
| Deploy command | `npx wrangler deploy` |

- **Data refresh:** refreshes every region in the index; a region that fails or times out ships its committed file.
- **Node version:** `.node-version` pins Node 22.
- **Local deploy:** `npx wrangler login && npm run deploy`.

## Versioning

`vite.config.ts` sets the version shown in the app, using the first of these that's available:
1. the exact git tag on HEAD
2. the tag for HEAD's SHA from the GitHub API (`GITHUB_TOKEN` optional)
3. `v<package.json>-dev+<sha>`

To release:
```sh
# bump "version" in package.json, commit, then:
git tag -a vX.Y.Z -m "vX.Y.Z" && git push origin main --follow-tags
```

## Layout

| Path | |
|---|---|
| `src/main.ts` | UI, map, search, time zones, flow |
| `src/rank.ts` | Scoring, hazards, matching NWS alerts to which way beaches face |
| `src/conditions.ts` | Open-Meteo (`timezone=auto`, marine skipped for inland beaches or cells >30 km away), NWS alerts |
| `src/regions.ts` | Areas, countries, islands, territory boxes, jump regions |
| `src/account.ts` | Sign-in state, list sync (lazy-loads Firebase) |
| `src/firebase.ts` | Firebase config, App Check, emulators in dev |
| `scripts/build-beaches.ts` | Data build |

## Limitations

- **Waves at the beach are estimated** from offshore Open-Meteo data and the beach's facing.
- **Tides are modelled:** `sea_level_height_msl`, not a tide station.
- **Great Lakes beaches count as inland,** because OSM doesn't tag them as coastline: no waves, no surf ranking.
- **No NWS alerts for VG and UM.**
- **Open-Meteo's free plan is non-commercial,** and its usage grows with traffic. If the site gets busy, add a caching Worker.
- **The site doesn't replace lifeguards or posted flags.**

Data: © OpenStreetMap contributors (ODbL); Open-Meteo (CC BY 4.0); NWS.
