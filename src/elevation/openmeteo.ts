import type { ElevationProvider } from './types';

/**
 * Open-Meteo Elevation API. Free, no key, worldwide, up to 100 points per call.
 * Backed by Copernicus GLO-90 (90 m). An independent dataset from the other
 * two, so it is used mainly as a cross-check. It is a surface model, so it reads
 * high over trees and buildings.
 */
const URL = 'https://api.open-meteo.com/v1/elevation';

export const openMeteoProvider: ElevationProvider = {
  id: 'open-meteo',
  name: 'Copernicus GLO-90 via Open-Meteo (free, worldwide)',
  description:
    'Free, no key, worldwide 90 m grid from an independent satellite survey. Coarse and reads tree tops, so it is used as a cross-check.',
  verticalAccuracyM: 4,
  async getElevations(points) {
    const out: number[] = [];
    for (let i = 0; i < points.length; i += 100) {
      const chunk = points.slice(i, i + 100);
      const lat = chunk.map((p) => p[1].toFixed(6)).join(',');
      const lng = chunk.map((p) => p[0].toFixed(6)).join(',');
      try {
        const r = await fetch(`${URL}?latitude=${lat}&longitude=${lng}`);
        const j = await r.json();
        const e: unknown[] = Array.isArray(j?.elevation) ? j.elevation : [];
        out.push(...chunk.map((_, k) => (Number.isFinite(Number(e[k])) ? Number(e[k]) : NaN)));
      } catch {
        out.push(...chunk.map(() => NaN));
      }
    }
    return out;
  },
};
