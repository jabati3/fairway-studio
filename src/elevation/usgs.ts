import type { ElevationProvider } from './types';

/**
 * USGS Elevation Point Query Service. Free, no key, US only.
 * Returns the best available 3DEP value at each point, usually 1 m LiDAR
 * (about 10 cm vertical accuracy where QL2 LiDAR has been flown).
 * It answers one point per request, so keep sample counts modest.
 */
const URL = 'https://epqs.nationalmap.gov/v1/json';
const BATCH = 6;

async function one(lng: number, lat: number): Promise<number> {
  const q = `${URL}?x=${lng}&y=${lat}&wkid=4326&units=Meters&includeDate=false`;
  const r = await fetch(q);
  if (!r.ok) return NaN;
  const j = await r.json();
  const v = Number(j?.value);
  return Number.isFinite(v) && v > -1000 ? v : NaN;
}

export const usgsProvider: ElevationProvider = {
  id: 'usgs-3dep',
  name: 'USGS 3DEP LiDAR (free, US only)',
  description:
    'Free, no key, US only. Usually 1 m LiDAR with ~10 cm vertical accuracy. Slower: one request per point.',
  verticalAccuracyM: 0.1,
  async getElevations(points) {
    const out: number[] = [];
    for (let i = 0; i < points.length; i += BATCH) {
      const chunk = points.slice(i, i + BATCH);
      out.push(...(await Promise.all(chunk.map(([x, y]) => one(x, y).catch(() => NaN)))));
    }
    return out;
  },
};
