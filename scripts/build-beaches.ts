// Builds public/data/beaches.json: every *named* beach in OpenStreetMap across the 50 states, DC,
// the U.S. territories and the British Virgin Islands.
//
//   npm run data                       (Node 22.6+)
//   deno run -A scripts/build-beaches.ts
//   … --force    write even if the beach count dropped sharply
//   … --full     recompute every beach's facing and zone, not just new or moved ones
//
// Per beach it records the state/territory, the NWS public forecast zone (for alert matching),
// a ferry island if it's on one, and which way it faces, taken from the nearest OSM coastline
// segment. OSM draws coastlines with land on the left, so the seaward normal is the segment
// bearing + 90°. No coastline within 1.5 km marks a lake or river beach.
//
// Facing and zone almost never change, so they're reused from the existing file and only worked
// out for new or moved beaches; work in progress is also kept in scripts/.cache so a long first
// build can resume. The whole run has a time budget (FAB_DATA_BUDGET_S, default 300 s); past it,
// the script fails and the caller deploys the committed file.

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { AREAS, TERRITORY_BOXES, findIsland, territoryAt } from '../src/regions.ts';
import type { Beach, BeachFile } from '../src/types.ts';

const UA = 'findabeach-build/0.2 (non-commercial beach finder; https://github.com/jackrschumacher/findabeach)';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const OUT = 'public/data/beaches.json';
const CACHE = 'scripts/.cache/derived.json';
const FULL = process.argv.includes('--full');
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
const prevFile: BeachFile | null = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
const cache: Record<string, Derived> = existsSync(CACHE) && !FULL ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};
if (prevFile && !FULL) {
  for (const b of prevFile.beaches) {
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
let cacheByName = byName();
const saveCache = () => { mkdirSync('scripts/.cache', { recursive: true }); writeFileSync(CACHE, JSON.stringify(cache)); };

/** Saved facing/zone for this beach: same OSM id and moved < 150 m, or same name within 400 m. */
function reusable(id: string, lat: number, lon: number, name: string): Derived | undefined {
  const c = cache[id];
  if (c && metres(c.lat, c.lon, lat, lon) < 150) return c;
  return cacheByName.get(name)?.find((d) => metres(d.lat, d.lon, lat, lon) < 400);
}

// ---------- 1. beaches ----------
console.log('Fetching named beaches from Overpass…');
const boxes = TERRITORY_BOXES.map(({ box: [s, w, n, e] }) => `nwr["natural"="beach"]["name"](${s},${w},${n},${e});`).join('');
const osm = await overpass(
  `[out:json][timeout:240];area["ISO3166-1"="US"][admin_level=2]->.us;` +
  `(nwr["natural"="beach"]["name"](area.us);${boxes});out center tags;`,
);
interface Raw { id: string; name: string; lat: number; lon: number; tags: Record<string, string> }
const seen = new Set<string>();
const raw: Raw[] = [];
for (const e of osm.elements as any[]) {
  const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  const id = e.type[0] + e.id;
  if (lat == null || lon == null || !e.tags?.name || seen.has(id)) continue;
  seen.add(id);
  raw.push({ id, name: e.tags.name, lat, lon, tags: e.tags });
}
console.log(`  ${raw.length} named beaches`);

// ---------- 2. facing, zone and state for new or moved beaches ----------
const needWork = raw.filter((r) => !reusable(r.id, r.lat, r.lon, r.name));
console.log(`  reusing facing/zone for ${raw.length - needWork.length}, working out ${needWork.length}`);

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

// Work in batches: coastline for the batch, then each beach's zone; save after every batch so an
// interrupted first build resumes where it stopped.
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
    const territory = territoryAt(r.lat, r.lon);
    let zone: string | null = null;
    let area = territory ?? '';
    if (!territory || AREAS[territory]?.nws) {
      const z = await zoneFor(r.lat, r.lon, facing);
      if (z) { zone = z.zone; area ||= z.state; }
    }
    cache[r.id] = { facing, inland: facing === null, zone, area, lat: r.lat, lon: r.lon, name: r.name };
  });
  saveCache();
  console.log(`  facing and zones: ${Math.min(i + BATCH, needWork.length)}/${needWork.length} (${Math.round(remaining() / 1000)}s of budget left)`);
}
saveCache();
cacheByName = byName();

// Beaches whose state still isn't known (no land zone nearby): borrow the nearest known one's.
const known = Object.values(cache).filter((d) => d.area);
for (const r of raw) {
  const d = reusable(r.id, r.lat, r.lon, r.name)!;
  if (d.area) continue;
  let best = '', bestD = 50_000;
  for (const k of known) { const m = metres(r.lat, r.lon, k.lat, k.lon); if (m < bestD) { bestD = m; best = k.area; } }
  d.area = best || 'US';
}

// ---------- 4. assemble ----------
const yes = (v?: string) => (v === 'yes' ? true : v === 'no' ? false : undefined);
const beaches: Beach[] = [];
for (const r of raw) {
  const t = r.tags;
  const d = reusable(r.id, r.lat, r.lon, r.name)!;
  const alt = [t['name:en'], t['name:es'], t.alt_name, t.short_name].filter((n): n is string => !!n && n !== t.name);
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
const previous = prevFile?.beaches.length ?? 0;
if (previous && merged.length < previous * 0.8 && !process.argv.includes('--force')) {
  console.error(`Refusing to write: ${merged.length} beaches vs ${previous} before. Rerun with --force if that's expected.`);
  process.exit(1);
}
const out: BeachFile = {
  generated: new Date().toISOString(),
  source: 'OpenStreetMap contributors (ODbL), via Overpass API; NWS forecast zones',
  beaches: merged,
};
mkdirSync('public/data', { recursive: true });
writeFileSync(OUT, JSON.stringify(out));

const byArea = new Map<string, number>();
for (const b of merged) byArea.set(b.area, (byArea.get(b.area) ?? 0) + 1);
console.log(`\nWrote ${merged.length} beaches to ${OUT}`);
console.log('  ' + [...byArea].sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}`).join(', '));
console.log(`  lake/river: ${merged.filter((b) => b.inland).length}, no NWS zone: ${merged.filter((b) => !b.zone).length}`);
