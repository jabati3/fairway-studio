import { fetchUsgsDem, fromMerc, toMerc, type Dem } from '../terrain/dem';
import type { LngLat } from '../elevation';

/**
 * Putting green analysis from LiDAR: area, slope breakdown, cupping area and fall direction.
 * Everything is measured on a 0.5 m grid resampled from USGS 1 m bare-earth LiDAR.
 */

export interface GreenSettings {
  /** Green speed in feet (Stimpmeter). */
  stimpFt: number;
  /** Hole locations must be at least this far from the edge, feet. */
  edgeBufferFt: number;
}

export const DEFAULT_GREEN_SETTINGS: GreenSettings = { stimpFt: 10.5, edgeBufferFt: 12 };

/**
 * Steepest slope that still holds a hole location at a given green speed.
 * Rule of thumb fitted to commonly published guidance: about 3.3% at 8 ft,
 * 2.8% at 10 ft, 2.25% at 12 ft, 2% at 13 ft and faster.
 */
export function maxCuppingSlope(stimpFt: number): number {
  return Math.min(3.5, Math.max(1.75, 5.5 - 0.27 * stimpFt));
}

/** How far above the slope limit a spot still counts as marginal, percentage points. */
export const MARGIN_PCT = 0.75;

export interface GreenStats {
  areaSqFt: number;
  /** Area of the surface flat enough and far enough from the edge for a hole, sq ft. */
  cuppingSqFt: number;
  cuppingPct: number;
  /** Surface up to MARGIN_PCT steeper than the limit and away from the edge: usable on slower days. */
  marginalSqFt: number;
  marginalPct: number;
  /** Cupping area if the edge rule were ignored: a measure of slope alone. */
  flatSqFt: number;
  thresholdPct: number;
  meanSlopePct: number;
  /** 98th-percentile slope: the steepest parts, ignoring a few edge cells. */
  maxSlopePct: number;
  reliefFt: number;
  /** Share of the surface in each slope class (0..1), keyed by class label. */
  breakdown: { label: string; share: number }[];
  /** Overall fall of the green relative to the approach. */
  fall: { pct: number; description: string };
  settings: GreenSettings;
  cellM: number;
}

export interface GreenAnalysis {
  stats: GreenStats;
  image: { url: string; coordinates: [LngLat, LngLat, LngLat, LngLat] };
}

export const GREEN_CLASSES = [
  { max: 1, label: '0–1%' },
  { max: 2, label: '1–2%' },
  { max: 3, label: '2–3%' },
  { max: 4, label: '3–4%' },
  { max: Infinity, label: '4%+' },
];

/** Local tangent-plane coordinates in meters around a reference point. */
function localFrame(ref: LngLat) {
  const kx = 111_320 * Math.cos((ref[1] * Math.PI) / 180);
  const ky = 110_574;
  return {
    to: (p: LngLat): [number, number] => [(p[0] - ref[0]) * kx, (p[1] - ref[1]) * ky],
  };
}

function polygonArea(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

function inside(pt: [number, number], poly: [number, number][]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function distToEdge(pt: [number, number], poly: [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(pt[0] - (ax + t * dx), pt[1] - (ay + t * dy)));
  }
  return best;
}

/** Describe which way the green falls, relative to a golfer approaching from `from`. */
export function describeFall(downhill: [number, number], approach: [number, number]): string {
  // approach: unit vector pointing from the golfer toward the green.
  const along = downhill[0] * approach[0] + downhill[1] * approach[1]; // + = falls away from golfer
  const cross = approach[0] * downhill[1] - approach[1] * downhill[0]; // + = falls to golfer's left
  const ang = (Math.atan2(cross, along) * 180) / Math.PI; // 0 away, 180 toward, +90 left
  const a = Math.abs(ang);
  const side = ang > 0 ? 'left' : 'right';
  if (a <= 30) return 'falls away from the approach (front to back)';
  if (a >= 150) return 'falls toward the approach (back to front)';
  if (a < 60) return `falls away and to the ${side}`;
  if (a > 120) return `falls toward the approach and to the ${side}`;
  return `falls ${ang > 0 ? 'right to left' : 'left to right'}`;
}

/** Box smoothing with a given radius in cells, ignoring NaN. */
function smooth(d: Dem, r: number): Float64Array {
  const { width: w, height: h, data } = d;
  const out = new Float64Array(w * h).fill(NaN);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let s = 0, n = 0;
      for (let dj = -r; dj <= r; dj++)
        for (let di = -r; di <= r; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= w || jj >= h) continue;
          const v = data[jj * w + ii];
          if (Number.isFinite(v)) { s += v; n++; }
        }
      if (n) out[j * w + i] = s / n;
    }
  return out;
}

/**
 * Analyze a green outline. `approachFrom` is where golfers play in from
 * (the tee, or the last turning point), used to describe the fall.
 */
export async function analyzeGreen(
  outline: LngLat[],
  approachFrom: LngLat,
  settings: GreenSettings,
  demIn?: Dem,
): Promise<GreenAnalysis> {
  if (outline.length < 3) throw new Error('A green outline needs at least 3 points.');
  const lngs = outline.map((p) => p[0]);
  const lats = outline.map((p) => p[1]);
  const pad = 0.00008; // ~7 m
  const sw: LngLat = [Math.min(...lngs) - pad, Math.min(...lats) - pad];
  const ne: LngLat = [Math.max(...lngs) + pad, Math.max(...lats) + pad];
  const dem = demIn ?? (await fetchUsgsDem(sw, ne, 0.5));

  const ref: LngLat = [lngs.reduce((a, b) => a + b, 0) / lngs.length, lats.reduce((a, b) => a + b, 0) / lats.length];
  const frame = localFrame(ref);
  const poly = outline.map(frame.to);
  const areaM2 = polygonArea(poly);

  // Smooth over ~1.5 m so LiDAR noise does not read as slope, then take central differences.
  const r = Math.max(1, Math.round(0.75 / dem.cellM));
  const z = smooth(dem, r);
  const { width: w, height: h } = dem;
  const mx = (i: number) => dem.xmin + ((i + 0.5) / w) * (dem.xmax - dem.xmin);
  const my = (j: number) => dem.ymax - ((j + 0.5) / h) * (dem.ymax - dem.ymin);
  const threshold = maxCuppingSlope(settings.stimpFt);
  const buffer = settings.edgeBufferFt * 0.3048;

  const cls = new Uint8Array(w * h); // 0 outside, 1 cupping, 2 too steep, 3 near edge
  const counts = GREEN_CLASSES.map(() => 0);
  let nIn = 0, nCup = 0, nMarg = 0, nFlat = 0, sumSlope = 0, gx = 0, gy = 0;
  const slopes: number[] = [];
  let zLo = Infinity, zHi = -Infinity;
  const run = 2 * dem.cellM;
  for (let j = 1; j < h - 1; j++)
    for (let i = 1; i < w - 1; i++) {
      const k = j * w + i;
      const p = frame.to(fromMerc(mx(i), my(j)));
      if (!inside(p, poly)) continue;
      const dzdx = (z[k + 1] - z[k - 1]) / run; // east
      const dzdy = (z[k - w] - z[k + w]) / run; // north (row 0 is north)
      if (!Number.isFinite(dzdx) || !Number.isFinite(dzdy)) continue;
      const s = Math.hypot(dzdx, dzdy) * 100;
      nIn++;
      sumSlope += s;
      slopes.push(s);
      gx += dzdx; gy += dzdy;
      zLo = Math.min(zLo, dem.data[k]); zHi = Math.max(zHi, dem.data[k]);
      counts[GREEN_CLASSES.findIndex((c) => s < c.max)]++;
      const flat = s <= threshold;
      const marginal = !flat && s <= threshold + MARGIN_PCT;
      if (flat) nFlat++;
      const away = distToEdge(p, poly) >= buffer;
      if (flat && away) { nCup++; cls[k] = 1; }
      else if (marginal && away) { nMarg++; cls[k] = 4; }
      else cls[k] = flat || marginal ? 3 : 2;
    }
  if (!nIn) throw new Error('No LiDAR inside this outline.');

  // Mean gradient points uphill; the green falls the other way.
  const gLen = Math.hypot(gx, gy) / nIn;
  const down: [number, number] = [-gx, -gy];
  const dn = Math.hypot(...down) || 1;
  const a0 = frame.to(approachFrom);
  const al = Math.hypot(a0[0], a0[1]) || 1;
  const approach: [number, number] = [-a0[0] / al, -a0[1] / al]; // from golfer toward green centre

  const cellArea = areaM2 / nIn; // scale to the drawn area so totals match the outline exactly
  const sqft = (m2: number) => m2 * 10.7639;
  const stats: GreenStats = {
    areaSqFt: sqft(areaM2),
    cuppingSqFt: sqft(nCup * cellArea),
    cuppingPct: (nCup / nIn) * 100,
    marginalSqFt: sqft(nMarg * cellArea),
    marginalPct: (nMarg / nIn) * 100,
    flatSqFt: sqft(nFlat * cellArea),
    thresholdPct: threshold,
    meanSlopePct: sumSlope / nIn,
    maxSlopePct: slopes.sort((x, y) => x - y)[Math.floor(0.98 * (slopes.length - 1))],
    reliefFt: (zHi - zLo) * 3.28084,
    breakdown: GREEN_CLASSES.map((c, i) => ({ label: c.label, share: counts[i] / nIn })),
    fall: { pct: gLen * 100, description: describeFall([down[0] / dn, down[1] / dn], approach) },
    settings,
    cellM: dem.cellM,
  };

  // Overlay image: green = cupping, amber = marginal, red = too steep, grey = too close to the edge.
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const colors: Record<number, number[]> = { 1: [34, 197, 94, 210], 2: [239, 68, 68, 190], 3: [203, 213, 225, 190], 4: [251, 191, 36, 210] };
  for (let k = 0; k < cls.length; k++) if (cls[k]) img.data.set(colors[cls[k]], k * 4);
  ctx.putImageData(img, 0, 0);
  const image = {
    url: c.toDataURL('image/png'),
    coordinates: [
      fromMerc(dem.xmin, dem.ymax), fromMerc(dem.xmax, dem.ymax),
      fromMerc(dem.xmax, dem.ymin), fromMerc(dem.xmin, dem.ymin),
    ] as [LngLat, LngLat, LngLat, LngLat],
  };
  return { stats, image };
}

export { toMerc };
