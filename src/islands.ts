// Islands of Puerto Rico, the US Virgin Islands and the British Virgin Islands,
// including outlying islands. Boxes are [south, west, north, east]. Order matters:
// small islands come first so they win over a larger neighbour's box.

export type Territory = 'PR' | 'USVI' | 'BVI';

export interface Island {
  id: string;
  name: string;
  territory: Territory;
  box: [number, number, number, number];
  center: [number, number];
}

export const ISLANDS: Island[] = [
  { id: 'mona', name: 'Isla de Mona', territory: 'PR', box: [18.04, -67.98, 18.13, -67.82], center: [18.087, -67.894] },
  { id: 'desecheo', name: 'Isla Desecheo', territory: 'PR', box: [18.37, -67.5, 18.4, -67.47], center: [18.384, -67.484] },
  { id: 'caja', name: 'Caja de Muertos', territory: 'PR', box: [17.87, -66.54, 17.91, -66.5], center: [17.893, -66.519] },
  { id: 'cordillera', name: 'La Cordillera cays (Icacos, Palomino…)', territory: 'PR', box: [18.33, -65.62, 18.41, -65.5], center: [18.37, -65.57] },
  { id: 'culebra', name: 'Culebra', territory: 'PR', box: [18.26, -65.38, 18.36, -65.21], center: [18.31, -65.3] },
  { id: 'vieques', name: 'Vieques', territory: 'PR', box: [18.06, -65.6, 18.17, -65.26], center: [18.12, -65.43] },
  { id: 'pr', name: 'Puerto Rico (main island)', territory: 'PR', box: [17.87, -67.3, 18.53, -65.58], center: [18.22, -66.45] },

  { id: 'water', name: 'Water Island', territory: 'USVI', box: [18.305, -64.97, 18.335, -64.94], center: [18.319, -64.955] },
  { id: 'buck', name: 'Buck Island', territory: 'USVI', box: [17.775, -64.64, 17.8, -64.6], center: [17.788, -64.62] },
  { id: 'stthomas', name: 'St. Thomas', territory: 'USVI', box: [18.28, -65.1, 18.4, -64.83], center: [18.34, -64.93] },
  { id: 'stjohn', name: 'St. John', territory: 'USVI', box: [18.3, -64.81, 18.37, -64.66], center: [18.335, -64.74] },
  { id: 'stcroix', name: 'St. Croix', territory: 'USVI', box: [17.66, -64.92, 17.8, -64.55], center: [17.73, -64.75] },

  { id: 'jvd', name: 'Jost Van Dyke', territory: 'BVI', box: [18.43, -64.79, 18.48, -64.725], center: [18.45, -64.75] },
  { id: 'tortola', name: 'Tortola & Beef Island', territory: 'BVI', box: [18.385, -64.725, 18.47, -64.5], center: [18.43, -64.62] },
  { id: 'anegada', name: 'Anegada', territory: 'BVI', box: [18.68, -64.43, 18.78, -64.25], center: [18.73, -64.34] },
  { id: 'virgingorda', name: 'Virgin Gorda', territory: 'BVI', box: [18.42, -64.47, 18.54, -64.26], center: [18.48, -64.4] },
  { id: 'bvisouth', name: 'Norman, Peter, Cooper & Salt islands', territory: 'BVI', box: [18.29, -64.66, 18.385, -64.4], center: [18.34, -64.55] },
];

export const TERRITORY_NAMES: Record<Territory, string> = {
  PR: 'Puerto Rico',
  USVI: 'U.S. Virgin Islands',
  BVI: 'British Virgin Islands',
};

/** Whole-region bounding box: [south, west, north, east]. */
export const REGION_BOX: [number, number, number, number] = [17.6, -68.1, 18.8, -64.2];

export function findIsland(lat: number, lon: number): Island {
  const hit = ISLANDS.find(({ box: [s, w, n, e] }) => lat >= s && lat <= n && lon >= w && lon <= e);
  if (hit) return hit;
  let best = ISLANDS[0];
  let bestD = Infinity;
  for (const isl of ISLANDS) {
    const d = (isl.center[0] - lat) ** 2 + ((isl.center[1] - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) { bestD = d; best = isl; }
  }
  return best;
}
