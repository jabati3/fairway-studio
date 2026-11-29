import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import type * as GeoJSON from 'geojson';
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre 6 loads its worker relative to its own file; once bundled, point it at Vite's copy.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
maplibregl.setWorkerUrl(workerUrl);
import { TERRARIUM_URL } from './elevation/terrarium';
import type { LngLat } from './elevation';
import type { Hole } from './golf/golf';

export interface MapViewProps {
  holes: Hole[];
  draft: LngLat[];
  drawing: boolean;
  selectedId: string | null;
  terrain3d: boolean;
  exaggeration: number;
  hillshade: boolean;
  corridorYd: number;
  flyTo: { center: LngLat; zoom: number; key: number } | null;
  onMapClick: (p: LngLat) => void;
  onFinishDraft: () => void;
  onSelect: (id: string | null) => void;
  onMovePoint: (holeId: string, index: number, p: LngLat, done: boolean) => void;
  onView: (center: LngLat, zoom: number, bounds: [LngLat, LngLat]) => void;
  onHover: (p: LngLat | null) => void;
  overlay: TerrainOverlay;
  courseFeatures: GeoJSON.FeatureCollection | null;
  /** Green outlines (closed rings) keyed by hole id, plus the analysis image for the selected green. */
  greens: { id: string; ring: LngLat[] }[];
  greenImage: { url: string; coordinates: [LngLat, LngLat, LngLat, LngLat] } | null;
  drawingGreen: boolean;
  initialView: { center: LngLat; zoom: number };
}

export interface TerrainOverlay {
  contours: GeoJSON.FeatureCollection | null;
  slope: { url: string; coordinates: [LngLat, LngLat, LngLat, LngLat] } | null;
  showContours: boolean;
  showSlope: boolean;
  slopeOpacity: number;
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function holesToGeo(holes: Hole[], draft: LngLat[], selectedId: string | null) {
  const lines: GeoJSON.Feature[] = [];
  const pts: GeoJSON.Feature[] = [];
  for (const h of holes) {
    if (h.points.length < 2) continue;
    const sel = h.id === selectedId;
    lines.push({
      type: 'Feature',
      properties: { id: h.id, sel },
      geometry: { type: 'LineString', coordinates: h.points },
    });
    h.points.forEach((p, i) => {
      const kind = i === 0 ? 'tee' : i === h.points.length - 1 ? 'green' : 'turn';
      pts.push({
        type: 'Feature',
        properties: { id: h.id, index: i, kind, sel, label: i === 0 ? String(h.number) : '' },
        geometry: { type: 'Point', coordinates: p },
      });
    });
  }
  const draftFc: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      ...(draft.length > 1
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: draft } } as GeoJSON.Feature]
        : []),
      ...draft.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } }) as GeoJSON.Feature),
    ],
  };
  return {
    lines: { type: 'FeatureCollection', features: lines } as GeoJSON.FeatureCollection,
    pts: { type: 'FeatureCollection', features: pts } as GeoJSON.FeatureCollection,
    draft: draftFc,
  };
}

/** line-width expression that keeps a constant width in meters on the ground. */
function metersWidth(widthM: number, lat: number) {
  const mpp0 = 156543.03 * Math.cos((lat * Math.PI) / 180);
  return ['interpolate', ['exponential', 2], ['zoom'], 0, widthM / mpp0, 24, (widthM / mpp0) * 2 ** 24];
}

export default function MapView(props: MapViewProps) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const loaded = useRef(false);
  const labels = useRef<maplibregl.Marker[]>([]);
  const live = useRef(props);
  live.current = props;

  useEffect(() => {
    const map = new maplibregl.Map({
      container: el.current!,
      center: props.initialView.center,
      zoom: props.initialView.zoom,
      maxPitch: 80,
      doubleClickZoom: false,
      style: {
        version: 8,
        sources: {
          sat: {
            type: 'raster',
            tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
            tileSize: 256,
            maxzoom: 19,
            attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
          },
          dem: {
            type: 'raster-dem',
            tiles: [TERRARIUM_URL],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 15,
            attribution: 'Terrain: AWS Terrain Tiles / USGS 3DEP, SRTM',
          },
          demShade: {
            type: 'raster-dem',
            tiles: [TERRARIUM_URL],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 15,
          },
        },
        layers: [
          { id: 'sat', type: 'raster', source: 'sat' },
          {
            id: 'hillshade',
            type: 'hillshade',
            source: 'demShade',
            layout: { visibility: 'none' },
            paint: { 'hillshade-exaggeration': 0.6, 'hillshade-shadow-color': '#1a2a1a' },
          },
        ],
      },
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-right');
    mapRef.current = map;

    map.on('load', () => {
      map.addSource('course', { type: 'geojson', data: EMPTY });
      const kindColor = [
        'match', ['get', 'kind'],
        'green', '#4ade80', 'tee', '#60a5fa', 'fairway', '#a3e635', 'bunker', '#fde68a',
        'water', '#38bdf8', 'rough', '#65a30d', '#e5e7eb',
      ];
      map.addLayer({
        id: 'course-fill', type: 'fill', source: 'course',
        filter: ['!=', ['geometry-type'], 'LineString'],
        paint: { 'fill-color': kindColor as never, 'fill-opacity': ['match', ['get', 'kind'], 'fairway', 0.18, 'rough', 0.08, 0.35] },
      });
      map.addLayer({
        id: 'course-line', type: 'line', source: 'course',
        paint: { 'line-color': kindColor as never, 'line-width': ['match', ['get', 'kind'], 'cartpath', 2, 1.2] },
      });
      map.addSource('greens', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: 'greens-line', type: 'line', source: 'greens',
        paint: { 'line-color': ['case', ['get', 'sel'], '#ffe066', '#bbf7d0'], 'line-width': ['case', ['get', 'sel'], 2.5, 1.5], 'line-dasharray': [3, 1] },
      });
      map.addSource('contours', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: 'contours',
        type: 'line',
        source: 'contours',
        paint: {
          'line-color': ['case', ['get', 'major'], '#fff7d6', '#ffe9a8'],
          'line-width': ['case', ['get', 'major'], 1.6, 0.7],
          'line-opacity': ['case', ['get', 'major'], 0.95, 0.7],
        },
      });
      map.addSource('lines', { type: 'geojson', data: EMPTY });
      map.addSource('pts', { type: 'geojson', data: EMPTY });
      map.addSource('draft', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: 'corridor',
        type: 'line',
        source: 'lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'sel'], '#9be37a', '#7cc4ff'],
          'line-opacity': 0.22,
          'line-width': metersWidth(props.corridorYd * 0.9144, props.initialView.center[1]) as never,
        },
      });
      map.addLayer({
        id: 'hole-lines',
        type: 'line',
        source: 'lines',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['case', ['get', 'sel'], '#ffe066', '#ffffff'], 'line-width': 3 },
      });
      map.addLayer({
        id: 'draft-line',
        type: 'line',
        source: 'draft',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#ffb703', 'line-width': 3, 'line-dasharray': [2, 1] },
      });
      map.addLayer({
        id: 'draft-pts',
        type: 'circle',
        source: 'draft',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 6, 'circle-color': '#ffb703', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 },
      });
      map.addLayer({
        id: 'hole-points',
        type: 'circle',
        source: 'pts',
        paint: {
          'circle-radius': ['match', ['get', 'kind'], 'turn', 5, 8],
          'circle-color': ['match', ['get', 'kind'], 'tee', '#1d4ed8', 'green', '#16a34a', '#f8fafc'],
          'circle-stroke-color': ['case', ['get', 'sel'], '#ffe066', '#000'],
          'circle-stroke-width': 2,
        },
      });
      loaded.current = true;
      sync();
      applyOverlay();
      applyCourse();
      applyGreens();
      applyTerrain();
    });

    // Dragging tee / turn / green points to edit a routing.
    let drag: { id: string; index: number } | null = null;
    map.on('mousedown', 'hole-points', (e) => {
      if (live.current.drawing) return;
      const f = e.features?.[0];
      if (!f) return;
      e.preventDefault();
      drag = { id: f.properties!.id, index: Number(f.properties!.index) };
      map.getCanvas().style.cursor = 'grabbing';
    });
    map.on('mousemove', (e) => {
      live.current.onHover([e.lngLat.lng, e.lngLat.lat]);
      if (!drag) return;
      live.current.onMovePoint(drag.id, drag.index, [e.lngLat.lng, e.lngLat.lat], false);
    });
    map.on('mouseout', () => live.current.onHover(null));
    map.on('mouseup', (e) => {
      if (!drag) return;
      live.current.onMovePoint(drag.id, drag.index, [e.lngLat.lng, e.lngLat.lat], true);
      drag = null;
      map.getCanvas().style.cursor = '';
    });
    map.on('mouseenter', 'hole-points', () => {
      if (!live.current.drawing) map.getCanvas().style.cursor = 'grab';
    });
    map.on('mouseleave', 'hole-points', () => {
      if (!drag) map.getCanvas().style.cursor = live.current.drawing ? 'crosshair' : '';
    });

    map.on('click', (e) => {
      const p = live.current;
      if (p.drawing) {
        p.onMapClick([e.lngLat.lng, e.lngLat.lat]);
        return;
      }
      const hit = map.queryRenderedFeatures(e.point, { layers: ['hole-lines', 'hole-points', 'corridor'] });
      p.onSelect(hit[0]?.properties?.id ?? null);
    });
    map.on('dblclick', (e) => {
      if (live.current.drawing) {
        e.preventDefault();
        live.current.onFinishDraft();
      }
    });
    map.on('moveend', () => {
      const c = map.getCenter();
      const b = map.getBounds();
      live.current.onView([c.lng, c.lat], map.getZoom(), [
        [b.getWest(), b.getSouth()],
        [b.getEast(), b.getNorth()],
      ]);
      if (loaded.current) {
        map.setPaintProperty('corridor', 'line-width', metersWidth(live.current.corridorYd * 0.9144, c.lat) as never);
      }
    });

    return () => map.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sync() {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    const d = live.current.draft;
    const g = holesToGeo(live.current.holes, live.current.drawingGreen && d.length > 2 ? [...d, d[0]] : d, live.current.selectedId);
    (map.getSource('lines') as GeoJSONSource).setData(g.lines);
    (map.getSource('pts') as GeoJSONSource).setData(g.pts);
    (map.getSource('draft') as GeoJSONSource).setData(g.draft);
    // Hole numbers as HTML markers (no font server needed).
    labels.current.forEach((m) => m.remove());
    labels.current = live.current.holes
      .filter((h) => h.points.length > 1)
      .map((h) => {
        const d = document.createElement('div');
        d.className = 'hole-label' + (h.id === live.current.selectedId ? ' sel' : '');
        d.textContent = String(h.number);
        return new maplibregl.Marker({ element: d, offset: [0, -20] }).setLngLat(h.points[0]).addTo(map);
      });
  }

  function applyTerrain() {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    const p = live.current;
    if (p.terrain3d) {
      map.setTerrain({ source: 'dem', exaggeration: p.exaggeration });
      if (map.getPitch() < 30) map.easeTo({ pitch: 60, duration: 800 });
    } else {
      map.setTerrain(null);
      map.easeTo({ pitch: 0, duration: 600 });
    }
    map.setLayoutProperty('hillshade', 'visibility', p.hillshade ? 'visible' : 'none');
  }

  useEffect(sync, [props.holes, props.draft, props.selectedId, props.drawingGreen]);
  useEffect(applyTerrain, [props.terrain3d, props.exaggeration, props.hillshade]);

  function applyOverlay() {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    const o = live.current.overlay;
    (map.getSource('contours') as GeoJSONSource).setData(o.showContours && o.contours ? o.contours : EMPTY);
    if (map.getLayer('slope')) map.removeLayer('slope');
    if (map.getSource('slope')) map.removeSource('slope');
    if (o.showSlope && o.slope) {
      map.addSource('slope', { type: 'image', url: o.slope.url, coordinates: o.slope.coordinates });
      map.addLayer(
        { id: 'slope', type: 'raster', source: 'slope', paint: { 'raster-opacity': o.slopeOpacity, 'raster-resampling': 'linear' } },
        'contours',
      );
    }
  }
  useEffect(applyOverlay, [props.overlay]);

  function applyCourse() {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    (map.getSource('course') as GeoJSONSource).setData(live.current.courseFeatures ?? EMPTY);
  }
  useEffect(applyCourse, [props.courseFeatures]);

  function applyGreens() {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    const p = live.current;
    (map.getSource('greens') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: p.greens.map((g) => ({
        type: 'Feature',
        properties: { sel: g.id === p.selectedId },
        geometry: { type: 'LineString', coordinates: [...g.ring, g.ring[0]] },
      })),
    });
    if (map.getLayer('green-img')) map.removeLayer('green-img');
    if (map.getSource('green-img')) map.removeSource('green-img');
    if (p.greenImage) {
      map.addSource('green-img', { type: 'image', url: p.greenImage.url, coordinates: p.greenImage.coordinates });
      map.addLayer({ id: 'green-img', type: 'raster', source: 'green-img', paint: { 'raster-opacity': 0.75, 'raster-resampling': 'nearest' } }, 'greens-line');
    }
  }
  useEffect(applyGreens, [props.greens, props.greenImage, props.selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded.current) return;
    map.setPaintProperty('corridor', 'line-width', metersWidth(props.corridorYd * 0.9144, map.getCenter().lat) as never);
  }, [props.corridorYd]);

  useEffect(() => {
    if (mapRef.current) mapRef.current.getCanvas().style.cursor = props.drawing ? 'crosshair' : '';
  }, [props.drawing]);

  useEffect(() => {
    if (props.flyTo && mapRef.current) {
      mapRef.current.flyTo({ center: props.flyTo.center, zoom: props.flyTo.zoom, duration: 1800 });
    }
  }, [props.flyTo]);

  return <div ref={el} className="map" />;
}
