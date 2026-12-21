import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './style.css';

import type { Beach, BeachFile } from './types.ts';
import { ISLANDS, TERRITORY_NAMES, findIsland } from './islands.ts';
import { loadAlerts, loadConditions, localHour, NWS_OFFICE_URL, type Alert, type Conditions } from './conditions.ts';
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

const START_POINTS: { label: string; lat: number; lon: number }[] = [
  { label: 'San Juan', lat: 18.4655, lon: -66.1057 },
  { label: 'Fajardo', lat: 18.3258, lon: -65.6524 },
  { label: 'Isabela', lat: 18.5, lon: -67.02 },
  { label: 'Rincón', lat: 18.3402, lon: -67.2499 },
  { label: 'Ponce', lat: 18.0111, lon: -66.6141 },
  { label: 'Culebra (Dewey)', lat: 18.303, lon: -65.301 },
  { label: 'Vieques (Isabel II)', lat: 18.149, lon: -65.443 },
  { label: 'Isla de Mona', lat: 18.087, lon: -67.894 },
  { label: 'Charlotte Amalie, St. Thomas', lat: 18.3419, lon: -64.9307 },
  { label: 'Cruz Bay, St. John', lat: 18.3307, lon: -64.794 },
  { label: 'Christiansted, St. Croix', lat: 17.7466, lon: -64.7032 },
  { label: 'Frederiksted, St. Croix', lat: 17.713, lon: -64.883 },
  { label: 'Road Town, Tortola', lat: 18.4286, lon: -64.6185 },
  { label: 'Great Harbour, Jost Van Dyke', lat: 18.444, lon: -64.75 },
  { label: 'Spanish Town, Virgin Gorda', lat: 18.447, lon: -64.438 },
  { label: 'Setting Point, Anegada', lat: 18.725, lon: -64.39 },
];

const WATER_QUALITY: Record<Beach['territory'], { label: string; url: string }> = {
  PR: { label: 'DRNA beach monitoring (Puerto Rico)', url: 'https://www.drna.pr.gov/' },
  USVI: { label: 'DPNR Division of Environmental Protection (USVI)', url: 'https://dpnr.vi.gov/environmental-protection/' },
  BVI: { label: 'Government of the Virgin Islands (BVI)', url: 'https://www.bvi.gov.vg/' },
};

const WMO: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunderstorms', 96: 'Thunderstorms, hail', 99: 'Thunderstorms, hail',
};

// ---------- state ----------
interface Origin { lat: number; lon: number; label: string }
const state = {
  beaches: [] as Beach[],
  origin: null as Origin | null,
  activity: (localStorage.getItem('fab:activity') as Activity) || 'swim',
  hour: localHour(Date.now()),
  units: { metric: localStorage.getItem('fab:metric') === '1' } as Units,
  alerts: undefined as Alert[] | null | undefined,
  conditions: new Map<string, Map<string, Conditions>>(), // hour -> beach id -> conditions
  ranked: [] as Ranked[],
  selected: null as string | null,
  loading: false,
  error: '',
};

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
      <p class="sub">Puerto Rico &amp; the Virgin Islands · prototype ${VERSION_LINK}</p>
    </header>
    <section class="controls">
      <div class="row">
        <button id="locate" class="btn primary">📍 Use my location</button>
        <select id="start" aria-label="Or start from">
          <option value="">…or start from</option>
          ${START_POINTS.map((p, i) => `<option value="${i}">${esc(p.label)}</option>`).join('')}
        </select>
      </div>
      <p class="hint">Or click anywhere on the map.</p>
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
        weather &amp; marine <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0) ·
        alerts <a href="${NWS_OFFICE_URL}" target="_blank" rel="noopener">National Weather Service</a>.</p>
      <p>Privacy: your location stays in your browser. Only beach coordinates are sent to the weather services; map tiles come from OpenStreetMap’s servers. No cookies, no tracking.</p>
      <p>Open source (GPL-3.0) on <a href="${REPO_URL}" target="_blank" rel="noopener">GitHub</a>. Found a missing beach or a bug? <a href="${REPO_URL}/issues" target="_blank" rel="noopener">Open an issue</a>. Version ${VERSION_LINK}.</p>
    </footer>
  </aside>
  <main id="map" aria-label="Map"></main>
`;

// ---------- map ----------
const map = L.map('map', { zoomControl: true, worldCopyJump: false }).setView([18.2, -65.9], 8);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const allLayer = L.layerGroup().addTo(map);
const rankedLayer = L.layerGroup().addTo(map);
let originMarker: L.Marker | null = null;

map.on('click', (e: L.LeafletMouseEvent) => setOrigin({ lat: e.latlng.lat, lon: e.latlng.lng, label: 'Map point' }));

function scoreColor(r: Ranked): string {
  if (r.hazards.length) return '#c2410c';
  return r.score >= 70 ? '#0f766e' : r.score >= 50 ? '#0891b2' : r.score >= 30 ? '#ca8a04' : '#9ca3af';
}

const beachIcon = L.divIcon({ className: 'beach-icon', html: UMBRELLA_SVG, iconSize: [22, 22], iconAnchor: [11, 20], tooltipAnchor: [8, -10] });

function drawAllBeaches() {
  allLayer.clearLayers();
  for (const b of state.beaches) {
    L.marker([b.lat, b.lon], { icon: beachIcon, keyboard: false, title: b.name })
      .bindTooltip(esc(b.name))
      .on('click', (e) => { L.DomEvent.stopPropagation(e); select(b.id); })
      .addTo(allLayer);
  }
}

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
  const now = Date.now();
  const opts: { v: string; t: string }[] = [{ v: localHour(now), t: 'Now' }];
  const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'America/Puerto_Rico' });
  for (let d = 0; d < 3; d++) {
    for (const hh of [8, 11, 14, 17]) {
      const day = localHour(now + d * 86400_000).slice(0, 10);
      const v = `${day}T${String(hh).padStart(2, '0')}:00`;
      if (v <= opts[0].v) continue;
      const dayLabel = d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : dayFmt.format(new Date(now + d * 86400_000));
      opts.push({ v, t: `${dayLabel} ${hh > 12 ? hh - 12 + ' PM' : hh + (hh === 12 ? ' PM' : ' AM')}` });
    }
  }
  sel.innerHTML = opts.map((o) => `<option value="${o.v}">${o.t}</option>`).join('');
  sel.value = state.hour;
  sel.onchange = () => { state.hour = sel.value; refresh(); };
}

// ---------- flow ----------
function setOrigin(o: Origin) {
  // Outside the region? Say so and fall back to San Juan.
  const nearestKm = Math.min(...state.beaches.map((b) => haversineKm(o.lat, o.lon, b.lat, b.lon)));
  if (nearestKm > 60) {
    state.error = `That spot is ${Math.round(nearestKm)} km from the nearest beach we know. This prototype only covers Puerto Rico and the Virgin Islands, so we’re showing beaches near San Juan instead.`;
    o = { ...START_POINTS[0] };
  } else state.error = '';
  state.origin = o;
  state.selected = null;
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

async function refresh(fit = false) {
  if (!state.origin) return renderResults();
  const o = state.origin;
  syncUrl();
  const originIsland = findIsland(o.lat, o.lon).id;
  const nearest = state.beaches
    .map((b) => ({ b, d: haversineKm(o.lat, o.lon, b.lat, b.lon) }))
    .sort((a, z) => a.d - z.d)
    .slice(0, NEAREST);

  const seq = ++refreshSeq;
  state.loading = true;
  if (state.selected) markDetailUpdating(); else renderResults();
  try {
    const [cond, alerts] = await Promise.all([
      getConditions(nearest.map((n) => n.b)),
      state.alerts === undefined ? loadAlerts() : Promise.resolve(state.alerts),
    ]);
    if (seq !== refreshSeq) return;
    state.alerts = alerts;
    state.ranked = nearest.map(({ b, d }) =>
      rankBeach(b, cond.get(b.id) ?? { time: state.hour }, alerts, state.activity, d, b.island !== originIsland, state.units));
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

async function getConditions(beaches: Beach[]): Promise<Map<string, Conditions>> {
  let byBeach = state.conditions.get(state.hour);
  if (!byBeach) state.conditions.set(state.hour, (byBeach = new Map()));
  const missing = beaches.filter((b) => !byBeach!.has(b.id));
  if (missing.length) for (const [id, c] of await loadConditions(missing, state.hour)) byBeach.set(id, c);
  return byBeach;
}

function rescore() {
  if (state.origin) {
    const originIsland = findIsland(state.origin.lat, state.origin.lon).id;
    state.ranked = state.ranked.map((r) =>
      rankBeach(r.beach, r.cond, state.alerts ?? null, state.activity, r.distanceKm, r.beach.island !== originIsland, state.units));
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
    const hour = state.hour;
    if (refreshing) markDetailUpdating(); else renderResults();
    try {
      const [cond, alerts] = await Promise.all([getConditions([b]), state.alerts === undefined ? loadAlerts() : Promise.resolve(state.alerts)]);
      if (state.selected !== id || state.hour !== hour) return; // superseded meanwhile
      state.alerts = alerts;
      const extra = rankBeach(b, cond.get(b.id) ?? { time: state.hour }, alerts, state.activity,
        haversineKm(o.lat, o.lon, b.lat, b.lon), !!state.origin && b.island !== findIsland(o.lat, o.lon).id, state.units);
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

// ---------- rendering ----------
const islandName = (id: string) => ISLANDS.find((i) => i.id === id)?.name ?? id;
const reasonIcon = { good: '✓', ok: '•', bad: '✗', unknown: '?' } as const;

function card(r: Ranked, n?: number): string {
  const top3 = r.reasons.filter((x) => x.effect !== 'unknown').slice(0, 3);
  const unknowns = r.reasons.filter((x) => x.effect === 'unknown').length;
  return `
    <li><button class="card ${r.hazards.length ? 'flag' : ''}" data-id="${r.beach.id}">
      <span class="score" style="--c:${scoreColor(r)}">${r.hazards.length ? '!' : r.score}</span>
      <span class="body">
        <span class="name">${n ? `<span class="n">${n}.</span> ` : ''}${esc(r.beach.name)}</span>
        <span class="meta">${esc(islandName(r.beach.island))} · ${fmtKm(r.distanceKm, state.units)}</span>
        ${r.hazards.length
          ? `<span class="why bad">${r.hazards.map(esc).join(' · ')}</span>`
          : `<span class="why">${top3.map((x) => `<span class="${x.effect}">${reasonIcon[x.effect]} ${esc(x.text)}</span>`).join('')}${unknowns ? `<span class="unknown">? ${unknowns} unknown</span>` : ''}</span>`}
      </span>
    </button></li>`;
}

function renderResults() {
  document.querySelectorAll<HTMLButtonElement>('[data-activity]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.activity === state.activity)));
  $('#units').textContent = state.units.metric ? 'Units: m, °C' : 'Units: ft, °F';
  const el = $('#results');
  const err = state.error ? `<p class="notice">${esc(state.error)}</p>` : '';
  if (!state.origin) {
    el.innerHTML = `${err}<div class="empty"><p>Pick a starting point to rank the ${NEAREST} nearest beaches for your activity, using live wind, wave, tide and alert data.</p>
      <p class="small">${state.beaches.length} beaches across Puerto Rico (including Culebra, Vieques, Mona and Caja de Muertos), the U.S. Virgin Islands and the British Virgin Islands.</p></div>`;
    return;
  }
  if (state.loading) { el.innerHTML = `${err}<p class="loading">Checking conditions at ${NEAREST} beaches…</p>`; return; }
  const { top, flagged } = split(state.ranked);
  const act = ACTIVITIES.find((a) => a.id === state.activity)!;
  el.innerHTML = `${err}
    <h2>Best for ${act.label.toLowerCase()} near ${esc(state.origin.label)}</h2>
    ${top.length ? `<ol class="list">${top.map((r, i) => card(r, i + 1)).join('')}</ol>` : '<p class="empty">No nearby beach looks good for this right now.</p>'}
    ${flagged.length ? `<h3>Not recommended right now</h3><ul class="list">${flagged.map((r) => card(r)).join('')}</ul>` : ''}
    <p class="small">Scores rank the ${NEAREST} nearest beaches against each other for this activity. Wave heights at the beach are estimated from the offshore forecast and the direction each beach faces.</p>`;
  el.querySelectorAll<HTMLButtonElement>('.card').forEach((b) => (b.onclick = () => select(b.dataset.id!)));
}

function row(label: string, value: string | undefined) {
  return `<tr><th>${label}</th><td>${value ?? '<span class="unknown">unknown</span>'}</td></tr>`;
}
const timeLabel = (iso: string) => {
  const [, hm] = iso.split('T');
  const h = +hm.slice(0, 2);
  return `${h % 12 || 12}${h < 12 ? ' AM' : ' PM'}`;
};

function renderDetail(r: Ranked, refreshing = false) {
  const scroll = $('#panel').scrollTop;
  const b = r.beach, c = r.cond, u = state.units;
  const wq = WATER_QUALITY[b.territory];
  const tags = [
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
    ? `${c.tide.trend ? c.tide.trend[0].toUpperCase() + c.tide.trend.slice(1) : 'Steady'}${c.tide.next ? `, ${c.tide.next.type} around ${timeLabel(c.tide.next.time)}` : ''}`
    : undefined;

  $('#results').innerHTML = `
    <button class="btn ghost back">← Back to results</button>
    <article class="detail">
      <h2>${esc(b.name)}</h2>
      ${b.altNames?.length ? `<p class="alt">Also: ${b.altNames.map(esc).join(', ')}</p>` : ''}
      ${b.derivedName ? '<p class="alt">Unnamed on OpenStreetMap, so it’s named after the bay it sits in.</p>' : ''}
      <p class="meta">${esc(islandName(b.island))}, ${TERRITORY_NAMES[b.territory]}${state.origin ? ` · ${fmtKm(r.distanceKm, u)} from ${esc(state.origin.label)}` : ''}</p>

      <div class="scorebox" style="--c:${scoreColor(r)}">
        <span class="big">${r.hazards.length ? '!' : r.score}</span>
        <span>${r.hazards.length ? 'Not recommended right now' : `Score for ${ACTIVITIES.find((a) => a.id === state.activity)!.label.toLowerCase()}`}</span>
      </div>
      ${r.hazards.length ? `<ul class="hazards">${r.hazards.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
      <h3>Why</h3>
      <ul class="reasons">${r.reasons.map((x) => `<li class="${x.effect}"><span>${reasonIcon[x.effect]}</span> ${esc(x.text)}</li>`).join('')}</ul>

      ${r.alerts.length ? `<h3>NWS alerts for this area</h3>${r.alerts.map((a) => `
        <details class="alert"><summary>${esc(a.event)}${a.ends ? ` · until ${esc(new Date(a.ends).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', timeZone: 'America/Puerto_Rico' }))}` : ''}</summary>
        <p>${esc(a.description).replace(/\n\n/g, '</p><p>').replace(/\n/g, ' ')}</p></details>`).join('')}` : ''}

      <h3>Conditions · ${state.hour === localHour(Date.now()) ? 'now' : timeLabel(state.hour) + ' ' + state.hour.slice(5, 10)}</h3>
      <table class="cond">
        ${row('Weather', c.weatherCode !== undefined ? WMO[c.weatherCode] ?? `Code ${c.weatherCode}` : undefined)}
        ${row('Air', c.air !== undefined ? fmtTemp(c.air, u) : undefined)}
        ${row('Water', c.sst !== undefined ? fmtTemp(c.sst, u) : undefined)}
        ${row('Rain chance', c.rainChance !== undefined ? `${c.rainChance}%` : undefined)}
        ${row('Wind', c.wind !== undefined ? `${fmtWind(c.wind, u)}${c.windDir !== undefined ? ' from ' + compass(c.windDir) : ''}${c.gust !== undefined ? `, gusts ${fmtWind(c.gust, u)}` : ''}` : undefined)}
        ${row('UV index', c.uv !== undefined ? String(Math.round(c.uv)) : undefined)}
        ${row('Waves offshore', c.wave !== undefined ? `${fmtWave(c.wave, u)}${c.waveDir !== undefined ? ' from ' + compass(c.waveDir) : ''}${c.wavePeriod ? `, ${Math.round(c.wavePeriod)} s` : ''}` : undefined)}
        ${row('Swell', c.swell !== undefined ? `${fmtWave(c.swell, u)}${c.swellDir !== undefined ? ' from ' + compass(c.swellDir) : ''}${c.swellPeriod ? `, ${Math.round(c.swellPeriod)} s` : ''}` : undefined)}
        ${row('At the beach (est.)', r.nearshoreWave !== undefined ? fmtWave(r.nearshoreWave, u) : undefined)}
        ${row('Beach faces', b.facing !== null ? `${compass(b.facing)} (${b.facing}°)` : undefined)}
        ${row('Tide', tide)}
      </table>
      <p class="small">Wave forecasts are on a coarse grid, so neighbouring beaches can share the same offshore numbers; the “at the beach” estimate adjusts for which way the beach faces. Tide is modelled, not measured.</p>

      ${tags.length ? `<h3>About this beach</h3><p class="chips">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>` : ''}
      <h3>Water quality</h3>
      <p>There’s no reliable live water-quality feed for this region. Check <a href="${wq.url}" target="_blank" rel="noopener">${wq.label}</a> for advisories, and avoid swimming for a day or two after heavy rain, especially near river mouths.</p>
      <h3>Links</h3>
      <p class="links">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${b.lat},${b.lon}" target="_blank" rel="noopener">Directions</a>
        <a href="${osmUrl}" target="_blank" rel="noopener">OpenStreetMap</a>
        ${b.wikidata ? `<a href="https://www.wikidata.org/wiki/${encodeURIComponent(b.wikidata)}" target="_blank" rel="noopener">Wikidata</a>` : ''}
        ${b.website && /^https?:\/\//.test(b.website) ? `<a href="${esc(b.website)}" target="_blank" rel="noopener">Website</a>` : ''}
        ${b.zone ? `<a href="${NWS_OFFICE_URL}" target="_blank" rel="noopener">NWS San Juan</a>` : ''}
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
    state.activity = btn.dataset.activity as Activity;
    localStorage.setItem('fab:activity', state.activity);
    syncUrl();
    rescore();
  };
});
$('#units').onclick = () => {
  state.units.metric = !state.units.metric;
  localStorage.setItem('fab:metric', state.units.metric ? '1' : '0');
  rescore();
};
$<HTMLSelectElement>('#start').onchange = (e) => {
  const i = (e.target as HTMLSelectElement).value;
  if (i !== '') setOrigin({ ...START_POINTS[+i] });
};
$('#locate').onclick = () => {
  if (!navigator.geolocation) { state.error = 'Your browser doesn’t share location. Pick a starting point instead.'; return renderResults(); }
  $('#locate').textContent = '📍 Locating…';
  navigator.geolocation.getCurrentPosition(
    (p) => { $('#locate').textContent = '📍 Use my location'; setOrigin({ lat: p.coords.latitude, lon: p.coords.longitude, label: 'you' }); },
    () => { $('#locate').textContent = '📍 Use my location'; state.error = 'Couldn’t get your location. Pick a starting point or click the map.'; renderResults(); },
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
    drawAllBeaches();
    renderResults();
    const q = new URLSearchParams(location.search);
    const a = q.get('a') as Activity | null;
    if (a && ACTIVITIES.some((x) => x.id === a)) state.activity = a;
    const lat = parseFloat(q.get('lat') ?? ''), lon = parseFloat(q.get('lon') ?? '');
    if (Number.isFinite(lat) && Number.isFinite(lon)) setOrigin({ lat, lon, label: q.get('from') || 'Map point' });
    else renderResults();
  } catch {
    state.error = 'Couldn’t load the beach list.';
    renderResults();
  }
})();
