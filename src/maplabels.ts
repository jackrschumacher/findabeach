// MapLibre and its Leaflet bridge, loaded on demand for the satellite view's labels.
import 'maplibre-gl/dist/maplibre-gl.css';
import { setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 runs its tile decoding in a module worker; let Vite bundle it and hand over the URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import '@maplibre/maplibre-gl-leaflet';
import L from 'leaflet';

setWorkerUrl(workerUrl);

type Factory = (options: Record<string, unknown>) => L.Layer;
export const maplibreGL: Factory = (L as unknown as { maplibreGL: Factory }).maplibreGL;
