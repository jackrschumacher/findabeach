// The About page: how scoring works (read from the same tables rank.ts uses), data sources and
// attribution, source code, and statistics about the beach data.

import type { Beach, RegionInfo } from './types.ts';
import { AREAS, countryName, countryOf } from './regions.ts';
import { ACTIVITIES, LIMITS, RANGES, WEIGHTS, fmtKm, fmtTemp, fmtWave, fmtWind, type Units } from './rank.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const ext = (url: string, text: string) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;

const TERRITORIES = ['PR', 'VI', 'GU', 'MP', 'AS', 'UM'];
const OUTSIDE_US = ['VG'];

export interface AboutInput {
  beaches: Beach[];
  regions: RegionInfo[];
  generated?: string;
  units: Units;
  repoUrl: string;
  version: string;
  nearest: number;
  regionKm: number;
}

export function aboutHtml(a: AboutInput): string {
  return `
    <header class="about-head">
      <h2>About Find a Beach</h2>
      <button type="button" class="btn ghost about-close" aria-label="Close About">✕</button>
    </header>
    <nav class="about-nav" aria-label="On this page">
      <a href="#about-scoring">Scoring</a><a href="#about-stats">Beach stats</a><a href="#about-visitors">Visitor ratings</a><a href="#about-data">Data &amp; credits</a><a href="#about-source">Source code</a>
    </nav>
    <p>Find a Beach ranks nearby beaches for swimming, snorkeling, surfing or relaxing, using live weather, wave, tide and safety-alert data. It covers ${coverage(a.regions)}; see ${'<a href="#about-stats">Beach stats</a>'} for the breakdown. It’s free, non-commercial and runs entirely in your browser.</p>
    <p class="about-warn"><strong>⚠️ Not a substitute for lifeguards or posted flags.</strong> Conditions are forecasts and can be wrong, especially close to shore. When in doubt, don’t go out.</p>
    ${scoring(a)}
    ${stats(a)}
    <section id="about-visitors" class="about-visitors" aria-live="polite"><h3>Visitor ratings</h3><p class="small">Loading…</p></section>
    ${credits(a)}`;
}

/** The Visitor ratings section, filled in once the site-wide totals arrive. */
export function visitorStatsHtml(s: import('./firebase.ts').SiteStats | null): string {
  const h = '<h3>Visitor ratings</h3>';
  if (!s) return `${h}<p class="small">Visitor stats are unavailable right now.</p>`;
  if (!s.ratings && !s.reports) return `${h}<p class="small">No ratings or reports yet. Open a beach and use <strong>★ Rate</strong> to post the first one.</p>`;
  const most = Math.max(1, ...s.dist);
  const words: Record<string, [string, string[]]> = {
    clean: ['🧹 Cleanliness', ['Very dirty', 'Dirty', 'OK', 'Clean', 'Spotless']],
    amenities: ['🚻 Amenities', ['None', 'Basic', 'Decent', 'Good', 'Excellent']],
    water: ['🌊 Water', ['Glassy', 'Calm', 'Moderate', 'Choppy', 'Rough']],
  };
  const scales = Object.entries(s.scales).map(([id, v]) => `<div class="stat"><span class="sv">${v!.toFixed(1)} <small>/ 5</small></span><span class="sl">${words[id][0]} · ${words[id][1][Math.round(v!) - 1]}</span></div>`).join('');
  return `${h}
    <div class="stat-tiles">
      <div class="stat"><span class="sv">${s.ratings.toLocaleString()}</span><span class="sl">⭐ star ratings</span></div>
      ${s.avg !== null ? `<div class="stat"><span class="sv">${s.avg.toFixed(1)} <small>/ 5</small></span><span class="sl">average rating</span></div>` : ''}
      <div class="stat"><span class="sv">${s.reports.toLocaleString()}</span><span class="sl">📝 condition reports</span></div>
      <div class="stat"><span class="sv">${s.week.toLocaleString()}</span><span class="sl">reports posted this week</span></div>
      ${scales}
    </div>
    ${s.ratings ? `<h4>Ratings by stars</h4><ul class="fb-bars about-bars" aria-label="Ratings by number of stars">${[5, 4, 3, 2, 1].map((n) => `
      <li aria-label="${n} star${n === 1 ? '' : 's'}: ${s.dist[n - 1]}"><span aria-hidden="true">${n}★</span><span class="bar" aria-hidden="true"><i style="width:${(s.dist[n - 1] / most) * 100}%"></i></span><span class="small" aria-hidden="true">${s.dist[n - 1].toLocaleString()}</span></li>`).join('')}</ul>` : ''}
    <p class="small">Totals across every beach, from signed-in visitors. Each person has at most one rating and one report per beach. Condition averages cover every report on record.</p>`;
}

// ---------- scoring ----------
function bar(weight: number) {
  return `<span class="wbar" aria-hidden="true"><span style="width:${weight}%"></span></span>`;
}

function scoring(a: AboutInput): string {
  const u = a.units;
  const W = (m: number) => fmtWave(m, u), V = (k: number) => fmtWind(k, u);
  const rain = `full marks up to ${RANGES.rain[0]}% chance of rain, none at ${RANGES.rain[1]}% or more`;
  const sky = `full marks up to ${RANGES.cloud[0]}% cloud cover, none at ${RANGES.cloud[1]}%`;
  const rows: Record<string, [string, string, string][]> = {
    swim: [
      ['🌊', 'Waves at the beach', `full marks below ${W(RANGES.swimWave[0])}, none from ${W(RANGES.swimWave[1])}`],
      ['💨', 'Wind', `full marks below ${V(RANGES.swimWind[0])}, none from ${V(RANGES.swimWind[1])}`],
      ['🌧️', 'Rain', rain], ['⛅', 'Sky', sky],
      ['🛟', 'Lifeguards', 'listed in OpenStreetMap: full marks; listed as none: 30%'],
    ],
    snorkel: [
      ['🌊', 'Waves at the beach', `full marks below ${W(RANGES.snorkelWave[0])}, none from ${W(RANGES.snorkelWave[1])}`],
      ['💨', 'Wind', `full marks below ${V(RANGES.snorkelWind[0])}, none from ${V(RANGES.snorkelWind[1])}`],
      ['🌧️', 'Rain', rain], ['⛅', 'Sky', sky],
    ],
    surf: [
      ['🌊', 'Swell size at the beach', `nothing below ${W(RANGES.surfSmall)}, rising to full marks from ${W(RANGES.surfGood[0])} to ${W(RANGES.surfGood[1])}, then falling off; ${W(RANGES.surfBig)} or more is a hazard`],
      ['⏱️', 'Swell period', `full marks at ${RANGES.surfPeriod[0]} s or longer, none at ${RANGES.surfPeriod[1]} s or shorter`],
      ['💨', 'Wind direction and speed', 'offshore wind scores best, then light wind, cross-shore, and onshore worst'],
      ['🌧️', 'Rain', rain],
    ],
    relax: [
      ['🌧️', 'Rain', rain], ['⛅', 'Sky', sky],
      ['💨', 'Wind', `full marks below ${V(RANGES.relaxWind[0])}, none from ${V(RANGES.relaxWind[1])}`],
      ['🌊', 'Waves at the beach', `full marks below ${W(RANGES.relaxWave[0])}, none from ${W(RANGES.relaxWave[1])}`],
      ['🌡️', 'Air temperature', `full marks from ${fmtTemp(RANGES.relaxAir[0], u)} to ${fmtTemp(RANGES.relaxAir[1], u)}, half outside that`],
    ],
  };
  const order: Record<string, string[]> = {
    swim: ['wave', 'wind', 'rain', 'sky', 'lifeguard'], snorkel: ['wave', 'wind', 'rain', 'sky'],
    surf: ['size', 'period', 'wind', 'rain'], relax: ['rain', 'sky', 'wind', 'wave', 'air'],
  };
  const activities = ACTIVITIES.map((act) => {
    const w = WEIGHTS[act.id] as Record<string, number>;
    return `<section class="about-act"><h4>${act.icon} ${act.label}</h4><table class="wtable">
      ${rows[act.id].map(([icon, label, how], i) => { const wt = w[order[act.id][i]]; return `<tr><td class="wi">${icon}</td><td><strong>${label}</strong><br><span class="small">${how}</span></td><td class="wn">${wt}%${bar(wt)}</td></tr>`; }).join('')}
    </table></section>`;
  }).join('');
  return `
    <h3 id="about-scoring">How beaches are scored</h3>
    <ol class="about-steps">
      <li><strong>Pick the beaches.</strong> The ${a.nearest} beaches nearest the place you searched, plus any beaches you’ve saved within ${fmtKm(a.regionKm, u)}. Surfing leaves out lake and river beaches. Opening a saved list ranks just that list.</li>
      <li><strong>Get the conditions</strong> for the hour you chose: weather and wind from Open-Meteo’s forecast, waves, swell and tide from its marine model, and active National Weather Service alerts.</li>
      <li><strong>Estimate the waves at the beach.</strong> Offshore forecasts are on a coarse grid, so the app uses which way each beach faces (worked out from the OpenStreetMap coastline). A beach facing straight into the swell gets the full height; one facing away gets 15%. Lake and river beaches have no wave forecast.</li>
      <li><strong>Check for hazards.</strong> These move a beach out of the top picks into “Not recommended”:
        <ul>
          <li>NWS alerts such as rip current, high surf, hurricane or tsunami, when they apply to the coast the beach faces</li>
          <li>Thunderstorms, or gusts of ${V(LIMITS.gust)} or more</li>
          <li>For swimming and snorkeling, waves of ${W(LIMITS.swimRough)} or more at the beach; for surfing, ${W(RANGES.surfBig)} or more</li>
          <li>Beaches marked closed or private in OpenStreetMap</li>
        </ul></li>
      <li><strong>Score 0–100</strong> from the factors below, weighted per activity. A factor with no data counts as half marks and shows as “no data”.</li>
      <li><strong>Adjust for getting there:</strong> minus ${u.metric ? `${LIMITS.kmPenalty} points per km` : `${(LIMITS.kmPenalty / 0.6214).toFixed(2)} points per mile`} away, up to ${LIMITS.maxDistancePenalty} points, and ${LIMITS.otherIslandPenalty} points for a beach on another island.</li>
    </ol>
    <p class="small">Scores compare these beaches with each other right now; they aren’t absolute ratings.</p>
    <div class="about-acts">${activities}</div>`;
}

/** Where the beaches are, briefly: the per-country breakdown is in the stats. */
function coverage(regions: RegionInfo[]): string {
  const cc = new Set(regions.flatMap((r) => r.countries));
  return regions.length > 1 ? `beaches in ${cc.size} countries and territories` : 'the 50 states, DC, the U.S. territories and the British Virgin Islands';
}

// ---------- stats ----------
function stats(a: AboutInput): string {
  const bs = a.beaches;
  if (!bs.length) return `<h3 id="about-stats">Beach stats</h3><p class="empty">The beach list hasn’t loaded.</p>`;
  const by = new Map<string, { n: number; sea: number; lake: number; guard: number }>();
  for (const b of bs) {
    const s = by.get(b.area) ?? { n: 0, sea: 0, lake: 0, guard: 0 };
    s.n++; if (b.inland) s.lake++; else s.sea++; if (b.lifeguard) s.guard++;
    by.set(b.area, s);
  }
  const sea = bs.filter((b) => !b.inland).length;
  const max = Math.max(...[...by.values()].map((s) => s.n));
  // "<country>-": no subdivision found; for a country without any (Bermuda) that's simply the country.
  const name = (code: string) => code === 'US' ? 'Unassigned (no state found)'
    : code.endsWith('-') ? ([...by.keys()].some((k) => k !== code && countryOf(k) === countryOf(code)) ? 'Unassigned (no province or state found)' : countryName(countryOf(code)))
    : AREAS[code]?.name ?? code;
  const pct = (n: number) => `${Math.round((100 * n) / bs.length)}%`;
  const table = (title: string, codes: string[]) => {
    const list = codes.filter((c) => by.has(c)).sort((x, y) => by.get(y)!.n - by.get(x)!.n || name(x).localeCompare(name(y)));
    if (!list.length) return '';
    const total = list.reduce((t, c) => t + by.get(c)!.n, 0);
    return `<h4>${title} <span class="small">· ${total.toLocaleString()} beach${total === 1 ? '' : 'es'}${list.length > 1 ? ` in ${list.length}` : ''}</span></h4>
      <table class="stable"><thead><tr><th>Name</th><th class="num">Beaches</th><th class="num" title="Sea beaches">🏖️</th><th class="num" title="Lake and river beaches">🏞️</th><th class="abar-h" aria-hidden="true"></th></tr></thead><tbody>
      ${list.map((c) => { const s = by.get(c)!; return `<tr><td>${esc(name(c))}</td><td class="num">${s.n.toLocaleString()}</td><td class="num">${s.sea.toLocaleString()}</td><td class="num">${s.lake.toLocaleString()}</td>
        <td class="abar" aria-hidden="true"><span class="sea" style="width:${(100 * s.sea) / max}%"></span><span class="lake" style="width:${(100 * s.lake) / max}%"></span></td></tr>`; }).join('')}
      </tbody></table>`;
  };
  const states = Object.keys(AREAS).filter((c) => !TERRITORIES.includes(c) && !OUTSIDE_US.includes(c) && countryOf(c) === 'US');
  const covered = [...by.keys()].filter((c) => AREAS[c] && !c.endsWith('-')).length;
  const us = bs.filter((b) => countryOf(b.area) === 'US');
  // Other countries, biggest first, each with its provinces or states.
  const others = [...new Set([...by.keys()].map(countryOf))].filter((c) => c !== 'US' && c !== 'VG')
    .map((c) => ({ c, codes: [...by.keys()].filter((k) => countryOf(k) === c) }))
    .sort((x, y) => y.codes.reduce((t, k) => t + by.get(k)!.n, 0) - x.codes.reduce((t, k) => t + by.get(k)!.n, 0));
  const countries = new Set([...by.keys()].map(countryOf)).size;
  const generated = a.generated ? new Date(a.generated) : null;
  return `
    <h3 id="about-stats">Beach stats</h3>
    <div class="stat-tiles">
      <div class="stat"><span class="sv">${bs.length.toLocaleString()}</span><span class="sl">named beaches</span></div>
      <div class="stat"><span class="sv">${sea.toLocaleString()}</span><span class="sl">🏖️ sea (${pct(sea)})</span></div>
      <div class="stat"><span class="sv">${(bs.length - sea).toLocaleString()}</span><span class="sl">🏞️ lake &amp; river (${pct(bs.length - sea)})</span></div>
      ${others.length ? `<div class="stat"><span class="sv">${countries}</span><span class="sl">🌎 countries</span></div>` : ''}
      <div class="stat"><span class="sv">${covered}</span><span class="sl">${others.length ? 'states, provinces &amp; territories' : 'states, DC &amp; territories'} with beaches</span></div>
      ${us.length ? `<div class="stat"><span class="sv">${Math.round((100 * us.filter((b) => b.zone).length) / us.length)}%</span><span class="sl">📡 of U.S. beaches in an NWS alert zone</span></div>` : ''}
      <div class="stat"><span class="sv">${pct(bs.filter((b) => b.lifeguard !== undefined).length)}</span><span class="sl">🛟 with lifeguard info in OSM</span></div>
    </div>
    <p class="small">Only beaches with a name in OpenStreetMap are included.${generated ? ` Beach list built ${generated.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}.` : ''} Missing a beach? Add or name it in ${ext('https://www.openstreetmap.org/', 'OpenStreetMap')} and it’ll appear after a future rebuild.</p>
    <details class="sbreak">
    <summary><span class="sb-t">Breakdown by country, state and province <span class="small">${countries} ${countries === 1 ? 'country' : 'countries'} · ${covered} areas</span></span></summary>
    <p class="legend small"><span class="sea"></span> sea beaches <span class="lake"></span> lake and river beaches</p>
    ${table('States and DC', states)}
    ${table('U.S. territories', TERRITORIES)}
    ${table('Outside the U.S.', OUTSIDE_US)}
    ${others.map(({ c, codes }) => table(esc(countryName(c)), codes)).join('')}
    ${table('Other', [...by.keys()].filter((c) => !AREAS[c] && countryOf(c) === 'US' && c !== 'US'))}
    ${table('Unassigned', by.has('US') ? ['US'] : [])}
    </details>`;
}

// ---------- data, credits, source ----------
function credits(a: AboutInput): string {
  return `
    <h3 id="about-data">Data and credits</h3>
    <ul class="credits">
      <li><span>🏖️</span><div><strong>Beaches:</strong> © ${ext('https://www.openstreetmap.org/copyright', 'OpenStreetMap contributors')}, available under the ${ext('https://opendatacommons.org/licenses/odbl/', 'Open Database License (ODbL)')}. Fetched with the ${ext('https://overpass-api.de/', 'Overpass API')}.</div></li>
      <li><span>🗺️</span><div><strong>Map tiles:</strong> © ${ext('https://www.openstreetmap.org/copyright', 'OpenStreetMap contributors')}, served by the OpenStreetMap Foundation under its ${ext('https://operations.osmfoundation.org/policies/tiles/', 'tile usage policy')}. Map library: ${ext('https://leafletjs.com/', 'Leaflet')} (BSD-2-Clause).</div></li>
      <li><span>🛰️</span><div><strong>Satellite view:</strong> ${ext('https://s2maps.eu/', 'Sentinel-2 cloudless')} by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024), under ${ext('https://creativecommons.org/licenses/by-nc-sa/4.0/', 'CC BY-NC-SA 4.0')}. Place names and points of interest on it: © OpenStreetMap contributors, via ${ext('https://openfreemap.org/', 'OpenFreeMap')} and ${ext('https://openmaptiles.org/', 'OpenMapTiles')}, drawn with ${ext('https://maplibre.org/', 'MapLibre')}.</div></li>
      <li><span>🌤️</span><div><strong>Weather, waves, tides and place search:</strong> ${ext('https://open-meteo.com/', 'Open-Meteo')}, under ${ext('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')}. Used on its free, non-commercial plan.</div></li>
      <li><span>📡</span><div><strong>Alerts and forecast zones:</strong> ${ext('https://www.weather.gov/', 'U.S. National Weather Service')} (${ext('https://www.weather.gov/documentation/services-web-api', 'api.weather.gov')}), a U.S. government work in the public domain. U.S. beaches only: elsewhere, check local notices.</div></li>
      <li><span>💧</span><div><strong>Water quality:</strong> not measured here. Each beach links to its state, territory or country’s monitoring program, the ${ext('https://www.epa.gov/beaches', 'EPA')} or the ${ext('https://www.theswimguide.org/', 'Swim Guide')}.</div></li>
    </ul>
    <h3 id="about-source">Source code</h3>
    <p>Find a Beach is open source under the ${ext('https://www.gnu.org/licenses/gpl-3.0.html', 'GPL-3.0')} license. Code, issues and the beach-data build script are on ${ext(a.repoUrl, 'GitHub')}. Found a bug or a wrong beach? ${ext(`${a.repoUrl}/issues`, 'Open an issue')}.</p>
    <p class="small">Version ${a.version}.</p>
    <h3>Privacy</h3>
    <p class="small">No ads or tracking. Your location stays in your browser; only beach coordinates go to the weather services, and place searches to Open-Meteo. Saved lists, recent searches and settings stay in this browser’s local storage.</p>
    <p class="small">Accounts are optional. If you sign in (with Google, or an email and password), your email address and saved lists are stored with ${ext('https://firebase.google.com/support/privacy', 'Google Firebase')} so they sync across your devices. Signed-in requests are checked with Google reCAPTCHA. Star ratings and condition reports you post are public, with the name you choose or as Anonymous. You can delete your account, with its lists, ratings and reports, at any time from Your lists.</p>`;
}
