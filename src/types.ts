/** One beach in public/data/beaches/<region>.json, built by scripts/build-beaches.ts. */
export interface Beach {
  id: string;            // OSM id, e.g. "w60519863"
  name: string;          // OSM name: unnamed beaches are left out
  lat: number;
  lon: number;
  /**
   * U.S.: state, DC or territory code from regions.ts ("CA" is California, "PR", "VG"…).
   * Elsewhere: ISO 3166-2 subdivision ("CA-ON", "MX-ROO"), or "<country>-" if none was found.
   */
  area: string;
  /** Island id from regions.ts for ferry/boat/flight islands; null on the mainland. */
  island: string | null;
  /** Compass bearing the beach faces out to sea (0 = north), from OSM coastline. null if unknown. */
  facing: number | null;
  /** No sea coastline within 1.5 km: a lake or river beach, so no ocean wave forecast. */
  inland?: boolean;
  /** NWS public forecast zone (e.g. "CAZ043"); null outside NWS coverage. */
  zone: string | null;
  surface?: string;
  lifeguard?: boolean;   // OSM supervised=yes/no
  fee?: boolean;
  access?: string;       // OSM access tag, if any
  wheelchair?: string;
  nudism?: string;
  dog?: string;
  wikidata?: string;
  website?: string;
  altNames?: string[];
}

export interface BeachFile {
  generated: string;
  source: string;
  beaches: Beach[];
}

/** A region of beaches in public/data/index.json. */
export interface RegionInfo {
  id: string;                 // "us", or a lowercase ISO 3166-1 country code
  name: string;               // "Canada"
  countries: string[];        // ISO 3166-1 codes it covers ("US", "VG")
  file: string;               // relative to public/data
  count: number;
  generated: string;
  bounds: [[number, number], [number, number]];   // the main part, for Jump to
  jumps?: { label: string; bounds: [[number, number], [number, number]] }[];   // overseas parts (Aruba, Guadeloupe…)
}

/** public/data/index.json: the regions, and names for subdivision codes outside the U.S. */
export interface DataIndex {
  generated: string;
  regions: RegionInfo[];
  areas: Record<string, string>;   // "CA-ON": "Ontario", "CA-": "Canada"
}
