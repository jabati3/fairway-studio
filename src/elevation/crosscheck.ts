import type { ElevationProvider, LngLat } from './types';
import { usgsProvider } from './usgs';
import { terrariumProvider } from './terrarium';
import { openMeteoProvider } from './openmeteo';
import { pickReading, summarize, type SourceSummary } from './pick';

const SOURCE_TIMEOUT_MS = 8000;

/** Free sources, most trusted first. */
export const crossCheckSources: ElevationProvider[] = [usgsProvider, terrariumProvider, openMeteoProvider];

export interface CrossCheckReport {
  values: number[];
  /** How many points each source supplied the final value for. */
  usedCounts: Record<string, number>;
  overruled: number;
  sources: SourceSummary[];
  /** Spread between sources at each point (max minus min), meters. */
  spreadM: number[];
}

export async function crossCheck(points: LngLat[]): Promise<CrossCheckReport> {
  const none = () => points.map(() => NaN);
  // A slow or rate-limited source must not hold up the others.
  const withTimeout = (p: Promise<number[]>) =>
    Promise.race([p, new Promise<number[]>((res) => setTimeout(() => res(none()), SOURCE_TIMEOUT_MS))]);
  const all = await Promise.all(
    crossCheckSources.map((s) => withTimeout(s.getElevations(points)).catch(none)),
  );
  const usedCounts: Record<string, number> = {};
  let overruled = 0;
  const values: number[] = [];
  const spreadM: number[] = [];
  points.forEach((_, i) => {
    const readings = crossCheckSources.map((s, k) => ({ id: s.id, rank: k, value: all[k][i] }));
    const p = pickReading(readings);
    values.push(p.value);
    if (p.sourceId) usedCounts[p.sourceId] = (usedCounts[p.sourceId] ?? 0) + 1;
    if (p.overruled) overruled++;
    const fin = readings.map((r) => r.value).filter(Number.isFinite);
    spreadM.push(fin.length > 1 ? Math.max(...fin) - Math.min(...fin) : NaN);
  });
  return {
    values,
    usedCounts,
    overruled,
    spreadM,
    sources: summarize(crossCheckSources.map((s) => s.id), all, values),
  };
}

export const crossCheckedProvider: ElevationProvider & {
  explain(points: LngLat[]): Promise<CrossCheckReport>;
} = {
  id: 'cross-checked',
  name: 'Best free source (cross-checked)',
  description:
    'Reads USGS 3DEP LiDAR, AWS Terrain Tiles and Copernicus at every point, compares them, and uses the most accurate value that the others back up.',
  verticalAccuracyM: 0.1,
  async getElevations(points) {
    return (await crossCheck(points)).values;
  },
  explain: crossCheck,
};

/** Square grid of points around a center, for checking a whole site. */
export function siteGrid([lng, lat]: LngLat, halfSizeM = 600, n = 7): LngLat[] {
  const dLat = halfSizeM / 111_320;
  const dLng = halfSizeM / (111_320 * Math.cos((lat * Math.PI) / 180));
  const pts: LngLat[] = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      pts.push([lng - dLng + (2 * dLng * i) / (n - 1), lat - dLat + (2 * dLat * j) / (n - 1)]);
  return pts;
}
