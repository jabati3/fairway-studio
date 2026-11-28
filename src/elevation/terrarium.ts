import type { ElevationProvider, LngLat } from './types';

/**
 * AWS Open Data "Terrain Tiles" (Terrarium encoding). Free, no API key,
 * worldwide. Blends USGS 3DEP (US, down to ~1-3 m), SRTM and others.
 * The same tiles drive the 3D terrain on the map.
 */
export const TERRARIUM_URL =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const ZOOM = 15; // highest zoom published (~4.8 m/pixel at the equator)
const TILE = 256;
const cache = new Map<string, Promise<ImageData>>();

function loadTile(x: number, y: number): Promise<ImageData> {
  const key = `${x}/${y}`;
  let p = cache.get(key);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = TILE;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        resolve(ctx.getImageData(0, 0, TILE, TILE));
      };
      img.onerror = () => {
        cache.delete(key);
        reject(new Error(`terrain tile ${key} failed`));
      };
      img.src = TERRARIUM_URL.replace('{z}', String(ZOOM))
        .replace('{x}', String(x))
        .replace('{y}', String(y));
    });
    cache.set(key, p);
  }
  return p;
}

function decode(d: ImageData, px: number, py: number): number {
  const i = (py * TILE + px) * 4;
  return d.data[i] * 256 + d.data[i + 1] + d.data[i + 2] / 256 - 32768;
}

async function sample([lng, lat]: LngLat): Promise<number> {
  const n = 2 ** ZOOM;
  const latR = (lat * Math.PI) / 180;
  const fx = ((lng + 180) / 360) * n * TILE;
  const fy = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n * TILE;
  // Bilinear interpolation across the four surrounding pixels.
  const x0 = Math.floor(fx - 0.5);
  const y0 = Math.floor(fy - 0.5);
  const tx = fx - 0.5 - x0;
  const ty = fy - 0.5 - y0;
  const px = async (gx: number, gy: number) => {
    const d = await loadTile(Math.floor(gx / TILE), Math.floor(gy / TILE));
    return decode(d, ((gx % TILE) + TILE) % TILE, ((gy % TILE) + TILE) % TILE);
  };
  const [a, b, c, e] = await Promise.all([
    px(x0, y0), px(x0 + 1, y0), px(x0, y0 + 1), px(x0 + 1, y0 + 1),
  ]);
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + e * tx * ty;
}

export const terrariumProvider: ElevationProvider = {
  id: 'terrarium',
  name: 'AWS Terrain Tiles (free, worldwide)',
  description:
    'Free, no key. ~5 m grid; in the US built largely from USGS 3DEP. Good for routing and big landforms, not green contours.',
  verticalAccuracyM: 2,
  async getElevations(points) {
    return Promise.all(points.map((p) => sample(p).catch(() => NaN)));
  },
};
