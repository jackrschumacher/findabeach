/** One record of public/data/beaches.json, built by scripts/build-beaches.ts. */
export interface Beach {
  id: string;            // OSM id, e.g. "w60519863"
  name: string;          // OSM name: unnamed beaches are left out
  lat: number;
  lon: number;
  /** State, DC or territory code from regions.ts (e.g. "CA", "PR", "GU", "VG"). */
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
