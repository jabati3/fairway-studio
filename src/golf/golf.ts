import type { ElevationProvider, LngLat } from '../elevation';
import { terrariumProvider } from '../elevation/terrarium';
import type { CrossCheckReport } from '../elevation/crosscheck';
import type { GreenStats } from './green';
import type { Earthwork, ShapeEdit } from './shaping';

export const M_PER_YD = 0.9144;

export interface Hole {
  id: string;
  number: number;
  /** Tee first, then any turning points, green last. */
  points: LngLat[];
  /** Elevation samples along the line (meters), filled in asynchronously. */
  profile?: { distYd: number; elevM: number }[];
  profileSource?: string;
  /** Cross-check summary for the profile, when the cross-checked source was used. */
  check?: HoleCheck;
  /** Putting green outline and its LiDAR analysis. */
  green?: {
    outline: LngLat[];
    stats?: GreenStats;
    /** Proposed reshaping of the surface, and its results. */
    edits?: ShapeEdit[];
    /** Existing surface measured on the same grid as the design, for a like-for-like comparison. */
    baseStats?: GreenStats;
    designStats?: GreenStats;
    earthwork?: Earthwork;
  };
}

export interface HoleCheck {
  usedCounts: Record<string, number>;
  overruled: number;
  medianSpreadM: number | null;
  points: number;
}

export function distM([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const R = 6371008.8;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLng = (lng2 - lng1) * toR;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function lengthYd(points: LngLat[]): number {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += distM(points[i - 1], points[i]);
  return m / M_PER_YD;
}

export function segmentsYd(points: LngLat[]): number[] {
  return points.slice(1).map((p, i) => distM(points[i], p) / M_PER_YD);
}

export type TeeSet = 'men' | 'women';

/** USGA par guidelines by effective playing length (yards). */
export function parFor(yards: number, set: TeeSet = 'men'): 3 | 4 | 5 | 6 {
  if (set === 'men') {
    if (yards <= 260) return 3;
    if (yards <= 490) return 4;
    if (yards <= 710) return 5;
    return 6;
  }
  if (yards <= 220) return 3;
  if (yards <= 420) return 4;
  if (yards <= 600) return 5;
  return 6;
}

/** Points spaced evenly along the polyline. */
export function samplePoints(points: LngLat[], n: number): { p: LngLat; distYd: number }[] {
  const segs = points.slice(1).map((p, i) => distM(points[i], p));
  const total = segs.reduce((a, b) => a + b, 0);
  const out: { p: LngLat; distYd: number }[] = [];
  for (let k = 0; k < n; k++) {
    let d = (total * k) / (n - 1);
    const distYd = d / M_PER_YD;
    let i = 0;
    while (i < segs.length - 1 && d > segs[i]) d -= segs[i++];
    const t = segs[i] ? Math.min(1, d / segs[i]) : 0;
    const [a, b] = [points[i], points[i + 1]];
    out.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], distYd });
  }
  return out;
}

/** Elevation profile, falling back to free terrain tiles where a source has no data. */
export async function buildProfile(points: LngLat[], provider: ElevationProvider) {
  const yd = lengthYd(points);
  const n = Math.max(12, Math.min(40, Math.round(yd / 12)));
  const s = samplePoints(points, n);
  const pts = s.map((x) => x.p);
  let elev: number[];
  let check: HoleCheck | undefined;
  const explain = (provider as { explain?: (p: LngLat[]) => Promise<CrossCheckReport> }).explain;
  if (explain) {
    const r = await explain(pts);
    elev = r.values;
    const spreads = r.spreadM.filter(Number.isFinite).sort((a, b) => a - b);
    check = {
      usedCounts: r.usedCounts,
      overruled: r.overruled,
      medianSpreadM: spreads.length ? spreads[Math.floor(spreads.length / 2)] : null,
      points: pts.length,
    };
  } else {
    elev = await provider.getElevations(pts);
    if (elev.some((v) => !Number.isFinite(v)) && provider !== terrariumProvider) {
      const fb = await terrariumProvider.getElevations(pts);
      elev = elev.map((v, i) => (Number.isFinite(v) ? v : fb[i]));
    }
  }
  return { profile: s.map((x, i) => ({ distYd: x.distYd, elevM: elev[i] })), check };
}

export interface HoleStats {
  yards: number;
  elevChangeFt: number | null;
  playsLikeYd: number;
  par: number;
  segments: number[];
}

/** "Plays like" uses the common rule of thumb: 1 yard per yard of rise or fall. */
export function holeStats(h: Hole, set: TeeSet): HoleStats {
  const yards = lengthYd(h.points);
  let elevChangeFt: number | null = null;
  let playsLikeYd = yards;
  if (h.profile && h.profile.length > 1) {
    const dM = h.profile[h.profile.length - 1].elevM - h.profile[0].elevM;
    if (Number.isFinite(dM)) {
      elevChangeFt = dM * 3.28084;
      playsLikeYd = yards + dM / M_PER_YD;
    }
  }
  return { yards, elevChangeFt, playsLikeYd, par: parFor(playsLikeYd, set), segments: segmentsYd(h.points) };
}
