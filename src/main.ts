import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';

import type { Beach, BeachFile } from './types.ts';
import { AREAS, JUMPS, areaName, findIsland, islandName } from './regions.ts';
import { loadAlerts, loadConditions, nwsForecastUrl, thisHour, type Alert, type Conditions } from './conditions.ts';
import { ACTIVITIES, compass, fmtKm, fmtTemp, fmtWave, fmtWind, haversineKm, rankBeach, type Activity, type Ranked, type Units } from './rank.ts';

const NEAREST = 20;
const REPO_URL = 'https://github.com/jackrschumacher/findabeach';
/** Tagged builds link to the GitHub release page; others to the commit they were built from. */
const VERSION_URL = __APP_TAGGED__
  ? `${REPO_URL}/releases/tag/${encodeURIComponent(__APP_VERSION__)}`
  : __APP_COMMIT__ ? `${REPO_URL}/commit/${__APP_COMMIT__}` : REPO_URL;
const VERSION_LINK = `<a class="ver" href="${VERSION_URL}" target="_blank" rel="noopener" title="Built from commit ${__APP_COMMIT__ || 'unknown'}">${__APP_VERSION__}</a>`;

/** Striped beach umbrella over a patch of sand, with a white halo so it reads on any tile. */
const UMBRELLA_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <ellipse cx="12" cy="21" rx="8" ry="2.4" fill="#e9c77b"/>
  <path d="M12 11v9.5" stroke="#475569" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M2 11a10 10 0 0 1 20 0q-2.5-2-5 0-2.5-2-5 0-2.5-2-5 0-2.5-2-5 0z" fill="#ef6f5e"/>
  <path d="M12 1.2 8.6 9.9q1.7-.9 3.4.9 1.7-1.8 3.4-.9z" fill="#fff"/>
  <path d="M12 1.5 5 10.6M12 1.5l7 9.1" stroke="#fff" stroke-width="0.9" opacity="0.85"/>
</svg>`;

/** Countries the place search keeps: the U.S., its territories, and the BVI. */
const SEARCH_COUNTRIES = new Set(['US', 'PR', 'VI', 'GU', 'MP', 'AS', 'UM', 'VG']);
const SWIM_GUIDE = { label: 'Swim Guide', url: 'https://www.theswimguide.org/' };

const WMO: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
  95: 'Thunderstorms', 96: 'Thunderstorms, hail', 99: 'Thunderstorms, hail',
};

// ---------- time ----------
// "When" is kept as a key relative to the searched place's time zone ("now", or "day:hour"),
// so moving to another zone keeps "Tomorrow 2 PM" meaning 2 PM *there*.
type When = string;

function tzOffsetMs(ms: number, tz: string): number {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms));
  const g = (t: string) => +p.find((x) => x.type === t)!.value;
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(ms / 1000) * 1000;
}
/** The instant when it's `h`:00 on local date y-m-d in `tz`. */
function zonedInstant(y: number, m: number, d: number, h: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h);
  return guess - tzOffsetMs(guess - tzOffsetMs(guess, tz), tz);
}
function localDate(ms: number, tz: string): [number, number, number] {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(ms));
  const g = (t: string) => +p.find((x) => x.type === t)!.value;
  return [g('year'), g('month'), g('day')];
}
function instantFor(when: When, tz: string): number {
  if (when === 'now') return thisHour();
  const [d, h] = when.split(':').map(Number);
  const [y, m, day] = localDate(Date.now(), tz);
  return zonedInstant(y, m, day + d, h, tz);
}
const fmtTime = (ms: number, tz: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(new Date(ms));
/** "3 PM" from a beach-local ISO hour string. */
const isoHourLabel = (iso: string) => { const h = +iso.slice(11, 13); return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`; };

// ---------- state ----------
interface Origin { lat: number; lon: number; label: string }
const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const state = {
  beaches: [] as Beach[],
  origin: null as Origin | null,
  activity: (localStorage.getItem('fab:activity') as Activity) || 'swim',
  when: 'now' as When,
  tz: browserTz,              // time zone of the searched place; labels and "when" use it
  instant: thisHour(),        // the instant the shown conditions are for
  units: { metric: localStorage.getItem('fab:metric') === '1' } as Units,
  alerts: null as Alert[] | null,
  conditions: new Map<number, Map<string, Conditions>>(), // instant -> beach id -> conditions
  beachTz: new Map<string, string>(),
  ranked: [] as Ranked[],
  selected: null as string | null,
  loading: false,
  error: '',
  notice: '',
};
const alertCache = new Map<string, Promise<Alert[] | null>>();
function getAlerts(beaches: Beach[]): Promise<Alert[] | null> {
  const areas = [...new Set(beaches.map((b) => b.area))].filter((a) => AREAS[a]?.nws).sort();
  const key = areas.join(',');
  if (!alertCache.has(key)) alertCache.set(key, loadAlerts(areas));
  return alertCache.get(key)!;
}

// ---------- DOM ----------
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

document.querySelector('#app')!.innerHTML = `
  <aside id="panel">
    <header class="brand">
      <h1><span class="logo">${UMBRELLA_SVG}</span> Find a Beach
        <a class="gh" href="${REPO_URL}" target="_blank" rel="noopener" title="Source code on GitHub" aria-label="Source code on GitHub">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/></svg>
        </a></h1>
      <p class="sub">United States &amp; territories · prototype ${VERSION_LINK}</p>
    </header>
    <section class="controls">
      <form id="search" class="search" role="search">
        <input id="q" type="search" placeholder="Town, city or beach name" aria-label="Search for a place or beach" autocomplete="off" />
        <button class="btn">Search</button>
      </form>
      <ul id="hits" class="hits" hidden></ul>
      <div class="row">
        <button id="locate" class="btn primary">📍 Use my location</button>
        <span class="hint">or click the map</span>
      </div>
      <div class="tabs" role="tablist">
        ${ACTIVITIES.map((a) => `<button role="tab" data-activity="${a.id}">${a.icon} ${a.label}</button>`).join('')}
      </div>
      <div class="row">
        <label class="when">When <select id="when"></select></label>
        <button id="units" class="btn ghost" title="Switch units"></button>
      </div>
    </section>
    <section id="results" aria-live="polite"></section>
    <footer class="foot">
      <p><strong>Not a substitute for lifeguards or posted flags.</strong> Conditions are forecasts and can be wrong, especially close to shore. When in doubt, don’t go out.</p>
      <p>Data: beaches © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL) ·
        weather, marine &amp; place search <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) ·
        alerts <a href="https://www.weather.gov/" target="_blank" rel="noopener">National Weather Service</a>.</p>
      <p>Privacy: your location stays in your browser. Only beach coordinates are sent to the weather services, and place searches to Open-Meteo’s search; map tiles come from OpenStreetMap’s servers. No cookies, no tracking.</p>
      <p>Open source (GPL-3.0) on <a href="${REPO_URL}" target="_blank" rel="noopener">GitHub</a>. Found a missing beach or a bug? <a href="${REPO_URL}/issues" target="_blank" rel="noopener">Open an issue</a>. Version ${VERSION_LINK}.</p>
    </footer>
  </aside>
  <main id="map" aria-label="Map"></main>
`;

// ---------- map ----------
const map = L.map('map', { zoomControl: true, worldCopyJump: true }).fitBounds(JUMPS[0].bounds);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const canvas = L.canvas({ padding: 0.5 });
const dotLayer = L.layerGroup();      // every beach as a fast canvas dot (zoomed out)
const iconLayer = L.layerGroup();     // umbrellas for beaches in view (zoomed in)
const rankedLayer = L.layerGroup().addTo(map);
const ICON_ZOOM = 10;
let originMarker: L.Marker | null = null;

map.on('click', (e: L.LeafletMouseEvent) => setOrigin({ lat: e.latlng.lat, lon: e.latlng.lng, label: 'map point' }));

class JumpControl extends L.Control {
  onAdd() {
    const div = L.DomUtil.create('div', 'jump');
    div.innerHTML = `<select aria-label="Jump to region"><option value="">Jump to…</option>${JUMPS.map((j, i) => `<option value="${i}">${esc(j.label)}</option>`).join('')}</select>`;
    L.DomEvent.disableClickPropagation(div);
    const sel = div.querySelector('select')!;
    sel.onchange = () => { if (sel.value) map.fitBounds(JUMPS[+sel.value].bounds); sel.value = ''; };
    return div;
  }
}
new JumpControl({ position: 'topright' }).addTo(map);

function scoreColor(r: Ranked): string {
  if (r.hazards.length) return '#c2410c';
  return r.score >= 70 ? '#0f766e' : r.score >= 50 ? '#0891b2' : r.score >= 30 ? '#ca8a04' : '#9ca3af';
}

const beachIcon = L.divIcon({ className: 'beach-icon', html: UMBRELLA_SVG, iconSize: [22, 22], iconAnchor: [11, 20], tooltipAnchor: [8, -10] });
const lakeIcon = L.divIcon({ className: 'beach-icon lake', html: UMBRELLA_SVG, iconSize: [22, 22], iconAnchor: [11, 20], tooltipAnchor: [8, -10] });
const tip = (b: Beach) => `${esc(b.name)}${b.inland ? ' <small>(lake/river)</small>' : ''}`;

function buildDots() {
  dotLayer.clearLayers();
  for (const b of state.beaches) {
    L.circleMarker([b.lat, b.lon], {
      renderer: canvas, radius: 4, weight: 1.5, color: '#fff', fillOpacity: 0.95, fillColor: b.inland ? '#2563eb' : '#ef6f5e',
    }).bindTooltip(tip(b)).on('click', (e) => { L.DomEvent.stopPropagation(e); select(b.id); }).addTo(dotLayer);
  }
}

function updateBeachLayer() {
  if (map.getZoom() >= ICON_ZOOM) {
    dotLayer.remove();
    iconLayer.clearLayers();
    const view = map.getBounds().pad(0.3);
    let n = 0;
    for (const b of state.beaches) {
      if (!view.contains([b.lat, b.lon]) || ++n > 800) continue;
      L.marker([b.lat, b.lon], { icon: b.inland ? lakeIcon : beachIcon, keyboard: false, title: b.name })
        .bindTooltip(tip(b)).on('click', (e) => { L.DomEvent.stopPropagation(e); select(b.id); }).addTo(iconLayer);
    }
    iconLayer.addTo(map);
  } else {
    iconLayer.remove();
    dotLayer.addTo(map);
  }
}
map.on('moveend', updateBeachLayer);

function drawRanked() {
  rankedLayer.clearLayers();
  const { top } = split(state.ranked);
  state.ranked.forEach((r) => {
    const rank = top.indexOf(r);
    const label = rank >= 0 ? String(rank + 1) : '!';
    // Teardrop map pin (tip on the beach) holding the rank; hazards get a warning pin.
    const icon = L.divIcon({
      className: 'pin-wrap',
      html: `<span class="pin ${r.hazards.length ? 'warn' : ''} ${rank === 0 ? 'first' : ''} ${r.beach.id === state.selected ? 'sel' : ''}" style="--c:${scoreColor(r)}"><b>${label}</b></span>`,
      iconSize: [30, 30], iconAnchor: [15, 36], tooltipAnchor: [14, -18],
    });
    L.marker([r.beach.lat, r.beach.lon], { icon, zIndexOffset: 1000 - Math.max(rank, 0) })
      .bindTooltip(`${esc(r.beach.name)} · ${r.hazards.length ? 'not recommended' : r.score}`)
      .on('click', () => select(r.beach.id))
      .addTo(rankedLayer);
  });
}

// ---------- time choices ----------
function buildWhen() {
  const sel = $<HTMLSelectElement>('#when');
  const now = thisHour();
  const opts: { v: When; t: string }[] = [{ v: 'now', t: 'Now' }];
  for (let d = 0; d < 3; d++) {
    for (const hh of [8, 11, 14, 17]) {
      const v = `${d}:${hh}`;
      const at = instantFor(v, state.tz);
      if (at <= now) continue;
      const day = d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : fmtTime(at, state.tz, { weekday: 'short' });
      opts.push({ v, t: `${day} ${hh % 12 || 12} ${hh < 12 ? 'AM' : 'PM'}` });
    }
  }
  if (!opts.some((o) => o.v === state.when)) state.when = 'now';
  sel.innerHTML = opts.map((o) => `<option value="${o.v}">${o.t}</option>`).join('');
  sel.value = state.when;
  sel.onchange = () => { state.when = sel.value; refresh(); };
}

// ---------- flow ----------
function setOrigin(o: Origin, opts: { tz?: string; selectId?: string } = {}) {
  state.error = '';
  state.origin = o;
  state.selected = opts.selectId ?? null;
  if (opts.tz && opts.tz !== state.tz) { state.tz = opts.tz; buildWhen(); }
  closeHits();
  originMarker?.remove();
  originMarker = L.marker([o.lat, o.lon], {
    icon: L.divIcon({ className: 'pin-wrap', html: '<span class="origin"></span>', iconSize: [18, 18], iconAnchor: [9, 9] }),
    zIndexOffset: 2000,
  }).bindTooltip('Searching from here').addTo(map);
  refresh(true);
}

function syncUrl() {
  const q = new URLSearchParams();
  if (state.origin) {
    q.set('lat', state.origin.lat.toFixed(4));
    q.set('lon', state.origin.lon.toFixed(4));
    if (state.origin.label !== 'you') q.set('from', state.origin.label);
  }
  q.set('a', state.activity);
  history.replaceState(null, '', `?${q}`);
}

let refreshSeq = 0; // a newer refresh makes older in-flight ones drop their results

/** While new conditions load, keep the open beach on screen but dimmed, with a note. */
function markDetailUpdating() {
  const d = document.querySelector('.detail');
  if (!d || d.classList.contains('updating')) return;
  d.classList.add('updating');
  d.insertAdjacentHTML('afterbegin', '<p class="updating-note" role="status">Updating conditions…</p>');
}

function nearestBeaches(o: Origin) {
  // Lake and river beaches have no surf forecast: leave them out of surf rankings.
  const pool = state.activity === 'surf' ? state.beaches.filter((b) => !b.inland) : state.beaches;
  return pool
    .map((b) => ({ b, d: haversineKm(o.lat, o.lon, b.lat, b.lon) }))
    .sort((a, z) => a.d - z.d)
    .slice(0, NEAREST);
}
const islandOf = (lat: number, lon: number) => findIsland(lat, lon)?.id ?? 'mainland';

async function refresh(fit = false): Promise<void> {
  if (!state.origin) return renderResults();
  const o = state.origin;
  syncUrl();
  const originIsland = islandOf(o.lat, o.lon);
  const nearest = nearestBeaches(o);
  state.notice = nearest.length && nearest[0].d > 150
    ? `The nearest beach we know is ${fmtKm(nearest[0].d, state.units)} away.` : '';

  const seq = ++refreshSeq;
  const instant = instantFor(state.when, state.tz);
  state.loading = true;
  if (state.selected && document.querySelector('.detail')) markDetailUpdating(); else renderResults();
  try {
    const [cond, alerts] = await Promise.all([getConditions(nearest.map((n) => n.b), instant), getAlerts(nearest.map((n) => n.b))]);
    if (seq !== refreshSeq) return;
    // Use the searched place's time zone (from its nearest beach) for "when" and labels.
    const tz = nearest[0] && state.beachTz.get(nearest[0].b.id);
    if (tz && tz !== state.tz) {
      state.tz = tz;
      buildWhen();
      if (instantFor(state.when, tz) !== instant) return refresh(fit);
    }
    state.instant = instant;
    state.alerts = alerts;
    state.ranked = nearest.map(({ b, d }) =>
      rankBeach(b, cond.get(b.id) ?? { time: '' }, alerts, state.activity, d, (b.island ?? 'mainland') !== originIsland, state.units));
  } catch (err) {
    if (seq !== refreshSeq) return;
    state.error = `Couldn’t load conditions (${(err as Error).message}). Check your connection and try again.`;
    state.ranked = [];
    state.selected = null;
  }
  state.loading = false;
  if (state.selected) await select(state.selected, true);
  else renderResults();
  drawRanked();
  if (fit && state.ranked.length) {
    const pts = split(state.ranked).top.slice(0, 6).map((r) => [r.beach.lat, r.beach.lon] as [number, number]);
    map.fitBounds(L.latLngBounds([[o.lat, o.lon], ...pts]).pad(0.25), { maxZoom: 13 });
  }
}

async function getConditions(beaches: Beach[], instant: number): Promise<Map<string, Conditions>> {
  let byBeach = state.conditions.get(instant);
  if (!byBeach) state.conditions.set(instant, (byBeach = new Map()));
  const missing = beaches.filter((b) => !byBeach!.has(b.id));
  if (missing.length) {
    const loaded = await loadConditions(missing, instant);
    for (const [id, c] of loaded.conditions) byBeach.set(id, c);
    for (const [id, tz] of loaded.timezones) state.beachTz.set(id, tz);
  }
  return byBeach;
}

function rescore() {
  if (state.origin) {
    const originIsland = islandOf(state.origin.lat, state.origin.lon);
    state.ranked = state.ranked.map((r) =>
      rankBeach(r.beach, r.cond, state.alerts, state.activity, r.distanceKm, (r.beach.island ?? 'mainland') !== originIsland, state.units));
  }
  if (state.selected) select(state.selected, true);
  else { renderResults(); drawRanked(); }
}

function split(ranked: Ranked[]) {
  const top = ranked.filter((r) => !r.hazards.length).sort((a, b) => b.score - a.score);
  const flagged = ranked.filter((r) => r.hazards.length).sort((a, b) => a.distanceKm - b.distanceKm);
  return { top, flagged };
}

/**
 * Open a beach's detail. `refreshing` = the same beach is being redrawn after a change of time,
 * activity or units: keep the scroll position and the map where they are.
 */
async function select(id: string, refreshing = false) {
  state.selected = id;
  const inSet = state.ranked.find((r) => r.beach.id === id);
  if (inSet) {
    renderDetail(inSet, refreshing);
  } else {
    // A beach outside the nearest set: fetch and score it on its own.
    const b = state.beaches.find((x) => x.id === id)!;
    const o = state.origin ?? { lat: b.lat, lon: b.lon, label: '' };
    const instant = state.origin ? state.instant : instantFor(state.when, state.tz);
    if (refreshing && document.querySelector('.detail')) markDetailUpdating(); else renderResults(`Checking conditions at ${b.name}…`);
    try {
      const [cond, alerts] = await Promise.all([getConditions([b], instant), getAlerts([b])]);
      if (state.selected !== id) return; // superseded meanwhile
      const extra = rankBeach(b, cond.get(b.id) ?? { time: '' }, alerts, state.activity,
        haversineKm(o.lat, o.lon, b.lat, b.lon), !!state.origin && (b.island ?? 'mainland') !== islandOf(o.lat, o.lon), state.units);
      renderDetail(extra, refreshing);
    } catch (err) {
      if (state.selected !== id) return;
      state.selected = null;
      state.error = `Couldn’t load conditions for ${b.name} (${(err as Error).message}).`;
      renderResults();
    }
  }
  drawRanked();
}

// ---------- search ----------
interface Hit { label: string; sub: string; kind: 'place' | 'beach'; lat: number; lon: number; tz?: string; beachId?: string }
let hits: Hit[] = [];
function closeHits() { $('#hits').hidden = true; }

async function search(q: string) {
  const term = q.trim();
  if (!term) return closeHits();
  const lower = term.toLowerCase();
  const beachHits: Hit[] = state.beaches
    .filter((b) => b.name.toLowerCase().includes(lower) || b.altNames?.some((n) => n.toLowerCase().includes(lower)))
    .slice(0, 6)
    .map((b) => ({ label: b.name, sub: [islandName(b.island), areaName(b.area)].filter(Boolean).join(', '), kind: 'beach', lat: b.lat, lon: b.lon, beachId: b.id }));
  let placeHits: Hit[] = [];
  try {
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(term)}&count=20&language=en&format=json`);
    const json = await res.json();
    placeHits = (json.results ?? [])
      .filter((r: any) => SEARCH_COUNTRIES.has(r.country_code))
      .slice(0, 6)
      .map((r: any) => ({ label: r.name, sub: [r.admin1, r.country_code === 'US' ? '' : r.country].filter(Boolean).join(', '), kind: 'place', lat: r.latitude, lon: r.longitude, tz: r.timezone }));
  } catch { /* beach matches still work offline */ }
  hits = [...placeHits, ...beachHits];
  const ul = $('#hits');
  ul.innerHTML = hits.length
    ? hits.map((h, i) => `<li><button data-i="${i}"><span>${h.kind === 'beach' ? '🏖️' : '📍'} ${esc(h.label)}</span><small>${esc(h.sub)}</small></button></li>`).join('')
    : '<li class="none">No places or beaches found in the U.S. or its territories.</li>';
  ul.hidden = false;
  ul.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => (btn.onclick = () => {
    const h = hits[+btn.dataset.i!];
    $<HTMLInputElement>('#q').value = h.label;
    setOrigin({ lat: h.lat, lon: h.lon, label: h.label }, { tz: h.tz, selectId: h.beachId });
  }));
}
$<HTMLFormElement>('#search').onsubmit = (e) => { e.preventDefault(); search($<HTMLInputElement>('#q').value); };

// ---------- rendering ----------
const reasonIcon = { good: '✓', ok: '•', bad: '✗', unknown: '?' } as const;
const place = (b: Beach) => [islandName(b.island), areaName(b.area)].filter(Boolean).join(', ');

function card(r: Ranked, n?: number): string {
  const top3 = r.reasons.filter((x) => x.effect !== 'unknown').slice(0, 3);
  const unknowns = r.reasons.filter((x) => x.effect === 'unknown').length;
  return `
    <li><button class="card ${r.hazards.length ? 'flag' : ''}" data-id="${r.beach.id}">
      <span class="score" style="--c:${scoreColor(r)}">${r.hazards.length ? '!' : r.score}</span>
      <span class="body">
        <span class="name">${n ? `<span class="n">${n}.</span> ` : ''}${esc(r.beach.name)}</span>
        <span class="meta">${esc(place(r.beach))}${r.beach.inland ? ' · lake/river' : ''} · ${fmtKm(r.distanceKm, state.units)}</span>
        ${r.hazards.length
          ? `<span class="why bad">${r.hazards.map(esc).join(' · ')}</span>`
          : `<span class="why">${top3.map((x) => `<span class="${x.effect}">${reasonIcon[x.effect]} ${esc(x.text)}</span>`).join('')}${unknowns ? `<span class="unknown">? ${unknowns} unknown</span>` : ''}</span>`}
      </span>
    </button></li>`;
}

function renderResults(loadingText?: string) {
  document.querySelectorAll<HTMLButtonElement>('[data-activity]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.activity === state.activity)));
  $('#units').textContent = state.units.metric ? 'Units: m, °C' : 'Units: ft, °F';
  const el = $('#results');
  const err = (state.error ? `<p class="notice">${esc(state.error)}</p>` : '') + (state.notice ? `<p class="notice">${esc(state.notice)}</p>` : '');
  if (loadingText) { el.innerHTML = `${err}<p class="loading">${esc(loadingText)}</p>`; return; }
  if (!state.origin) {
    const n = state.beaches.length;
    el.innerHTML = `${err}<div class="empty"><p>Search for a place, use your location, or click the map to rank the ${NEAREST} nearest beaches for your activity, using live wind, wave, tide and alert data.</p>
      <p class="small">${n ? `${n.toLocaleString()} named beaches` : 'Beaches'} across the 50 states, Puerto Rico, the U.S. Virgin Islands, Guam, the Northern Mariana Islands, American Samoa and the British Virgin Islands. Coral dots are sea beaches, blue dots lake and river beaches.</p></div>`;
    return;
  }
  if (state.loading) { el.innerHTML = `${err}<p class="loading">Checking conditions at ${NEAREST} beaches…</p>`; return; }
  const { top, flagged } = split(state.ranked);
  const act = ACTIVITIES.find((a) => a.id === state.activity)!;
  el.innerHTML = `${err}
    <h2>Best for ${act.label.toLowerCase()} near ${esc(state.origin.label)}</h2>
    ${top.length ? `<ol class="list">${top.map((r, i) => card(r, i + 1)).join('')}</ol>` : '<p class="empty">No nearby beach looks good for this right now.</p>'}
    ${flagged.length ? `<h3>Not recommended right now</h3><ul class="list">${flagged.map((r) => card(r)).join('')}</ul>` : ''}
    <p class="small">Scores rank the ${NEAREST} nearest ${state.activity === 'surf' ? 'sea ' : ''}beaches against each other for this activity. Wave heights at the beach are estimated from the offshore forecast and the direction each beach faces; lake and river beaches have no wave forecast.</p>`;
  el.querySelectorAll<HTMLButtonElement>('.card').forEach((b) => (b.onclick = () => select(b.dataset.id!)));
}

function row(label: string, value: string | undefined) {
  return `<tr><th>${label}</th><td>${value ?? '<span class="unknown">unknown</span>'}</td></tr>`;
}

function renderDetail(r: Ranked, refreshing = false) {
  const scroll = $('#panel').scrollTop;
  const b = r.beach, c = r.cond, u = state.units;
  const area = AREAS[b.area];
  const wq = area?.waterQuality ?? { label: 'EPA beach advisories', url: 'https://www.epa.gov/beaches' };
  const tz = state.beachTz.get(b.id) ?? state.tz;
  const tags = [
    b.inland && 'Lake or river beach',
    b.surface && `Surface: ${b.surface}`,
    b.lifeguard !== undefined && (b.lifeguard ? 'Lifeguards' : 'No lifeguards'),
    b.fee !== undefined && (b.fee ? 'Entry fee' : 'Free entry'),
    b.wheelchair && `Wheelchair: ${b.wheelchair}`,
    b.dog && `Dogs: ${b.dog}`,
    b.nudism && `Nudism: ${b.nudism}`,
    b.access && `Access: ${b.access}`,
  ].filter(Boolean) as string[];
  const osmUrl = `https://www.openstreetmap.org/${({ n: 'node', w: 'way', r: 'relation' } as const)[b.id[0] as 'n']}/${b.id.slice(1)}`;
  const tide = c.tide
    ? `${c.tide.trend ? c.tide.trend[0].toUpperCase() + c.tide.trend.slice(1) : 'Steady'}${c.tide.next ? `, ${c.tide.next.type} around ${isoHourLabel(c.tide.next.time)}` : ''}`
    : undefined;
  const isNow = state.when === 'now';
  const when = isNow ? 'now' : fmtTime(state.instant, tz, { weekday: 'short', hour: 'numeric', timeZoneName: 'short' });
  const showSwimGuide = !['PR', 'VI', 'VG'].includes(b.area);

  $('#results').innerHTML = `
    <button class="btn ghost back">← Back to results</button>
    <article class="detail">
      <h2>${esc(b.name)}</h2>
      ${b.altNames?.length ? `<p class="alt">Also: ${b.altNames.map(esc).join(', ')}</p>` : ''}
      <p class="meta">${esc(place(b))}${state.origin ? ` · ${fmtKm(r.distanceKm, u)} from ${esc(state.origin.label)}` : ''}</p>

      <div class="scorebox" style="--c:${scoreColor(r)}">
        <span class="big">${r.hazards.length ? '!' : r.score}</span>
        <span>${r.hazards.length ? 'Not recommended right now' : `Score for ${ACTIVITIES.find((a) => a.id === state.activity)!.label.toLowerCase()}`}</span>
      </div>
      ${r.hazards.length ? `<ul class="hazards">${r.hazards.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
      <h3>Why</h3>
      <ul class="reasons">${r.reasons.map((x) => `<li class="${x.effect}"><span>${reasonIcon[x.effect]}</span> ${esc(x.text)}</li>`).join('')}</ul>

      ${r.alerts.length ? `<h3>NWS alerts for this area</h3>${r.alerts.map((a) => `
        <details class="alert"><summary>${esc(a.event)}${a.ends ? ` · until ${esc(fmtTime(Date.parse(a.ends), tz, { weekday: 'short', hour: 'numeric' }))}` : ''}</summary>
        <p>${esc(a.description).replace(/\n\n/g, '</p><p>').replace(/\n/g, ' ')}</p></details>`).join('')}` : ''}

      <h3>Conditions · ${esc(when)}</h3>
      <table class="cond">
        ${row('Weather', c.weatherCode !== undefined ? WMO[c.weatherCode] ?? `Code ${c.weatherCode}` : undefined)}
        ${row('Air', c.air !== undefined ? fmtTemp(c.air, u) : undefined)}
        ${row('Water', c.sst !== undefined ? fmtTemp(c.sst, u) : undefined)}
        ${row('Rain chance', c.rainChance !== undefined ? `${c.rainChance}%` : undefined)}
        ${row('Wind', c.wind !== undefined ? `${fmtWind(c.wind, u)}${c.windDir !== undefined ? ' from ' + compass(c.windDir) : ''}${c.gust !== undefined ? `, gusts ${fmtWind(c.gust, u)}` : ''}` : undefined)}
        ${row('UV index', c.uv !== undefined ? String(Math.round(c.uv)) : undefined)}
        ${b.inland ? '' : `
        ${row('Waves offshore', c.wave !== undefined ? `${fmtWave(c.wave, u)}${c.waveDir !== undefined ? ' from ' + compass(c.waveDir) : ''}${c.wavePeriod ? `, ${Math.round(c.wavePeriod)} s` : ''}` : undefined)}
        ${row('Swell', c.swell !== undefined ? `${fmtWave(c.swell, u)}${c.swellDir !== undefined ? ' from ' + compass(c.swellDir) : ''}${c.swellPeriod ? `, ${Math.round(c.swellPeriod)} s` : ''}` : undefined)}
        ${row('At the beach (est.)', r.nearshoreWave !== undefined ? fmtWave(r.nearshoreWave, u) : undefined)}
        ${row('Beach faces', b.facing !== null ? `${compass(b.facing)} (${b.facing}°)` : undefined)}
        ${row('Tide', tide)}`}
      </table>
      <p class="small">${b.inland
        ? 'This is a lake or river beach, so there’s no wave or tide forecast; wind is the best guide to how choppy it is.'
        : 'Wave forecasts are on a coarse grid, so neighbouring beaches can share the same offshore numbers; the “at the beach” estimate adjusts for which way the beach faces. Tide is modelled, not measured.'}</p>

      ${tags.length ? `<h3>About this beach</h3><p class="chips">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>` : ''}
      <h3>Water quality</h3>
      <p>There’s no reliable live water-quality feed here. Check <a href="${wq.url}" target="_blank" rel="noopener">${esc(wq.label)}</a>${showSwimGuide ? ` or <a href="${SWIM_GUIDE.url}" target="_blank" rel="noopener">${SWIM_GUIDE.label}</a>` : ''} for advisories, and avoid swimming for a day or two after heavy rain, especially near river mouths and storm drains.</p>
      <h3>Links</h3>
      <p class="links">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${b.lat},${b.lon}" target="_blank" rel="noopener">Directions</a>
        <a href="${osmUrl}" target="_blank" rel="noopener">OpenStreetMap</a>
        ${b.wikidata ? `<a href="https://www.wikidata.org/wiki/${encodeURIComponent(b.wikidata)}" target="_blank" rel="noopener">Wikidata</a>` : ''}
        ${b.website && /^https?:\/\//.test(b.website) ? `<a href="${esc(b.website)}" target="_blank" rel="noopener">Website</a>` : ''}
        ${area?.nws ? `<a href="${nwsForecastUrl(b.lat, b.lon)}" target="_blank" rel="noopener">NWS forecast</a>` : ''}
      </p>
    </article>`;
  $<HTMLButtonElement>('.back').onclick = () => { state.selected = null; renderResults(); drawRanked(); };
  if (refreshing) {
    $('#panel').scrollTop = scroll;
  } else {
    $('#panel').scrollTop = 0;
    map.panTo([b.lat, b.lon]);
  }
}

// ---------- controls ----------
document.querySelectorAll<HTMLButtonElement>('[data-activity]').forEach((btn) => {
  btn.onclick = () => {
    const wasSurf = state.activity === 'surf';
    state.activity = btn.dataset.activity as Activity;
    localStorage.setItem('fab:activity', state.activity);
    syncUrl();
    // Surf uses a different set of nearest beaches (no lakes), so reload; otherwise just rescore.
    if (state.origin && wasSurf !== (state.activity === 'surf')) refresh(); else rescore();
  };
});
$('#units').onclick = () => {
  state.units.metric = !state.units.metric;
  localStorage.setItem('fab:metric', state.units.metric ? '1' : '0');
  rescore();
};
$('#locate').onclick = () => {
  if (!navigator.geolocation) { state.error = 'Your browser doesn’t share location. Search for a place instead.'; return renderResults(); }
  $('#locate').textContent = '📍 Locating…';
  navigator.geolocation.getCurrentPosition(
    (p) => { $('#locate').textContent = '📍 Use my location'; setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'you' }, { tz: browserTz }); },
    () => { $('#locate').textContent = '📍 Use my location'; state.error = 'Couldn’t get your location. Search for a place or click the map.'; renderResults(); },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
};

// ---------- boot ----------
(async () => {
  buildWhen();
  renderResults();
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/beaches.json`);
    const file: BeachFile = await res.json();
    state.beaches = file.beaches;
    buildDots();
    updateBeachLayer();
    const q = new URLSearchParams(location.search);
    const a = q.get('a') as Activity | null;
    if (a && ACTIVITIES.some((x) => x.id === a)) state.activity = a;
    const lat = parseFloat(q.get('lat') ?? ''), lon = parseFloat(q.get('lon') ?? '');
    if (Number.isFinite(lat) && Number.isFinite(lon)) setOrigin({ lat, lon, label: q.get('from') || 'map point' });
    else renderResults();
  } catch {
    state.error = 'Couldn’t load the beach list.';
    renderResults();
  }
})();
