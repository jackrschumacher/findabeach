import type { Territory } from './islands.ts';

/** One record of public/data/beaches.json, built by scripts/build-beaches.ts. */
export interface Beach {
  id: string;            // OSM id, e.g. "w60519863"
  name: string;
  lat: number;
  lon: number;
  island: string;        // island id from islands.ts
  territory: Territory;
  /** Compass bearing the beach faces out to sea (0 = north), from OSM coastline. null if unknown. */
  facing: number | null;
  /** NWS public forecast zone (e.g. "PRZ001"); null outside NWS coverage (the BVI). */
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
  /** Name taken from the surrounding named bay because the OSM beach itself is unnamed. */
  derivedName?: boolean;
}

export interface BeachFile {
  generated: string;
  source: string;
  beaches: Beach[];
}
