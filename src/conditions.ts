// Live data, fetched straight from the browser: Open-Meteo (weather + marine) and NWS alerts.
// Results are cached in sessionStorage so panning around doesn't refetch.
//
// Times: the app picks an *instant* (UTC ms, on the hour). Open-Meteo is asked for each beach's
// local time (timezone=auto), and the instant is turned into that beach's local hour using the
// UTC offset Open-Meteo returns, so beaches in different zones line up.

import type { Beach } from './types.ts';
import { AREAS } from './regions.ts';

export interface Tide {
  level: number;                         // metres relative to mean sea level
  trend: 'rising' | 'falling' | null;
  next?: { type: 'high' | 'low'; time: string; level: number }; // time: beach-local ISO hour
}

/** Conditions at one beach for one hour. Any field may be missing: treat it as unknown. */
export interface Conditions {
  time: string;                          // beach-local ISO hour, e.g. "2026-12-21T14:00"
  air?: number;                          // °C
  rainChance?: number;                   // %
  weatherCode?: number;                  // WMO code
  cloud?: number;                        // %
  wind?: number;                         // km/h
  windDir?: number;                      // degrees, direction wind comes FROM
  gust?: number;                         // km/h
  uv?: number;
  wave?: number;                         // significant wave height offshore, m
  waveDir?: number;                      // FROM
  wavePeriod?: number;                   // s
  swell?: number;
  swellDir?: number;
  swellPeriod?: number;
  sst?: number;                          // °C
  tide?: Tide;
  /** Modelled sea level around this hour, for the tide graph: from 6 h before to 24 h after. */
  tideCurve?: { times: string[]; levels: (number | null)[]; at: number };
}

export interface Alert {
  id: string;
  event: string;
  severity: string;
  headline: string;
  description: string;
  zones: string[];
  ends: string | null;
}

/** NWS point forecast page (includes active hazards) for a location. */
export const nwsForecastUrl = (lat: number, lon: number) => `https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`;

const FORECAST_VARS = 'temperature_2m,precipitation_probability,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index';
const MARINE_VARS = 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,sea_surface_temperature,sea_level_height_msl';
/** Marine grid cells farther than this from the beach don't describe its water (lakes, narrow bays). */
const MARINE_MAX_KM = 30;

// Open-Meteo hourly block: a "time" array plus one numeric array per variable.
type Hourly = { time: string[]; [variable: string]: any };
interface Block { hourly: Hourly; offset: number; tz?: string }
interface RawSeries { forecast?: Block; marine?: Block }

/** ISO hour string ("YYYY-MM-DDTHH:00") for an instant, in a place `offsetSec` from UTC. */
export function localHour(instant: number, offsetSec: number): string {
  return new Date(instant + offsetSec * 1000).toISOString().slice(0, 13) + ':00';
}
/** The current hour as an instant. */
export const thisHour = () => Math.floor(Date.now() / 3600_000) * 3600_000;

function cacheGet<T>(key: string, maxAgeMs: number): T | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const { at, value } = JSON.parse(raw);
    if (Date.now() - at < maxAgeMs) return value as T;
  } catch { /* ignore */ }
}
function cacheSet(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), value })); } catch { /* quota: ignore */ }
}

function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

async function openMeteo(base: string, vars: string, beaches: Beach[], extra = ''): Promise<any[]> {
  const lat = beaches.map((b) => b.lat).join(',');
  const lon = beaches.map((b) => b.lon).join(',');
  const res = await fetch(`${base}?latitude=${lat}&longitude=${lon}&hourly=${vars}&timezone=auto&past_days=1&forecast_days=3${extra}`);
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const json = await res.json();
  return Array.isArray(json) ? json : [json];
}

const SERIES_TTL = 30 * 60_000;

/** Hourly series for each beach, batched into as few requests as possible. */
async function loadSeries(beaches: Beach[]): Promise<Map<string, RawSeries>> {
  const out = new Map<string, RawSeries>();
  const missing: Beach[] = [];
  for (const b of beaches) {
    const hit = cacheGet<RawSeries>(`fab:series2:${b.id}`, SERIES_TTL);
    if (hit) out.set(b.id, hit); else missing.push(b);
  }
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    const sea = chunk.filter((b) => !b.inland); // lake and river beaches get no ocean model
    const [fc, mr] = await Promise.allSettled([
      openMeteo('https://api.open-meteo.com/v1/forecast', FORECAST_VARS, chunk),
      sea.length ? openMeteo('https://marine-api.open-meteo.com/v1/marine', MARINE_VARS, sea, '&cell_selection=sea') : Promise.resolve([]),
    ]);
    if (fc.status === 'rejected' && (mr.status === 'rejected' || !sea.length)) throw fc.reason;
    chunk.forEach((b, j) => {
      const f = fc.status === 'fulfilled' ? fc.value[j] : undefined;
      const k = sea.indexOf(b);
      const m = k >= 0 && mr.status === 'fulfilled' ? mr.value[k] : undefined;
      const s: RawSeries = {
        forecast: f?.hourly ? { hourly: f.hourly, offset: f.utc_offset_seconds ?? 0, tz: f.timezone } : undefined,
        marine: m?.hourly && kmBetween(b.lat, b.lon, m.latitude, m.longitude) <= MARINE_MAX_KM
          ? { hourly: m.hourly, offset: m.utc_offset_seconds ?? 0 } : undefined,
      };
      out.set(b.id, s);
      if (s.forecast || s.marine) cacheSet(`fab:series2:${b.id}`, s);
    });
  }
  return out;
}

const num = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? undefined : v);

function tideAt(h: Hourly, i: number): Tide | undefined {
  const s = h.sea_level_height_msl;
  if (!s || num(s[i]) === undefined) return;
  const level = s[i]!;
  const nextVal = num(s[i + 1]);
  const trend = nextVal === undefined ? null : nextVal > level ? 'rising' : nextVal < level ? 'falling' : null;
  let next: Tide['next'];
  for (let k = i + 1; k < Math.min(s.length - 1, i + 26); k++) {
    const a = num(s[k - 1]), b = num(s[k]), c = num(s[k + 1]);
    if (a === undefined || b === undefined || c === undefined) continue;
    if (b >= a && b > c) { next = { type: 'high', time: h.time[k], level: b }; break; }
    if (b <= a && b < c) { next = { type: 'low', time: h.time[k], level: b }; break; }
  }
  return { level, trend, next };
}

function pick(s: RawSeries, instant: number): Conditions {
  const c: Conditions = { time: localHour(instant, s.forecast?.offset ?? s.marine?.offset ?? 0) };
  if (s.forecast) {
    const f = s.forecast.hourly;
    const i = f.time.indexOf(localHour(instant, s.forecast.offset));
    if (i >= 0) {
      c.air = num(f.temperature_2m?.[i]);
      c.rainChance = num(f.precipitation_probability?.[i]);
      c.weatherCode = num(f.weather_code?.[i]);
      c.cloud = num(f.cloud_cover?.[i]);
      c.wind = num(f.wind_speed_10m?.[i]);
      c.windDir = num(f.wind_direction_10m?.[i]);
      c.gust = num(f.wind_gusts_10m?.[i]);
      c.uv = num(f.uv_index?.[i]);
    }
  }
  if (s.marine) {
    const m = s.marine.hourly;
    const i = m.time.indexOf(localHour(instant, s.marine.offset));
    if (i >= 0) {
      c.wave = num(m.wave_height?.[i]);
      c.waveDir = num(m.wave_direction?.[i]);
      c.wavePeriod = num(m.wave_period?.[i]);
      c.swell = num(m.swell_wave_height?.[i]);
      c.swellDir = num(m.swell_wave_direction?.[i]);
      c.swellPeriod = num(m.swell_wave_period?.[i]);
      c.sst = num(m.sea_surface_temperature?.[i]);
      c.tide = tideAt(m, i);
      const sl = m.sea_level_height_msl as (number | null)[] | undefined;
      if (sl && c.tide) {
        const from = Math.max(0, i - 6), to = Math.min(sl.length, i + 25);
        c.tideCurve = { times: m.time.slice(from, to), levels: sl.slice(from, to).map((v) => num(v ?? undefined) ?? null), at: i - from };
      }
    }
  }
  return c;
}

export interface Loaded { conditions: Map<string, Conditions>; timezones: Map<string, string> }

/** Conditions for each beach at the given instant, plus each beach's IANA time zone. */
export async function loadConditions(beaches: Beach[], instant: number): Promise<Loaded> {
  const series = await loadSeries(beaches);
  const conditions = new Map<string, Conditions>();
  const timezones = new Map<string, string>();
  for (const b of beaches) {
    const s = series.get(b.id) ?? {};
    conditions.set(b.id, pick(s, instant));
    if (s.forecast?.tz) timezones.set(b.id, s.forecast.tz);
  }
  return { conditions, timezones };
}

/**
 * Active NWS alerts for the given states/territories (one request; matched to beaches by zone).
 * null means the request failed: shown as "alerts unavailable", never as "no alerts".
 */
export async function loadAlerts(areas: string[]): Promise<Alert[] | null> {
  const codes = [...new Set(areas)].filter((a) => AREAS[a]?.nws).sort();
  if (!codes.length) return [];
  const key = `fab:alerts:${codes.join(',')}`;
  const hit = cacheGet<Alert[]>(key, 10 * 60_000);
  if (hit) return hit;
  try {
    const res = await fetch(`https://api.weather.gov/alerts/active?area=${codes.join(',')}`, { headers: { Accept: 'application/geo+json' } });
    if (!res.ok) return null;
    const json = await res.json();
    const alerts: Alert[] = json.features.map((f: any) => ({
      id: f.properties.id,
      event: f.properties.event,
      severity: f.properties.severity,
      headline: f.properties.headline ?? f.properties.event,
      description: f.properties.description ?? '',
      zones: f.properties.geocode?.UGC ?? [],
      ends: f.properties.ends ?? f.properties.expires ?? null,
    }));
    cacheSet(key, alerts);
    return alerts;
  } catch {
    return null;
  }
}
