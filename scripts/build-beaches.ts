// Builds the beach data: every *named* beach in OpenStreetMap, one file per region, plus an index.
//
//   deno run -A scripts/build-beaches.ts              refresh every region already in the index
//   deno run -A scripts/build-beaches.ts us ca mx     build or refresh these regions
//   npm run data [-- ca mx]                           the same with Node 22.6+
//   … --force    write even if a region's beach count dropped sharply
//   … --full     recompute every beach's facing and zone, not just new or moved ones
//
// Regions: `us` is the 50 states, DC, the U.S. territories and the British Virgin Islands. Any
// other region is a country, named by its ISO 3166-1 code (`ca`, `mx`, `fr`…), split into its
// ISO 3166-2 subdivisions (provinces, states) found in OSM (admin_level 4).
//
// Writes public/data/beaches/<region>.json and public/data/index.json (regions, counts, bounds
// and subdivision names), which the app reads at startup.
//
// Per beach it records the area (state, province…), a ferry island if it's on one, and which way
// it faces, taken from the nearest OSM coastline segment. OSM draws coastlines with land on the
// left, so the seaward normal is the segment bearing + 90°. No coastline within 1.5 km marks a
// lake or river beach. U.S. beaches also get their NWS public forecast zone, for alert matching.
//
// Facing and zone almost never change, so they're reused from the existing files and only worked
// out for new or moved beaches; work in progress is also kept in scripts/.cache so a long first
// build can resume. The whole run has a time budget (FAB_DATA_BUDGET_S, default 300 s); a region
// that runs out keeps its committed file, and the script exits non-zero.

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { AREAS, TERRITORY_BOXES, findIsland, territoryAt } from '../src/regions.ts';
import type { Beach, BeachFile, DataIndex, RegionInfo } from '../src/types.ts';

const UA = 'findabeach-build/0.2 (non-commercial beach finder; https://github.com/jackrschumacher/findabeach)';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const DATA = 'public/data';
const INDEX = `${DATA}/index.json`;
const LEGACY = `${DATA}/beaches.json`;          // single-file data from before regions
const fileOf = (region: string) => `beaches/${region}.json`;
const CACHE = 'scripts/.cache/derived.json';
const FULL = process.argv.includes('--full');
const FORCE = process.argv.includes('--force');
const readJson = <T>(path: string): T | null => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const index: DataIndex = readJson<DataIndex>(INDEX) ?? { generated: '', regions: [], areas: {} };
const args = process.argv.slice(2).filter((a) => !a.startsWith('--')).map((a) => a.toLowerCase());
for (const a of args) if (!/^[a-z]{2}$/.test(a)) { console.error(`Unknown region "${a}": use us, or a two-letter country code such as ca or mx.`); process.exit(2); }
const REGIONS = args.length ? [...new Set(args)] : index.regions.length ? index.regions.map((r) => r.id) : ['us'];
const DEADLINE = Date.now() + Number(process.env.FAB_DATA_BUDGET_S ?? 300) * 1000;
const remaining = () => DEADLINE - Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- network ----------
async function overpass(query: string): Promise<any> {
  let wait = 5000;
  for (let attempt = 0; ; attempt++) {
    if (remaining() < 10_000) throw new Error('Overpass: time budget used up');
    const url = OVERPASS[attempt % OVERPASS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(Math.min(remaining(), 200_000)),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) {
        const json = JSON.parse(text);
        if (json.remark && /error|timed out|runtime/i.test(json.remark)) throw new Error(json.remark.slice(0, 100));
        return json;
      }
      console.warn(`  ${url} -> HTTP ${res.status}: ${text.slice(0, 80).replace(/\s+/g, ' ')}`);
    } catch (err) {
      console.warn(`  ${url} -> ${(err as Error).message}`);
    }
    const pause = Math.min(wait, remaining() - 10_000);
    if (pause <= 0) continue;
    console.warn(`  retrying in ${Math.round(pause / 1000)}s (${Math.round(remaining() / 1000)}s of budget left)…`);
    await sleep(pause);
    wait = Math.min(wait * 2, 30_000);
  }
}

async function nws(path: string): Promise<any | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (remaining() < 5_000) throw new Error('NWS: time budget used up');
    try {
      const res = await fetch(`https://api.weather.gov${path}`, {
        headers: { 'User-Agent': UA, Accept: 'application/geo+json' },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return res.json();
      if (res.status === 404 || res.status === 400) return null;
    } catch { /* retry */ }
    await sleep(1500 * (attempt + 1));
  }
  return null;
}

/** Run `fn` over items with limited concurrency. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// ---------- geometry ----------
const RAD = Math.PI / 180;
function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
  const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
/** Local equirectangular metres around a reference latitude: fine within a few km. */
function toXY(lat: number, lon: number, refLat: number): [number, number] {
  return [lon * 111320 * Math.cos(refLat * RAD), lat * 110540];
}
function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = toXY(lat1, lon1, lat1), b = toXY(lat2, lon2, lat1);
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
function pointSegDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
/** Move a point `m` metres along compass bearing `deg`. */
function offset(lat: number, lon: number, deg: number, m: number): [number, number] {
  return [lat + (m * Math.cos(deg * RAD)) / 110540, lon + (m * Math.sin(deg * RAD)) / (111320 * Math.cos(lat * RAD))];
}

// ---------- previous results ----------
interface Derived { facing: number | null; inland: boolean; zone: string | null; area: string; lat: number; lon: number; name: string }
const cache: Record<string, Derived> = existsSync(CACHE) && !FULL ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
/** A region's committed file (for `us`, the single-file data from before regions also counts). */
const previousFile = (region: string) => readJson<BeachFile>(`${DATA}/${fileOf(region)}`) ?? (region === 'us' ? readJson<BeachFile>(LEGACY) : null);
function seedCache(prev: BeachFile | null) {
  if (!prev || FULL) return;
  for (const b of prev.beaches) {
    // Files from before v0.2 used territory names; their zones and facings still apply.
    const legacy = (b as any).territory as string | undefined;
    const area = b.area ?? (legacy === 'USVI' ? 'VI' : legacy === 'BVI' ? 'VG' : legacy) ?? '';
    cache[b.id] ??= { facing: b.facing, inland: !!b.inland, zone: b.zone, area, lat: b.lat, lon: b.lon, name: b.name };
  }
}
const byName = () => {
  const m = new Map<string, Derived[]>();
  for (const d of Object.values(cache)) (m.get(d.name) ?? m.set(d.name, []).get(d.name)!).push(d);
  return m;
};
let cacheByName = new Map<string, Derived[]>();
const saveCache = () => { mkdirSync('scripts/.cache', { recursive: true }); writeFileSync(CACHE, JSON.stringify(cache)); };

/** Saved facing/zone for this beach: same OSM id and moved < 150 m, or same name within 400 m. */
function reusable(id: string, lat: number, lon: number, name: string): Derived | undefined {
  const c = cache[id];
  if (c && metres(c.lat, c.lon, lat, lon) < 150) return c;
  return cacheByName.get(name)?.find((d) => metres(d.lat, d.lon, lat, lon) < 400);
}

// ---------- 1. beaches ----------
interface Raw { id: string; name: string; lat: number; lon: number; tags: Record<string, string> }
interface Fetched {
  raw: Raw[]; name: string; countries: string[]; areaOf: Map<string, string>; areaNames: Record<string, string>;
  parts?: Set<string>;   // overseas parts (Aruba, Guadeloupe…): own Jump to entries, left out of the country's bounds
}

function toRaw(elements: any[]): Raw[] {
  const seen = new Set<string>(), raw: Raw[] = [];
  for (const e of elements) {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    const id = e.type[0] + e.id;
    if (lat == null || lon == null || !e.tags?.name || seen.has(id)) continue;
    seen.add(id);
    raw.push({ id, name: e.tags.name, lat, lon, tags: e.tags });
  }
  return raw;
}

/** The U.S. region: the 50 states and DC, plus the territory boxes (which include the BVI). */
async function fetchUS(): Promise<Fetched> {
  const boxes = TERRITORY_BOXES.map(({ box: [s, w, n, e] }) => `nwr["natural"="beach"]["name"](${s},${w},${n},${e});`).join('');
  const osm = await overpass(
    `[out:json][timeout:240];area["ISO3166-1"="US"][admin_level=2]->.us;` +
    `(nwr["natural"="beach"]["name"](area.us);${boxes});out center tags;`,
  );
  return { raw: toRaw(osm.elements), name: 'United States & territories', countries: ['US', 'VG'], areaOf: new Map(), areaNames: {} };
}

/**
 * A country: its named beaches, then for each ISO 3166-2 subdivision (admin_level 4) the ids of the
 * beaches inside it. In the output each subdivision's area element comes just before its ids.
 */
// Subdivisions, applied from least to most specific (a later match overrides an earlier one):
//   1. overseas parts at admin_level 3 with a code of the country (NL-AW Aruba, FR-971 Guadeloupe, FR-MF Saint Martin),
//   2. for countries with such parts, areas inside it coded as another country (BQ-BO Bonaire, in the Netherlands),
//   3. provinces and states at admin_level 4 (CA-ON, FR-BRE).
// Steps 2 and 3 never relabel a beach already in an overseas part.
interface Group { code: string; name: string; level: string; iso1?: string; ids: string[] }
/** Areas and the beach ids inside each, from foreach(...){ out tags; ...; out ids; } output. */
function groups(els: any[]): Group[] {
  const out: Group[] = [];
  for (const e of els) {
    if (e.type === 'area') {
      const code = e.tags?.['ISO3166-2'];
      out.push({ code, name: e.tags?.['name:en'] ?? e.tags?.name ?? code, level: e.tags?.admin_level, iso1: e.tags?.['ISO3166-1'], ids: [] });
    } else if (!e.tags && out.length) out[out.length - 1].ids.push(e.type[0] + e.id);
  }
  return out.filter((g) => g.code && g.ids.length);
}

async function fetchCountry(cc: string): Promise<Fetched> {
  const each = (set: string) => `foreach.${set}->.s(.s out tags;nwr["natural"="beach"]["name"](area.s);out ids;);`;
  const osm = await overpass(
    `[out:json][timeout:900];area["ISO3166-1"="${cc}"][admin_level=2]->.c;.c out tags;` +
    `nwr["natural"="beach"]["name"](area.c);out center tags;` +
    `rel["boundary"="administrative"]["admin_level"~"^[34]$"]["ISO3166-2"~"^${cc}-"];map_to_area->.subs;${each('subs')}`,
  );
  const els = osm.elements as any[];
  const country = els.find((e) => e.type === 'area' && e.tags?.['ISO3166-1'] === cc && e.tags?.admin_level === '2');
  if (!country) throw new Error(`No country with ISO 3166-1 code ${cc} in OSM`);
  const name = country.tags['name:en'] ?? country.tags.name ?? cc;
  const beaches = els.filter((e) => e.type !== 'area' && e.tags);   // the country-wide list, with tags
  const own = groups(els.filter((e) => e !== country));
  const overseas = own.filter((g) => g.level === '3');
  // Step 2, only for countries with overseas parts. Neighbours' provinces touching the border match too;
  // they're dropped below because most of their beaches aren't this country's.
  let foreign: Group[] = [];
  if (overseas.length) {
    const more = await overpass(
      `[out:json][timeout:900];area["ISO3166-1"="${cc}"][admin_level=2]->.c;` +
      `rel(area.c)["boundary"="administrative"]["admin_level"~"^[4-8]$"]["ISO3166-2"~"^[A-Z]{2}-"]["ISO3166-2"!~"^${cc}-"];map_to_area->.far;${each('far')}`,
    );
    foreign = groups(more.elements as any[]);
  }
  const mine = new Set(beaches.map((e) => e.type[0] + e.id));
  // Keep only areas lying inside this country (Bonaire's beaches are all Dutch; Lower Saxony's mostly aren't).
  foreign = foreign.filter((g) => g.ids.filter((id) => mine.has(id)).length >= 0.9 * g.ids.length);
  const areaOf = new Map<string, string>(), areaNames: Record<string, string> = { [`${cc}-`]: name };
  const parts = new Set<string>(), countries = new Set([cc]);
  for (const g of [...overseas, ...foreign, ...own.filter((x) => x.level === '4')]) {
    // An overseas part keeps its own code: its regions (FR-RE in Réunion) or districts (WF-AL) don't split it up.
    const ids = g.ids.filter((id) => mine.has(id) && !(g.level !== '3' && parts.has(areaOf.get(id) ?? '')));
    if (!ids.length) continue;
    for (const id of ids) areaOf.set(id, g.code);
    areaNames[g.code] = g.name;
    if (g.level === '3' || !g.code.startsWith(`${cc}-`)) parts.add(g.code);
  }
  // A part re-labelled by a province (Guadeloupe is FR-971 at both levels) stays a part; one fully overridden doesn't.
  const used = new Set(areaOf.values());
  for (const k of [...parts]) if (!used.has(k)) parts.delete(k);
  for (const g of [...overseas, ...foreign]) if (parts.has(g.code)) countries.add(g.iso1 ?? g.code.split('-')[0]);
  return { raw: toRaw(beaches), name, countries: [...countries], areaOf, areaNames, parts };
}

type Seg = { a: [number, number]; b: [number, number]; brg: number };
function facingFrom(segs: Seg[], lat: number, lon: number): number | null {
  const p = toXY(lat, lon, lat);
  let best = 1500;
  for (const s of segs) best = Math.min(best, pointSegDist(p, s.a, s.b));
  if (best >= 1500) return null;
  // Average the bearings of segments within 150 m of the nearest one, weighted by length.
  let sx = 0, sy = 0;
  for (const s of segs) {
    if (pointSegDist(p, s.a, s.b) > best + 150) continue;
    const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    sx += Math.sin(s.brg * RAD) * len;
    sy += Math.cos(s.brg * RAD) * len;
  }
  return Math.round(((Math.atan2(sx, sy) / RAD + 360) % 360 + 90) % 360);
}

// ---------- 3. NWS zone and state/territory ----------
/** Public forecast zone at a point, stepping inland if the point is in the water. */
async function zoneFor(lat: number, lon: number, facing: number | null): Promise<{ zone: string; state: string } | null> {
  const tries: [number, number][] = [[lat, lon]];
  const landward = facing !== null ? [(facing + 180) % 360] : [0, 90, 180, 270];
  for (const m of [400, 1200, 3000]) for (const d of landward) tries.push(offset(lat, lon, d, m));
  for (const [y, x] of tries) {
    const z = await nws(`/zones?type=public&point=${y.toFixed(4)},${x.toFixed(4)}`);
    const f = z?.features?.[0]?.properties;
    if (f?.id) return { zone: f.id, state: f.state ?? f.id.slice(0, 2) };
  }
  return null;
}

// ---------- 4. one region, start to finish ----------
async function buildRegion(region: string): Promise<RegionInfo & { areas: Record<string, string> }> {
  const cc = region.toUpperCase(), isUS = region === 'us';
  const prev = previousFile(region);
  seedCache(prev);
  cacheByName = byName();

  console.log(`\n[${region}] Fetching named beaches from Overpass…`);
  const f = isUS ? await fetchUS() : await fetchCountry(cc);
  const raw = f.raw;
  console.log(`  ${raw.length} named beaches${isUS ? '' : ` in ${f.name}, ${Object.keys(f.areaNames).length - 1} subdivisions`}`);

  const needWork = raw.filter((r) => !reusable(r.id, r.lat, r.lon, r.name));
  console.log(`  reusing facing/zone for ${raw.length - needWork.length}, working out ${needWork.length}`);

  // Work in batches: coastline for the batch, then (U.S.) each beach's zone; save after every batch
  // so an interrupted first build resumes where it stopped.
  const BATCH = 80;
  for (let i = 0; i < needWork.length; i += BATCH) {
    const batch = needWork.slice(i, i + BATCH);
    const around = batch.map((r) => `way["natural"="coastline"](around:1600,${r.lat},${r.lon});`).join('');
    const coast = await overpass(`[out:json][timeout:180];(${around});out geom;`);
    await pool(batch, 6, async (r) => {
      const segs: Seg[] = [];
      for (const way of coast.elements as any[]) {
        const g = way.geometry as { lat: number; lon: number }[] | undefined;
        if (!g) continue;
        for (let k = 0; k < g.length - 1; k++) {
          if (Math.abs(g[k].lat - r.lat) > 0.03 || Math.abs(g[k].lon - r.lon) > 0.04) continue; // nearby only
          segs.push({ a: toXY(g[k].lat, g[k].lon, r.lat), b: toXY(g[k + 1].lat, g[k + 1].lon, r.lat), brg: bearing(g[k].lat, g[k].lon, g[k + 1].lat, g[k + 1].lon) });
        }
      }
      const facing = facingFrom(segs, r.lat, r.lon);
      let zone: string | null = null, area = '';
      if (isUS) {
        const territory = territoryAt(r.lat, r.lon);
        area = territory ?? '';
        if (!territory || AREAS[territory]?.nws) {
          const z = await zoneFor(r.lat, r.lon, facing);
          if (z) { zone = z.zone; area ||= z.state; }
        }
      } else area = f.areaOf.get(r.id) ?? '';
      cache[r.id] = { facing, inland: facing === null, zone, area, lat: r.lat, lon: r.lon, name: r.name };
    });
    saveCache();
    console.log(`  facing${isUS ? ' and zones' : ''}: ${Math.min(i + BATCH, needWork.length)}/${needWork.length} (${Math.round(remaining() / 1000)}s of budget left)`);
  }
  saveCache();
  cacheByName = byName();

  // Outside the U.S. the subdivision comes fresh from OSM every run. Beaches still without an area
  // (in the water past the boundary, or no zone nearby): borrow the nearest known one's.
  const inRegion = (area: string) => (isUS ? !!area && !area.includes('-') : area !== `${cc}-` && area in f.areaNames);
  for (const r of raw) { const sub = f.areaOf.get(r.id); if (sub) reusable(r.id, r.lat, r.lon, r.name)!.area = sub; }
  const known = raw.map((r) => reusable(r.id, r.lat, r.lon, r.name)!).filter((d) => inRegion(d.area));
  for (const r of raw) {
    const d = reusable(r.id, r.lat, r.lon, r.name)!;
    if (inRegion(d.area)) continue;
    let best = '', bestD = 50_000;
    for (const k of known) { const m = metres(r.lat, r.lon, k.lat, k.lon); if (m < bestD) { bestD = m; best = k.area; } }
    d.area = best || (isUS ? 'US' : `${cc}-`);
  }
  // ---------- assemble ----------
  const yes = (v?: string) => (v === 'yes' ? true : v === 'no' ? false : undefined);
  const beaches: Beach[] = [];
  for (const r of raw) {
    const t = r.tags;
    const d = reusable(r.id, r.lat, r.lon, r.name)!;
    const alt = [t['name:en'], t['name:es'], t['name:fr'], t.alt_name, t.short_name].filter((n): n is string => !!n && n !== t.name);
    const b: Beach = {
      id: r.id,
      name: r.name,
      lat: +r.lat.toFixed(5),
      lon: +r.lon.toFixed(5),
      area: d.area,
      island: findIsland(r.lat, r.lon)?.id ?? null,
      facing: d.facing,
      zone: d.zone,
    };
    if (d.inland) b.inland = true;
    if (t.surface) b.surface = t.surface;
    if (yes(t.supervised) !== undefined) b.lifeguard = yes(t.supervised);
    if (yes(t.fee) !== undefined) b.fee = yes(t.fee);
    if (t.access) b.access = t.access;
    if (t.wheelchair) b.wheelchair = t.wheelchair;
    if (t.nudism) b.nudism = t.nudism;
    if (t.dog) b.dog = t.dog;
    if (t.wikidata) b.wikidata = t.wikidata;
    if (t.website || t['contact:website']) b.website = t.website || t['contact:website'];
    if (alt.length) b.altNames = [...new Set(alt)];
    beaches.push(b);
  }

  // Merge duplicates: same name within 400 m (OSM often splits one beach into several ways).
  const merged: Beach[] = [];
  const grid = new Map<string, Beach[]>();
  const cellOf = (lat: number, lon: number): [number, number] => [Math.floor(lat * 50), Math.floor(lon * 50)];
  for (const b of beaches) {
    const [cy, cx] = cellOf(b.lat, b.lon);
    let dup: Beach | undefined;
    for (let dy = -1; dy <= 1 && !dup; dy++)
      for (let dx = -1; dx <= 1 && !dup; dx++)
        dup = grid.get(`${cy + dy},${cx + dx}`)?.find((m) => m.name === b.name && metres(m.lat, m.lon, b.lat, b.lon) < 400);
    if (dup) {
      for (const k of Object.keys(b) as (keyof Beach)[]) if (dup[k] === undefined) (dup as any)[k] = b[k];
    } else {
      merged.push(b);
      const k = `${cy},${cx}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(b);
    }
  }
  merged.sort((a, b) => a.area.localeCompare(b.area) || a.name.localeCompare(b.name));

  // Guard against a partial Overpass answer silently shrinking the site (override with --force).
  const previous = prev?.beaches.length ?? 0;
  if (previous && merged.length < previous * 0.8 && !FORCE) {
    throw new Error(`refusing to write ${merged.length} beaches vs ${previous} before. Rerun with --force if that's expected.`);
  }
  if (!merged.length) throw new Error('no beaches found');
  const generated = new Date().toISOString();
  const out: BeachFile = {
    generated,
    source: `OpenStreetMap contributors (ODbL), via Overpass API${isUS ? '; NWS forecast zones' : ''}`,
    beaches: merged,
  };
  mkdirSync(`${DATA}/beaches`, { recursive: true });
  writeFileSync(`${DATA}/${fileOf(region)}`, JSON.stringify(out));

  const byArea = new Map<string, number>();
  for (const b of merged) byArea.set(b.area, (byArea.get(b.area) ?? 0) + 1);
  console.log(`  wrote ${merged.length} beaches to ${DATA}/${fileOf(region)}`);
  console.log('  ' + [...byArea].sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}`).join(', '));
  console.log(`  lake/river: ${merged.filter((b) => b.inland).length}${isUS ? `, no NWS zone: ${merged.filter((b) => !b.zone).length}` : ''}`);

  // Bounds for the Jump to menu: the middle 99% of beaches, so a stray far-off island doesn't stretch it.
  // Overseas parts (Aruba, Guadeloupe…) get their own entries and are left out of the country's box.
  type Box = [[number, number], [number, number]];
  const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))];
  const box = (bs: Beach[], trim: number, pad = 0): Box => {
    const lats = bs.map((b) => b.lat).sort((a, b) => a - b), lons = bs.map((b) => b.lon).sort((a, b) => a - b);
    const r = (x: number) => +x.toFixed(4);
    return [[r(q(lats, trim) - pad), r(q(lons, trim) - pad)], [r(q(lats, 1 - trim) + pad), r(q(lons, 1 - trim) + pad)]];
  };
  const parts = f.parts ?? new Set<string>();
  const home = merged.filter((b) => !parts.has(b.area));
  const jumps = [...parts].filter((k) => byArea.has(k)).map((k) => ({ label: f.areaNames[k] ?? k, bounds: box(merged.filter((b) => b.area === k), 0, 0.05) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (jumps.length) console.log(`  overseas parts: ${[...parts].filter((k) => byArea.has(k)).map((k) => `${f.areaNames[k] ?? k} ${byArea.get(k)}`).join(', ')}`);
  for (const k of Object.keys(f.areaNames)) if (k !== `${cc}-` && !byArea.has(k)) delete f.areaNames[k];
  if (!byArea.has(`${cc}-`)) delete f.areaNames[`${cc}-`];
  return {
    id: region, name: f.name, countries: f.countries, file: fileOf(region), count: merged.length, generated,
    bounds: box(home.length ? home : merged, 0.005),
    ...(jumps.length ? { jumps } : {}),
    areas: { ...f.areaNames, ...(isUS ? {} : { [`${cc}-`]: f.name }) },
  };
}

// ---------- 5. every region, then the index ----------
const failed: string[] = [];
for (const region of REGIONS) {
  try {
    const info = await buildRegion(region);
    const { areas, ...entry } = info;
    // Drop this region's old area names: its own code, and overseas codes (BQ- in the Netherlands).
    const was = index.regions.find((r) => r.id === region);
    const prefixes = [...new Set([region.toUpperCase(), ...(region === 'us' ? [] : [...(was?.countries ?? []), ...entry.countries])])].map((c) => `${c}-`);
    for (const k of Object.keys(index.areas)) if (prefixes.some((p) => k.startsWith(p))) delete index.areas[k];
    index.regions = [...index.regions.filter((r) => r.id !== region), entry];
    Object.assign(index.areas, areas);
  } catch (err) {
    failed.push(region);
    console.error(`[${region}] failed: ${(err as Error).message}${previousFile(region) ? ' (keeping the committed file)' : ''}`);
  }
}
// A first build that moves the single-file data into the regions layout.
if (!index.regions.some((r) => r.id === 'us') && existsSync(LEGACY)) failed.push('us (still in beaches.json: run with us)');
index.regions.sort((a, b) => (a.id === 'us' ? -1 : b.id === 'us' ? 1 : a.name.localeCompare(b.name)));
index.generated = new Date().toISOString();
if (index.regions.length) writeFileSync(INDEX, JSON.stringify(index, null, 1));
console.log(`\n${INDEX}: ${index.regions.map((r) => `${r.id} ${r.count}`).join(', ')} · ${index.regions.reduce((t, r) => t + r.count, 0)} beaches`);
if (failed.length) { console.error(`Failed: ${failed.join(', ')}`); process.exit(1); }
