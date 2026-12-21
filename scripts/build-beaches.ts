// Builds public/data/beaches.json from OpenStreetMap (via Overpass) and NWS zone shapes.
//
//   npm run data            (Node 22.6+)
//   deno run -A scripts/build-beaches.ts
//   … --force               write even if the beach count dropped sharply
//   … --full                recompute every beach's facing and zone (downloads the whole coastline)
//
// Facing and zone barely ever change, so by default they're reused from the existing
// public/data/beaches.json and only computed for new or moved beaches. That keeps a refresh to one
// Overpass query on most builds. The whole run has a time budget (FAB_DATA_BUDGET_S, default 240 s);
// past it, the script fails and the caller keeps the committed file.
//
// For each named natural=beach in the region it records the island, the NWS forecast zone
// (for alert matching) and which way the beach faces, taken from the nearest OSM coastline
// segment. OSM draws coastlines with land on the left, so the seaward normal is the
// segment bearing + 90°.

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { ISLANDS, REGION_BOX, findIsland } from '../src/islands.ts';
import type { Beach, BeachFile } from '../src/types.ts';

const UA = 'findabeach-build/0.1 (non-commercial beach finder prototype)';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const [S, W, N, E] = REGION_BOX;
const BBOX = `${S},${W},${N},${E}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FULL = process.argv.includes('--full');
const DEADLINE = Date.now() + Number(process.env.FAB_DATA_BUDGET_S ?? 240) * 1000;
const remaining = () => DEADLINE - Date.now();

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
        signal: AbortSignal.timeout(Math.min(remaining(), 150_000)),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) return JSON.parse(text);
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

async function getJson(url: string): Promise<any> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/geo+json' }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return res.json();
    await sleep(2000 * (attempt + 1));
  }
  throw new Error(`Failed: ${url}`);
}

// ---------- geometry helpers ----------
const RAD = Math.PI / 180;
function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
  const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
/** Equirectangular metres – fine at these distances. */
function toXY(lat: number, lon: number): [number, number] {
  return [lon * 111320 * Math.cos(18 * RAD), lat * 110540];
}
function pointSegDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
function inRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inGeometry(lon: number, lat: number, g: any): boolean {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.some((poly: number[][][]) => inRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lon, lat, h)));
}

// ---------- 0. previous file (for reuse and the shrink guard) ----------
const OUT = 'public/data/beaches.json';
const prevFile: BeachFile | null = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
const prevById = new Map((prevFile?.beaches ?? []).map((b) => [b.id, b]));
const metres = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/**
 * The saved record for this beach: same OSM id and moved less than 150 m, or, for pieces that
 * were merged into another entry last time, the same name within 400 m.
 */
function reusable(id: string, lat: number, lon: number, name?: string): Beach | undefined {
  if (FULL) return undefined;
  const here = toXY(lat, lon);
  const p = prevById.get(id);
  if (p && metres(toXY(p.lat, p.lon), here) < 150) return p;
  return name ? prevFile?.beaches.find((b) => b.name === name && metres(toXY(b.lat, b.lon), here) < 400) : undefined;
}

// ---------- 1. beaches and named bays (one query) ----------
console.log('Fetching beaches and bays from Overpass…');
const osm = await overpass(`[out:json][timeout:170];(nwr["natural"="beach"](${BBOX});nwr["natural"="bay"]["name"](${BBOX}););out center tags;`);
const allBeaches = (osm.elements as any[]).filter((e) => e.tags?.natural === 'beach');
const pos = (e: any): [number, number] => [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon];
const named = allBeaches.filter((e) => e.tags?.name);
console.log(`  ${allBeaches.length} beach features, ${named.length} named`);

// Many beaches are drawn without a name, but sit inside a named bay (Magens Bay, Cane Garden Bay…).
// Name those after the nearest named natural=bay within 600 m, unless a named beach is already nearby.
const bays = (osm.elements as any[]).filter((e) => e.tags?.natural === 'bay').map((e) => ({ name: e.tags.name as string, xy: toXY(...pos(e)) }));
let adopted = 0;
for (const e of allBeaches) {
  if (e.tags?.name) continue;
  const [lat, lon] = pos(e);
  if (lat == null) continue;
  const xy = toXY(lat, lon);
  if (named.some((n) => metres(toXY(...pos(n)), xy) < 400)) continue;
  let best: string | null = null, bestD = 600;
  for (const b of bays) { const d = metres(b.xy, xy); if (d < bestD) { bestD = d; best = b.name; } }
  if (best) { e.tags.name = `${best} beach`; e.tags['fab:derived_name'] = 'yes'; named.push(e); adopted++; }
}
const rawBeaches = named;
console.log(`  named ${adopted} more beaches after the bay they sit in`);

// ---------- 2. coastline (only where needed) ----------
const elId = (e: any) => e.type[0] + e.id;
const needFacing = rawBeaches.filter((e) => reusable(elId(e), ...pos(e), e.tags.name)?.facing == null);
const needZone = rawBeaches.filter((e) => {
  const [lat, lon] = pos(e);
  return findIsland(lat, lon).territory !== 'BVI' && !reusable(elId(e), lat, lon, e.tags.name)?.zone;
});
console.log(`  reusing facing for ${rawBeaches.length - needFacing.length} beaches, computing ${needFacing.length}`);
let coastData: any = { elements: [] };
if (needFacing.length > 150) {
  console.log('Fetching the whole coastline from Overpass…');
  coastData = await overpass(`[out:json][timeout:170];way["natural"="coastline"](${BBOX});out geom;`);
} else if (needFacing.length) {
  console.log(`Fetching coastline around ${needFacing.length} beaches from Overpass…`);
  const around = needFacing.map((e) => { const [lat, lon] = pos(e); return `way["natural"="coastline"](around:1600,${lat},${lon});`; }).join('');
  coastData = await overpass(`[out:json][timeout:120];(${around});out geom;`);
}
type Seg = { a: [number, number]; b: [number, number]; brg: number };
const CELL = 2000; // metres
const grid = new Map<string, Seg[]>();
const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
let segCount = 0;
for (const way of coastData.elements as any[]) {
  const g = way.geometry as { lat: number; lon: number }[] | undefined;
  if (!g) continue;
  for (let i = 0; i < g.length - 1; i++) {
    const a = toXY(g[i].lat, g[i].lon), b = toXY(g[i + 1].lat, g[i + 1].lon);
    const seg: Seg = { a, b, brg: bearing(g[i].lat, g[i].lon, g[i + 1].lat, g[i + 1].lon) };
    const mid = key((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    (grid.get(mid) ?? grid.set(mid, []).get(mid)!).push(seg);
    segCount++;
  }
}
console.log(`  ${segCount} coastline segments`);

/** Seaward bearing from the nearest coastline segment within ~1.5 km, else null (lagoon / river beach). */
function facingAt(lat: number, lon: number): number | null {
  const p = toXY(lat, lon);
  const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
  let best: Seg | null = null, bestD = 1500;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (const s of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        const d = pointSegDist(p, s.a, s.b);
        if (d < bestD) { bestD = d; best = s; }
      }
  if (!best) return null;
  // Smooth: average the bearings of segments within 150 m of the best one, weighted by length.
  let sx = 0, sy = 0;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (const s of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        if (pointSegDist(p, s.a, s.b) > bestD + 150) continue;
        const len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
        sx += Math.sin(s.brg * RAD) * len;
        sy += Math.cos(s.brg * RAD) * len;
      }
  const along = (Math.atan2(sx, sy) / RAD + 360) % 360;
  return Math.round((along + 90) % 360);
}

// ---------- 3. NWS zones (only if a beach needs one) ----------
const zones: { id: string; geometry: any }[] = [];
if (needZone.length) {
  console.log(`Fetching NWS forecast zones for ${needZone.length} beaches…`);
  const zoneList = await getJson('https://api.weather.gov/zones?area=PR,VI&type=forecast');
  for (const f of zoneList.features) {
    const id = f.properties.id as string;
    const z = await getJson(`https://api.weather.gov/zones/forecast/${id}`);
    if (z.geometry) zones.push({ id, geometry: z.geometry });
    await sleep(200);
  }
  console.log(`  ${zones.length} zones with geometry`);
}

function zoneAt(lat: number, lon: number, territory: string): string | null {
  if (territory === 'BVI') return null;
  const inside = zones.find((z) => inGeometry(lon, lat, z.geometry));
  if (inside) return inside.id;
  // Beach points often sit just seaward of the zone outline: take the nearest zone vertex within 3 km.
  const p = toXY(lat, lon);
  let best: string | null = null, bestD = 3000;
  for (const z of zones) {
    const polys = z.geometry.type === 'Polygon' ? [z.geometry.coordinates] : z.geometry.coordinates;
    for (const poly of polys)
      for (const [x, y] of poly[0]) {
        const q = toXY(y, x);
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < bestD) { bestD = d; best = z.id; }
      }
  }
  return best;
}

// ---------- 4. assemble ----------
const yes = (v?: string) => (v === undefined ? undefined : v === 'yes' ? true : v === 'no' ? false : undefined);
const beaches: Beach[] = [];
for (const el of rawBeaches) {
  const t = el.tags as Record<string, string>;
  const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
  if (lat == null || lon == null) continue;
  const island = findIsland(lat, lon);
  const prev = reusable(el.type[0] + el.id, lat, lon, t.name);
  const alt = [t['name:en'], t['name:es'], t.alt_name, t.short_name].filter((n): n is string => !!n && n !== t.name);
  const b: Beach = {
    id: el.type[0] + el.id,
    name: t.name,
    lat: +lat.toFixed(5),
    lon: +lon.toFixed(5),
    island: island.id,
    territory: island.territory,
    facing: prev?.facing ?? facingAt(lat, lon),
    zone: island.territory === 'BVI' ? null : prev?.zone ?? zoneAt(lat, lon, island.territory),
  };
  if (t['fab:derived_name']) b.derivedName = true;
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
for (const b of beaches) {
  const dup = merged.find((m) => m.name === b.name && Math.hypot(...toXY(m.lat, m.lon).map((v, i) => v - toXY(b.lat, b.lon)[i])) < 400);
  if (dup) {
    for (const k of Object.keys(b) as (keyof Beach)[]) if (dup[k] === undefined) (dup as any)[k] = b[k];
  } else merged.push(b);
}
merged.sort((a, b) => a.territory.localeCompare(b.territory) || a.island.localeCompare(b.island) || a.name.localeCompare(b.name));

const out: BeachFile = {
  generated: new Date().toISOString(),
  source: 'OpenStreetMap contributors (ODbL), via Overpass API; NWS forecast zones',
  beaches: merged,
};
// Guard against a partial Overpass answer silently shrinking the site: keep the old file if the
// count drops by more than 20 % (override with --force).
const previous = prevFile?.beaches.length ?? 0;
if (previous && merged.length < previous * 0.8 && !process.argv.includes('--force')) {
  console.error(`Refusing to write: ${merged.length} beaches vs ${previous} before. Rerun with --force if that's expected.`);
  process.exit(1);
}
mkdirSync('public/data', { recursive: true });
writeFileSync(OUT, JSON.stringify(out));

const byIsland = new Map<string, number>();
for (const b of merged) byIsland.set(b.island, (byIsland.get(b.island) ?? 0) + 1);
console.log(`\nWrote ${merged.length} beaches to public/data/beaches.json`);
for (const isl of ISLANDS) console.log(`  ${isl.name.padEnd(42)} ${byIsland.get(isl.id) ?? 0}`);
console.log(`  facing unknown: ${merged.filter((b) => b.facing === null).length}, zone unknown (non-BVI): ${merged.filter((b) => !b.zone && b.territory !== 'BVI').length}`);
