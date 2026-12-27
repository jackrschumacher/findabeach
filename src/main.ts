import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';

import type { Beach, BeachFile, DataIndex, RegionInfo } from './types.ts';
import { aboutHtml, visitorStatsHtml } from './about.ts';
import { account, beachFeedback, cachedFeedback, checkVerified, myFeedback, myPosts, postFeedback, siteStats, removeMine, type Feedback, type Mine, type Report } from './account.ts';
import { deleteAccount, onAccountChange, onListsSynced, resendVerification, resetPassword, signInEmail, signInGoogle, signOut, signUpEmail } from './account.ts';
import { allSaved, createList, deleteList, getList, getLists, renameList, savedIds, setInList, type BeachList, type ListBeach } from './lists.ts';
import { AREAS, JUMPS, addAreas, areaName, countryName, countryOf, findIsland, islandName } from './regions.ts';
import { loadAlerts, loadConditions, nwsForecastUrl, thisHour, type Alert, type Conditions } from './conditions.ts';
import { ACTIVITIES, type Reason, compass, fmtKm, fmtTemp, fmtWave, fmtWind, haversineKm, rankBeach, type Activity, type Ranked, type Units } from './rank.ts';

const NEAREST = 20;
const REPO_URL = 'https://github.com/jackrschumacher/findabeach';
/** Tagged builds link to the GitHub release page; others to the commit they were built from. */
const VERSION_URL = __APP_TAGGED__
  ? `${REPO_URL}/releases/tag/${encodeURIComponent(__APP_VERSION__)}`
  : __APP_COMMIT__ ? `${REPO_URL}/commit/${__APP_COMMIT__}` : REPO_URL;
const VERSION_TITLE = __APP_AHEAD__
  ? `${__APP_AHEAD__} commit${__APP_AHEAD__ === 1 ? '' : 's'} after ${__APP_VERSION__} (built from ${__APP_COMMIT__})`
  : `Built from commit ${__APP_COMMIT__ || 'unknown'}`;
const VERSION_LINK = `<a class="ver" href="${VERSION_URL}" target="_blank" rel="noopener" title="${VERSION_TITLE}">${__APP_VERSION__}</a>`;

/** Striped beach umbrella over a patch of sand, with a white halo so it reads on any tile. */
const UMBRELLA_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <ellipse cx="12" cy="21" rx="8" ry="2.4" fill="#e9c77b"/>
  <path d="M12 11v9.5" stroke="#475569" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M2 11a10 10 0 0 1 20 0q-2.5-2-5 0-2.5-2-5 0-2.5-2-5 0-2.5-2-5 0z" fill="#ef6f5e"/>
  <path d="M12 1.2 8.6 9.9q1.7-.9 3.4.9 1.7-1.8 3.4-.9z" fill="#fff"/>
  <path d="M12 1.5 5 10.6M12 1.5l7 9.1" stroke="#fff" stroke-width="0.9" opacity="0.85"/>
</svg>`;

const SEARCH_SVG = `<svg class="mag" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m15.5 15.5 5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

/** Countries the place search keeps: the U.S. and its territories, plus every country in the data. */
const SEARCH_COUNTRIES = new Set(['US', 'PR', 'VI', 'GU', 'MP', 'AS', 'UM', 'VG']);
/** Regions in the beach data (from public/data/index.json). */
let regions: RegionInfo[] = [];
/** "U.S. & territories, Canada & Mexico": the regions covered, for headings. */
function coverageShort(): string {
  const names = regions.map((r) => (r.id === 'us' ? 'U.S. & territories' : r.name));
  if (!names.length || (names.length === 1 && regions[0].id === 'us')) return 'United States &amp; territories';
  return esc(names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`);
}
/** The regions covered, in a sentence. */
function coverageLong(): string {
  const parts = regions.map((r) => (r.id === 'us' ? 'the 50 states, Puerto Rico, the U.S. Virgin Islands, Guam, the Northern Mariana Islands, American Samoa and the British Virgin Islands' : r.name));
  if (!parts.length) return 'the 50 states, Puerto Rico, the U.S. Virgin Islands, Guam, the Northern Mariana Islands, American Samoa and the British Virgin Islands';
  return esc(parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join('; ')}; and ${parts[parts.length - 1]}`);
}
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
  // Metric unless the browser is set to the U.S. (or Liberia or Myanmar), until the user picks.
  units: { metric: localStorage.getItem('fab:metric') ? localStorage.getItem('fab:metric') === '1' : !/-(US|LR|MM)\b/i.test(navigator.language || 'en-US') } as Units,
  alerts: null as Alert[] | null,
  conditions: new Map<number, Map<string, Conditions>>(), // instant -> beach id -> conditions
  beachTz: new Map<string, string>(),
  ranked: [] as Ranked[],
  selected: null as string | null,
  list: null as string | null,        // id of the list being ranked, instead of the nearest beaches
  showLists: false,                   // the panel shows the profile page (lists, and your ratings & reports)
  shared: null as BeachList | null,   // a list opened from someone's share link (state.list = SHARED); not saved
  profileTab: 'lists' as 'lists' | 'posts',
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
    <header id="brand" class="brand">
      <h1><span class="logo">${UMBRELLA_SVG}</span> Find a Beach
        <button id="acct-btn" class="acct-btn" type="button"></button></h1>
      <p class="sub"><span id="coverage">United States &amp; territories</span> · ${VERSION_LINK}</p>
    </header>
    <section class="settings row">
      <label class="when">When <select id="when"></select></label>
      <button id="units" class="btn ghost" title="Switch units"></button>
    </section>
    <section id="results" aria-live="polite"></section>
    <footer class="foot">
      <p class="foot-warn">⚠️ <strong>Not a substitute for lifeguards or posted flags.</strong> Forecasts can be wrong.</p>
      <p>Data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> ·
        <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) ·
        <a href="https://www.weather.gov/" target="_blank" rel="noopener">NWS</a></p>
      <div class="foot-row">
        <button type="button" class="btn about-open">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 11v6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="7.6" r="1.4" fill="currentColor"/></svg>
          About, scoring &amp; data
        </button>
        <button id="theme" class="btn icon foot-ic" type="button"></button>
        <a class="btn icon foot-ic" href="${REPO_URL}" target="_blank" rel="noopener" title="Source code on GitHub" aria-label="Source code on GitHub">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/></svg>
        </a>
      </div>
    </footer>
  </aside>
  <main id="map" aria-label="Map"></main>
  <div id="toolbar" class="toolbar">
    <div class="trow">
      <button id="open-search" class="search-trigger" type="button" aria-haspopup="dialog" aria-keyshortcuts="/ Control+K Meta+K">
        ${SEARCH_SVG}<span>Search</span><kbd>/</kbd>
      </button>
      <button id="lists-btn" class="btn icon" type="button" title="Your lists" aria-label="Your lists">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.5L5 21V4.5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
      </button>
      <button id="panel-toggle" class="btn icon" type="button" aria-controls="panel">
        <svg class="ic-side" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9.5 4v16" stroke="currentColor" stroke-width="2"/></svg>
        <svg class="ic-sheet" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <button id="sheet-up" class="btn icon" type="button" aria-controls="panel" title="Full-screen results (hide map)" aria-label="Full-screen results (hide map)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12 6-6 6 6M6 18l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>
    <div class="tabs" role="tablist" aria-label="Activity">
      ${ACTIVITIES.map((a) => `<button role="tab" data-activity="${a.id}"><span class="ti">${a.icon}</span> <span class="tl" data-text="${a.label}">${a.label}</span></button>`).join('')}
    </div>
  </div>
  <dialog id="about" class="about" aria-labelledby="about-title"></dialog>
  <dialog id="rate" class="rate" aria-labelledby="rate-title"></dialog>
  <dialog id="sdlg" class="sdlg" aria-label="Search for a place or beach">
    <div class="sbar">
      ${SEARCH_SVG}
      <input id="q" type="text" role="combobox" aria-expanded="true" aria-controls="hits" aria-autocomplete="list"
        placeholder="Town, city or beach name" autocomplete="off" spellcheck="false" enterkeyhint="search" />
      <button id="sclose" class="sclose" type="button" aria-label="Close search">Esc</button>
    </div>
    <ul id="hits" class="hits" role="listbox" aria-label="Results"></ul>
    <p class="sfoot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> choose</span><span><kbd>Esc</kbd> close</span></p>
  </dialog>
`;

// ---------- map ----------
const map = L.map('map', { zoomControl: false, worldCopyJump: true }).fitBounds(JUMPS[0].bounds);
L.control.zoom({ position: 'bottomright' }).addTo(map);
const streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
});
// Satellite: EOX Sentinel-2 cloudless (about 10 m per pixel, no key needed; CC BY-NC-SA 4.0, so
// non-commercial use only).
const EOX = 'https://tiles.maps.eox.at/wmts/1.0.0';
const satelliteLayer = L.layerGroup([
  L.tileLayer(`${EOX}/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg`, {
    maxZoom: 17, maxNativeZoom: 16,
    attribution: '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024)',
  }),
]);
// Place names, points of interest and road names over the imagery: OpenStreetMap data from
// OpenFreeMap (free, no key), drawn by MapLibre with only the label layers of its style. MapLibre is
// large, so it's only downloaded the first time someone switches to satellite.
map.createPane('labels').style.zIndex = '450';   // above the imagery, below the beach markers
map.getPane('labels')!.style.pointerEvents = 'none';
const OFM_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
let labelLayer: Promise<L.Layer> | null = null;
function satelliteLabels(): Promise<L.Layer> {
  labelLayer ??= (async () => {
    const [{ maplibreGL }, style] = await Promise.all([
      import('./maplabels.ts'),
      fetch(OFM_STYLE).then((r) => r.json()),
    ]);
    const skip = new Set(['road_one_way_arrow', 'road_one_way_arrow_opposite']);
    style.layers = style.layers
      .filter((l: { type: string; id: string }) => l.type === 'symbol' && !skip.has(l.id))
      .map((l: { paint?: Record<string, unknown>; layout?: Record<string, unknown> }) => (l.layout?.['text-field']
        ? { ...l, paint: { ...l.paint, 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,0.8)', 'text-halo-width': 1.4, 'text-halo-blur': 0.5 } }
        : l));
    style.sources = { openmaptiles: style.sources.openmaptiles };
    return maplibreGL({
      style, pane: 'labels', interactive: false,
      attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>, data &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    } as never) as unknown as L.Layer;
  })();
  return labelLayer;
}
async function showLabels(on: boolean) {
  if (!on && !labelLayer) return;
  try {
    const layer = await satelliteLabels();
    if (on && basemap === 'satellite') layer.addTo(map); else layer.remove();
  } catch (e) {
    labelLayer = null;   // try again next time
    console.warn('Satellite labels unavailable', e);
  }
}
type Basemap = 'map' | 'satellite';
let basemap: Basemap = localStorage.getItem('fab:basemap') === 'satellite' ? 'satellite' : 'map';
function setBasemap(b: Basemap) {
  basemap = b;
  localStorage.setItem('fab:basemap', b);
  (b === 'satellite' ? streetLayer : satelliteLayer).remove();
  (b === 'satellite' ? satelliteLayer : streetLayer).addTo(map);
  map.getContainer().classList.toggle('sat', b === 'satellite');
  void showLabels(b === 'satellite');
  if (state.beaches.length) updateBeachLayer();   // beach-name labels only show on satellite
  const btn = document.querySelector<HTMLButtonElement>('.basemap .bm-toggle');
  if (btn) {
    // The button names the view it switches to.
    btn.innerHTML = b === 'satellite' ? '<span aria-hidden="true">🗺️</span> Map' : '<span aria-hidden="true">🛰️</span> Satellite';
    btn.title = b === 'satellite' ? 'Switch to the street map' : 'Switch to satellite imagery';
    btn.setAttribute('aria-pressed', String(b === 'satellite'));
  }
}
class BasemapControl extends L.Control {
  onAdd() {
    // "Use my location" sits beside the Map/Satellite switch.
    const div = L.DomUtil.create('div', 'basemap');
    div.innerHTML = '<button id="locate" class="locate" type="button" title="Use my location" aria-label="Use my location">📍</button><button type="button" class="bm-toggle"></button>';
    L.DomEvent.disableClickPropagation(div);
    div.querySelector<HTMLButtonElement>('.bm-toggle')!.onclick = () => setBasemap(basemap === 'satellite' ? 'map' : 'satellite');
    return div;
  }
}
new BasemapControl({ position: 'bottomright' }).addTo(map);
setBasemap(basemap);
const canvas = L.canvas({ padding: 0.5 });
const dotLayer = L.layerGroup();      // every beach as a fast canvas dot (zoomed out)
const iconLayer = L.layerGroup();     // umbrellas for beaches in view (zoomed in)
const rankedLayer = L.layerGroup().addTo(map);
const ICON_ZOOM = 10;
const LABEL_ZOOM = 14;
let originMarker: L.Marker | null = null;

map.on('click', (e: L.LeafletMouseEvent) => setOrigin({ lat: e.latlng.lat, lon: e.latlng.lng, label: 'map point' }));

const jumpOptions = () => `<option value="">Jump to…</option>${JUMPS.map((j, i) => `<option value="${i}">${esc(j.label)}</option>`).join('')}`;
class JumpControl extends L.Control {
  onAdd() {
    const div = L.DomUtil.create('div', 'jump');
    // On phones the select is shown as a round globe button (it stays a native select, so tapping opens the picker).
    div.innerHTML = `<span class="jump-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg></span><select aria-label="Jump to region" title="Jump to region">${jumpOptions()}</select>`;
    L.DomEvent.disableClickPropagation(div);
    const sel = div.querySelector('select')!;
    sel.onchange = () => { if (sel.value) map.fitBounds(JUMPS[+sel.value].bounds); sel.value = ''; };
    return div;
  }
}
const jumpCtl = new JumpControl({ position: 'topright' }).addTo(map);
// Phones: the globe button sits beside the Map/Satellite switch instead of in the top corner.
{
  const phone = matchMedia('(max-width: 760px)');
  const place = () => {
    const el = jumpCtl.getContainer()!, bm = document.querySelector<HTMLElement>('.leaflet-control.basemap')!;
    if (phone.matches) bm.prepend(el);
    else (document.querySelector('#map .leaflet-top.leaflet-right') as HTMLElement).prepend(el);
    bm.classList.toggle('with-jump', phone.matches);
  };
  place();
  phone.addEventListener('change', place);
}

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
    // On satellite, EOX's place labels stop at zoom 14, so beach names are written on the map from there.
    const labels = basemap === 'satellite' && map.getZoom() >= LABEL_ZOOM;
    for (const b of state.beaches) {
      if (!view.contains([b.lat, b.lon]) || ++n > 800) continue;
      L.marker([b.lat, b.lon], { icon: b.inland ? lakeIcon : beachIcon, keyboard: false, title: b.name })
        .bindTooltip(labels ? esc(b.name) : tip(b), labels ? { permanent: true, direction: 'right', className: 'beach-label', offset: [4, -10] } : {})
        .on('click', (e) => { L.DomEvent.stopPropagation(e); select(b.id); }).addTo(iconLayer);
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
const phone = window.matchMedia('(max-width: 760px)');
/** On phones the panel is short: scroll past the header to the controls (results) or straight to a beach's details. */
function scrollPanelTo(sel: '.settings' | '#results') {
  const panel = $('#panel');
  panel.scrollTop = phone.matches ? $(sel).getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop : 0;
}

function setOrigin(o: Origin, opts: { tz?: string; selectId?: string } = {}) {
  state.list = null;
  state.shared = null;
  state.showLists = false;
  state.error = '';
  state.origin = o;
  state.selected = opts.selectId ?? null;
  if (opts.tz && opts.tz !== state.tz) { state.tz = opts.tz; buildWhen(); }
  originMarker?.remove();
  originMarker = L.marker([o.lat, o.lon], {
    icon: L.divIcon({ className: 'pin-wrap', html: '<span class="origin"></span>', iconSize: [18, 18], iconAnchor: [9, 9] }),
    zIndexOffset: 2000,
  }).bindTooltip('Searching from here').addTo(map);
  refresh(true);
  scrollPanelTo('.settings');
}

function syncUrl() {
  const q = new URLSearchParams();
  if (state.origin && !state.list) {
    q.set('lat', state.origin.lat.toFixed(4));
    q.set('lon', state.origin.lon.toFixed(4));
    if (state.origin.label !== 'you') q.set('from', state.origin.label);
  }
  if (state.shared) { q.set('list', state.shared.name); q.set('beaches', state.shared.beaches.map((x) => x.id).join(',')); }
  if (state.selected) q.set('b', state.selected);
  q.set('a', state.activity);
  history.replaceState(null, '', `?${q}${location.hash}`);
}

let refreshSeq = 0; // a newer refresh makes older in-flight ones drop their results

/** While new conditions load, keep the open beach on screen but dimmed, with a note. */
function markDetailUpdating() {
  const d = document.querySelector('.detail');
  if (!d || d.classList.contains('updating')) return;
  d.classList.add('updating');
  d.insertAdjacentHTML('afterbegin', '<p class="updating-note" role="status">Updating conditions…</p>');
}

/** What to rank: a list's beaches (distance 0, no penalty), or the nearest beaches plus saved beaches in the region. */
function candidates(o: Origin): { b: Beach; d: number }[] {
  if (state.list) {
    const l = currentList();
    return (l?.beaches ?? []).map(resolve).filter((b): b is Beach => !!b).map((b) => ({ b, d: 0 }));
  }
  const nearest = nearestBeaches(o);
  const have = new Set(nearest.map((n) => n.b.id));
  const extra = savedNear(o.lat, o.lon)
    .filter((b) => !have.has(b.id) && !(state.activity === 'surf' && b.inland))
    .map((b) => ({ b, d: haversineKm(o.lat, o.lon, b.lat, b.lon) }));
  return [...nearest, ...extra];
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
  syncControls();
  const originIsland = islandOf(o.lat, o.lon);
  const nearest = candidates(o);
  state.notice = !state.list && nearest.length && nearest[0].d > 150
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
      rankBeach(b, cond.get(b.id) ?? { time: '' }, alerts, state.activity, d, !state.list && (b.island ?? 'mainland') !== originIsland, state.units));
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
    const pts = (state.list ? state.ranked : split(state.ranked).top.slice(0, 6)).map((r) => [r.beach.lat, r.beach.lon] as [number, number]);
    map.fitBounds(L.latLngBounds(state.list ? pts : [[o.lat, o.lon], ...pts]).pad(0.25), { maxZoom: 13 });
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
  syncControls();
  if (state.origin) {
    const originIsland = islandOf(state.origin.lat, state.origin.lon);
    state.ranked = state.ranked.map((r) =>
      rankBeach(r.beach, r.cond, state.alerts, state.activity, r.distanceKm, !state.list && (r.beach.island ?? 'mainland') !== originIsland, state.units));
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
  if (!refreshing) setCollapsed(false);   // details live in the panel
  state.selected = id;
  syncUrl();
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
interface Hit { listId?: string; label: string; sub: string; kind: 'place' | 'beach' | 'locate' | 'list'; lat: number; lon: number; tz?: string; beachId?: string; inland?: boolean }
const dlg = $<HTMLDialogElement>('#sdlg');
const qInput = $<HTMLInputElement>('#q');
const RECENT_KEY = 'fab:recent';
let hits: Hit[] = [];
let active = 0;
let placeAbort: AbortController | null = null;
let placeTimer = 0;
const placeCache = new Map<string, Hit[]>();

/** Lower-case and strip accents and apostrophes (incl. the Hawaiian ʻokina), keeping a map back to the original indices, so "rincon" finds "Rincón" and "kaan" finds "Kaʻanapali". */
function fold(s: string): { text: string; idx: number[] } {
  let text = ''; const idx: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const f = s[i].normalize('NFD').replace(/\p{M}|['’ʻ`]/gu, '').toLowerCase();
    for (const ch of f) { text += ch; idx.push(i); }
  }
  return { text, idx };
}
const foldStr = (s: string) => fold(s).text;

function highlight(label: string, term: string): string {
  const t = foldStr(term.trim());
  if (!t) return esc(label);
  const { text, idx } = fold(label);
  const at = text.indexOf(t);
  if (at < 0) return esc(label);
  const start = idx[at], end = idx[at + t.length - 1] + 1;
  return `${esc(label.slice(0, start))}<mark>${esc(label.slice(start, end))}</mark>${esc(label.slice(end))}`;
}

/** 0 = name starts with the term, 1 = a word starts with it, 2 = contains it; null = no match. */
function matchRank(name: string, t: string): number | null {
  const f = foldStr(name);
  const at = f.indexOf(t);
  if (at < 0) return null;
  if (at === 0) return 0;
  return /[\s'’(-]/.test(f[at - 1]) ? 1 : 2;
}

function beachMatches(term: string): Hit[] {
  const t = foldStr(term.trim());
  if (t.length < 2) return [];
  const o = state.origin;
  const found: { b: Beach; r: number; d: number }[] = [];
  for (const b of state.beaches) {
    let r = matchRank(b.name, t);
    if (r === null) for (const n of b.altNames ?? []) { const ra = matchRank(n, t); if (ra !== null) r = Math.min(r ?? 9, ra + 0.5); }
    if (r === null) continue;
    found.push({ b, r, d: o ? haversineKm(o.lat, o.lon, b.lat, b.lon) : 0 });
  }
  found.sort((x, y) => x.r - y.r || x.d - y.d || x.b.name.localeCompare(y.b.name));
  return found.slice(0, 8).map(({ b }) => ({
    label: b.name, sub: place(b), kind: 'beach', lat: b.lat, lon: b.lon, beachId: b.id, inland: b.inland,
  }));
}

async function placeMatches(term: string, signal: AbortSignal): Promise<Hit[]> {
  const key = foldStr(term.trim());
  if (placeCache.has(key)) return placeCache.get(key)!;
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(term.trim())}&count=30&language=en&format=json`, { signal });
  const json = await res.json();
  const out: Hit[] = (json.results ?? [])
    .filter((r: any) => SEARCH_COUNTRIES.has(r.country_code))
    .slice(0, 6)
    .map((r: any) => ({
      label: r.name,
      sub: [r.admin2 && r.admin2 !== r.name ? r.admin2 : '', r.admin1, r.country_code === 'US' ? '' : r.country].filter(Boolean).join(', '),
      kind: 'place', lat: r.latitude, lon: r.longitude, tz: r.timezone,
    }));
  placeCache.set(key, out);
  return out;
}

function recent(): Hit[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; }
}
function remember(h: Hit) {
  if (h.kind === 'locate') return;
  const list = [h, ...recent().filter((x) => !(x.label === h.label && Math.abs(x.lat - h.lat) < 1e-4 && Math.abs(x.lon - h.lon) < 1e-4))].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

const LOCATE_HIT: Hit = { label: 'Use my location', sub: 'Find beaches near you', kind: 'locate', lat: 0, lon: 0 };
const hitIcon = (h: Hit) => h.kind === 'list' ? '📋' : h.kind === 'locate' ? '📍' : h.kind === 'beach' ? (h.inland ? '🏞️' : '🏖️') : '🏙️';

function renderHits(groups: { title: string; items: Hit[]; note?: string }[], term: string) {
  hits = groups.flatMap((g) => g.items);
  if (active >= hits.length) active = 0;
  let i = 0;
  const html = groups.map((g) => {
    if (!g.items.length && !g.note) return '';
    const items = g.items.map((h) => {
      const n = i++;
      return `<li id="hit-${n}" role="option" class="hit" data-i="${n}" aria-selected="${n === active}">
        <span class="hi">${hitIcon(h)}</span>
        <span class="ht"><span class="hl">${highlight(h.label, term)}${h.beachId && isSaved(h.beachId) ? ` <span class="star" title="Saved">${STAR}</span>` : ''}</span>${h.sub ? `<small>${esc(h.sub)}</small>` : ''}</span>
        <span class="hk">${h.kind === 'beach' ? 'Beach' : h.kind === 'place' ? 'Place' : h.kind === 'list' ? 'List' : ''}</span>
      </li>`;
    }).join('');
    return `<li class="hgroup" role="presentation">${g.title}</li>${items}${g.note ? `<li class="none" role="presentation">${g.note}</li>` : ''}`;
  }).join('');
  const ul = $('#hits');
  ul.innerHTML = html || `<li class="none" role="presentation">Type a town, city or beach name.</li>`;
  qInput.setAttribute('aria-activedescendant', hits.length ? `hit-${active}` : '');
  ul.querySelectorAll<HTMLElement>('.hit').forEach((el) => {
    el.onmousemove = () => { if (active !== +el.dataset.i!) setActive(+el.dataset.i!); };
    el.onclick = () => choose(hits[+el.dataset.i!]);
  });
}

function setActive(n: number) {
  if (!hits.length) return;
  active = (n + hits.length) % hits.length;
  $('#hits').querySelectorAll<HTMLElement>('.hit').forEach((el) => el.setAttribute('aria-selected', String(+el.dataset.i! === active)));
  qInput.setAttribute('aria-activedescendant', `hit-${active}`);
  document.getElementById(`hit-${active}`)?.scrollIntoView({ block: 'nearest' });
}

function update() {
  const term = qInput.value;
  const t = term.trim();
  clearTimeout(placeTimer);
  placeAbort?.abort();
  active = 0;
  if (!t) {
    const rec = recent();
    const near = state.origin && !state.list ? savedNear(state.origin.lat, state.origin.lon) : [];
    const nearIds = new Set(near.map((b) => b.id));
    const lists = getLists().map((l): Hit => ({ label: l.name, sub: `${l.beaches.length} beach${l.beaches.length === 1 ? '' : 'es'}`, kind: 'list', lat: 0, lon: 0, listId: l.id }));
    return renderHits([
      { title: 'Start from', items: [LOCATE_HIT] },
      { title: `Saved near ${state.origin?.label ?? ''}`, items: near.map((b): Hit => ({ label: b.name, sub: place(b), kind: 'beach', lat: b.lat, lon: b.lon, beachId: b.id, inland: b.inland })) },
      { title: 'Your lists', items: lists },
      { title: 'Recent', items: rec.filter((h) => !h.beachId || !nearIds.has(h.beachId)) },
    ], '');
  }
  const beaches = beachMatches(term);
  const tf = foldStr(t);
  const listHits = getLists().filter((l) => foldStr(l.name).includes(tf)).map((l): Hit => ({ label: l.name, sub: `${l.beaches.length} beach${l.beaches.length === 1 ? '' : 'es'}`, kind: 'list', lat: 0, lon: 0, listId: l.id }));
  // Strong beach-name matches go first; otherwise places, which are what most searches are for.
  const beachFirst = beaches.length > 0 && matchRank(beaches[0].label, foldStr(t)) === 0;
  const show = (places: Hit[], note?: string) => {
    const pg = { title: 'Places', items: places, note };
    const bg = { title: 'Beaches', items: beaches };
    const groups = [...(listHits.length ? [{ title: 'Your lists', items: listHits }] : []), ...(beachFirst ? [bg, pg] : [pg, bg])];
    if (!places.length && !beaches.length && !listHits.length && !note) {
      return renderHits([{ title: 'No matches', items: [], note: 'No places or beaches found in the areas this site covers.' }], term);
    }
    renderHits(groups, term);
  };
  const cached = placeCache.get(foldStr(t));
  if (cached) return show(cached);
  if (t.length < 2) return show([]);
  show([], 'Searching places…');
  placeTimer = window.setTimeout(async () => {
    const ctl = new AbortController(); placeAbort = ctl;
    try {
      const places = await placeMatches(term, ctl.signal);
      if (qInput.value === term) show(places);
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && qInput.value === term) show([], 'Place search is unavailable right now; beach names still work.');
    }
  }, 200);
}

function choose(h: Hit | undefined) {
  if (!h) return;
  closeSearch();
  if (h.kind === 'locate') return $('#locate').click();
  if (h.kind === 'list') return openList(h.listId!);
  remember(h);
  setOrigin({ lat: h.lat, lon: h.lon, label: h.label }, { tz: h.tz, selectId: h.beachId });
}

function openSearch(prefill = '') {
  if (dlg.open) return;
  dlg.showModal();
  if (prefill) qInput.value = prefill;
  qInput.focus();
  qInput.select();
  update();
}
function closeSearch() { if (dlg.open) dlg.close(); }

qInput.oninput = update;
qInput.onkeydown = (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(hits[active]); }
};
$('#open-search').onclick = () => openSearch();
$('#sclose').onclick = closeSearch;
dlg.onclick = (e) => { if (e.target === dlg) closeSearch(); };   // backdrop click
document.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); openSearch(); }
});

// ---------- saved beaches and lists (src/lists.ts; kept in this browser) ----------
/** Saved beaches only surface automatically near where you're looking: within this distance of the search. */
const REGION_KM = 80;
const STAR = '★';
const isSaved = (id: string) => savedIds().has(id);
const toListBeach = (b: Beach): ListBeach => ({ id: b.id, name: b.name, sub: place(b), lat: b.lat, lon: b.lon, inland: b.inland });
/** The current beach for a list entry; matched by name nearby if OpenStreetMap changed its id. */
const resolve = (x: ListBeach) => state.beaches.find((y) => y.id === x.id)
  ?? state.beaches.find((y) => y.name === x.name && haversineKm(y.lat, y.lon, x.lat, x.lon) < 0.5);
/** Saved beaches within REGION_KM of a point. */
function savedNear(lat: number, lon: number): Beach[] {
  return allSaved().map(resolve).filter((b): b is Beach => !!b && haversineKm(lat, lon, b.lat, b.lon) <= REGION_KM);
}

let prevOrigin: Origin | null = null;
const SHARED = 'shared';
/** The list being ranked: one of yours, or one opened from a share link. */
const currentList = () => (state.list === SHARED ? state.shared : state.list ? getList(state.list) : undefined) ?? undefined;
/** Rank a list's beaches, wherever they are. */
function openList(id: string, shared?: BeachList) {
  const l = shared ?? getList(id);
  if (!l) return;
  state.shared = shared ?? null;
  const beaches = l.beaches.map(resolve).filter((b): b is Beach => !!b);
  state.showLists = false;
  if (!beaches.length) { state.error = `“${l.name}” has no beaches yet. Open a beach and use Save to add it.`; return renderResults(); }
  if (!state.list) prevOrigin = state.origin;
  state.list = id;
  state.error = '';
  state.selected = null;
  const lat = beaches.reduce((t, b) => t + b.lat, 0) / beaches.length, lon = beaches.reduce((t, b) => t + b.lon, 0) / beaches.length;
  state.origin = { lat, lon, label: l.name };
  originMarker?.remove(); originMarker = null;
  setCollapsed(false);
  closeSearch();
  refresh(true);
  scrollPanelTo('.settings');
}
function closeList() {
  state.list = null;
  state.shared = null;
  state.selected = null;
  if (prevOrigin) setOrigin(prevOrigin);
  else { state.origin = null; state.ranked = []; drawRanked(); syncUrl(); renderResults(); }
}
function showListsView() {
  state.showLists = true;
  setCollapsed(false);
  renderResults();
  scrollPanelTo('#results');
}

// ---------- list identity: each list gets its own colour and badge ----------
// Colours come from the list's id, so they stay the same on every device; clashes go to the next unused colour.
const LIST_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#1d4ed8', '#be185d', '#15803d', '#a16207', '#b91c1c', '#0369a1', '#6d28d9'];
function listColors(lists: BeachList[]): Map<string, string> {
  const out = new Map<string, string>(), used = new Set<number>();
  for (const l of lists) {
    let i = [...l.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % LIST_COLORS.length;
    for (let k = 0; k < LIST_COLORS.length && used.has(i) && used.size < LIST_COLORS.length; k++) i = (i + 1) % LIST_COLORS.length;
    used.add(i); out.set(l.id, LIST_COLORS[i]);
  }
  return out;
}
/** A list's badge: the emoji its name starts with, or its first letter. */
function listMark(name: string): string {
  const emoji = name.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u);
  return emoji ? emoji[0] : ([...name.trim()][0] ?? '?').toUpperCase();
}
/** The name without a leading emoji (it is already shown in the badge). */
const listTitle = (name: string) => name.replace(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*\s*/u, '') || name;
const listBadge = (l: BeachList, color: string, cls = '') => `<span class="lc-badge${cls ? ' ' + cls : ''}" style="--lc:${color}" aria-hidden="true">${esc(listMark(l.name))}</span>`;

/** The Save control on a beach: a checkbox per list, and a box to start a new list. */
function saveMenu(b: Beach): string {
  const lists = getLists(), colors = listColors(lists);
  return `<div class="savebox" role="group" aria-label="Save to lists" hidden>
    <p class="small">Save to a list (kept in this browser)</p>
    ${lists.map((l) => `<label class="savel"><input type="checkbox" data-list="${l.id}" ${l.beaches.some((x) => x.id === b.id) ? 'checked' : ''}/> ${listBadge(l, colors.get(l.id)!, 'sm')}<span class="sl-name">${esc(listTitle(l.name))}</span> <span class="small">${l.beaches.length}</span></label>`).join('')}
    <form class="newlist"><input name="n" placeholder="${lists.length ? 'New list' : 'Favorites'}" aria-label="New list name" maxlength="60" autocomplete="off"/><button class="btn">${lists.length ? 'Add list' : 'Save'}</button></form>
  </div>`;
}

// ---------- rendering ----------// ---------- icon chips: tap one to see what it means ----------
type Chip = Pick<Reason, 'icon' | 'short' | 'text' | 'effect'>;
const chip = (x: Chip, big = false) =>
  `<button type="button" class="ic ${x.effect}${big ? ' big' : ''}" data-tip="${esc(x.text)}" aria-label="${esc(x.text)}"><span class="ic-i" aria-hidden="true">${x.icon}</span>${x.short ? `<span class="ic-s">${esc(x.short)}</span>` : ''}</button>`;
const info = (text: string) => `<button type="button" class="info" data-tip="${esc(text)}" aria-label="What does this mean?">ⓘ</button>`;
function hazardChip(h: string): Chip {
  const nws: [RegExp, string][] = [[/rip current/i, 'Rip current'], [/high surf/i, 'High surf'], [/hurricane/i, 'Hurricane'], [/tropical storm/i, 'Storm'],
    [/tsunami/i, 'Tsunami'], [/storm surge|coastal flood/i, 'Flooding'], [/small craft/i, 'Small craft'], [/beach hazards/i, 'Hazards']];
  const [icon, short] = /^NWS/.test(h) ? ['⚠️', nws.find(([re]) => re.test(h))?.[1] ?? 'NWS alert']
    : /thunder/i.test(h) ? ['⛈️', 'Storms'] : /gust/i.test(h) ? ['💨', 'Gusts'] : /surf/i.test(h) ? ['🌊', 'Rough'] : /closed|private/i.test(h) ? ['🚫', 'Closed'] : ['⚠️', 'Hazard'];
  return { icon, short, text: h, effect: 'bad' };
}
const weatherIcon = (code: number) => code <= 1 ? '☀️' : code === 2 ? '⛅' : code === 3 ? '☁️' : code <= 48 ? '🌫️' : code <= 57 ? '🌦️'
  : code <= 67 ? '🌧️' : code <= 77 ? '🌨️' : code <= 82 ? '🌦️' : code <= 86 ? '🌨️' : '⛈️';

// One shared popup for every [data-tip] element. Runs in the capture phase, so tapping a chip inside a
// card explains it instead of opening the beach.
const tipEl = document.createElement('div');
tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); tipEl.hidden = true;
document.body.append(tipEl);
let tipFor: HTMLElement | null = null;
function hideTip() { tipEl.hidden = true; tipFor?.removeAttribute('aria-expanded'); tipFor = null; }
function showTip(t: HTMLElement) {
  tipFor?.removeAttribute('aria-expanded');
  tipFor = t; t.setAttribute('aria-expanded', 'true');
  tipEl.textContent = t.dataset.tip!;
  tipEl.hidden = false;
  const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
  const below = r.bottom + 8 + h < innerHeight;
  tipEl.style.left = `${left}px`;
  tipEl.style.top = `${below ? r.bottom + 8 : r.top - h - 8}px`;
}
document.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
  if (t) { e.stopPropagation(); e.preventDefault(); return tipFor === t ? hideTip() : showTip(t); }
  if (!tipEl.contains(e.target as Node)) hideTip();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
addEventListener('resize', hideTip);
document.addEventListener('scroll', hideTip, true);

/** Tide curve as an SVG: modelled sea level from 6 h before to 24 h after the selected hour. */
function tideGraph(tc: NonNullable<Conditions['tideCurve']>, u: Units, nowLabel: string, tz: string): string {
  const pts = tc.levels.map((v, i) => (v === null ? null : { i, v })).filter((p): p is { i: number; v: number } => !!p);
  if (pts.length < 6) return '';
  const W = 340, H = 170, L = 10, R = 10, T = 38, B = 38;   // rows: Now label, high labels, curve, low labels, hour ticks
  const n = tc.levels.length - 1;
  const lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), span = Math.max(hi - lo, 0.05);
  const x = (i: number) => L + (i / n) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / span) * (H - T - B);
  const f = (v: number) => v.toFixed(1);
  let d = `M${f(x(pts[0].i))},${f(y(pts[0].v))}`;
  for (let k = 0; k < pts.length - 1; k++) {   // Catmull-Rom spline through the hourly points
    const p0 = pts[k - 1] ?? pts[k], p1 = pts[k], p2 = pts[k + 1], p3 = pts[k + 2] ?? p2;
    d += ` C${f(x(p1.i) + (x(p2.i) - x(p0.i)) / 6)},${f(y(p1.v) + (y(p2.v) - y(p0.v)) / 6)} ${f(x(p2.i) - (x(p3.i) - x(p1.i)) / 6)},${f(y(p2.v) - (y(p3.v) - y(p1.v)) / 6)} ${f(x(p2.i))},${f(y(p2.v))}`;
  }
  const last = pts[pts.length - 1];
  const area = `${d} L${f(x(last.i))},${H - 16} L${f(x(pts[0].i))},${H - 16} Z`;
  const ht = (v: number) => (u.metric ? `${v >= 0 ? '+' : ''}${v.toFixed(1)} m` : `${v >= 0 ? '+' : ''}${(v * 3.281).toFixed(1)} ft`);
  /** Keep labels inside the graph: anchor them inward near the edges. */
  const lbl = (cx: number) => (cx < 60 ? `x="${f(Math.max(cx - 6, 2))}" text-anchor="start"` : cx > W - 60 ? `x="${f(Math.min(cx + 6, W - 2))}" text-anchor="end"` : `x="${f(cx)}" text-anchor="middle"`);
  const marks = pts.slice(1, -1).flatMap((p, k) => {
    const a = pts[k].v, c = pts[k + 2].v;
    const kind = p.v >= a && p.v > c ? 'High' : p.v <= a && p.v < c ? 'Low' : null;
    if (!kind) return [];
    const ty = kind === 'High' ? Math.max(y(p.v) - 8, 26) : y(p.v) + 15;
    return [{ dot: `<circle cx="${f(x(p.i))}" cy="${f(y(p.v))}" r="3" class="tg-x"/>`,
      // Labels sit on a backing pill (sized in wireTide) so the grid or the time line never runs through the text.
      text: `<g class="tg-lab"><rect class="tg-bg" rx="3"/><text ${lbl(x(p.i))} y="${f(ty)}" class="tg-l">${kind} ${isoHourLabel(tc.times[p.i])} · ${ht(p.v)}</text></g>` }];
  });
  const ticks = tc.times.map((t, i) => (+t.slice(11, 13) % 6 === 0 ? i : -1)).filter((i) => i >= 0)
    .map((i) => `<line x1="${f(x(i))}" x2="${f(x(i))}" y1="${T - 12}" y2="${H - 16}" class="tg-g"/><text x="${f(x(i))}" y="${H - 4}" class="tg-t" text-anchor="middle">${+tc.times[i].slice(11, 13) === 0 ? tc.times[i].slice(5, 10).replace('-', '/') : isoHourLabel(tc.times[i])}</text>`).join('');
  const atV = tc.levels[tc.at];
  // The red time line can be dragged (or moved with the arrow keys) to read the height at any time; wireTide does that.
  const cur = `<g class="tg-cur"${atV === null ? ' visibility="hidden"' : ''}>
    <line x1="${f(x(tc.at))}" x2="${f(x(tc.at))}" y1="16" y2="${H - 16}" class="tg-now"/>
    <circle cx="${f(x(tc.at))}" cy="${f(atV === null ? T : y(atV))}" r="5" class="tg-dot"/>
    <rect class="tg-hit" x="${f(x(tc.at) - 14)}" y="0" width="28" height="${H}"/>
    <g class="tg-lab tg-nlab"><rect class="tg-bg" rx="3"/><text ${lbl(x(tc.at))} y="12" class="tg-n">${atV === null ? '' : `${esc(nowLabel)} ${ht(atV)}`}</text></g></g>`;
  const data = `data-n="${n}" data-l="${L}" data-r="${R}" data-w="${W}" data-t="${T}" data-b="${B}" data-h="${H}" data-lo="${lo}" data-span="${span}" data-t0="${tc.times[0]}" data-at="${tc.at}" data-metric="${u.metric ? 1 : 0}" data-now="${esc(nowLabel)}" data-tz="${esc(tz)}"`;
  return `<svg class="tide" viewBox="0 0 ${W} ${H}" ${data} tabindex="0" role="slider" aria-label="Tide graph: modelled sea level. Drag or use the arrow keys to read the height at another time." aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${tc.at}" aria-valuetext="${atV === null ? '' : `${esc(nowLabel)}: ${ht(atV)}`}">
    <defs><linearGradient id="tg-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="tg-s1"/><stop offset="1" class="tg-s2"/></linearGradient></defs>
    ${ticks}<path d="${area}" fill="url(#tg-fill)"/><path d="${d}" class="tg-c"/>${marks.map((m) => m.dot).join('')}${cur}${marks.map((m) => m.text).join('')}</svg>`;
}

/** Size each label's backing pill to its text. */
function fitTideLabel(g: SVGGElement) {
  const t = g.querySelector('text')!, r = g.querySelector('rect')!;
  if (!t.textContent) { r.setAttribute('width', '0'); return; }
  const b = t.getBBox();
  r.setAttribute('x', String(b.x - 3)); r.setAttribute('y', String(b.y - 1));
  r.setAttribute('width', String(b.width + 6)); r.setAttribute('height', String(b.height + 2));
}

/** Make the tide graph's time line draggable: drag, tap, or arrow keys (15 minutes a step; Home returns to the selected time). */
function wireTide(svg: SVGSVGElement) {
  svg.querySelectorAll<SVGGElement>('.tg-lab').forEach(fitTideLabel);
  const ds = svg.dataset, n = +ds.n!, L = +ds.l!, R = +ds.r!, W = +ds.w!, T = +ds.t!, B = +ds.b!, H = +ds.h!, lo = +ds.lo!, span = +ds.span!, at = +ds.at!;
  const metric = ds.metric === '1', t0 = Date.parse(`${ds.t0}:00Z`);   // local wall time, handled as UTC to avoid time zone shifts
  const curve = svg.querySelector<SVGPathElement>('.tg-c')!, len = curve.getTotalLength();
  const cur = svg.querySelector<SVGGElement>('.tg-cur')!, line = cur.querySelector('line')!, dot = cur.querySelector('circle')!, hit = cur.querySelector<SVGRectElement>('.tg-hit')!;
  const lab = cur.querySelector<SVGGElement>('.tg-nlab')!, text = lab.querySelector('text')!;
  const first = curve.getPointAtLength(0).x, last = curve.getPointAtLength(len).x;
  const ht = (v: number) => (metric ? `${v >= 0 ? '+' : ''}${v.toFixed(1)} m` : `${v >= 0 ? '+' : ''}${(v * 3.281).toFixed(1)} ft`);
  /** The curve's y at a given x (the curve runs left to right, so a binary search along its length finds it). */
  const yAt = (px: number) => { let a = 0, b = len; for (let k = 0; k < 24; k++) { const m = (a + b) / 2; if (curve.getPointAtLength(m).x < px) a = m; else b = m; } return curve.getPointAtLength((a + b) / 2).y; };
  const clock = (mins: number) => { const d = new Date(t0 + mins * 60000), h = d.getUTCHours(), m = d.getUTCMinutes(); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  // The actual current time, in minutes from the first point (the curve's times are the beach's local wall time).
  const wall = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: ds.tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(Date.now()).map((p) => [p.type, +p.value]));
  const nowMins = (Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) - t0) / 60000;
  const nowInRange = nowMins >= 0 && nowMins <= n * 60;
  const selectedIsNow = ds.now === 'Now';
  const goBtn = svg.parentElement!.querySelector<HTMLButtonElement>('.tg-go');
  const home = selectedIsNow ? at * 60 : nowMins;
  let pos = at * 60;   // minutes from the first point
  const show = (mins: number) => {
    const px0 = L + (mins / 60 / n) * (W - L - R);
    const px = Math.min(Math.max(px0, first), last);
    pos = ((px - L) / (W - L - R)) * n * 60;
    const py = yAt(px), v = lo + (1 - (py - T) / (H - T - B)) * span;
    const atNow = nowInRange && Math.abs(pos - nowMins) < 1;
    const label = `${Math.round(pos) === at * 60 ? ds.now : atNow ? 'Now' : clock(Math.round(pos))} ${ht(v)}`;
    if (goBtn) goBtn.hidden = !(selectedIsNow ? Math.round(pos) !== at * 60 : nowInRange && !atNow);
    cur.removeAttribute('visibility');
    line.setAttribute('x1', String(px)); line.setAttribute('x2', String(px));
    dot.setAttribute('cx', String(px)); dot.setAttribute('cy', String(py));
    hit.setAttribute('x', String(px - 14));
    text.textContent = label;
    text.setAttribute('x', String(px < 60 ? Math.max(px - 6, 2) : px > W - 60 ? Math.min(px + 6, W - 2) : px));
    text.setAttribute('text-anchor', px < 60 ? 'start' : px > W - 60 ? 'end' : 'middle');
    fitTideLabel(lab);
    svg.classList.toggle('moved', Math.round(pos) !== at * 60);
    svg.setAttribute('aria-valuenow', String(Math.round(pos / 60)));
    svg.setAttribute('aria-valuetext', label.replace(' ', ': '));
  };
  const toMins = (e: PointerEvent) => { const r = svg.getBoundingClientRect(); const vx = ((e.clientX - r.left) / r.width) * W; return ((vx - L) / (W - L - R)) * n * 60; };
  const snap = (m: number) => Math.round(m / 15) * 15;
  svg.addEventListener('pointerdown', (e) => { if (e.button) return; svg.setPointerCapture(e.pointerId); svg.classList.add('dragging'); show(snap(toMins(e))); });
  svg.addEventListener('pointermove', (e) => { if (svg.hasPointerCapture(e.pointerId)) show(snap(toMins(e))); });
  const end = (e: PointerEvent) => { if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId); svg.classList.remove('dragging'); };
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
  svg.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 60 : 15;
    if (e.key === 'ArrowLeft') show(snap(pos) - step);
    else if (e.key === 'ArrowRight') show(snap(pos) + step);
    else if (e.key === 'Home' || e.key === 'Escape') show(at * 60);
    else return;
    e.preventDefault();
  });
  if (goBtn) {
    goBtn.hidden = selectedIsNow || !nowInRange;
    goBtn.onclick = () => show(home);
  }
}

// ---------- rendering ----------
// "Puerto Rico (main island), Puerto Rico" reads as a repeat: name the island only when it isn't the main one.
const place = (b: Beach) => {
  const cc = countryOf(b.area), area = areaName(b.area), country = cc === 'US' || cc === 'VG' || area === countryName(cc) ? undefined : countryName(cc);
  return [b.island === 'pr' ? undefined : islandName(b.island), area, country].filter(Boolean).join(', ');
};

function card(r: Ranked, n?: number): string {
  // Cards stay to one row of chips where possible: distance is already in the line above, the sky icon needs no word,
  // and missing data (usually just lifeguard status) is listed in the beach's details.
  const known = r.reasons.filter((x) => x.effect !== 'unknown' && x.icon !== '🚗')
    .map((x) => (['☀️', '⛅', '☁️'].includes(x.icon) ? { ...x, short: '' }
      : x.icon === '💨' ? { ...x, short: x.short.replace(/ [NSEW]{1,3}$/, '') } : x));
  // A beach that isn't recommended just shows why: its hazards (with the wave height on the rough-water one).
  const hazards = r.hazards.map(hazardChip).map((h) => (h.short === 'Rough' && r.nearshoreWave !== undefined ? { ...h, short: `Rough ${fmtWave(r.nearshoreWave, state.units)}` } : h));
  const chips = hazards.length ? hazards : [
    ...known,
  ];
  return `
    <li><div class="card ${r.hazards.length ? 'flag' : ''}" data-id="${r.beach.id}">
      <span class="score" style="--c:${scoreColor(r)}" aria-hidden="true">${r.hazards.length ? '!' : r.score}</span>
      <span class="body">
        <button type="button" class="card-open name">${n ? `<span class="n">${n}.</span> ` : ''}${esc(r.beach.name)}${isSaved(r.beach.id) ? ` <span class="star" title="Saved">${STAR}</span>` : ''}<span class="sr">, ${r.hazards.length ? 'not recommended' : `score ${r.score}`}</span></button>
        <span class="meta">${r.beach.inland ? '🏞️ ' : ''}${esc(place(r.beach))}${state.list ? '' : ` · ${fmtKm(r.distanceKm, state.units)}`}</span>
      </span>
      <span class="ics">${chips.map((x) => chip(x)).join('')}</span>
    </div></li>`;
}

/** Show the current activity and units in the controls, whichever view is open. */
function syncControls() {
  document.querySelectorAll<HTMLButtonElement>('[data-activity]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.activity === state.activity)));
  $('#units').textContent = state.units.metric ? 'Units: m, °C' : 'Units: ft, °F';
}

function renderResults(loadingText?: string) {
  syncControls();
  const el = $('#results');
  const err = (state.error ? `<p class="notice">${esc(state.error)}</p>` : '') + (state.notice ? `<p class="notice">${esc(state.notice)}</p>` : '');
  if (loadingText) { el.innerHTML = `${err}<p class="loading">${esc(loadingText)}</p>`; return; }
  if (state.showLists) return renderListsView(el, err);
  if (!state.origin) {
    const n = state.beaches.length;
    const lists = getLists(), colors = listColors(lists);
    el.innerHTML = `${err}${lists.length ? `<h3 class="saved-h">Your lists</h3><div class="chips listchips">${lists.map((l) => `<button class="chip lchip" data-list="${l.id}" style="--lc:${colors.get(l.id)}">${listBadge(l, colors.get(l.id)!, 'sm')}<span>${esc(listTitle(l.name))}</span> <span class="small">${l.beaches.length}</span></button>`).join('')}</div>` : ''}<div class="empty"><p>Search for a place, use your location, or click the map to rank the ${NEAREST} nearest beaches for your activity, using live wind, wave, tide and alert data.</p>
      <p class="small">${n ? `${n.toLocaleString()} named beaches` : 'Beaches'} across ${coverageLong()}. Coral dots are sea beaches, blue dots lake and river beaches.</p></div>`;
    el.querySelectorAll<HTMLButtonElement>('.listchips .chip').forEach((c) => (c.onclick = () => openList(c.dataset.list!)));
    return;
  }
  if (state.loading) { el.innerHTML = `${err}<p class="loading">Checking conditions at ${state.list ? 'the beaches in this list' : `${NEAREST} beaches`}…</p>`; return; }
  const { top, flagged } = split(state.ranked);
  const act = ACTIVITIES.find((a) => a.id === state.activity)!;
  el.innerHTML = `${err}
    ${state.list
      ? `<div class="listbar${state.shared ? ' shared' : ''}"${(() => { const l = currentList(); return l && !state.shared ? ` style="--lc:${listColors(getLists()).get(l.id)}"` : ''; })()}><span class="lb-name">${state.shared ? '🔗 Shared list: ' : (() => { const l = currentList(); return l ? listBadge(l, listColors(getLists()).get(l.id)!, 'sm') + ' ' : '📋 '; })()}<strong>${esc(state.shared ? state.origin.label : listTitle(state.origin.label))}</strong> · ${state.ranked.length} beach${state.ranked.length === 1 ? '' : 'es'}</span>
          <span class="lb-actions">${state.shared ? '<button class="btn primary save-shared" type="button">☆ Save a copy</button>' : shareBtn('Share a link to this list', 'share-list')}<button class="btn ghost close-list">Close</button></span></div>
         <h2>Best for ${act.label.toLowerCase()} in this list ${info(rankInfo())}</h2>`
      : `<h2>Best for ${act.label.toLowerCase()} near ${esc(state.origin.label)} ${info(rankInfo())}</h2>`}
    ${top.length ? `<ol class="list">${top.map((r, i) => card(r, i + 1)).join('')}</ol>` : '<p class="empty">No nearby beach looks good for this right now.</p>'}
    ${flagged.length ? `<h3>Not recommended right now</h3><ul class="list">${flagged.map((r) => card(r)).join('')}</ul>` : ''}
    `;
  el.querySelectorAll<HTMLElement>('.card').forEach((c) => (c.onclick = () => select(c.dataset.id!)));
  el.querySelector<HTMLButtonElement>('.close-list')?.addEventListener('click', closeList);
  el.querySelector<HTMLButtonElement>('.save-shared')?.addEventListener('click', saveSharedCopy);
  const sl = el.querySelector<HTMLButtonElement>('.share-list');
  if (sl) sl.onclick = () => { const l = currentList(); if (l) shareList(sl, l); };
}

function rankInfo() {
  return `Scores rank ${state.list ? 'the beaches in this list' : `the ${NEAREST} nearest ${state.activity === 'surf' ? 'sea ' : ''}beaches, plus any saved beaches within ${fmtKm(REGION_KM, state.units)},`} against each other for this activity. `
    + 'Icons: green helps the score, amber is so-so, red hurts it. Tap any icon for details; open a beach to see everything, including what we have no data for. Wave heights at the beach are estimated from the offshore forecast and the direction each beach faces.';
}

// ---------- share ----------
const SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3.5M7.5 8 12 3.5 16.5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 11H6.5A1.5 1.5 0 0 0 5 12.5v7A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
/** A Share button. Both labels always take up space (one is hidden), so it never changes size when it says Copied. */
const shareBtn = (label: string, cls = '', text = 'Share') => `<button class="btn share ${cls}" type="button" title="${esc(label)}" aria-label="${esc(label)}">
  ${SHARE_SVG}<span class="slabel"><span class="s-idle">${text}</span><span class="s-done" aria-hidden="true">Copied</span></span></button>`;
/** Phones get the system share sheet; elsewhere the link is copied and the button says Copied for 2 seconds. */
async function shareLink(btn: HTMLButtonElement, url: string, title: string, text: string) {
  if (navigator.share && phone.matches) {
    try { await navigator.share({ title, text, url }); } catch { /* cancelled */ }
    return;
  }
  try { await navigator.clipboard.writeText(url); } catch { window.prompt('Copy this link:', url); return; }
  const label = btn.getAttribute('aria-label')!;
  btn.classList.add('done'); btn.setAttribute('aria-label', 'Link copied');
  setTimeout(() => { btn.classList.remove('done'); btn.setAttribute('aria-label', label); }, 2000);
}
/** A short link that opens this beach, ranked for the current activity. */
const beachLink = (b: Beach) => `${location.origin}/?${new URLSearchParams({ b: b.id, a: state.activity })}`;
function wireShare(b: Beach) {
  const btn = document.querySelector<HTMLButtonElement>('.detail .btn.share')!;
  const activity = ACTIVITIES.find((a) => a.id === state.activity)!;
  btn.onclick = () => shareLink(btn, beachLink(b), `${b.name} · Find a Beach`, `${b.name}: ${activity.label.toLowerCase()} conditions`);
}
/** A link that carries the whole list (its name and beach ids), so anyone can open it; nothing is stored. */
const listLink = (l: BeachList) => `${location.origin}/?${new URLSearchParams({ list: l.name, beaches: l.beaches.map((x) => x.id).join(','), a: state.activity })}`;
const shareList = (btn: HTMLButtonElement, l: BeachList) =>
  shareLink(btn, listLink(l), `${l.name} · Find a Beach`, `${l.name}: ${l.beaches.length} beach${l.beaches.length === 1 ? '' : 'es'} on Find a Beach`);
/** The list a share link describes, or null. Beaches no longer in the data are dropped (and counted). */
function listFromLink(q: URLSearchParams): { list: BeachList; missing: number } | null {
  const name = q.get('list')?.trim().slice(0, 60), ids = (q.get('beaches') ?? '').split(',').filter(Boolean).slice(0, 300);
  if (!name || !ids.length) return null;
  const found = [...new Set(ids)].map((id) => state.beaches.find((b) => b.id === id)).filter((b): b is Beach => !!b);
  return { list: { id: SHARED, name, beaches: found.map(toListBeach) }, missing: new Set(ids).size - found.length };
}
/** Save someone's shared list as your own (renamed if you already have one with that name), then show it. */
function saveSharedCopy() {
  const l = state.shared!;
  const names = new Set(getLists().map((x) => x.name.toLowerCase()));
  let name = l.name;
  for (let k = 2; names.has(name.toLowerCase()); k++) name = `${l.name} (${k})`;
  const mine = createList(name);
  for (const x of l.beaches) setInList(mine.id, x, true);
  state.shared = null;
  state.list = mine.id;
  state.origin = { ...state.origin!, label: name };
  state.notice = `Saved to your lists as “${name}”.`;
  syncUrl();
  renderResults();
}

function wireSave(b: Beach) {
  const btn = $<HTMLButtonElement>('.detail .save');
  const box = $<HTMLElement>('.detail .savebox');
  const show = () => {
    const on = isSaved(b.id);
    btn.setAttribute('aria-pressed', String(on));
    // Both labels always take up space (one is hidden), so saving never changes the button's width.
    btn.innerHTML = `<span class="slabel"><span${on ? ' class="hid"' : ''}>☆ Save</span><span${on ? '' : ' class="hid"'}>${STAR} Saved</span></span> <span class="caret" aria-hidden="true">▾</span>`;
    btn.title = on ? 'Saved: change lists' : 'Save to a list';
  };
  show();
  const open = (o: boolean) => {
    box.hidden = !o;
    btn.setAttribute('aria-expanded', String(o));
    if (o) box.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
  };
  btn.onclick = () => open(box.hidden);
  // Close the dropdown on a click outside it, or Escape.
  const outside = (e: Event) => {
    if (!btn.isConnected) return document.removeEventListener('click', outside);
    if (!box.hidden && !(e.target as HTMLElement).closest('.savewrap')) open(false);
  };
  document.addEventListener('click', outside);
  box.onkeydown = btn.onkeydown = (e) => { if (e.key === 'Escape') { open(false); btn.focus(); } };
  box.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((c) => (c.onchange = () => {
    setInList(c.dataset.list!, toListBeach(b), c.checked);
    show();
  }));
  box.querySelector<HTMLFormElement>('.newlist')!.onsubmit = (e) => {
    e.preventDefault();
    const input = (e.target as HTMLFormElement).n as HTMLInputElement;
    createList(input.value, toListBeach(b));
    document.removeEventListener('click', outside);
    box.outerHTML = saveMenu(b);
    wireSave(b);
    $<HTMLElement>('.detail .savebox').hidden = false;
    $<HTMLElement>('.detail .save').setAttribute('aria-expanded', 'true');
  };
}

function renderListsView(el: HTMLElement, err: string) {
  const lists = getLists(), colors = listColors(lists), a = account(), signedIn = a.status === 'in', tab = state.profileTab;
  const saved = new Set(lists.flatMap((l) => l.beaches.map((x) => x.id))).size;
  const stat = (t: 'lists' | 'posts', n: string, label: string, id = '') => `<button type="button" class="pstat" data-tab="${t}"><b${id ? ` id="${id}"` : ''}>${n}</b><span>${label}</span></button>`;
  const tabBtn = (t: 'lists' | 'posts', label: string, n: string, id = '') =>
    `<button type="button" role="tab" id="ptab-${t}" aria-controls="ppanel-${t}" aria-selected="${tab === t}" tabindex="${tab === t ? 0 : -1}" data-tab="${t}">${label} <span class="pcount"${id ? ` id="${id}"` : ''}>${n}</span></button>`;
  el.innerHTML = `${err}
    <button class="btn ghost back-lists">← Back</button>
    <section class="prof-head">
      <div class="prof-who">
        ${signedIn ? `<span class="prof-av" aria-hidden="true">${esc((a.email ?? '?')[0].toUpperCase())}</span>` : `<span class="prof-av out" aria-hidden="true">${PERSON_SVG}</span>`}
        <div class="prof-id">
          <h2>Your profile</h2>
          ${signedIn ? `<p class="small prof-email" title="${esc(a.email ?? '')}">${esc(a.email ?? 'Signed in')}</p>
          <p class="small">${a.error ? '<span class="bad">⚠️ Not synced: see Account settings</span>' : '☁️ Lists synced across your devices'}</p>`
            : '<p class="small">Not signed in · lists are kept in this browser</p>'}
        </div>
      </div>
      <div class="prof-stats">
        ${stat('lists', String(lists.length), lists.length === 1 ? 'list' : 'lists')}
        ${stat('lists', String(saved), saved === 1 ? 'saved beach' : 'saved beaches')}
        ${signedIn ? `${stat('posts', '…', 'ratings', 'ps-r')}${stat('posts', '…', 'reports', 'ps-p')}` : ''}
      </div>
    </section>
    ${signedIn ? '' : accountBox()}
    <div class="prof-tabs" role="tablist" aria-label="Profile">
      ${tabBtn('lists', '📋 Lists', String(lists.length))}
      ${tabBtn('posts', '⭐ Ratings &amp; reports', signedIn ? '…' : '', 'pt-n')}
    </div>
    <div class="ppanel" role="tabpanel" id="ppanel-posts" aria-labelledby="ptab-posts"${tab === 'posts' ? '' : ' hidden'}>
      ${signedIn ? '<section class="myposts"><p class="small">Loading…</p></section>'
        : '<p class="empty">Sign in above to rate beaches and report conditions. Everything you post shows up here, so you can find and edit it.</p>'}
    </div>
    <div class="ppanel" role="tabpanel" id="ppanel-lists" aria-labelledby="ptab-lists"${tab === 'lists' ? '' : ' hidden'}>
    <p class="small">Open a list to rank its beaches for the current activity and time, wherever they are.</p>
    ${lists.length ? `<ul class="list lists">${lists.map((l) => {
      const c = colors.get(l.id)!, n = l.beaches.length, places = [...new Set(l.beaches.map((x) => x.sub).filter(Boolean))];
      return `
      <li class="list-row" data-id="${l.id}" style="--lc:${c}">
        <button class="list-open" aria-label="Open ${esc(l.name)}: ${n} beach${n === 1 ? '' : 'es'}">
          ${listBadge(l, c)}
          <span class="body">
            <span class="name">${esc(listTitle(l.name))}</span>
            <span class="meta">${n ? `${n} beach${n === 1 ? '' : 'es'}${places.length ? ` · ${esc(places.slice(0, 2).join(', '))}${places.length > 2 ? ` +${places.length - 2}` : ''}` : ''}` : 'Empty: save beaches to it from any beach'}</span>
            ${n ? `<span class="lc-beaches">${l.beaches.slice(0, 3).map((x) => `<span class="lc-b">${esc(x.name)}</span>`).join('')}${n > 3 ? `<span class="lc-b more">+${n - 3}</span>` : ''}</span>` : ''}
          </span>
          <span class="lc-go" aria-hidden="true">›</span>
        </button>
        <div class="lc-foot">
          ${n ? `<details class="list-beaches"><summary>Edit beaches</summary><ul>${l.beaches.map((x) => `
            <li><span>${esc(x.name)} <span class="small">${esc(x.sub)}</span></span><button class="icon-btn list-rm" data-beach="${esc(x.id)}" aria-label="Remove ${esc(x.name)}" title="Remove from list">✕</button></li>`).join('')}</ul></details>` : '<span></span>'}
          <span class="lc-actions">
            ${n ? shareBtn(`Share a link to ${l.name}`, 'icon-share list-share', '') : ''}
            <button class="icon-btn list-rename" title="Rename ${esc(l.name)}" aria-label="Rename ${esc(l.name)}">✎</button>
            <button class="icon-btn list-del" title="Delete ${esc(l.name)}" aria-label="Delete ${esc(l.name)}">✕</button>
          </span>
        </div>
      </li>`; }).join('')}</ul>` : '<p class="empty">No lists yet. Open a beach and use <strong>☆ Save</strong> to start one.</p>'}
    <form class="newlist"><input name="n" placeholder="New list name" aria-label="New list name" maxlength="60" autocomplete="off"/><button class="btn">Create list</button></form>
    </div>
    ${signedIn ? `<details class="prof-acct"${a.error || (a.password && !a.verified) ? ' open' : ''}><summary>⚙️ Account settings</summary>${accountBox()}</details>` : ''}`;
  el.querySelector<HTMLButtonElement>('.back-lists')!.onclick = () => { state.showLists = false; renderResults(); };
  // Tabs (and the stat buttons, which jump to their tab). Arrow keys move between tabs.
  const setTab = (t: 'lists' | 'posts', focus = false) => {
    state.profileTab = t;
    el.querySelectorAll<HTMLButtonElement>('.prof-tabs [role=tab]').forEach((b) => { const on = b.dataset.tab === t; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    el.querySelectorAll<HTMLElement>('.ppanel').forEach((p) => (p.hidden = p.id !== `ppanel-${t}`));
  };
  el.querySelectorAll<HTMLButtonElement>('.prof-tabs [role=tab], .pstat').forEach((b) => (b.onclick = () => {
    setTab(b.dataset.tab as 'lists' | 'posts');
    if (b.classList.contains('pstat')) el.querySelector('.prof-tabs')!.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }));
  el.querySelector<HTMLElement>('.prof-tabs')!.onkeydown = (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setTab(state.profileTab === 'lists' ? 'posts' : 'lists', true); }
  };
  wireAccount(el);
  loadMyPosts(el);
  el.querySelectorAll<HTMLElement>('.list-row').forEach((row) => {
    const id = row.dataset.id!;
    row.querySelector<HTMLButtonElement>('.list-open')!.onclick = () => openList(id);
    const sh = row.querySelector<HTMLButtonElement>('.list-share');
    if (sh) sh.onclick = () => shareList(sh, getList(id)!);
    row.querySelector<HTMLButtonElement>('.list-rename')!.onclick = () => {
      const name = row.querySelector('.name')!;
      name.innerHTML = `<input class="rename" value="${esc(getList(id)!.name)}" maxlength="60" aria-label="List name"/>`;
      const input = name.querySelector<HTMLInputElement>('input')!;
      input.onclick = (e) => e.stopPropagation();
      input.focus(); input.select();
      const done = () => { renameList(id, input.value); renderResults(); };
      input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } if (e.key === 'Escape') renderResults(); };
      input.onblur = done;
    };
    const del = row.querySelector<HTMLButtonElement>('.list-del')!;
    del.onclick = () => {
      if (del.dataset.armed) { deleteList(id); if (state.list === id) closeList(); else renderResults(); return; }
      del.dataset.armed = '1'; del.textContent = 'Delete?'; del.classList.add('armed');
      setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.textContent = '✕'; del.classList.remove('armed'); } }, 3000);
    };
    row.querySelectorAll<HTMLButtonElement>('.list-rm').forEach((b) => (b.onclick = () => {
      const x = getList(id)!.beaches.find((y) => y.id === b.dataset.beach)!;
      setInList(id, x, false);
      renderResults();
      $('#results').querySelector<HTMLDetailsElement>(`.list-row[data-id="${id}"] details`)?.setAttribute('open', '');
    }));
  });
  el.querySelector<HTMLFormElement>('.newlist')!.onsubmit = (e) => {
    e.preventDefault();
    const v = (e.target as HTMLFormElement).n.value.trim();
    if (v) { createList(v); renderResults(); }
  };
}

const RECAPTCHA_NOTE = `Protected by reCAPTCHA: the Google <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Privacy Policy</a> and <a href="https://policies.google.com/terms" target="_blank" rel="noopener">Terms</a> apply.`;

/** Sign-in (or account) box at the top of the lists view. */
function accountBox(): string {
  const a = account();
  if (a.status === 'loading') return `<section class="acct"><p class="small">Connecting to your account…</p></section>`;
  if (a.status === 'in') return `<section class="acct in">
      <p class="acct-who"><span aria-hidden="true">☁️</span> Synced to <strong>${esc(a.email ?? 'your account')}</strong></p>
      ${a.error ? `<p class="notice">${esc(a.error)}</p>` : ''}
      ${a.password && !a.verified ? `<p class="small">Check your inbox to confirm your email. <button type="button" class="linkbtn acct-resend">Resend email</button></p>` : ''}
      <div class="row"><button type="button" class="btn acct-out">Sign out</button><button type="button" class="btn ghost acct-del">Delete account</button></div>
      <p class="acct-msg small" role="status"></p>
      <p class="small">Signing out removes your lists from this device; they stay in your account. ${RECAPTCHA_NOTE}</p>
    </section>`;
  return `<section class="acct">
      <p class="acct-title"><strong>Sign in to sync lists and rate beaches</strong> <span class="small">optional</span></p>
      <button type="button" class="btn acct-google">Continue with Google</button>
      <details class="acct-email"><summary>Use email and password</summary>
        <form class="emailform">
          <input name="email" type="email" autocomplete="email" placeholder="Email" aria-label="Email" required/>
          <input name="pw" type="password" autocomplete="current-password" placeholder="Password (6+ characters)" aria-label="Password"/>
          <div class="row"><button class="btn primary" value="in">Sign in</button><button class="btn" value="up">Create account</button><button type="button" class="linkbtn acct-forgot">Forgot password?</button></div>
        </form>
      </details>
      <p class="acct-msg small" role="status"></p>
      <p class="small">Lists you already have here join your account. Signing in stores your email and lists with Google Firebase. ${RECAPTCHA_NOTE}</p>
    </section>`;
}

/** The account page's list of the user's own posts; each opens its beach. */
async function loadMyPosts(el: HTMLElement) {
  const box = el.querySelector<HTMLElement>('.myposts');
  if (!box) return;
  let posts: Awaited<ReturnType<typeof myPosts>>;
  try { posts = await myPosts(); } catch { if (box.isConnected) box.innerHTML = '<p class="small">Couldn’t load your ratings and reports.</p>'; return; }
  if (!box.isConnected) return;
  const ratings = posts.filter((p) => p.review).length, reports = posts.reduce((t, p) => t + p.reports.length, 0);
  const live = posts.reduce((t, p) => t + p.reports.filter((r) => reportIsCurrent(r)).length, 0);
  const put = (id: string, v: string) => { const n = el.querySelector(`#${id}`); if (n) n.textContent = v; };
  put('ps-r', String(ratings)); put('ps-p', String(reports)); put('pt-n', String(ratings + reports));
  el.querySelector('#ps-r + span')!.textContent = ratings === 1 ? 'rating' : 'ratings';
  el.querySelector('#ps-p + span')!.textContent = reports === 1 ? 'report' : 'reports';
  if (!posts.length) { box.innerHTML = `<p class="empty">Nothing yet. Open a beach and use <strong>★ Rate</strong> to rate it or report conditions.</p>`; return; }
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : w.endsWith('h') ? 'es' : 's'}`;
  box.innerHTML = `<p class="small mp-sum">${plural(ratings, 'rating')} and ${plural(reports, 'report')} on ${plural(posts.length, 'beach')}${reports ? ` · ${live} report${live === 1 ? '' : 's'} still shown this week` : ''}. Tap one to open the beach and edit it.</p>
    <ul class="mp-list">${posts.map((p) => {
    const b = state.beaches.find((x) => x.id === p.beach);
    const r = p.reports[0], live = reportIsCurrent(r), more = p.reports.length - 1;
    const bits = r ? [
      ...(r.act && r.actRate ? [`<span class="mp-bit">${actOf(r.act).icon} ${actOf(r.act).label}: <b>${ACT_WORDS[r.actRate]}</b></span>`] : []),
      ...SCALES.filter((sc) => r[sc.id]).map((sc) => `<span class="mp-bit mp-${sc.id}" title="${sc.label}">${sc.label}: <b>${sc.words[r[sc.id]!]}</b></span>`),
      ...(r.parking !== undefined ? [`<span class="mp-bit">🅿️ <b>${r.parking ? fmtSpots(r.parking) : 'No parking'}</b></span>`] : []),
      ...r.tags.filter(tagOf).map((t) => `<span class="mp-bit">${tagOf(t)!.icon} ${esc(tagOf(t)!.label)}</span>`),
    ] : [];
    const who = (p.review ?? r)?.name ? `as ${esc((p.review ?? r)!.name!)}` : 'anonymously';
    return `<li><button type="button" class="mp-item" data-beach="${esc(p.beach)}"${b ? '' : ' disabled'}>
      <span class="mp-top"><span class="mp-name">${esc(b?.name ?? 'Beach no longer listed')}</span>${p.review ? `<span class="mp-stars" aria-label="${p.review.stars} of 5 stars">${starRow(p.review.stars)}</span>` : ''}</span>
      ${r ? `<span class="mp-rep">${live ? '' : `<span class="mp-old">Report no longer shown</span>`}${bits.join('')}</span>` : ''}
      <span class="small">${b ? esc(place(b)) + ' · ' : ''}${ago(p.when)} · ${who}${r ? ` · latest report for ${dayLabel(daysBefore(r.observed))}${more ? ` · ${more} earlier report${more === 1 ? '' : 's'}` : ''}` : ''}</span>
    </button></li>`; }).join('')}</ul>`;
  box.querySelectorAll<HTMLButtonElement>('.mp-item').forEach((btn) => btn.onclick = () => { state.showLists = false; select(btn.dataset.beach!); });
}

function wireAccount(el: HTMLElement) {
  const box = el.querySelector<HTMLElement>('.acct');
  if (!box) return;
  const msg = (t: string, ok = false) => { const m = box.querySelector<HTMLElement>('.acct-msg'); if (m) { m.textContent = t; m.classList.toggle('ok', ok); } };
  const busy = async (btn: HTMLButtonElement, fn: () => Promise<string>, done?: string) => {
    btn.classList.add('busy'); btn.disabled = true; msg('');
    const err = await fn();
    if (!btn.isConnected) return;   // signed in or out: the view was redrawn
    btn.classList.remove('busy'); btn.disabled = false;
    msg(err || done || '', !err);
  };
  const q = <T extends HTMLElement>(sel: string) => box.querySelector<T>(sel);
  const google = q<HTMLButtonElement>('.acct-google');
  if (google) google.onclick = () => busy(google, signInGoogle);
  const form = q<HTMLFormElement>('.emailform');
  if (form) {
    form.onsubmit = (e) => {
      e.preventDefault();
      const btn = (e.submitter as HTMLButtonElement | null) ?? form.querySelector<HTMLButtonElement>('button')!;
      const email = form.email.value.trim(), pw = form.pw.value;
      busy(btn, () => (btn.value === 'up' ? signUpEmail(email, pw) : signInEmail(email, pw)));
    };
    const forgot = q<HTMLButtonElement>('.acct-forgot')!;
    forgot.onclick = () => {
      const email = form.email.value.trim();
      if (!email) { msg('Enter your email above first.'); form.email.focus(); return; }
      busy(forgot, () => resetPassword(email), `If there’s an account for ${email}, a reset link is on its way.`);
    };
  }
  const resend = q<HTMLButtonElement>('.acct-resend');
  if (resend) resend.onclick = () => busy(resend, resendVerification, 'Confirmation email sent.');
  const out = q<HTMLButtonElement>('.acct-out');
  if (out) out.onclick = () => busy(out, signOut);
  const del = q<HTMLButtonElement>('.acct-del');
  if (del) del.onclick = () => {
    if (!del.dataset.armed) {
      del.dataset.armed = '1'; del.textContent = 'Delete account, lists and ratings?'; del.classList.add('armed');
      setTimeout(() => { if (del.isConnected) { delete del.dataset.armed; del.textContent = 'Delete account'; del.classList.remove('armed'); } }, 4000);
      return;
    }
    busy(del, deleteAccount);
  };
}

const PERSON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M4.5 20.5c1.2-4 4.1-6 7.5-6s6.3 2 7.5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/** Header button: "Sign in" when signed out, the account's initial when signed in. */
function syncAccountButton() {
  const a = account(), btn = $<HTMLButtonElement>('#acct-btn');
  const signedIn = a.status === 'in';
  btn.classList.toggle('in', signedIn);
  btn.classList.toggle('pending', a.status === 'loading');
  if (signedIn) {
    const label = `Account: ${a.email ?? 'signed in'}${a.error ? ' (sync problem)' : ''}`;
    btn.innerHTML = `<span class="initial">${esc((a.email ?? '?')[0].toUpperCase())}</span>${a.error ? '<span class="dot" aria-hidden="true"></span>' : ''}`;
    btn.title = label; btn.setAttribute('aria-label', label);
  } else {
    btn.innerHTML = `${PERSON_SVG}<span class="txt">Sign in</span>`;
    btn.title = 'Sign in to sync your lists across devices';
    btn.setAttribute('aria-label', 'Sign in');
  }
}
$('#acct-btn').onclick = () => {
  showListsView();
  if (account().status === 'in') return;
  const box = $<HTMLElement>('#results .acct');   // signed out: point at the sign-in box
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
};
syncAccountButton();

onAccountChange(() => {
  syncAccountButton();
  if (state.showLists) renderResults();
  const fb = document.querySelector<HTMLElement>('#fb');
  const b = fb && state.beaches.find((x) => x.id === fb.dataset.beach);
  if (b) loadFeedback(b);
  if (rating && rateDlg.open) {
    const r = rating;
    myFeedback(r.b.id).then((mine) => { if (rating === r) { r.mine = mine; drawRate(); } });
  }
});
onListsSynced(() => {
  // With a beach open, only its Save menu needs the new lists; redrawing would close the beach.
  const b = state.selected ? state.beaches.find((x) => x.id === state.selected) : undefined;
  const box = b && document.querySelector('.detail .savebox');
  if (b && box) { box.outerHTML = saveMenu(b); wireSave(b); return; }
  renderResults();
});

// ---------- visitor ratings (kept) and condition reports (last 7 days) ----------
const REPORT_DAYS = 7;
const REPORT_TAGS = [
  { id: 'shoes', icon: '🩴', label: 'Water shoes' },
  { id: 'seaweed', icon: '🌿', label: 'Seaweed' },
  { id: 'jellyfish', icon: '🪼', label: 'Jellyfish' },
  { id: 'crowded', icon: '👥', label: 'Crowded' },
];
/** Report scales, 1–5. Water isn't good-to-bad (surfers want rough), so it's coloured by intensity only. */
const SCALES = [
  { id: 'clean', label: 'Cleanliness', words: ['Not rated', 'Very dirty', 'Dirty', 'OK', 'Clean', 'Spotless'] },
  { id: 'amenities', label: 'Amenities', words: ['Not rated', 'None', 'Basic', 'Decent', 'Good', 'Excellent'],
    tip: 'Restrooms, showers, food…' },
  { id: 'water', label: 'Water', words: ['Not rated', 'Glassy', 'Calm', 'Moderate', 'Choppy', 'Rough'] },
] as const;
type ScaleId = typeof SCALES[number]['id'];
/** "How was it for snorkeling?": the optional activity rating on a report. */
const ACT_WORDS = ['Not rated', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];
const actOf = (id: string) => ACTIVITIES.find((a) => a.id === id)!;
/** Activities in display order: the one being ranked first. */
const actOrder = () => [state.activity, ...ACTIVITIES.map((a) => a.id).filter((a) => a !== state.activity)];

const MAX_PARKING = 2000;
/** "about 40 spots", rounded more coarsely as the estimate grows. */
function fmtSpots(v: number) {
  if (v < 0.5) return 'No parking';
  const r = v < 20 ? Math.round(v) : v < 100 ? Math.round(v / 5) * 5 : Math.round(v / 10) * 10;
  return `about ${r.toLocaleString()} spot${r === 1 ? '' : 's'}`;
}
function parkingRow(v: number, n: number) {
  return `<div class="meter-row">
    <span class="tg-label">Parking</span>
    <span class="park-val" aria-label="Parking: ${fmtSpots(v)}, from ${n} report${n === 1 ? '' : 's'}"><span aria-hidden="true">🅿️</span> ${fmtSpots(v)}</span>
    <span class="scale-word small">${n} report${n === 1 ? '' : 's'}</span>
  </div>`;
}

/** A read-only 5-segment meter for an average; `num` adds the value itself. */
function meterRow(label: string, words: readonly string[], cls: string, v: number, n: number, num = false) {
  const r = Math.round(v), plain = label.replace(/<[^>]+>/g, '').trim();
  return `<div class="meter-row">
    <span class="tg-label">${label}</span>
    <span class="seg5 ${cls}" role="img" aria-label="${plain}: ${words[r]} (${v.toFixed(1)} of 5, ${n} report${n === 1 ? '' : 's'})">${[1, 2, 3, 4, 5].map((i) => `<i class="l${i}${i <= r ? ' on' : ''}"></i>`).join('')}</span>
    <span class="scale-word">${words[r]}${num ? ` <span class="small">${v.toFixed(1)}</span>` : ''}</span>
  </div>`;
}
const meter = (id: ScaleId, v: number, n: number, num = false) => { const sc = SCALES.find((x) => x.id === id)!; return meterRow(sc.label, sc.words, `s-${id}`, v, n, num); };
const actMeter = (a: Activity, v: number, n: number, num = false) => meterRow(`<span aria-hidden="true">${actOf(a).icon}</span> ${actOf(a).label}`, ACT_WORDS, 's-act', v, n, num);
const tagOf = (id: string) => REPORT_TAGS.find((t) => t.id === id);

const starRow = (v: number) => `<span class="stars" style="--v:${v}" role="img" aria-label="${v % 1 ? v.toFixed(1) : v} out of 5 stars">★★★★★</span>`;
function ago(t: number) {
  const m = (Date.now() - t) / 60_000;
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  if (m < 60 * 1440) return `${Math.round(m / 1440)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

let feedbackSeq = 0;
async function loadFeedback(b: Beach, opts: { fresh?: boolean; msg?: string } = {}) {
  const seq = ++feedbackSeq;
  const cached = !opts.fresh && cachedFeedback(b.id);
  if (cached && account().status === 'out') return renderFeedback(b, cached, { reports: [] }, opts.msg);
  const [fb, mine] = await Promise.all([beachFeedback(b.id, opts.fresh), myFeedback(b.id)]);
  if (seq !== feedbackSeq) return;   // a newer load (other beach, sign-in, new post) took over
  renderFeedback(b, fb, mine, opts.msg);
}

// A report counts for REPORT_DAYS from the day the person was there (which can be up to a week back).
const reportIsCurrent = (r?: Report) => !!r && Date.now() - r.observed < REPORT_DAYS * 86400_000;
/** Whole calendar days between a time and today, in local time. */
const daysBefore = (t: number) => { const a = new Date(t), b = new Date(); a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0); return Math.round((b.getTime() - a.getTime()) / 86400_000); };
const dayLabel = (k: number) => (k <= 0 ? 'today' : k === 1 ? 'yesterday' : `${k} days ago`);
/** The choices for "When were you there?": today and the 6 days before. */
const dayChoice = (k: number) => {
  if (k === 0) return 'Today';
  if (k === 1) return 'Yesterday';
  const d = new Date(); d.setDate(d.getDate() - k);
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};

/** The ratings card in the beach panel. */
function renderFeedback(b: Beach, fb: Feedback | string, mine: Mine, msg = '') {
  const el = document.querySelector<HTMLElement>('#fb');
  if (!el || el.dataset.beach !== b.id) return;
  const top = $<HTMLButtonElement>('#fb-top');
  if (typeof fb === 'string') { el.innerHTML = `<p class="small">${esc(fb)}</p>`; top.hidden = true; return; }

  if (fb.count && fb.avg !== null) {
    top.hidden = false;
    top.innerHTML = `${starRow(fb.avg)} <strong>${fb.avg.toFixed(1)}</strong> <span class="small">(${fb.count})</span>`;
    top.title = top.ariaLabel = `Rated ${fb.avg.toFixed(1)} out of 5 by ${fb.count} visitor${fb.count === 1 ? '' : 's'}. Show ratings.`;
    top.onclick = () => $('#fb-h').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else top.hidden = true;

  // How many of the last week's reports mention each condition.
  const tally = new Map<string, number>();
  for (const r of fb.reports) for (const t of new Set(r.tags)) tally.set(t, (tally.get(t) ?? 0) + 1);
  const reportTags = [...tally].filter(([t]) => tagOf(t)).sort((a, c) => c[1] - a[1]);
  const avgOf = (id: ScaleId) => { const v = fb.reports.map((r) => r[id]).filter((x): x is number => !!x); return v.length ? { v: v.reduce((a, c) => a + c, 0) / v.length, n: v.length } : null; };
  const parkWeek = fb.reports.map((r) => r.parking).filter((x): x is number => x !== undefined);
  const actWeek = (a: Activity) => { const v = fb.reports.filter((r) => r.act === a && r.actRate).map((r) => r.actRate!); return v.length ? { v: v.reduce((x, c) => x + c, 0) / v.length, n: v.length } : null; };
  const meters = actOrder().map((a) => { const x = actWeek(a); return x ? actMeter(a, x.v, x.n) : ''; }).join('')
    + SCALES.map((sc) => { const a = avgOf(sc.id); return a ? meter(sc.id, a.v, a.n) : ''; }).join('')
    + (parkWeek.length ? parkingRow(parkWeek.reduce((a, c) => a + c, 0) / parkWeek.length, parkWeek.length) : '');
  const overall = actOrder().map((a) => { const x = fb.overall[a]; return x ? actMeter(a, x.avg, x.n, true) : ''; }).join('')
    + SCALES.map((sc) => { const a = fb.overall[sc.id]; return a ? meter(sc.id, a.avg, a.n, true) : ''; }).join('')
    + (fb.overall.parking ? parkingRow(fb.overall.parking.avg, fb.overall.parking.n) : '');
  const most = Math.max(1, ...fb.dist);

  el.innerHTML = `
    <div class="fb-card">
      ${fb.count && fb.avg !== null ? `
        <div class="fb-score">
          <div class="fb-avg">
            <span class="fb-num">${fb.avg.toFixed(1)}</span>
            ${starRow(fb.avg)}
            <span class="small">${fb.count} rating${fb.count === 1 ? '' : 's'}</span>
          </div>
          <ul class="fb-bars" aria-label="Ratings by number of stars">${[5, 4, 3, 2, 1].map((n) => `
            <li aria-label="${n} star${n === 1 ? '' : 's'}: ${fb.dist[n - 1]}"><span aria-hidden="true">${n}</span><span class="bar" aria-hidden="true"><i style="width:${(fb.dist[n - 1] / most) * 100}%"></i></span><span class="small" aria-hidden="true">${fb.dist[n - 1]}</span></li>`).join('')}
          </ul>
        </div>` : `
        <div class="fb-empty">${starRow(0)}<span class="small">No ratings yet. Be the first to rate it.</span></div>`}
      ${overall ? `
      <div class="fb-week fb-overall">
        <p class="fb-sub">Overall <span class="small">all-time averages · ${fb.total} report${fb.total === 1 ? '' : 's'} ${info('Averages over every condition report for this beach, not just this week. People can report once per day they visit. Activity rows show how visitors rated it for what they did there.')}</span></p>
        ${overall}
      </div>` : ''}
      <div class="fb-week">
        <p class="fb-sub">This week ${fb.reports.length ? `<span class="small">${fb.reports.length} report${fb.reports.length === 1 ? '' : 's'} · latest from ${dayLabel(daysBefore(fb.reports[0].observed))}</span>` : ''}</p>
        ${fb.reports.length ? `${meters}${reportTags.length
          ? `<div class="chips fb-tags">${reportTags.map(([t, n]) => `<span>${tagOf(t)!.icon} ${esc(tagOf(t)!.label)}${fb.reports.length > 1 ? ` <b>${n}</b>` : ''}</span>`).join('')}</div>` : ''}`
          : `<p class="small">No condition reports in the last ${REPORT_DAYS} days.</p>`}
      </div>
      ${fb.reviews.length ? `<ul class="fb-list" aria-label="Recent ratings">${fb.reviews.map((r) => `
        <li>${starRow(r.stars)}<span class="who">${r.name ? esc(r.name) : '<em>Anonymous</em>'}</span><span class="small">${ago(r.updated)}</span></li>`).join('')}</ul>` : ''}
    </div>
    <button type="button" class="btn fb-rate">${mine.review
      ? `<span>Edit your rating</span> ${starRow(mine.review.stars)}`
      : `<span class="fb-rate-star" aria-hidden="true">★</span> <span>${mine.reports.some((r) => reportIsCurrent(r)) ? 'Rate this beach or update a report' : 'Rate this beach or report conditions'}</span>`}</button>
    <p class="fb-msg small ok" role="status">${esc(msg)}</p>`;
  el.querySelector<HTMLButtonElement>('.fb-rate')!.onclick = () => openRate(b, mine);
}

// ---------- the Rate dialog ----------
const rateDlg = $<HTMLDialogElement>('#rate');
// day: which day's report is being edited (0 = today … 6); draft keeps the stars and name when switching days.
let rating: { b: Beach; mine: Mine; day?: number; draft?: { stars: number; as?: string; name: string } } | null = null;
/** The user's report for a day (0 = today … 6), if they posted one. */
const reportForDay = (mine: Mine, k: number) => mine.reports.find((r) => reportIsCurrent(r) && daysBefore(r.observed) === k);
const STAR_WORDS = ['Tap a star to rate', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
rateDlg.addEventListener('click', (e) => { if (e.target === rateDlg) rateDlg.close(); });   // backdrop
rateDlg.addEventListener('close', () => { rating = null; });

function openRate(b: Beach, mine: Mine) {
  rating = { b, mine, day: 0 };
  drawRate();
  if (!rateDlg.open) rateDlg.showModal();
}

/** Redraw the dialog for the current account state (signed out, unconfirmed, or the form). */
function drawRate() {
  if (!rating) return;
  const { b, mine } = rating;
  const a = account();
  const head = (kicker: string) => `
    <header class="rate-head">
      <div><p class="rate-kicker">${kicker}</p><h2 id="rate-title">${esc(b.name)}</h2></div>
      <button type="button" class="btn ghost icon rate-close" aria-label="Close">✕</button>
    </header>`;
  let body: string;
  if (a.status === 'loading') body = '<p class="small rate-pad">Connecting to your account…</p>';
  else if (a.status === 'out') body = `<div class="rate-pad"><p class="rate-lead">Sign in to rate this beach and report conditions. It only takes a moment.</p><div class="rate-acct">${accountBox()}</div></div>`;
  else if (a.password && !a.verified) body = `<div class="rate-pad">
      <p class="rate-lead">📧 Confirm your email address to post.</p>
      <p class="small">We sent a link to <strong>${esc(a.email ?? '')}</strong>. Open it, then come back here.</p>
      <div class="row"><button type="button" class="btn primary fb-verified">I’ve confirmed it</button><button type="button" class="btn ghost fb-resend">Resend email</button></div>
      <p class="fb-msg small" role="status"></p></div>`;
  else body = rateForm(mine, a.name, rating.day ?? 0, rating.draft);
  rateDlg.innerHTML = head(mine.review || reportForDay(mine, rating.day ?? 0) ? 'Update your post' : 'Rate & report') + body;
  rateDlg.querySelector<HTMLButtonElement>('.rate-close')!.onclick = () => rateDlg.close();
  const acct = rateDlg.querySelector<HTMLElement>('.rate-acct');
  if (acct) wireAccount(acct);
  wireRate(b, mine);
}

function rateForm(mine: Mine, accountName: string | undefined, day: number, draft?: { stars: number; as?: string; name: string }): string {
  const stars = draft?.stars ?? mine.review?.stars ?? 0;
  // One report per day: the chosen day's report is filled in, or the report section starts empty.
  const last = reportForDay(mine, day);
  const on = new Set(last?.tags ?? []);
  const prior = mine.review ?? last ?? mine.reports[0];
  const as = draft?.as ?? (prior ? (prior.name ? 'name' : 'anon') : localStorage.getItem('fab:postAs'));
  const name = draft?.name ?? prior?.name ?? localStorage.getItem('fab:postName') ?? accountName ?? '';
  const editing = [mine.review && 'your rating', last && `your report for ${dayLabel(day)}`].filter(Boolean).join(' and ');
  const others = mine.reports.filter((r) => reportIsCurrent(r) && r !== last).length;
  return `
    <form class="rate-form" novalidate>
      ${editing || others ? `<p class="rate-prev"><span aria-hidden="true">✏️</span> <span>${editing ? `Editing ${editing}; your answers are filled in below.` : ''}${others ? ` <span class="rp-old">You’ve reported on ${others} other day${others === 1 ? '' : 's'} this week. Pick a day under When to see or change ${others === 1 ? 'it' : 'them'}.</span>` : ''}</span></p>` : ''}
      <section class="rate-stars">
        <div class="starpick" role="radiogroup" aria-label="Your rating">${[1, 2, 3, 4, 5].map((n) =>
          `<button type="button" role="radio" data-n="${n}" aria-checked="${n === stars}" class="${n <= stars ? 'on' : ''}" aria-label="${n} star${n === 1 ? '' : 's'}: ${STAR_WORDS[n]}">★</button>`).join('')}</div>
        <p class="star-word${stars ? ' set' : ''}">${STAR_WORDS[stars]}</p>
      </section>
      <section class="rate-sec">
        <h3 class="rate-h">How was it? <span class="small">All optional · shown for ${REPORT_DAYS} days from that day</span></h3>
        <div class="scale day-row">
          <label class="tg-label" for="fb-day">When</label>
          <select id="fb-day" class="fb-day">${[0, 1, 2, 3, 4, 5, 6].map((i) => `<option value="${i}"${i === day ? ' selected' : ''}>${dayChoice(i)}${reportForDay(mine, i) ? ' · your report' : ''}</option>`).join('')}</select>
        </div>
        ${(() => { const a = last?.act, v = last?.actRate ?? 0; return `
        <div class="scale act-row">
          <span class="tg-label" id="act-l">Activity</span>
          <div class="actpick" role="group" aria-labelledby="act-l">${ACTIVITIES.map((x) => `<button type="button" class="chip" data-act="${x.id}" aria-pressed="${a === x.id}">${x.icon} ${esc(x.label)}</button>`).join('')}</div>
        </div>
        <div class="scale" data-scale="act"${a ? '' : ' hidden'}>
          <span class="tg-label" id="sc-act">${a ? `${actOf(a).icon} ${actOf(a).label}` : ''}</span>
          <div class="seg5 pick s-act" role="radiogroup" aria-labelledby="sc-act">${[1, 2, 3, 4, 5].map((i) =>
            `<button type="button" role="radio" data-v="${i}" class="l${i}${i <= v ? ' on' : ''}" aria-checked="${i === v}" aria-label="${ACT_WORDS[i]}" title="${ACT_WORDS[i]}"></button>`).join('')}</div>
          <span class="scale-word${v ? ' set' : ''}">${ACT_WORDS[v]}</span>
          <span class="scale-ends" aria-hidden="true"><span>${ACT_WORDS[1]}</span><span>${ACT_WORDS[5]}</span></span>
        </div>`; })()}
        ${SCALES.map((sc) => { const v = last?.[sc.id] || 0; return `
          <div class="scale" data-scale="${sc.id}">
            <span class="tg-label" id="sc-${sc.id}"${'tip' in sc ? ` title="${sc.tip}"` : ''}>${sc.label}</span>
            <div class="seg5 pick s-${sc.id}" role="radiogroup" aria-labelledby="sc-${sc.id}">${[1, 2, 3, 4, 5].map((i) =>
              `<button type="button" role="radio" data-v="${i}" class="l${i}${i <= v ? ' on' : ''}" aria-checked="${i === v}" aria-label="${sc.words[i]}" title="${sc.words[i]}"></button>`).join('')}</div>
            <span class="scale-word${v ? ' set' : ''}">${sc.words[v]}</span>
            <span class="scale-ends" aria-hidden="true"><span>${sc.words[1]}</span>${'tip' in sc ? `<span class="mid">${sc.tip}</span>` : ''}<span>${sc.words[5]}</span></span>
          </div>`; }).join('')}
        ${(() => {
          const was = last?.parking, none = was === 0, pv = was ? String(was) : '';
          return `
        <div class="scale park-row">
          <label class="tg-label" for="fb-parking">Parking</label>
          <div class="park-in">
            <input id="fb-parking" class="fb-parking" type="number" inputmode="numeric" min="1" max="${MAX_PARKING}" step="1" placeholder="Estimated spots" title="A rough count is fine" value="${pv}"${none ? ' disabled' : ''}/>
            <label class="park-none"><input type="checkbox" class="fb-noparking"${none ? ' checked' : ''}/> No parking</label>
          </div>
          <span class="scale-word${pv || none ? ' set' : ''}">${none ? 'No parking' : pv ? fmtSpots(Number(pv)).replace('about ', '~') : 'Not rated'}</span>
        </div>`; })()}
        <div class="tag-group"><span class="tg-label">Heads-up</span>
          <div class="tagpick">${REPORT_TAGS.map((t) => `<button type="button" class="chip" data-tag="${t.id}" aria-pressed="${on.has(t.id)}">${t.icon} ${esc(t.label)}</button>`).join('')}</div>
        </div>
      </section>
      <section class="rate-sec as-sec">
        <h3 class="rate-h">Show as</h3>
        <div class="seg" role="radiogroup" aria-label="Show as">
          <label><input type="radio" name="as" value="name"${as === 'name' ? ' checked' : ''}/><span>👤 My name</span></label>
          <label><input type="radio" name="as" value="anon"${as === 'anon' ? ' checked' : ''}/><span>🕶️ Anonymous</span></label>
        </div>
        <input class="fb-name" value="${esc(name)}" maxlength="40" placeholder="Name to show" aria-label="Name to show"${as === 'name' ? '' : ' hidden'}/>
        <p class="small">Ratings, reports and names are public. Anonymous posts show no name.</p>
      </section>
      <p class="fb-msg small" role="status"></p>
      <footer class="rate-foot">
        <div class="rate-rm">
          ${mine.review ? '<button type="button" class="linkbtn fb-rm" data-kind="reviews">Remove rating</button>' : ''}
          ${last ? `<button type="button" class="linkbtn fb-rm" data-kind="reports">Remove ${day === 0 ? 'today’s' : day === 1 ? 'yesterday’s' : 'this'} report</button>` : ''}
        </div>
        <button type="button" class="btn rate-cancel">Cancel</button>
        <button type="submit" class="btn primary fb-post">${mine.review || last ? 'Update' : 'Post'}</button>
      </footer>
    </form>`;
}

function wireRate(b: Beach, mine: Mine) {
  const q = <T extends HTMLElement>(sel: string) => rateDlg.querySelector<T>(sel);
  const say = (t: string, ok = false) => { const m = q<HTMLElement>('.fb-msg'); if (m) { m.textContent = t; m.classList.toggle('ok', ok); } };
  const verified = q<HTMLButtonElement>('.fb-verified');
  if (verified) verified.onclick = async () => { const e = await checkVerified(); if (e) say(e); };
  const resend = q<HTMLButtonElement>('.fb-resend');
  if (resend) resend.onclick = async () => { const e = await resendVerification(); say(e || 'Confirmation email sent.', !e); };
  const form = q<HTMLFormElement>('.rate-form');
  if (!form) return;
  q<HTMLButtonElement>('.rate-cancel')!.onclick = () => rateDlg.close();
  // Any change clears an old "choose…" message.
  form.addEventListener('click', (e) => { if ((e.target as Element).closest('.starpick, .tagpick, .seg, .seg5')) say(''); });
  form.addEventListener('input', () => say(''));

  const day = rating?.day ?? 0, last = reportForDay(mine, day);
  let stars = rating?.draft?.stars ?? mine.review?.stars ?? 0;
  const pick = form.querySelectorAll<HTMLButtonElement>('.starpick button');
  const word = q<HTMLElement>('.star-word')!;
  const paint = (n: number) => {
    pick.forEach((s) => s.classList.toggle('on', Number(s.dataset.n) <= n));
    word.textContent = STAR_WORDS[n]; word.classList.toggle('set', n > 0);
  };
  pick.forEach((s) => {
    s.onclick = () => { stars = Number(s.dataset.n); pick.forEach((x) => x.setAttribute('aria-checked', String(x === s))); paint(stars); };
    s.onmouseenter = () => paint(Number(s.dataset.n));
    s.onmouseleave = () => paint(stars);
  });
  form.querySelectorAll<HTMLButtonElement>('.tagpick .chip').forEach((c) => (c.onclick = () => {
    c.setAttribute('aria-pressed', String(c.getAttribute('aria-pressed') !== 'true'));
  }));
  // Scales: tap a step to set it, tap it again to clear.
  const scale: Record<ScaleId | 'act', number> = { clean: 0, amenities: 0, water: 0, act: 0 };
  form.querySelectorAll<HTMLElement>('.scale[data-scale]').forEach((row) => {
    const id = row.dataset.scale as ScaleId | 'act', sc = id === 'act' ? { words: ACT_WORDS } : SCALES.find((x) => x.id === id)!;
    const steps = row.querySelectorAll<HTMLButtonElement>('.seg5 button'), word = row.querySelector<HTMLElement>('.scale-word')!;
    scale[id] = Number(row.querySelector('[aria-checked="true"]')?.getAttribute('data-v') ?? 0);
    const paint = (n: number) => {
      steps.forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= n));
      word.textContent = sc.words[n]; word.classList.toggle('set', n > 0);
    };
    steps.forEach((b) => {
      b.onclick = () => {
        const v = Number(b.dataset.v);
        scale[id] = scale[id] === v ? 0 : v;
        steps.forEach((x) => x.setAttribute('aria-checked', String(Number(x.dataset.v) === scale[id])));
        paint(scale[id]);
      };
      b.onmouseenter = () => paint(Number(b.dataset.v));
      b.onmouseleave = () => paint(scale[id]);
    });
  });
  // Activity: tap one to choose it (and show its rating bar), tap it again to clear both.
  let act = (last?.act ?? null) as Activity | null;
  const actRow = q<HTMLElement>('.scale[data-scale="act"]')!;
  form.querySelectorAll<HTMLButtonElement>('.actpick .chip').forEach((c) => (c.onclick = () => {
    act = act === c.dataset.act ? null : c.dataset.act as Activity;
    form.querySelectorAll('.actpick .chip').forEach((x) => x.setAttribute('aria-pressed', String((x as HTMLElement).dataset.act === act)));
    actRow.hidden = !act;
    actRow.querySelector('.tg-label')!.textContent = act ? `${actOf(act).icon} ${actOf(act).label}` : '';
    if (!act && scale.act) actRow.querySelector<HTMLButtonElement>(`[data-v="${scale.act}"]`)!.click();   // clears it
  }));
  // Switching day shows that day's report (or a blank one), keeping the stars and name already entered.
  q<HTMLSelectElement>('.fb-day')!.onchange = (e) => {
    if (!rating) return;
    rating.day = Number((e.target as HTMLSelectElement).value);
    rating.draft = { stars, as: q<HTMLInputElement>('input[name="as"]:checked')?.value, name: q<HTMLInputElement>('.fb-name')!.value };
    drawRate();
    rateDlg.querySelector<HTMLElement>('.fb-day')?.focus();
  };
  const parkInput = q<HTMLInputElement>('.fb-parking')!, noParking = q<HTMLInputElement>('.fb-noparking')!;
  const parkWord = parkInput.closest('.scale')!.querySelector<HTMLElement>('.scale-word')!;
  parkInput.oninput = () => {
    const v = parkInput.value.trim(), n = Number(v);
    const valid = v !== '' && Number.isInteger(n) && n >= 0 && n <= MAX_PARKING;
    parkWord.textContent = v === '' ? 'Not rated' : valid ? fmtSpots(n).replace('about ', '~') : 'Whole number, 1–2,000';
    parkWord.classList.toggle('set', valid);
  };
  noParking.onchange = () => {
    parkInput.disabled = noParking.checked;
    if (noParking.checked) { parkInput.value = ''; parkWord.textContent = 'No parking'; parkWord.classList.add('set'); say(''); }
    else { parkInput.oninput!(new Event('input')); parkInput.focus(); }
  };
  const nameInput = q<HTMLInputElement>('.fb-name')!;
  form.querySelectorAll<HTMLInputElement>('input[name="as"]').forEach((r) => (r.onchange = () => {
    nameInput.hidden = r.value !== 'name';
    if (r.value === 'name') nameInput.focus();
  }));

  form.onsubmit = async (e) => {
    e.preventDefault();
    const post = q<HTMLButtonElement>('.fb-post')!;
    const tags = [...form.querySelectorAll<HTMLButtonElement>('.tagpick [aria-pressed="true"]')].map((c) => c.dataset.tag!);
    const as = q<HTMLInputElement>('input[name="as"]:checked')?.value;
    const name = nameInput.value.trim().replace(/\s+/g, ' ');
    const reportWas = last;
    const pv = parkInput.value.trim(), parking = noParking.checked ? 0 : pv === '' ? undefined : Number(pv);
    if (parking !== undefined && !(Number.isInteger(parking) && parking >= 0 && parking <= MAX_PARKING)) {
      parkInput.focus(); return say('Parking: enter a whole number up to 2,000, tick “No parking”, or leave it blank.');
    }
    const daysAgo = day;
    // Every section is optional: anything left blank is skipped. An activity counts only with its rating.
    const actUsed = act && scale.act ? act : undefined;
    const report = { ...Object.fromEntries(SCALES.filter((sc) => scale[sc.id]).map((sc) => [sc.id, scale[sc.id]])), ...(parking !== undefined ? { parking } : {}), tags, daysAgo,
      ...(actUsed ? { act: actUsed, actRate: scale.act } : {}) };
    const hasReport = !!(SCALES.some((sc) => scale[sc.id]) || parking !== undefined || tags.length || actUsed);
    if (!stars && !hasReport && !reportWas) return say('Pick a star rating or describe today’s conditions.');
    if (!as) return say('Choose whether to show your name or post anonymously.');
    if (as === 'name' && !name) { nameInput.focus(); return say('Enter a name to show, or choose Anonymous.'); }
    localStorage.setItem('fab:postAs', as);
    if (as === 'name') localStorage.setItem('fab:postName', name);
    const shown = as === 'name' ? name : undefined;
    const sameName = (p?: { name?: string }) => (p?.name ?? undefined) === shown;
    const p = {
      stars: stars && (stars !== mine.review?.stars || !sameName(mine.review)) ? stars : undefined,
      // An older-format report (no day) is always re-saved, which moves it to that day's key.
      report: hasReport && (!reportWas || !reportWas.day || SCALES.some((sc) => (scale[sc.id] || undefined) !== reportWas[sc.id]) || parking !== reportWas.parking
        || tags.join() !== reportWas.tags.join() || actUsed !== reportWas.act || (actUsed ? scale.act : undefined) !== reportWas.actRate || !sameName(reportWas)) ? report : undefined,
      replace: reportWas && !reportWas.day ? reportWas.key : undefined,
      removeReport: !hasReport && reportWas ? reportWas.key : undefined,
      name: shown,
    };
    if (!p.stars && !p.report && !p.removeReport) return say('Nothing has changed.');
    post.classList.add('busy'); post.disabled = true; say('');
    const err = await postFeedback(b.id, p);
    if (err) { post.classList.remove('busy'); post.disabled = false; return say(err); }
    rateDlg.close();
    loadFeedback(b, { fresh: true, msg: 'Thanks! Your post is up.' });
  };
  form.querySelectorAll<HTMLButtonElement>('.fb-rm').forEach((x) => (x.onclick = async () => {
    const kind = x.dataset.kind as 'reviews' | 'reports';
    const err = await removeMine(kind, b.id, kind === 'reports' ? last?.key : b.id);
    if (err) return say(err);
    rateDlg.close();
    loadFeedback(b, { fresh: true, msg: kind === 'reviews' ? 'Your rating was removed.' : 'Your report was removed.' });
  }));
}

/** A conditions tile: icon, value and label; tap for the full description. */
function tile(icon: string, value: string | undefined, label: string, tip?: string) {
  const text = value === undefined ? `${label}: no data` : tip ?? `${label}: ${value}`;
  return `<button type="button" class="tile${value === undefined ? ' none' : ''}" data-tip="${esc(text)}" aria-label="${esc(text)}">
    <span class="t-i" aria-hidden="true">${icon}</span><span class="t-v">${value === undefined ? '—' : esc(value)}</span><span class="t-l">${label}</span></button>`;
}

function renderDetail(r: Ranked, refreshing = false) {
  const scroll = $('#panel').scrollTop;
  const b = r.beach, c = r.cond, u = state.units;
  const area = AREAS[b.area];
  const wq = area?.waterQuality ?? { label: 'EPA beach advisories', url: 'https://www.epa.gov/beaches' };
  const tz = state.beachTz.get(b.id) ?? state.tz;
  const tags = [
    b.inland && '🏞️ Lake or river beach',
    b.surface && `${b.surface === 'sand' ? '🏖️' : '🪨'} ${b.surface[0].toUpperCase()}${b.surface.slice(1)}`,
    b.lifeguard !== undefined && (b.lifeguard ? '🛟 Lifeguards' : '🛟 No lifeguards'),
    b.fee !== undefined && (b.fee ? '💵 Entry fee' : '💵 Free entry'),
    b.wheelchair && `♿ ${b.wheelchair === 'yes' ? 'Wheelchair access' : `Wheelchair: ${b.wheelchair}`}`,
    b.dog && `🐕 ${b.dog === 'yes' ? 'Dogs allowed' : b.dog === 'no' ? 'No dogs' : `Dogs: ${b.dog}`}`,
    b.nudism && `Nudism: ${b.nudism}`,
    b.access && `🚪 Access: ${b.access}`,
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
      <div class="dhead">
        <h2>${esc(b.name)}</h2>
        ${shareBtn('Share a link to this beach')}
        <div class="savewrap">
          <button class="btn save" type="button" aria-haspopup="true" aria-expanded="false"></button>
          ${saveMenu(b)}
        </div>
      </div>
      ${b.altNames?.length ? `<p class="alt">Also: ${b.altNames.map(esc).join(', ')}</p>` : ''}
      <p class="meta">${esc(place(b))}${state.origin && !state.list ? ` · ${fmtKm(r.distanceKm, u)} from ${esc(state.origin.label)}` : ''}</p>
      <button type="button" id="fb-top" class="fb-top" hidden></button>

      <div class="scorebox" style="--c:${scoreColor(r)}">
        <span class="big">${r.hazards.length ? '!' : r.score}</span>
        <span>${r.hazards.length ? 'Not recommended right now' : `Score for ${ACTIVITIES.find((a) => a.id === state.activity)!.label.toLowerCase()}`}</span>
      </div>
      ${r.hazards.length ? `<ul class="hazards">${r.hazards.map((h) => `<li><span aria-hidden="true">${hazardChip(h).icon}</span> ${esc(h)}</li>`).join('')}</ul>` : ''}
      <h3>Score factors ${info('Green helps the score, amber is so-so, red hurts it, ❔ means no data. Tap an icon for the details.')}</h3>
      <div class="ics big">${r.reasons.map((x) => chip(x, true)).join('')}</div>

      ${r.alerts.length ? `<h3>NWS alerts for this area</h3>${r.alerts.map((a) => `
        <details class="alert"><summary>${esc(a.event)}${a.ends ? ` · until ${esc(fmtTime(Date.parse(a.ends), tz, { weekday: 'short', hour: 'numeric' }))}` : ''}</summary>
        <p>${esc(a.description).replace(/\n\n/g, '</p><p>').replace(/\n/g, ' ')}</p></details>`).join('')}` : ''}

      <h3>Conditions · ${esc(when)} ${info(b.inland
        ? 'This is a lake or river beach, so there’s no wave or tide forecast; wind is the best guide to how choppy it is.'
        : 'Wave forecasts are on a coarse grid, so neighbouring beaches can share the same offshore numbers. “At the beach” adjusts for which way the beach faces.')}</h3>
      <div class="tiles">
        ${tile(c.weatherCode !== undefined ? weatherIcon(c.weatherCode) : '⛅', c.weatherCode !== undefined ? WMO[c.weatherCode] ?? `Code ${c.weatherCode}` : undefined, 'Weather')}
        ${tile('🌡️', c.air !== undefined ? fmtTemp(c.air, u) : undefined, 'Air', 'Air temperature')}
        ${b.inland ? '' : tile('💧', c.sst !== undefined ? fmtTemp(c.sst, u) : undefined, 'Water', 'Sea surface temperature')}
        ${tile('🌧️', c.rainChance !== undefined ? `${c.rainChance}%` : undefined, 'Rain', 'Chance of rain this hour')}
        ${tile('💨', c.wind !== undefined ? `${fmtWind(c.wind, u)}${c.windDir !== undefined ? ' ' + compass(c.windDir) : ''}` : undefined, 'Wind',
          c.wind !== undefined ? `Wind ${fmtWind(c.wind, u)}${c.windDir !== undefined ? ' from the ' + compass(c.windDir) : ''}${c.gust !== undefined ? `, gusting to ${fmtWind(c.gust, u)}` : ''}` : undefined)}
        ${tile('🔆', c.uv !== undefined ? String(Math.round(c.uv)) : undefined, 'UV', c.uv !== undefined ? `UV index ${Math.round(c.uv)}${c.uv >= 8 ? ': very high' : c.uv >= 6 ? ': high' : c.uv >= 3 ? ': moderate' : ': low'}` : undefined)}
        ${b.inland ? '' : `
        ${tile('🏖️', r.nearshoreWave !== undefined ? fmtWave(r.nearshoreWave, u) : undefined, 'At beach', 'Estimated wave height at the beach, from the offshore forecast and the way the beach faces')}
        ${tile('🌊', c.wave !== undefined ? fmtWave(c.wave, u) : undefined, 'Offshore',
          c.wave !== undefined ? `Waves offshore ${fmtWave(c.wave, u)}${c.waveDir !== undefined ? ' from the ' + compass(c.waveDir) : ''}${c.wavePeriod ? `, every ${Math.round(c.wavePeriod)} s` : ''}` : undefined)}
        ${tile('〰️', c.swell !== undefined ? fmtWave(c.swell, u) : undefined, 'Swell',
          c.swell !== undefined ? `Swell ${fmtWave(c.swell, u)}${c.swellDir !== undefined ? ' from the ' + compass(c.swellDir) : ''}${c.swellPeriod ? `, every ${Math.round(c.swellPeriod)} s` : ''}` : undefined)}
        ${tile(b.facing !== null ? `<svg class="arrow" style="--r:${b.facing}deg" viewBox="0 0 24 24"><path d="M12 3 19 20 12 16 5 20z" fill="currentColor"/></svg>` : '🧭', b.facing !== null ? compass(b.facing) : undefined, 'Faces',
          b.facing !== null ? `The beach faces ${compass(b.facing)} (${b.facing}°), out to sea` : 'Which way the beach faces is unknown')}`}
      </div>
      ${!b.inland && c.tideCurve ? `
      <h3>Tide ${tide ? `· ${esc(tide)}` : ''} ${info('Modelled sea level from Open-Meteo, relative to mean sea level. It’s not a tide-station prediction, so timings can be off by an hour or so and heights are approximate.')}</h3>
      ${tideGraph(c.tideCurve, u, isNow ? 'Now' : fmtTime(state.instant, tz, { hour: 'numeric' }), tz)}
      <p class="small tg-hint"><span>Drag the red line to see the height at any time.</span><button type="button" class="tg-go" hidden>↺ Now</button></p>` : ''}

      ${tags.length ? `<h3>About this beach</h3><p class="chips">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>` : ''}
      <h3 id="fb-h">Visitor ratings ${info(`Star ratings and condition reports from signed-in visitors. Reports count for ${REPORT_DAYS} days; ratings are kept. Neither changes the score above.`)}</h3>
      <div id="fb" class="fb" data-beach="${esc(b.id)}"><p class="small">Loading ratings…</p></div>
      <h3>Water quality ${info('There’s no reliable live water-quality feed. Check the advisories linked here, and avoid swimming for a day or two after heavy rain, especially near river mouths and storm drains.')}</h3>
      <p class="links">
        <a href="${wq.url}" target="_blank" rel="noopener">💧 ${esc(wq.label)}</a>
        ${showSwimGuide ? `<a href="${SWIM_GUIDE.url}" target="_blank" rel="noopener">💧 ${SWIM_GUIDE.label}</a>` : ''}
      </p>
      <h3>Links</h3>
      <p class="links">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${b.lat},${b.lon}" target="_blank" rel="noopener">🧭 Directions</a>
        <a href="${osmUrl}" target="_blank" rel="noopener">🗺️ OpenStreetMap</a>
        ${b.wikidata ? `<a href="https://www.wikidata.org/wiki/${encodeURIComponent(b.wikidata)}" target="_blank" rel="noopener">📖 Wikidata</a>` : ''}
        ${b.website && /^https?:\/\//.test(b.website) ? `<a href="${esc(b.website)}" target="_blank" rel="noopener">🔗 Website</a>` : ''}
        ${area?.nws ? `<a href="${nwsForecastUrl(b.lat, b.lon)}" target="_blank" rel="noopener">📡 NWS forecast</a>` : ''}
      </p>
    </article>`;
  $<HTMLButtonElement>('.back').onclick = () => { state.selected = null; syncUrl(); renderResults(); drawRanked(); };
  wireSave(b);
  wireShare(b);
  const tideSvg = document.querySelector<SVGSVGElement>('#panel svg.tide');
  if (tideSvg) wireTide(tideSvg);
  loadFeedback(b);
  if (refreshing) {
    $('#panel').scrollTop = scroll;
  } else {
    scrollPanelTo('#results');
    map.panTo([b.lat, b.lon]);
  }
}

// ---------- layout: toolbar placement and collapsible panel ----------
// Desktop: the toolbar (search, location, activities) floats over the map, so it stays usable with the
// sidebar hidden. Phone: it sits between the map and the results sheet, which can collapse to it.
const toolbar = $('#toolbar');
class ToolbarControl extends L.Control {
  onAdd() { toolbar.classList.add('floating'); return toolbar; }
  onRemove() { toolbar.classList.remove('floating'); }
}
const toolbarControl = new ToolbarControl({ position: 'topleft' });
L.DomEvent.disableClickPropagation(toolbar);
L.DomEvent.disableScrollPropagation(toolbar);
// Phone: the title moves to a compact badge over the map, so it shows even with the results collapsed.
const brand = $('#brand');
class BrandControl extends L.Control {
  onAdd() { brand.classList.add('floating'); return brand; }
  onRemove() { brand.classList.remove('floating'); }
}
const brandControl = new BrandControl({ position: 'topleft' });
L.DomEvent.disableClickPropagation(brand);
// Phone results sheet: 'map' (results hidden), 'split' (map above results) or 'list' (results fill the
// screen, map hidden). Desktop only uses collapsed (= 'map') or shown.
type Sheet = 'map' | 'split' | 'list';
let sheet: Sheet = (localStorage.getItem('fab:sheet') as Sheet | null)
  ?? (localStorage.getItem('fab:collapsed') === '1' ? 'map' : 'split');
if (!['map', 'split', 'list'].includes(sheet)) sheet = 'split';
const listMode = () => phone.matches && sheet === 'list';
function placeToolbar() {
  // The title badge sits on the map; with the map hidden it goes back to the top of the results.
  if (phone.matches && !listMode()) {
    brandControl.addTo(map);
  } else {
    brandControl.remove();
    brand.classList.remove('leaflet-control');
    $('#panel').prepend(brand);
  }
  if (phone.matches) {
    toolbarControl.remove();
    toolbar.classList.remove('leaflet-control');
    $('#app').insertBefore(toolbar, $('#panel'));
  } else {
    toolbarControl.addTo(map);
  }
  syncPanelToggle();
  map.invalidateSize();
}
function syncPanelToggle() {
  const collapsed = sheet === 'map';
  $('#app').classList.toggle('collapsed', collapsed);
  $('#app').classList.toggle('listmode', listMode());
  const btn = $('#panel-toggle');
  const title = !phone.matches ? `${collapsed ? 'Show' : 'Hide'} sidebar`
    : sheet === 'map' ? 'Show results' : sheet === 'list' ? 'Show map' : 'Hide results';
  btn.setAttribute('aria-expanded', String(!collapsed));
  btn.title = title;
  btn.setAttribute('aria-label', title);
  $('#sheet-up').hidden = !phone.matches || sheet === 'list';
}
function setSheet(next: Sheet) {
  if (!phone.matches && next === 'list') next = 'split';
  if (next === sheet) return;
  const wasList = listMode();
  sheet = next;
  localStorage.setItem('fab:sheet', next);
  if (wasList !== listMode()) placeToolbar();
  else { syncPanelToggle(); map.invalidateSize(); }
  if (sheet !== 'map') $('#panel').scrollTop = 0;
}
/** Make sure the results are showing (from the map-only view); leaves full-screen results alone. */
function setCollapsed(c: boolean) {
  if (c) setSheet('map');
  else if (sheet === 'map') setSheet('split');
}
$('#panel-toggle').onclick = () => setSheet(sheet === 'split' ? 'map' : 'split');
$('#sheet-up').onclick = () => setSheet(sheet === 'map' ? 'split' : 'list');
$('#lists-btn').onclick = () => (state.showLists && sheet !== 'map' ? (state.showLists = false, renderResults()) : (state.profileTab = 'lists', showListsView()));
phone.addEventListener('change', placeToolbar);
placeToolbar();

// ---------- about ----------
let dataGenerated: string | undefined;
const aboutDlg = $<HTMLDialogElement>('#about');
function openAbout() {
  aboutDlg.innerHTML = aboutHtml({ beaches: state.beaches, regions, generated: dataGenerated, units: state.units, repoUrl: REPO_URL, version: VERSION_LINK, nearest: NEAREST, regionKm: REGION_KM });
  aboutDlg.querySelector('h2')!.id = 'about-title';
  aboutDlg.querySelector<HTMLButtonElement>('.about-close')!.onclick = () => aboutDlg.close();
  // In-page links scroll inside the dialog instead of changing the address.
  aboutDlg.querySelectorAll<HTMLAnchorElement>('.about-nav a').forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    aboutDlg.querySelector(a.getAttribute('href')!)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  if (!aboutDlg.open) aboutDlg.showModal();
  aboutDlg.scrollTop = 0;
  const vis = aboutDlg.querySelector<HTMLElement>('#about-visitors')!;
  siteStats().then((s) => visitorStatsHtml(s), () => visitorStatsHtml(null)).then((html) => { if (vis.isConnected) vis.innerHTML = html; });
  if (location.hash !== '#about') history.replaceState(null, '', `${location.search}#about`);
}
aboutDlg.addEventListener('close', () => { if (location.hash === '#about') history.replaceState(null, '', location.search || location.pathname); });
aboutDlg.onclick = (e) => { if (e.target === aboutDlg) aboutDlg.close(); };   // backdrop click
document.querySelector<HTMLButtonElement>('.about-open')!.onclick = openAbout;
addEventListener('hashchange', () => { if (location.hash === '#about') openAbout(); });

// ---------- theme ----------
type Theme = 'auto' | 'light' | 'dark';
const THEMES: Record<Theme, { label: string; svg: string }> = {
  auto: { label: 'Auto (device setting)', svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>' },
  light: { label: 'Light', svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' },
  dark: { label: 'Dark', svg: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" fill="currentColor"/></svg>' },
};
const deviceDark = window.matchMedia('(prefers-color-scheme: dark)');
let theme: Theme = (['auto', 'light', 'dark'] as const).find((t) => t === localStorage.getItem('fab:theme')) ?? 'auto';
function applyTheme() {
  const dark = theme === 'dark' || (theme === 'auto' && deviceDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = dark ? '#0f172a' : '#faf6ee';
  const btn = $('#theme'), next = theme === 'auto' ? 'light' : theme === 'light' ? 'dark' : 'auto';
  btn.innerHTML = THEMES[theme].svg;
  btn.title = `Theme: ${THEMES[theme].label}. Click for ${THEMES[next].label.toLowerCase()}.`;
  btn.setAttribute('aria-label', btn.title);
}
$('#theme').onclick = () => {
  theme = theme === 'auto' ? 'light' : theme === 'light' ? 'dark' : 'auto';
  localStorage.setItem('fab:theme', theme);
  applyTheme();
};
deviceDark.addEventListener('change', applyTheme);   // Auto follows the device live
applyTheme();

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
function locateDone() { $('#locate').title = 'Use my location'; $('#locate').classList.remove('busy'); }
$('#locate').onclick = () => {
  if (!navigator.geolocation) { state.error = 'Your browser doesn’t share location. Search for a place instead.'; return renderResults(); }
  $('#locate').title = 'Locating…'; $('#locate').classList.add('busy');
  navigator.geolocation.getCurrentPosition(
    (p) => { locateDone(); setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'you' }, { tz: browserTz }); },
    () => { locateDone(); state.error = 'Couldn’t get your location. Search for a place or click the map.'; renderResults(); },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
};

// ---------- boot ----------
(async () => {
  buildWhen();
  renderResults();
  try {
    // The index lists the regions; every region's file loads in parallel.
    const data = `${import.meta.env.BASE_URL}data/`;
    const index: DataIndex = await (await fetch(`${data}index.json`)).json();
    regions = index.regions;
    addAreas(index.areas);
    for (const r of regions) {
      r.countries.forEach((c) => SEARCH_COUNTRIES.add(c));
      if (r.id !== 'us' && !JUMPS.some((j) => j.label === r.name)) JUMPS.push({ label: r.name, bounds: r.bounds });
    }
    document.querySelector<HTMLSelectElement>('.jump select')!.innerHTML = jumpOptions();
    $('#coverage').innerHTML = coverageShort();
    const files: BeachFile[] = await Promise.all(regions.map(async (r) => (await fetch(`${data}${r.file}`)).json()));
    state.beaches = files.flatMap((f) => f.beaches);
    dataGenerated = index.generated;
    if (location.hash === '#about') openAbout();
    buildDots();
    updateBeachLayer();
    const q = new URLSearchParams(location.search);
    const a = q.get('a') as Activity | null;
    if (a && ACTIVITIES.some((x) => x.id === a)) state.activity = a;
    const lat = parseFloat(q.get('lat') ?? ''), lon = parseFloat(q.get('lon') ?? '');
    const shared = state.beaches.find((b) => b.id === q.get('b'));
    const sharedList = listFromLink(q);
    if (sharedList) {
      if (!sharedList.list.beaches.length) { state.error = `None of the beaches in the shared list “${sharedList.list.name}” are listed any more.`; renderResults(); }
      else {
        openList(SHARED, sharedList.list);
        if (sharedList.missing) state.notice = `${sharedList.missing} beach${sharedList.missing === 1 ? ' in this link is' : 'es in this link are'} no longer listed.`;
      }
    } else if (Number.isFinite(lat) && Number.isFinite(lon)) setOrigin({ lat, lon, label: q.get('from') || 'map point' }, { selectId: shared?.id });
    else if (shared) { setOrigin({ lat: shared.lat, lon: shared.lon, label: shared.name }, { selectId: shared.id }); map.setView([shared.lat, shared.lon], 13); }
    else renderResults();
  } catch {
    state.error = 'Couldn’t load the beach list.';
    renderResults();
  }
})();
