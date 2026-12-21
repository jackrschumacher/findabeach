// Live data, fetched straight from the browser: Open-Meteo (weather + marine) and NWS alerts.
// Results are cached in sessionStorage so panning around doesn't refetch.

import type { Beach } from './types.ts';

export const TZ = 'America/Puerto_Rico'; // AST, UTC-4 all year, covers the whole region
const TZ_OFFSET_MS = -4 * 3600_000;

export interface Tide {
  level: number;                         // metres relative to mean sea level
  trend: 'rising' | 'falling' | null;
  next?: { type: 'high' | 'low'; time: string; level: number };
}

/** Conditions at one beach for one hour. Any field may be missing: treat it as unknown. */
export interface Conditions {
  time: string;                          // local ISO hour, e.g. "2026-12-21T14:00"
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

/** NWS San Juan forecast office, which issues alerts for PR and the USVI. */
export const NWS_OFFICE_URL = 'https://www.weather.gov/sju/';

const FORECAST_VARS = 'temperature_2m,precipitation_probability,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index';
const MARINE_VARS = 'wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,sea_surface_temperature,sea_level_height_msl';

// Open-Meteo hourly block: a "time" array plus one numeric array per variable.
type Hourly = { time: string[]; [variable: string]: any };
interface RawSeries { forecast?: Hourly; marine?: Hourly }

/** Local ISO hour string ("YYYY-MM-DDTHH:00") for a moment in time. */
export function localHour(ms: number): string {
  return new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 13) + ':00';
}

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

async function openMeteo(base: string, vars: string, beaches: Beach[], extra = ''): Promise<(Hourly | undefined)[]> {
  const lat = beaches.map((b) => b.lat).join(',');
  const lon = beaches.map((b) => b.lon).join(',');
  const url = `${base}?latitude=${lat}&longitude=${lon}&hourly=${vars}&timezone=${encodeURIComponent(TZ)}&forecast_days=3${extra}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const json = await res.json();
  const list = Array.isArray(json) ? json : [json];
  return list.map((r: any) => r?.hourly as Hourly | undefined);
}

const SERIES_TTL = 30 * 60_000;

/** Hourly series for each beach (3 days), batched into as few requests as possible. */
async function loadSeries(beaches: Beach[]): Promise<Map<string, RawSeries>> {
  const out = new Map<string, RawSeries>();
  const missing: Beach[] = [];
  for (const b of beaches) {
    const hit = cacheGet<RawSeries>(`fab:series:${b.id}`, SERIES_TTL);
    if (hit) out.set(b.id, hit); else missing.push(b);
  }
  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    const [fc, mr] = await Promise.allSettled([
      openMeteo('https://api.open-meteo.com/v1/forecast', FORECAST_VARS, chunk),
      openMeteo('https://marine-api.open-meteo.com/v1/marine', MARINE_VARS, chunk, '&cell_selection=sea'),
    ]);
    chunk.forEach((b, j) => {
      const s: RawSeries = {
        forecast: fc.status === 'fulfilled' ? fc.value[j] : undefined,
        marine: mr.status === 'fulfilled' ? mr.value[j] : undefined,
      };
      out.set(b.id, s);
      if (s.forecast || s.marine) cacheSet(`fab:series:${b.id}`, s);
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

function pick(s: RawSeries, hour: string): Conditions {
  const c: Conditions = { time: hour };
  const f = s.forecast;
  if (f) {
    const i = f.time.indexOf(hour);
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
  const m = s.marine;
  if (m) {
    const i = m.time.indexOf(hour);
    if (i >= 0) {
      c.wave = num(m.wave_height?.[i]);
      c.waveDir = num(m.wave_direction?.[i]);
      c.wavePeriod = num(m.wave_period?.[i]);
      c.swell = num(m.swell_wave_height?.[i]);
      c.swellDir = num(m.swell_wave_direction?.[i]);
      c.swellPeriod = num(m.swell_wave_period?.[i]);
      c.sst = num(m.sea_surface_temperature?.[i]);
      c.tide = tideAt(m, i);
    }
  }
  return c;
}

/** Conditions for each beach at the given local hour. Beaches whose data failed get an empty record. */
export async function loadConditions(beaches: Beach[], hour: string): Promise<Map<string, Conditions>> {
  const series = await loadSeries(beaches);
  const out = new Map<string, Conditions>();
  for (const b of beaches) out.set(b.id, pick(series.get(b.id) ?? {}, hour));
  return out;
}

/** Active NWS alerts for Puerto Rico and the USVI (one request; matched to beaches by forecast zone). */
export async function loadAlerts(): Promise<Alert[] | null> {
  const hit = cacheGet<Alert[]>('fab:alerts', 10 * 60_000);
  if (hit) return hit;
  try {
    const res = await fetch('https://api.weather.gov/alerts/active?area=PR,VI', { headers: { Accept: 'application/geo+json' } });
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
    cacheSet('fab:alerts', alerts);
    return alerts;
  } catch {
    return null; // shown as "alerts unavailable", never as "no alerts"
  }
}
