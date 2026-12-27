// Areas (U.S. states, DC, territories and the British Virgin Islands; subdivisions of other
// countries come from public/data/index.json), countries, and named islands.
// Shared by the app and scripts/build-beaches.ts.

export interface AreaInfo {
  name: string;
  /** Covered by National Weather Service alerts (api.weather.gov `area=` code is the area code). */
  nws: boolean;
  waterQuality: { label: string; url: string };
}

const EPA = { label: 'EPA beach advisories and state monitoring programs', url: 'https://www.epa.gov/beaches' };

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

export const AREAS: Record<string, AreaInfo> = {
  ...Object.fromEntries(Object.entries(STATES).map(([code, name]) => [code, { name, nws: true, waterQuality: EPA }])),
  PR: { name: 'Puerto Rico', nws: true, waterQuality: { label: 'DRNA beach monitoring (Puerto Rico)', url: 'https://www.drna.pr.gov/' } },
  VI: { name: 'U.S. Virgin Islands', nws: true, waterQuality: { label: 'DPNR Division of Environmental Protection', url: 'https://dpnr.vi.gov/environmental-protection/' } },
  GU: { name: 'Guam', nws: true, waterQuality: EPA },
  MP: { name: 'Northern Mariana Islands', nws: true, waterQuality: EPA },
  AS: { name: 'American Samoa', nws: true, waterQuality: EPA },
  UM: { name: 'U.S. Minor Outlying Islands', nws: false, waterQuality: EPA },
  VG: { name: 'British Virgin Islands', nws: false, waterQuality: { label: 'Government of the Virgin Islands', url: 'https://www.bvi.gov.vg/' } },
};

export const areaName = (code: string) => AREAS[code]?.name ?? code;

/** Countries with their own water-quality pointer; any other country gets the generic one. */
export const COUNTRIES: Record<string, { name: string; waterQuality: AreaInfo['waterQuality'] }> = {
  US: { name: 'United States', waterQuality: EPA },
  VG: { name: 'British Virgin Islands', waterQuality: AREAS.VG.waterQuality },
  CA: { name: 'Canada', waterQuality: { label: 'Swim Guide and provincial beach monitoring', url: 'https://www.theswimguide.org/' } },
  MX: { name: 'Mexico', waterQuality: { label: 'COFEPRIS beach water quality (Playas limpias)', url: 'https://www.gob.mx/cofepris' } },
};
const LOCAL_WQ = { label: 'Swim Guide and local beach notices', url: 'https://www.theswimguide.org/' };

/** ISO 3166-1 country of an area code: "CA-ON" → CA, "VG" → VG, U.S. states and territories → US. */
export const countryOf = (area: string) => (area.includes('-') ? area.slice(0, area.indexOf('-')) : area === 'VG' ? 'VG' : 'US');
const REGION_NAMES = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }); } catch { return undefined; } })();
/** A country's name; codes without a data region of their own (BQ in the Netherlands) use the browser's English name. */
export const countryName = (cc: string) => COUNTRIES[cc]?.name ?? (cc.length === 2 ? REGION_NAMES?.of(cc) : undefined) ?? cc;

/** Register subdivision names from the data index ("CA-ON": "Ontario"). None of them have NWS alerts. */
export function addAreas(names: Record<string, string>) {
  for (const [code, name] of Object.entries(names)) {
    const cc = countryOf(code);
    if (code === `${cc}-`) COUNTRIES[cc] ??= { name, waterQuality: LOCAL_WQ };
    AREAS[code] ??= { name, nws: false, waterQuality: COUNTRIES[cc]?.waterQuality ?? LOCAL_WQ };
  }
}

/**
 * Territory boxes [south, west, north, east] for beaches that sit outside the 50-state boundary.
 * Puerto Rico, the USVI and the BVI are told apart by the island list below.
 */
export const TERRITORY_BOXES: { area: string; box: [number, number, number, number] }[] = [
  { area: 'CARIB', box: [17.6, -68.1, 18.8, -64.2] }, // PR, USVI, BVI: resolved by findIsland
  { area: 'GU', box: [13.2, 144.6, 13.7, 145.0] },
  { area: 'MP', box: [14.0, 144.8, 20.6, 146.1] },
  { area: 'AS', box: [-14.6, -171.2, -11.0, -168.1] },
  { area: 'UM', box: [28.1, -177.5, 28.3, -177.3] },  // Midway
  { area: 'UM', box: [19.2, 166.5, 19.4, 166.7] },    // Wake
  { area: 'UM', box: [5.8, -162.2, 5.95, -162.0] },   // Palmyra
];

export interface Island {
  id: string;
  name: string;
  area: string;
  box: [number, number, number, number]; // [south, west, north, east]
  center: [number, number];
}

// Islands you'd need a ferry, boat or flight to reach. Beaches elsewhere count as "mainland".
// Order matters: small islands come first so they win over a larger neighbour's box.
export const ISLANDS: Island[] = [
  // Puerto Rico
  { id: 'mona', name: 'Isla de Mona', area: 'PR', box: [18.04, -67.98, 18.13, -67.82], center: [18.087, -67.894] },
  { id: 'desecheo', name: 'Isla Desecheo', area: 'PR', box: [18.37, -67.5, 18.4, -67.47], center: [18.384, -67.484] },
  { id: 'caja', name: 'Caja de Muertos', area: 'PR', box: [17.87, -66.54, 17.91, -66.5], center: [17.893, -66.519] },
  { id: 'cordillera', name: 'La Cordillera cays (Icacos, Palomino…)', area: 'PR', box: [18.33, -65.62, 18.41, -65.5], center: [18.37, -65.57] },
  { id: 'culebra', name: 'Culebra', area: 'PR', box: [18.26, -65.38, 18.36, -65.21], center: [18.31, -65.3] },
  { id: 'vieques', name: 'Vieques', area: 'PR', box: [18.06, -65.6, 18.17, -65.26], center: [18.12, -65.43] },
  { id: 'pr', name: 'Puerto Rico (main island)', area: 'PR', box: [17.87, -67.3, 18.53, -65.58], center: [18.22, -66.45] },
  // U.S. Virgin Islands
  { id: 'water', name: 'Water Island', area: 'VI', box: [18.305, -64.97, 18.335, -64.94], center: [18.319, -64.955] },
  { id: 'buck', name: 'Buck Island', area: 'VI', box: [17.775, -64.64, 17.8, -64.6], center: [17.788, -64.62] },
  { id: 'stthomas', name: 'St. Thomas', area: 'VI', box: [18.28, -65.1, 18.4, -64.83], center: [18.34, -64.93] },
  { id: 'stjohn', name: 'St. John', area: 'VI', box: [18.3, -64.81, 18.37, -64.66], center: [18.335, -64.74] },
  { id: 'stcroix', name: 'St. Croix', area: 'VI', box: [17.66, -64.92, 17.8, -64.55], center: [17.73, -64.75] },
  // British Virgin Islands
  { id: 'jvd', name: 'Jost Van Dyke', area: 'VG', box: [18.43, -64.79, 18.48, -64.725], center: [18.45, -64.75] },
  { id: 'tortola', name: 'Tortola & Beef Island', area: 'VG', box: [18.385, -64.725, 18.47, -64.5], center: [18.43, -64.62] },
  { id: 'anegada', name: 'Anegada', area: 'VG', box: [18.68, -64.43, 18.78, -64.25], center: [18.73, -64.34] },
  { id: 'virgingorda', name: 'Virgin Gorda', area: 'VG', box: [18.42, -64.47, 18.54, -64.26], center: [18.48, -64.4] },
  { id: 'bvisouth', name: 'Norman, Peter, Cooper & Salt islands', area: 'VG', box: [18.29, -64.66, 18.385, -64.4], center: [18.34, -64.55] },
  // Hawaii
  { id: 'niihau', name: 'Niʻihau', area: 'HI', box: [21.75, -160.3, 22.05, -160.0], center: [21.9, -160.15] },
  { id: 'kauai', name: 'Kauaʻi', area: 'HI', box: [21.85, -159.8, 22.25, -159.25], center: [22.05, -159.5] },
  { id: 'oahu', name: 'Oʻahu', area: 'HI', box: [21.24, -158.3, 21.72, -157.63], center: [21.47, -157.98] },
  { id: 'molokai', name: 'Molokaʻi', area: 'HI', box: [21.0, -157.35, 21.25, -156.7], center: [21.13, -157.02] },
  { id: 'lanai', name: 'Lānaʻi', area: 'HI', box: [20.7, -157.07, 20.95, -156.78], center: [20.83, -156.92] },
  { id: 'maui', name: 'Maui', area: 'HI', box: [20.5, -156.7, 21.04, -155.97], center: [20.8, -156.33] },
  { id: 'bigisland', name: 'Hawaiʻi (Big Island)', area: 'HI', box: [18.9, -156.1, 20.3, -154.8], center: [19.6, -155.5] },
  // Pacific territories
  { id: 'guam', name: 'Guam', area: 'GU', box: [13.2, 144.6, 13.7, 145.0], center: [13.45, 144.79] },
  { id: 'rota', name: 'Rota', area: 'MP', box: [14.1, 145.1, 14.2, 145.3], center: [14.15, 145.2] },
  { id: 'tinian', name: 'Tinian', area: 'MP', box: [14.9, 145.55, 15.08, 145.7], center: [14.99, 145.63] },
  { id: 'saipan', name: 'Saipan', area: 'MP', box: [15.08, 145.65, 15.3, 145.85], center: [15.19, 145.75] },
  { id: 'tutuila', name: 'Tutuila', area: 'AS', box: [-14.4, -170.9, -14.22, -170.5], center: [-14.3, -170.7] },
  { id: 'ofu', name: 'Ofu-Olosega', area: 'AS', box: [-14.2, -169.7, -14.15, -169.58], center: [-14.17, -169.64] },
  { id: 'tau', name: 'Taʻū', area: 'AS', box: [-14.28, -169.55, -14.2, -169.4], center: [-14.24, -169.47] },
  // Ferry islands on the mainland coasts and lakes
  { id: 'nantucket', name: 'Nantucket', area: 'MA', box: [41.22, -70.27, 41.33, -69.95], center: [41.28, -70.1] },
  { id: 'marthas', name: 'Martha’s Vineyard', area: 'MA', box: [41.33, -70.85, 41.49, -70.44], center: [41.4, -70.62] },
  { id: 'block', name: 'Block Island', area: 'RI', box: [41.14, -71.62, 41.24, -71.53], center: [41.17, -71.58] },
  { id: 'ocracoke', name: 'Ocracoke', area: 'NC', box: [35.05, -76.1, 35.2, -75.75], center: [35.12, -75.95] },
  { id: 'drytortugas', name: 'Dry Tortugas', area: 'FL', box: [24.6, -82.95, 24.7, -82.8], center: [24.63, -82.87] },
  { id: 'mackinac', name: 'Mackinac Island', area: 'MI', box: [45.83, -84.66, 45.9, -84.59], center: [45.86, -84.63] },
  { id: 'catalina', name: 'Santa Catalina Island', area: 'CA', box: [33.29, -118.62, 33.49, -118.29], center: [33.39, -118.42] },
  { id: 'channel', name: 'Channel Islands', area: 'CA', box: [33.9, -120.5, 34.1, -119.35], center: [34.0, -119.9] },
  { id: 'sanjuans', name: 'San Juan Islands', area: 'WA', box: [48.4, -123.25, 48.8, -122.75], center: [48.55, -123.0] },
  { id: 'kodiak', name: 'Kodiak Island', area: 'AK', box: [57.0, -154.8, 58.0, -152.0], center: [57.5, -153.4] },
  // Canada
  { id: 'torontoislands', name: 'Toronto Islands', area: 'CA-ON', box: [43.605, -79.4, 43.633, -79.335], center: [43.62, -79.37] },
  { id: 'madeleine', name: 'Îles de la Madeleine', area: 'CA-QC', box: [47.2, -62.05, 47.65, -61.3], center: [47.4, -61.8] },
  // Mexico
  { id: 'cozumel', name: 'Cozumel', area: 'MX-ROO', box: [20.25, -87.05, 20.6, -86.7], center: [20.42, -86.92] },
  { id: 'mujeres', name: 'Isla Mujeres', area: 'MX-ROO', box: [21.19, -86.76, 21.27, -86.69], center: [21.23, -86.73] },
  { id: 'holbox', name: 'Holbox', area: 'MX-ROO', box: [21.5, -87.4, 21.63, -87.05], center: [21.53, -87.3] },
];

const CARIB = TERRITORY_BOXES[0].box;

/** The named island a point is on, or undefined for the mainland (or any unlisted island). */
export function findIsland(lat: number, lon: number): Island | undefined {
  const hit = ISLANDS.find(({ box: [s, w, n, e] }) => lat >= s && lat <= n && lon >= w && lon <= e);
  if (hit) return hit;
  // Small cays around PR and the Virgin Islands: take the nearest listed island there.
  const [s, w, n, e] = CARIB;
  if (lat < s || lat > n || lon < w || lon > e) return undefined;
  let best: Island | undefined, bestD = Infinity;
  for (const isl of ISLANDS) {
    if (!['PR', 'VI', 'VG'].includes(isl.area)) continue;
    const d = (isl.center[0] - lat) ** 2 + ((isl.center[1] - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) { bestD = d; best = isl; }
  }
  return best;
}

/** Territory code for points outside the 50 states, if any. */
export function territoryAt(lat: number, lon: number): string | undefined {
  for (const t of TERRITORY_BOXES) {
    const [s, w, n, e] = t.box;
    if (lat >= s && lat <= n && lon >= w && lon <= e) return t.area === 'CARIB' ? findIsland(lat, lon)?.area : t.area;
  }
}

export const islandName = (id: string | null | undefined) => (id ? ISLANDS.find((i) => i.id === id)?.name ?? id : undefined);

/** Regions to jump to on the map. Regions from the data index (Canada, Mexico…) are added at startup. */
export const JUMPS: { label: string; bounds: [[number, number], [number, number]] }[] = [
  { label: 'Contiguous U.S.', bounds: [[24.3, -125], [49.4, -66.9]] },
  { label: 'Alaska', bounds: [[51, -170], [71.5, -130]] },
  { label: 'Hawaii', bounds: [[18.8, -160.4], [22.3, -154.7]] },
  { label: 'Puerto Rico & Virgin Islands', bounds: [[17.6, -68.1], [18.8, -64.2]] },
  { label: 'Guam & Northern Mariana Islands', bounds: [[13.2, 144.5], [15.4, 146.0]] },
  { label: 'American Samoa', bounds: [[-14.6, -171.1], [-14.1, -169.3]] },
];
