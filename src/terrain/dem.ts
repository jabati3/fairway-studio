import { contours } from 'd3-contour';
import type * as GeoJSON from 'geojson';
import { USGS_IMAGE_SERVER } from '../elevation/usgs';
import type { LngLat } from '../elevation';

/** A regular elevation grid in Web Mercator (EPSG:3857). Row 0 is the north edge. */
export interface Dem {
  width: number;
  height: number;
  /** Elevations in meters, NaN where there is no data. */
  data: Float32Array;
  xmin: number; ymin: number; xmax: number; ymax: number;
  /** Ground distance covered by one cell, meters. */
  cellM: number;
  source: string;
}

const R = 6378137;
export const toMerc = ([lng, lat]: LngLat): [number, number] => [
  (lng * Math.PI * R) / 180,
  R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)),
];
export const fromMerc = (x: number, y: number): LngLat => [
  (x / R) * (180 / Math.PI),
  (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI),
];

const MAX_PX = 2000;

/**
 * Download bare-earth USGS 3DEP elevation for a box, at up to 1 m per cell.
 * Free, US only. A 1 km square at 1 m takes a couple of seconds.
 */
export async function fetchUsgsDem(sw: LngLat, ne: LngLat, targetCellM = 1): Promise<Dem> {
  const [xmin, ymin] = toMerc(sw);
  const [xmax, ymax] = toMerc(ne);
  const midLat = (sw[1] + ne[1]) / 2;
  const scale = 1 / Math.cos((midLat * Math.PI) / 180); // mercator meters per ground meter
  let cellMerc = targetCellM * scale;
  cellMerc = Math.max(cellMerc, (xmax - xmin) / MAX_PX, (ymax - ymin) / MAX_PX);
  const width = Math.round((xmax - xmin) / cellMerc);
  const height = Math.round((ymax - ymin) / cellMerc);
  const q = new URLSearchParams({
    bbox: [xmin, ymin, xmax, ymax].join(','),
    bboxSR: '3857',
    imageSR: '3857',
    size: `${width},${height}`,
    format: 'bsq',
    pixelType: 'F32',
    noData: '-9999',
    interpolation: 'RSP_BilinearInterpolation',
    f: 'image',
  });
  const r = await fetch(`${USGS_IMAGE_SERVER}/exportImage?${q}`);
  if (!r.ok) throw new Error(`USGS elevation request failed (${r.status})`);
  const buf = await r.arrayBuffer();
  // Layout: width*height little-endian float32 values, then a 1-bit-per-cell validity mask.
  if (buf.byteLength < width * height * 4) throw new Error('USGS returned an unexpected grid size');
  const w = width;
  const h = height;
  const raw = new Float32Array(buf, 0, w * h);
  const data = new Float32Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = raw[i] > -1000 ? raw[i] : NaN;
  if (!data.some(Number.isFinite)) throw new Error('No USGS LiDAR here (US only).');
  return {
    width: w, height: h, data,
    xmin, ymin, xmax, ymax,
    cellM: (xmax - xmin) / w / scale,
    source: 'USGS 3DEP',
  };
}

/** Bilinear elevation at a point, or NaN outside the grid. */
export function sampleDem(d: Dem, p: LngLat): number {
  const [x, y] = toMerc(p);
  const fx = ((x - d.xmin) / (d.xmax - d.xmin)) * d.width - 0.5;
  const fy = ((d.ymax - y) / (d.ymax - d.ymin)) * d.height - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= d.width || y0 + 1 >= d.height) return NaN;
  const tx = fx - x0, ty = fy - y0;
  const at = (i: number, j: number) => d.data[j * d.width + i];
  return (
    at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty) +
    at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty
  );
}

/** Slope in percent at each cell (rise over run x 100), central differences. */
export function slopeGrid(d: Dem): Float32Array {
  const { width: w, height: h } = d;
  // Smoothed surface: raw 1 m LiDAR has a few cm of noise, which reads as false slope.
  const data = smooth(d, 2);
  const out = new Float32Array(w * h).fill(NaN);
  const run = 2 * d.cellM;
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      const k = j * w + i;
      const gx = (data[k + 1] - data[k - 1]) / run;
      const gy = (data[k + w] - data[k - w]) / run;
      const v = Math.hypot(gx, gy) * 100;
      out[k] = Number.isFinite(d.data[k]) ? v : NaN;
    }
  }
  return out;
}

/** Point-in-time slope at a location, percent. */
export function slopeAt(d: Dem, p: LngLat): number {
  const [x, y] = toMerc(p);
  const step = (d.xmax - d.xmin) / d.width; // one cell in mercator units
  const e = (dx: number, dy: number) => sampleDem(d, fromMerc(x + dx, y + dy));
  const gx = (e(step, 0) - e(-step, 0)) / (2 * d.cellM);
  const gy = (e(0, step) - e(0, -step)) / (2 * d.cellM);
  return Math.hypot(gx, gy) * 100;
}

/** Slope classes tuned for putting surfaces; the same breaks read well on fairways. */
export const SLOPE_CLASSES = [
  { max: 1, color: [49, 130, 189], label: '0–1%' },
  { max: 2, color: [116, 196, 118], label: '1–2%' },
  { max: 3, color: [255, 237, 111], label: '2–3%' },
  { max: 4, color: [253, 141, 60], label: '3–4%' },
  { max: 6, color: [227, 26, 28], label: '4–6%' },
  { max: Infinity, color: [122, 1, 119], label: '6%+' },
] as const;

/** Colored slope map as a PNG data URL plus the four corners for a MapLibre image source. */
export function slopeImage(d: Dem) {
  const s = slopeGrid(d);
  const c = document.createElement('canvas');
  c.width = d.width;
  c.height = d.height;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(d.width, d.height);
  for (let k = 0; k < s.length; k++) {
    const v = s[k];
    if (!Number.isFinite(v)) continue;
    const cls = SLOPE_CLASSES.find((x) => v < x.max)!;
    img.data.set([cls.color[0], cls.color[1], cls.color[2], 255], k * 4);
  }
  ctx.putImageData(img, 0, 0);
  return { url: c.toDataURL('image/png'), coordinates: corners(d) };
}

export function corners(d: Dem): [LngLat, LngLat, LngLat, LngLat] {
  return [
    fromMerc(d.xmin, d.ymax),
    fromMerc(d.xmax, d.ymax),
    fromMerc(d.xmax, d.ymin),
    fromMerc(d.xmin, d.ymin),
  ];
}

/** Box smoothing (radius 1 = 3x3) so 1 m LiDAR noise does not read as contours or slope. */
function smooth(d: Dem, radius = 1): Float64Array {
  const { width: w, height: h, data } = d;
  let lo = Infinity;
  for (const v of data) if (Number.isFinite(v) && v < lo) lo = v;
  const out = new Float64Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let sum = 0, n = 0;
      for (let dj = -radius; dj <= radius; dj++)
        for (let di = -radius; di <= radius; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= w || jj >= h) continue;
          const v = data[jj * w + ii];
          if (Number.isFinite(v)) { sum += v; n++; }
        }
      out[j * w + i] = n ? sum / n : lo - 100; // no data: far below every contour
    }
  }
  return out;
}

/** Contour lines as GeoJSON. `major` marks every 5th line. Elevations in feet. */
export function contourLines(d: Dem, intervalFt: number): GeoJSON.FeatureCollection {
  const values = smooth(d);
  const ftPerM = 3.28084;
  let lo = Infinity, hi = -Infinity;
  for (const v of d.data) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const levelsFt: number[] = [];
  for (let f = Math.ceil((lo * ftPerM) / intervalFt) * intervalFt; f <= hi * ftPerM; f += intervalFt) levelsFt.push(f);
  const gen = contours().size([d.width, d.height]).thresholds(levelsFt.map((f) => f / ftPerM));
  const toLngLat = ([px, py]: number[]): LngLat => {
    const x = d.xmin + (px / d.width) * (d.xmax - d.xmin);
    const y = d.ymax - (py / d.height) * (d.ymax - d.ymin);
    return fromMerc(x, y);
  };
  const features: GeoJSON.Feature[] = [];
  const multi = gen(Array.from(values));
  multi.forEach((mp, idx) => {
    const ft = Math.round(levelsFt[idx]);
    const lines: number[][][] = [];
    for (const poly of mp.coordinates)
      for (const ring of poly) {
        // Drop ring segments that run along the grid edge; they are not real contours.
        let cur: number[][] = [];
        for (const pt of ring) {
          const edge = pt[0] <= 0.5 || pt[1] <= 0.5 || pt[0] >= d.width - 0.5 || pt[1] >= d.height - 0.5;
          if (edge) { if (cur.length > 1) lines.push(cur); cur = []; }
          else cur.push(toLngLat(pt));
        }
        if (cur.length > 1) lines.push(cur);
      }
    if (lines.length)
      features.push({
        type: 'Feature',
        properties: { ft, major: Math.round(ft / intervalFt) % 5 === 0 },
        geometry: { type: 'MultiLineString', coordinates: lines },
      });
  });
  return { type: 'FeatureCollection', features };
}
