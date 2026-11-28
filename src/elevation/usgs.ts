import type { ElevationProvider, LngLat } from './types';

/**
 * USGS 3DEP elevation (The National Map ImageServer). Free, no key, US only.
 * Returns the best available 3DEP layer at each point, usually 1 m bare-earth
 * LiDAR (about 10 cm vertical accuracy where QL2 LiDAR has been flown).
 * getSamples takes many points per request (~2 s for 100 points).
 */
export const USGS_IMAGE_SERVER =
  'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer';
const BATCH = 250;

async function batch(points: LngLat[]): Promise<number[]> {
  const body = new URLSearchParams({
    geometry: JSON.stringify({
      points: points.map(([x, y]) => [Number(x.toFixed(7)), Number(y.toFixed(7))]),
      spatialReference: { wkid: 4326 },
    }),
    geometryType: 'esriGeometryMultipoint',
    returnFirstValueOnly: 'true',
    interpolation: 'RSP_BilinearInterpolation',
    f: 'json',
  });
  const r = await fetch(`${USGS_IMAGE_SERVER}/getSamples`, { method: 'POST', body });
  if (!r.ok) return points.map(() => NaN);
  const j = await r.json();
  const out = points.map(() => NaN);
  for (const s of j?.samples ?? []) {
    const v = Number(s.value);
    if (Number.isInteger(s.locationId) && Number.isFinite(v) && v > -1000) out[s.locationId] = v;
  }
  return out;
}

export const usgsProvider: ElevationProvider = {
  id: 'usgs-3dep',
  name: 'USGS 3DEP LiDAR (free, US only)',
  description: 'Free, no key, US only. Usually 1 m bare-earth LiDAR with ~10 cm vertical accuracy.',
  verticalAccuracyM: 0.1,
  async getElevations(points) {
    const chunks: LngLat[][] = [];
    for (let i = 0; i < points.length; i += BATCH) chunks.push(points.slice(i, i + BATCH));
    const res = await Promise.all(chunks.map((c) => batch(c).catch(() => c.map(() => NaN))));
    return res.flat();
  },
};
