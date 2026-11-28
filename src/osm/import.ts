import type * as GeoJSON from 'geojson';
import type { LngLat } from '../elevation';

/**
 * Import mapped golf features from OpenStreetMap (free, via the Overpass API).
 * Coverage varies by course: some have every bunker drawn, others only an outline.
 */
const OVERPASS = 'https://overpass-api.de/api/interpreter';

export type FeatureKind = 'green' | 'tee' | 'fairway' | 'bunker' | 'water' | 'rough' | 'cartpath' | 'other';

export interface OsmHole {
  ref: number | null;
  par: number | null;
  points: LngLat[];
}

export interface OsmCourse {
  features: GeoJSON.FeatureCollection;
  holes: OsmHole[];
  counts: Partial<Record<FeatureKind, number>>;
  boundary: LngLat[] | null;
}

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  members?: { role: string; geometry?: { lat: number; lon: number }[] }[];
}

export function kindOf(tags: Record<string, string>): FeatureKind | null {
  const g = tags.golf;
  if (g === 'green') return 'green';
  if (g === 'tee') return 'tee';
  if (g === 'fairway') return 'fairway';
  if (g === 'bunker' || tags.natural === 'sand') return 'bunker';
  if (g === 'water_hazard' || g === 'lateral_water_hazard' || tags.natural === 'water') return 'water';
  if (g === 'rough') return 'rough';
  if (g === 'cartpath' || g === 'path') return 'cartpath';
  return g ? 'other' : null;
}

/** Turn an Overpass JSON response into map features and hole routings. Pure, testable. */
export function parseOverpass(elements: OsmElement[]): OsmCourse {
  const features: GeoJSON.Feature[] = [];
  const holes: OsmHole[] = [];
  const counts: Partial<Record<FeatureKind, number>> = {};
  let boundary: LngLat[] | null = null;
  const ring = (g: { lat: number; lon: number }[]) => g.map((p) => [p.lon, p.lat] as LngLat);

  for (const el of elements) {
    const tags = el.tags ?? {};
    if (tags.leisure === 'golf_course' && el.type === 'way' && el.geometry) {
      boundary = ring(el.geometry);
      continue;
    }
    if (tags.golf === 'hole' && el.geometry && el.geometry.length > 1) {
      holes.push({
        ref: Number.isFinite(Number(tags.ref)) ? Number(tags.ref) : null,
        par: Number.isFinite(Number(tags.par)) ? Number(tags.par) : null,
        points: ring(el.geometry),
      });
      continue;
    }
    const kind = kindOf(tags);
    if (!kind) continue;
    let geometry: GeoJSON.Geometry | null = null;
    if (el.type === 'way' && el.geometry && el.geometry.length > 2) {
      const pts = ring(el.geometry);
      const closed = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
      geometry = closed ? { type: 'Polygon', coordinates: [pts] } : { type: 'LineString', coordinates: pts };
    } else if (el.type === 'relation' && el.members) {
      const outers = el.members.filter((m) => m.role === 'outer' && m.geometry && m.geometry.length > 2);
      if (outers.length) geometry = { type: 'MultiPolygon', coordinates: outers.map((m) => [ring(m.geometry!)]) };
    }
    if (!geometry) continue;
    counts[kind] = (counts[kind] ?? 0) + 1;
    features.push({ type: 'Feature', properties: { kind, ref: tags.ref ?? null }, geometry });
  }
  holes.sort((a, b) => (a.ref ?? 99) - (b.ref ?? 99));
  return { features: { type: 'FeatureCollection', features }, holes, counts, boundary };
}

/** Fetch golf features inside a box. */
export async function fetchOsmCourse(sw: LngLat, ne: LngLat): Promise<OsmCourse> {
  const bbox = `${sw[1]},${sw[0]},${ne[1]},${ne[0]}`;
  const query = `[out:json][timeout:60][bbox:${bbox}];(nwr[golf];nwr[leisure=golf_course];way[natural=sand];way[natural=water];);out geom;`;
  const r = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: query }) });
  if (!r.ok) throw new Error(`OpenStreetMap request failed (${r.status}). Try again in a minute.`);
  const j = await r.json();
  return parseOverpass(j.elements ?? []);
}
