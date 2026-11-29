import { fetchUsgsDem, fromMerc, toMerc, type Dem } from '../terrain/dem';
import type { LngLat } from '../elevation';

/**
 * Green shaping: edits applied to the LiDAR surface, with cut and fill measured
 * against the existing ground. All edits blend into the surrounding ground with
 * a smooth taper so the result can be built.
 */

export type ShapeEdit =
  | {
      id: string;
      kind: 'soften';
      center: LngLat;
      radiusFt: number;
      /** New slope for the area, percent. The area keeps its existing fall direction. */
      slopePct: number;
    }
  | {
      id: string;
      kind: 'raise' | 'lower';
      center: LngLat;
      radiusFt: number;
      /** Height of the change at the centre, inches. */
      heightIn: number;
    };

export interface Earthwork {
  cutYd3: number;
  fillYd3: number;
  /** Ground touched by the edits (any change over 1/4 inch), sq ft. */
  disturbedSqFt: number;
  /** Largest change at any point, inches (+ fill, − cut). */
  maxFillIn: number;
  maxCutIn: number;
}

const FT = 0.3048;
const IN = 0.0254;
const YD3_PER_M3 = 1.30795;
const SQFT_PER_M2 = 10.7639;

/** Base surface for shaping: LiDAR around the green with room for edits to taper out. */
export async function fetchShapingBase(outline: LngLat[]): Promise<Dem> {
  const lngs = outline.map((p) => p[0]);
  const lats = outline.map((p) => p[1]);
  const pad = 0.00018; // ~15-20 m
  return fetchUsgsDem(
    [Math.min(...lngs) - pad, Math.min(...lats) - pad],
    [Math.max(...lngs) + pad, Math.max(...lats) + pad],
    0.5,
  );
}

/** Weight 1 inside 60% of the radius, easing to 0 at the edge (cosine taper). */
function taper(d: number, r: number): number {
  const inner = 0.6 * r;
  if (d <= inner) return 1;
  if (d >= r) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * (d - inner)) / (r - inner)));
}

function boxSmooth(d: Dem, r: number): Float64Array {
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

/** Apply edits in order to a copy of the base surface. */
export function applyEdits(base: Dem, edits: ShapeEdit[]): Dem {
  const { width: w, height: h } = base;
  const z = Float32Array.from(base.data);
  const cell = base.cellM;
  const mercPerM = (base.xmax - base.xmin) / w / cell; // mercator units per ground metre
  const mx = (i: number) => base.xmin + ((i + 0.5) / w) * (base.xmax - base.xmin);
  const my = (j: number) => base.ymax - ((j + 0.5) / h) * (base.ymax - base.ymin);

  for (const e of edits) {
    const [cx, cy] = toMerc(e.center);
    const r = e.radiusFt * FT;
    const cur: Dem = { ...base, data: z };
    // local offsets in ground metres (x east, y north)
    const off = (i: number, j: number): [number, number] => [(mx(i) - cx) / mercPerM, (my(j) - cy) / mercPerM];
    const i0 = Math.max(1, Math.floor(((cx - r * mercPerM - base.xmin) / (base.xmax - base.xmin)) * w));
    const i1 = Math.min(w - 2, Math.ceil(((cx + r * mercPerM - base.xmin) / (base.xmax - base.xmin)) * w));
    const j0 = Math.max(1, Math.floor(((base.ymax - (cy + r * mercPerM)) / (base.ymax - base.ymin)) * h));
    const j1 = Math.min(h - 2, Math.ceil(((base.ymax - (cy - r * mercPerM)) / (base.ymax - base.ymin)) * h));

    if (e.kind === 'soften') {
      // Existing fall and mean level inside the full-strength zone.
      const sm = boxSmooth(cur, 2);
      let gx = 0, gy = 0, zs = 0, n = 0;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const [dx, dy] = off(i, j);
          if (Math.hypot(dx, dy) > 0.6 * r) continue;
          const k = j * w + i;
          const ex = (sm[k + 1] - sm[k - 1]) / (2 * cell);
          const ny = (sm[k - w] - sm[k + w]) / (2 * cell);
          if (!Number.isFinite(ex) || !Number.isFinite(ny) || !Number.isFinite(z[k])) continue;
          gx += ex; gy += ny; zs += z[k]; n++;
        }
      if (!n) continue;
      const gl = Math.hypot(gx, gy) || 1;
      const ux = gx / gl, uy = gy / gl; // uphill unit vector
      const z0 = zs / n;
      const s = e.slopePct / 100;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * w + i;
          if (!Number.isFinite(z[k])) continue;
          const [dx, dy] = off(i, j);
          const wgt = taper(Math.hypot(dx, dy), r);
          if (!wgt) continue;
          const plane = z0 + s * (dx * ux + dy * uy);
          z[k] = z[k] + wgt * (plane - z[k]);
        }
    } else {
      const amt = (e.kind === 'raise' ? 1 : -1) * e.heightIn * IN;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const k = j * w + i;
          if (!Number.isFinite(z[k])) continue;
          const [dx, dy] = off(i, j);
          const d = Math.hypot(dx, dy);
          if (d >= r) continue;
          z[k] += amt * 0.5 * (1 + Math.cos((Math.PI * d) / r)); // smooth dome or dish
        }
    }
  }
  return { ...base, data: z, source: `${base.source} + ${edits.length} edit${edits.length === 1 ? '' : 's'}` };
}

/** Cut and fill between the existing ground and the design. */
export function earthwork(base: Dem, design: Dem): Earthwork {
  const a = base.cellM * base.cellM;
  let cut = 0, fill = 0, touched = 0, maxF = 0, maxC = 0;
  for (let k = 0; k < base.data.length; k++) {
    const d = design.data[k] - base.data[k];
    if (!Number.isFinite(d)) continue;
    if (Math.abs(d) > 0.25 * IN) touched++;
    if (d > 0) { fill += d * a; maxF = Math.max(maxF, d); }
    else { cut -= d * a; maxC = Math.min(maxC, d); }
  }
  return {
    cutYd3: cut * YD3_PER_M3,
    fillYd3: fill * YD3_PER_M3,
    disturbedSqFt: touched * a * SQFT_PER_M2,
    maxFillIn: maxF / IN,
    maxCutIn: maxC / IN,
  };
}

/** Cut/fill map: red = cut, blue = fill, stronger colour = deeper change (saturates at 6 in). */
export function cutFillImage(base: Dem, design: Dem) {
  const { width: w, height: h } = base;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let k = 0; k < base.data.length; k++) {
    const d = design.data[k] - base.data[k];
    if (!Number.isFinite(d) || Math.abs(d) < 0.25 * IN) continue;
    const t = Math.min(1, Math.abs(d) / (6 * IN));
    const col = d < 0 ? [220, 38, 38] : [37, 99, 235];
    img.data.set([col[0], col[1], col[2], Math.round(60 + 170 * t)], k * 4);
  }
  ctx.putImageData(img, 0, 0);
  return {
    url: c.toDataURL('image/png'),
    coordinates: [
      fromMerc(base.xmin, base.ymax), fromMerc(base.xmax, base.ymax),
      fromMerc(base.xmax, base.ymin), fromMerc(base.xmin, base.ymin),
    ] as [LngLat, LngLat, LngLat, LngLat],
  };
}
