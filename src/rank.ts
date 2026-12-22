// Ranking, following the plan:
//   1. take the nearest beaches,
//   2. pull any with serious hazards or closures out of the top picks,
//   3. score the rest for the chosen activity, minus a small distance penalty,
//   4. explain every score, and say "unknown" when data is missing.

import type { Beach } from './types.ts';
import type { Alert, Conditions } from './conditions.ts';
import { AREAS, areaName } from './regions.ts';

export type Activity = 'swim' | 'snorkel' | 'surf' | 'relax';

export const ACTIVITIES: { id: Activity; label: string; icon: string }[] = [
  { id: 'swim', label: 'Swimming', icon: '🏊' },
  { id: 'snorkel', label: 'Snorkeling', icon: '🤿' },
  { id: 'surf', label: 'Surfing', icon: '🏄' },
  { id: 'relax', label: 'Sun & relax', icon: '⛱️' },
];

export interface Reason { text: string; effect: 'good' | 'ok' | 'bad' | 'unknown' }

export interface Ranked {
  beach: Beach;
  cond: Conditions;
  alerts: Alert[];
  distanceKm: number;
  otherIsland: boolean;
  score: number;          // 0–100 after penalties
  hazards: string[];      // non-empty → not a top pick
  reasons: Reason[];
  nearshoreWave?: number; // estimated wave height at the beach, m
  exposure?: number;      // 0 sheltered … 1 fully exposed to the waves
}

// ---------- helpers ----------
const RAD = Math.PI / 180;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** 1 at `good`, 0 at `bad`, linear between (works in either direction). */
function ramp(x: number, good: number, bad: number): number {
  const t = (x - good) / (bad - good);
  return Math.max(0, Math.min(1, 1 - t));
}

/** cos of the angle between where something comes FROM and where the beach faces. 1 = straight at the beach. */
function towardBeach(fromDir: number, facing: number): number {
  return Math.cos((fromDir - facing) * RAD);
}

export function compass(deg: number): string {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}

const THUNDER = new Set([95, 96, 99]);
const SEVERE_EVENTS = /hurricane|tropical storm|storm surge|high surf warning|tsunami|coastal flood warning/i;
const WATER_EVENTS = /rip current|high surf|beach hazards|small craft|coastal flood/i;

export interface Units { metric: boolean }
export const fmtWave = (m: number, u: Units) => (u.metric ? `${m.toFixed(1)} m` : `${(m * 3.281).toFixed(1)} ft`);
export const fmtWind = (k: number, u: Units) => (u.metric ? `${Math.round(k)} km/h` : `${Math.round(k * 0.6214)} mph`);
export const fmtTemp = (c: number, u: Units) => (u.metric ? `${Math.round(c)}°C` : `${Math.round(c * 1.8 + 32)}°F`);
export const fmtKm = (k: number, u: Units) => (u.metric ? `${k < 10 ? k.toFixed(1) : Math.round(k)} km` : `${(k * 0.6214).toFixed(k < 16 ? 1 : 0)} mi`);

// ---------- alerts ----------
const DIRS: Record<string, number> = { north: 0, northeast: 45, east: 90, southeast: 135, south: 180, southwest: 225, west: 270, northwest: 315 };

/** Compass directions named in an alert's WHERE section ("Northern exposed beaches of…"). */
export function alertDirections(a: Alert): number[] {
  const where = /\*\s*WHERE\.\.\.([\s\S]*?)(?:\n\s*\n|\*\s*WHEN)/i.exec(a.description)?.[1] ?? '';
  const text = where.toLowerCase();
  const found = new Set<number>();
  for (const m of text.matchAll(/\b(north(?:east|west)?|south(?:east|west)?|east|west)(?:ern)?\b/g)) found.add(DIRS[m[1]]);
  return [...found];
}

/**
 * Surf and rip-current alerts cover a whole zone but usually name the coasts at risk.
 * Apply one to a beach only if the beach faces one of those coasts (within 67.5°).
 * No directions in the text, or unknown facing: assume it applies.
 */
function alertApplies(a: Alert, facing: number | null): boolean {
  const dirs = alertDirections(a);
  if (!dirs.length || facing === null) return true;
  return dirs.some((d) => Math.abs(((facing - d + 540) % 360) - 180) <= 67.5);
}

function alertCoasts(alerts: Alert[]): string {
  const names = [...new Set(alerts.flatMap(alertDirections))].map((d) => Object.keys(DIRS).find((k) => DIRS[k] === d)!);
  return names.length ? names.join('/') + '-facing' : 'exposed';
}

// ---------- scoring ----------
interface Factor { weight: number; value: number | undefined; reason: (v: number) => Reason; unknown: string }

function combine(factors: Factor[], reasons: Reason[]): number {
  let total = 0, weights = 0;
  for (const f of factors) {
    weights += f.weight;
    if (f.value === undefined) {
      total += f.weight * 0.5; // unknown counts as middling, and is said out loud
      reasons.push({ text: f.unknown, effect: 'unknown' });
    } else {
      total += f.weight * f.value;
      reasons.push(f.reason(f.value));
    }
  }
  return (100 * total) / weights;
}

const grade = (v: number): Reason['effect'] => (v >= 0.7 ? 'good' : v >= 0.4 ? 'ok' : 'bad');

export function rankBeach(
  beach: Beach,
  cond: Conditions,
  allAlerts: Alert[] | null,
  activity: Activity,
  distanceKm: number,
  otherIsland: boolean,
  u: Units,
): Ranked {
  const reasons: Reason[] = [];
  const hazards: string[] = [];
  const alerts = beach.zone && allAlerts ? allAlerts.filter((a) => a.zones.includes(beach.zone!)) : [];
  const inWater = activity !== 'relax';
  const waveUnknown = beach.inland ? 'Lake or river beach: no wave forecast' : 'Wave height unknown';

  // --- exposure: how much of the offshore sea reaches this beach ---
  const useSwell = activity === 'surf' && cond.swell !== undefined;
  const h = useSwell ? cond.swell : cond.wave;
  const dir = useSwell ? cond.swellDir : cond.waveDir;
  let exposure: number | undefined;
  let nearshore: number | undefined;
  if (h !== undefined) {
    if (beach.facing !== null && dir !== undefined) {
      exposure = Math.max(0, towardBeach(dir, beach.facing));
      nearshore = h * (0.15 + 0.85 * exposure);
    } else {
      nearshore = h * 0.7;
    }
  }

  // --- hazards (pull from top picks) ---
  if (beach.access === 'no' || beach.access === 'private') hazards.push(`Closed or private (OpenStreetMap access=${beach.access})`);
  const nearbyEvents: string[] = [];   // alerts in this zone aimed at other-facing coasts
  const surferEvents: string[] = [];   // advisories that surfers can surf through, with care
  for (const a of alerts) {
    const severe = SEVERE_EVENTS.test(a.event);
    if (!severe && !(inWater && WATER_EVENTS.test(a.event))) continue;
    const directional = !/hurricane|tropical storm|tsunami/i.test(a.event);
    if (directional && !alertApplies(a, beach.facing)) { nearbyEvents.push(a.event); continue; }
    if (severe) hazards.push(`NWS ${a.event}`);
    else if (activity === 'surf') surferEvents.push(a.event);
    else hazards.push(`NWS ${a.event} in effect`);
  }
  const cautions: Reason[] = [];
  if (surferEvents.length) cautions.push({ text: `NWS ${surferEvents.join(' and ')} here: experienced surfers only`, effect: 'bad' });
  if (nearbyEvents.length && !hazards.length)
    cautions.push({ text: `NWS ${[...new Set(nearbyEvents)].join(' and ')} for nearby ${alertCoasts(alerts)} beaches. This one faces ${compass(beach.facing!)}; still check the posted flags`, effect: 'ok' });

  if (cond.weatherCode !== undefined && THUNDER.has(cond.weatherCode)) hazards.push('Thunderstorms forecast');
  if (cond.gust !== undefined && cond.gust >= 60) hazards.push(`Wind gusts to ${fmtWind(cond.gust, u)}`);
  if ((activity === 'swim' || activity === 'snorkel') && nearshore !== undefined && nearshore >= 1.8)
    hazards.push(`Rough surf, about ${fmtWave(nearshore, u)} at the beach`);
  if (activity === 'surf' && nearshore !== undefined && nearshore >= 4) hazards.push(`Very large surf, about ${fmtWave(nearshore, u)}`);

  // --- factors per activity ---
  const rain: Factor = {
    weight: 15, value: cond.rainChance === undefined ? undefined : ramp(cond.rainChance, 20, 80),
    reason: (v) => ({ text: `${cond.rainChance}% chance of rain`, effect: grade(v) }),
    unknown: 'Rain chance unknown',
  };
  const sky: Factor = {
    weight: 10, value: cond.cloud === undefined ? undefined : ramp(cond.cloud, 30, 95),
    reason: (v) => ({ text: cond.cloud! < 30 ? 'Mostly sunny' : cond.cloud! < 70 ? 'Partly cloudy' : 'Cloudy', effect: grade(v) }),
    unknown: 'Cloud cover unknown',
  };
  const waveText = (v: number, calmWord: string) => ({
    text: `${v >= 0.7 ? calmWord : v >= 0.4 ? 'Some waves' : 'Rough water'}: about ${fmtWave(nearshore!, u)} at the beach` +
      (exposure !== undefined ? (exposure < 0.3 ? ' (sheltered from the swell)' : exposure > 0.7 ? ` (faces the ${compass(dir!)} swell)` : '') : ' (facing unknown, rough estimate)'),
    effect: grade(v),
  });
  const windFactor = (good: number, bad: number, w: number): Factor => ({
    weight: w, value: cond.wind === undefined ? undefined : ramp(cond.wind, good, bad),
    reason: (v) => ({ text: `${v >= 0.7 ? 'Light' : v >= 0.4 ? 'Moderate' : 'Strong'} wind, ${fmtWind(cond.wind!, u)}${cond.windDir !== undefined ? ' from ' + compass(cond.windDir) : ''}`, effect: grade(v) }),
    unknown: 'Wind unknown',
  });

  let factors: Factor[];
  if (activity === 'swim') {
    factors = [
      { weight: 45, value: nearshore === undefined ? undefined : ramp(nearshore, 0.4, 1.5), reason: (v) => waveText(v, 'Calm water'), unknown: waveUnknown },
      windFactor(15, 35, 15), rain, sky,
      { weight: 15, value: beach.lifeguard === undefined ? undefined : beach.lifeguard ? 1 : 0.3,
        reason: () => ({ text: beach.lifeguard ? 'Lifeguards listed (OpenStreetMap)' : 'No lifeguard listed', effect: beach.lifeguard ? 'good' : 'ok' }),
        unknown: 'Lifeguard status unknown' },
    ];
  } else if (activity === 'snorkel') {
    factors = [
      { weight: 45, value: nearshore === undefined ? undefined : ramp(nearshore, 0.2, 0.9), reason: (v) => waveText(v, 'Flat water'), unknown: waveUnknown },
      windFactor(10, 28, 25), rain, { ...sky, weight: 15 },
    ];
  } else if (activity === 'surf') {
    const size = nearshore === undefined ? undefined
      : nearshore < 0.5 ? 0 : nearshore < 0.9 ? (nearshore - 0.5) / 0.4 : nearshore <= 2.5 ? 1 : Math.max(0.3, 1 - (nearshore - 2.5) / 1.5);
    const period = useSwell ? cond.swellPeriod : cond.wavePeriod;
    let windValue: number | undefined;
    let windText = '';
    if (cond.wind !== undefined && cond.windDir !== undefined && beach.facing !== null) {
      const on = towardBeach(cond.windDir, beach.facing);
      const kind = on < -0.4 ? 'Offshore' : on > 0.4 ? 'Onshore' : 'Cross-shore';
      windValue = kind === 'Offshore' ? (cond.wind < 30 ? 1 : 0.6) : cond.wind < 8 ? 0.8 : kind === 'Onshore' ? ramp(cond.wind, 8, 30) : ramp(cond.wind, 12, 35);
      windText = `${kind} wind, ${fmtWind(cond.wind, u)}`;
    }
    factors = [
      { weight: 40, value: size, unknown: 'Swell size unknown',
        reason: (v) => ({ text: `${v >= 0.7 ? 'Good size' : nearshore! < 0.9 ? 'Small' : 'Big'}: about ${fmtWave(nearshore!, u)} at the beach` +
          (exposure !== undefined && exposure < 0.3 ? ' (beach faces away from the swell)' : ''), effect: grade(v) }) },
      { weight: 25, value: period === undefined ? undefined : ramp(period, 13, 6), unknown: 'Swell period unknown',
        reason: (v) => ({ text: `${Math.round(period!)} s swell period${v >= 0.7 ? ' (clean, powerful)' : v < 0.4 ? ' (short, choppy)' : ''}`, effect: grade(v) }) },
      { weight: 25, value: windValue, unknown: beach.facing === null ? 'Wind direction relative to the beach unknown' : 'Wind unknown',
        reason: (v) => ({ text: windText, effect: grade(v) }) },
      { ...rain, weight: 10 },
    ];
  } else {
    factors = [
      { ...rain, weight: 35 }, { ...sky, weight: 25 }, windFactor(18, 40, 20),
      { weight: 10, value: nearshore === undefined ? undefined : ramp(nearshore, 1, 2.5), reason: (v) => waveText(v, 'Gentle waves'), unknown: waveUnknown },
      { weight: 10, value: cond.air === undefined ? undefined : cond.air >= 24 && cond.air <= 32 ? 1 : 0.5, unknown: 'Air temperature unknown',
        reason: (v) => ({ text: `Air ${fmtTemp(cond.air!, u)}`, effect: grade(v) }) },
    ];
  }

  let score = combine(factors, reasons);
  if (activity === 'surf' && beach.inland) {
    score = 0;
    reasons.unshift({ text: 'Lake or river beach: no surf forecast', effect: 'bad' });
  }

  reasons.push(...cautions);

  // --- penalties ---
  const distPenalty = Math.min(20, distanceKm * 0.35);
  if (distPenalty >= 2) reasons.push({ text: `${fmtKm(distanceKm, u)} away`, effect: distPenalty > 8 ? 'bad' : 'ok' });
  score -= distPenalty;
  if (otherIsland) {
    score -= 12;
    reasons.push({ text: 'On another island: needs a ferry, boat or flight', effect: 'bad' });
  }
  if (AREAS[beach.area] && !AREAS[beach.area].nws) reasons.push({ text: `NWS alerts don’t cover ${areaName(beach.area)}: check local notices`, effect: 'unknown' });
  else if (!beach.zone) reasons.push({ text: 'No NWS alert zone found for this beach: check local notices', effect: 'unknown' });
  else if (allAlerts === null) reasons.push({ text: 'NWS alerts unavailable right now', effect: 'unknown' });
  if (cond.uv !== undefined && cond.uv >= 8) reasons.push({ text: `UV index ${Math.round(cond.uv)}: very high, use sun protection`, effect: 'ok' });

  return { beach, cond, alerts, distanceKm, otherIsland, score: Math.max(0, Math.round(score)), hazards, reasons, nearshoreWave: nearshore, exposure };
}
