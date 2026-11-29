import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MapView, { type TerrainOverlay } from './MapView';
import { contourLines, fetchUsgsDem, sampleDem, slopeAt, slopeImage, SLOPE_CLASSES, type Dem } from './terrain/dem';
import Profile from './Profile';
import { getProvider, providers, type LngLat } from './elevation';
import { fetchOsmCourse, type OsmCourse } from './osm/import';
import { crossCheck, crossCheckSources, siteGrid, type CrossCheckReport } from './elevation/crosscheck';
import { buildProfile, holeStats, type Hole, type TeeSet } from './golf/golf';
import { applyEdits, cutFillImage, earthwork, fetchShapingBase, type ShapeEdit } from './golf/shaping';
import type { Dem as DemT } from './terrain/dem';
import { analyzeGreen, DEFAULT_GREEN_SETTINGS, maxCuppingSlope, type GreenSettings, type GreenStats } from './golf/green';

const STORE = 'fairway-studio:v1';

interface Saved {
  name: string;
  holes: Hole[];
  providerId: string;
  teeSet: TeeSet;
  corridorYd: number;
  view: { center: LngLat; zoom: number };
  greenSettings: GreenSettings;
}

function load(): Saved {
  const fallback: Saved = {
    name: 'Untitled course',
    holes: [],
    providerId: 'cross-checked',
    teeSet: 'men',
    corridorYd: 60,
    view: { center: [-98.5, 39.5], zoom: 4 },
    greenSettings: DEFAULT_GREEN_SETTINGS,
  };
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

const uid = () => Math.random().toString(36).slice(2, 10);
type ImgT = { url: string; coordinates: [LngLat, LngLat, LngLat, LngLat] };

export default function App() {
  const initial = useMemo(load, []);
  const [name, setName] = useState(initial.name);
  const [holes, setHoles] = useState<Hole[]>(initial.holes);
  const [providerId, setProviderId] = useState(initial.providerId);
  const [teeSet, setTeeSet] = useState<TeeSet>(initial.teeSet);
  const [corridorYd, setCorridorYd] = useState(initial.corridorYd);
  const [view, setView] = useState(initial.view);
  const [bounds, setBounds] = useState<[LngLat, LngLat] | null>(null);
  const [dem, setDem] = useState<Dem | null>(null);
  const [demBusy, setDemBusy] = useState(false);
  const [demError, setDemError] = useState('');
  const [intervalFt, setIntervalFt] = useState(1);
  const [overlay, setOverlay] = useState<TerrainOverlay>({
    contours: null, slope: null, showContours: true, showSlope: false, slopeOpacity: 0.6,
  });
  const [hover, setHover] = useState<LngLat | null>(null);
  const [greenSettings, setGreenSettings] = useState<GreenSettings>(initial.greenSettings);
  const [greenFor, setGreenFor] = useState<string | null>(null);
  const [greenImages, setGreenImages] = useState<Record<string, { url: string; coordinates: [LngLat, LngLat, LngLat, LngLat] }>>({});
  const [greenBusy, setGreenBusy] = useState<Record<string, string>>({});

  async function runGreen(holeId: string, outline: LngLat[], gs: GreenSettings = greenSettings) {
    const h = holes.find((x) => x.id === holeId);
    if (!h) return;
    const from = h.points[h.points.length - 2] ?? h.points[0];
    setGreenBusy((b) => ({ ...b, [holeId]: 'Measuring green from LiDAR…' }));
    try {
      const { stats, image } = await analyzeGreen(outline, from, gs).catch(async () => {
        await new Promise((r) => setTimeout(r, 1500));
        return analyzeGreen(outline, from, gs);
      });
      setHoles((hs) => hs.map((x) => (x.id === holeId ? { ...x, green: { outline, stats } } : x)));
      setGreenImages((m) => ({ ...m, [holeId]: image }));
      setGreenBusy((b) => { const n = { ...b }; delete n[holeId]; return n; });
    } catch (e) {
      setGreenBusy((b) => ({ ...b, [holeId]: e instanceof Error ? e.message : 'Green analysis failed.' }));
    }
  }

  // ---- Green shaping ----
  type Tool = { kind: ShapeEdit['kind']; radiusFt: number; slopePct: number; heightIn: number };
  const [shapingFor, setShapingFor] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>({ kind: 'soften', radiusFt: 25, slopePct: 2, heightIn: 6 });
  const [shapeView, setShapeView] = useState<'design' | 'cutfill' | 'existing'>('design');
  const [shapeBusy, setShapeBusy] = useState('');
  const bases = useRef<Record<string, DemT>>({});
  const [shapeImages, setShapeImages] = useState<Record<string, { design: ImgT; cutfill: ImgT; existing?: ImgT }>>({});

  async function recomputeDesign(holeId: string, edits: ShapeEdit[]) {
    const h = holes.find((x) => x.id === holeId);
    if (!h?.green) return;
    setShapeBusy('Working…');
    try {
      let base = bases.current[holeId];
      if (!base) {
        setShapeBusy('Loading LiDAR around the green…');
        base = await fetchShapingBase(h.green.outline);
        bases.current[holeId] = base;
      }
      const design = applyEdits(base, edits);
      const from = h.points[h.points.length - 2] ?? h.points[0];
      // Measure existing and proposed on the same LiDAR grid so the comparison is like for like.
      const [existing, proposed] = await Promise.all([
        analyzeGreen(h.green.outline, from, greenSettings, base),
        analyzeGreen(h.green.outline, from, greenSettings, design),
      ]);
      const ew = earthwork(base, design);
      setHoles((hs) => hs.map((x) => (x.id === holeId && x.green ? {
        ...x,
        green: { ...x.green, edits, baseStats: existing.stats, designStats: proposed.stats, earthwork: ew },
      } : x)));
      setShapeImages((m) => ({ ...m, [holeId]: { design: proposed.image, cutfill: cutFillImage(base!, design) } }));
      setShapeImages((m) => ({ ...m, [holeId]: { ...m[holeId], existing: existing.image } }));
      setShapeBusy('');
    } catch (e) {
      setShapeBusy(e instanceof Error ? e.message : 'Shaping failed.');
    }
  }

  function startShaping(holeId: string) {
    const h = holes.find((x) => x.id === holeId);
    if (!h?.green) return;
    setShapingFor(holeId);
    setSelectedId(holeId);
    setDrawing(false);
    const r = h.green.outline;
    setFlyTo({ center: [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length], zoom: 19.3, key: Date.now() });
    recomputeDesign(holeId, h.green.edits ?? []);
  }

  function addEdit(p: LngLat) {
    if (!shapingFor) return;
    const h = holes.find((x) => x.id === shapingFor);
    const e: ShapeEdit = tool.kind === 'soften'
      ? { id: uid(), kind: 'soften', center: p, radiusFt: tool.radiusFt, slopePct: tool.slopePct }
      : { id: uid(), kind: tool.kind, center: p, radiusFt: tool.radiusFt, heightIn: tool.heightIn };
    recomputeDesign(shapingFor, [...(h?.green?.edits ?? []), e]);
  }

  function setEdits(holeId: string, edits: ShapeEdit[]) {
    recomputeDesign(holeId, edits);
  }

  async function rerunAllGreens(gs: GreenSettings) {
    // One at a time: the free USGS service throttles bursts of requests.
    for (const h of holes) if (h.green) await runGreen(h.id, h.green.outline, gs);
  }
  const [osm, setOsm] = useState<OsmCourse | null>(null);
  const [osmBusy, setOsmBusy] = useState(false);
  const [osmMsg, setOsmMsg] = useState('');

  async function importOsm() {
    if (!bounds) return;
    setOsmBusy(true);
    setOsmMsg('');
    try {
      const c = await fetchOsmCourse(bounds[0], bounds[1]);
      setOsm(c);
      if (!c.features.features.length && !c.holes.length) setOsmMsg('Nothing golf-related is mapped in this view.');
    } catch (e) {
      setOsmMsg(e instanceof Error ? e.message : 'OpenStreetMap request failed.');
    } finally {
      setOsmBusy(false);
    }
  }

  function useOsmHoles() {
    if (!osm?.holes.length) return;
    if (holes.length && !confirm(`Replace your ${holes.length} routed holes with ${osm.holes.length} from OpenStreetMap?`)) return;
    const hs: Hole[] = osm.holes.map((h, i) => ({ id: uid(), number: h.ref ?? i + 1, points: h.points }));
    setHoles(hs);
    hs.forEach((h) => refreshProfile(h.id, h.points));
  }

  async function loadTerrain() {
    if (!bounds) return;
    setDemBusy(true);
    setDemError('');
    try {
      const d = await fetchUsgsDem(bounds[0], bounds[1], 1);
      setDem(d);
      setOverlay((o) => ({ ...o, contours: contourLines(d, intervalFt), slope: slopeImage(d) }));
    } catch (e) {
      setDemError(e instanceof Error ? e.message : 'Could not load LiDAR here.');
    } finally {
      setDemBusy(false);
    }
  }

  function changeInterval(ft: number) {
    setIntervalFt(ft);
    if (dem) setOverlay((o) => ({ ...o, contours: contourLines(dem, ft) }));
  }
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<LngLat[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [terrain3d, setTerrain3d] = useState(false);
  const [exaggeration, setExaggeration] = useState(1.5);
  const [hillshade, setHillshade] = useState(false);
  const [flyTo, setFlyTo] = useState<{ center: LngLat; zoom: number; key: number } | null>(null);
  const [query, setQuery] = useState('');
  const [searchMsg, setSearchMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [site, setSite] = useState<{ report: CrossCheckReport; busy: boolean } | null>(null);

  async function checkSite() {
    setSite((s) => (s ? { ...s, busy: true } : { report: null as never, busy: true }));
    const report = await crossCheck(siteGrid(view.center));
    setSite({ report, busy: false });
  }
  const provider = getProvider(providerId);

  useEffect(() => {
    try {
      const data: Saved = { name, holes, providerId, teeSet, corridorYd, view, greenSettings };
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch { /* storage unavailable: the course still works, just isn't remembered */ }
  }, [name, holes, providerId, teeSet, corridorYd, view, greenSettings]);

  const refreshProfile = useCallback(
    async (id: string, points: LngLat[]) => {
      try {
        const { profile, check } = await buildProfile(points, provider);
        setHoles((hs) => hs.map((h) => (h.id === id && JSON.stringify(h.points) === JSON.stringify(points) ? { ...h, profile, check, profileSource: provider.id } : h)));
      } catch { /* leave profile empty; UI shows loading state */ }
    },
    [provider],
  );

  // Fetch profiles for holes that lack one or were measured with another source.
  useEffect(() => {
    holes.forEach((h) => {
      if (h.points.length > 1 && (!h.profile || h.profileSource !== provider.id)) refreshProfile(h.id, h.points);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  function finishDraft() {
    if (shapingFor) return;
    if (greenFor) {
      const ring = draft.filter((p, i) => i === 0 || p[0] !== draft[i - 1][0] || p[1] !== draft[i - 1][1]);
      if (ring.length >= 3) {
        setHoles((hs) => hs.map((x) => (x.id === greenFor ? { ...x, green: { outline: ring } } : x)));
        runGreen(greenFor, ring);
      }
      setGreenFor(null);
      setDraft([]);
      setDrawing(false);
      return;
    }
    const pts = draft.filter((p, i) => i === 0 || p[0] !== draft[i - 1][0] || p[1] !== draft[i - 1][1]);
    if (pts.length >= 2) {
      const h: Hole = { id: uid(), number: holes.length + 1, points: pts };
      setHoles((hs) => [...hs, h]);
      setSelectedId(h.id);
      refreshProfile(h.id, pts);
    }
    setDraft([]);
    setDrawing(false);
  }

  function cancelDraft() {
    setGreenFor(null);
    setDraft([]);
    setDrawing(false);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shapingFor) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT') return;
        if (e.key === 'Escape') setShapingFor(null);
        if (e.key === 'Backspace') {
          const h = holes.find((x) => x.id === shapingFor);
          if (h?.green?.edits?.length) setEdits(shapingFor, h.green.edits.slice(0, -1));
        }
        return;
      }
      if (!drawing) return;
      if (e.key === 'Enter') finishDraft();
      if (e.key === 'Escape') cancelDraft();
      if (e.key === 'Backspace') setDraft((d) => d.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function movePoint(holeId: string, index: number, p: LngLat, done: boolean) {
    setHoles((hs) =>
      hs.map((h) =>
        h.id === holeId
          ? { ...h, points: h.points.map((q, i) => (i === index ? p : q)), profile: done ? undefined : h.profile }
          : h,
      ),
    );
    if (done) {
      const h = holes.find((x) => x.id === holeId);
      if (h) refreshProfile(holeId, h.points.map((q, i) => (i === index ? p : q)));
    }
  }

  function deleteHole(id: string) {
    setHoles((hs) => hs.filter((h) => h.id !== id).map((h, i) => ({ ...h, number: i + 1 })));
    if (selectedId === id) setSelectedId(null);
  }

  function moveHole(id: string, dir: -1 | 1) {
    setHoles((hs) => {
      const i = hs.findIndex((h) => h.id === id);
      const j = i + dir;
      if (j < 0 || j >= hs.length) return hs;
      const next = [...hs];
      [next[i], next[j]] = [next[j], next[i]];
      return next.map((h, k) => ({ ...h, number: k + 1 }));
    });
  }

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    const coord = q.match(/^\s*(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)\s*$/);
    if (coord) {
      setFlyTo({ center: [Number(coord[3]), Number(coord[1])], zoom: 16, key: Date.now() });
      return;
    }
    setSearchMsg('Searching…');
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
      const j = await r.json();
      if (j[0]) {
        setFlyTo({ center: [Number(j[0].lon), Number(j[0].lat)], zoom: 16, key: Date.now() });
        setSearchMsg('');
      } else setSearchMsg('No match. Try "lat, lng".');
    } catch {
      setSearchMsg('Search failed. Try "lat, lng".');
    }
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify({ name, holes, teeSet, corridorYd, view }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\w-]+/g, '_') || 'course'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function importJson(f: File) {
    f.text().then((t) => {
      try {
        const d = JSON.parse(t);
        setName(d.name ?? 'Imported course');
        setHoles((d.holes ?? []).map((h: Hole) => ({ ...h, profile: undefined })));
        if (d.view) setFlyTo({ ...d.view, key: Date.now() });
        setTimeout(() => (d.holes ?? []).forEach((h: Hole) => refreshProfile(h.id, h.points)));
      } catch {
        alert('That file is not a Fairway Studio course.');
      }
    });
  }

  const stats = holes.map((h) => holeStats(h, teeSet));
  const total = stats.reduce((a, s) => ({ yards: a.yards + s.yards, par: a.par + s.par }), { yards: 0, par: 0 });
  const draftYd = draft.length > 1 ? holeStats({ id: '', number: 0, points: draft }, teeSet).yards : 0;

  return (
    <div className="app">
      <aside className="panel">
        <header>
          <h1>Fairway Studio</h1>
          <input className="name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Course name" />
        </header>

        <form onSubmit={search} className="row">
          <input placeholder="Find a site or lat, lng" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit">Go</button>
        </form>
        {searchMsg && <p className="muted small">{searchMsg}</p>}

        <section>
          {!drawing ? (
            <button className="primary wide" onClick={() => { setDrawing(true); setSelectedId(null); }}>
              + Route hole {holes.length + 1}
            </button>
          ) : (
            <div className="drawbox">
              {greenFor ? (
                <p>
                  Outlining the <b>green on hole {holes.find((x) => x.id === greenFor)?.number}</b>. Click around the
                  edge of the putting surface (8–15 points works well). Double-click or press Enter to finish.
                </p>
              ) : (
                <>
                  <p>
                    Click the <b>tee</b>, then any <b>turning points</b>, then the <b>green</b>. Double-click or press
                    Enter to finish. Backspace undoes a point, Esc cancels.
                  </p>
                  <p className="big">{Math.round(draftYd)} yd</p>
                </>
              )}
              <div className="row">
                <button className="primary" onClick={finishDraft} disabled={draft.length < (greenFor ? 3 : 2)}>Finish</button>
                <button onClick={() => setDraft((d) => d.slice(0, -1))} disabled={!draft.length}>Undo</button>
                <button onClick={cancelDraft}>Cancel</button>
              </div>
            </div>
          )}
        </section>

        <section className="totals">
          <div><span>{holes.length}</span>holes</div>
          <div><span>{Math.round(total.yards).toLocaleString()}</span>yards</div>
          <div><span>{total.par || '–'}</span>par</div>
        </section>

        <ol className="holes">
          {holes.map((h, i) => {
            const s = stats[i];
            const sel = h.id === selectedId;
            return (
              <li key={h.id} className={sel ? 'sel' : ''} onClick={() => setSelectedId(h.id)}>
                <div className="hrow">
                  <strong>#{h.number}</strong>
                  <span>Par {s.par}</span>
                  <span>{Math.round(s.yards)} yd</span>
                  <span className="muted">
                    {s.elevChangeFt == null ? '…' : `${s.elevChangeFt >= 0 ? '+' : ''}${Math.round(s.elevChangeFt)}′`}
                  </span>
                </div>
                {sel && (
                  <div className="detail">
                    <p className="small">
                      Plays like <b>{Math.round(s.playsLikeYd)} yd</b>
                      {s.segments.length > 1 && <> · legs {s.segments.map((x) => Math.round(x)).join(' / ')} yd</>}
                    </p>
                    <Profile hole={h} />
                    {h.check && <CheckNote check={h.check} />}
                    <div className="green-box" onClick={(e) => e.stopPropagation()}>
                      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong className="small">Green</strong>
                        <div className="row">
                          {h.green && (
                            <button onClick={() => {
                              const r = h.green!.outline;
                              setFlyTo({ center: [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length], zoom: 19.3, key: Date.now() });
                            }}>Zoom to green</button>
                          )}
                          <button onClick={() => { setGreenFor(h.id); setDraft([]); setDrawing(true); }}>
                            {h.green ? 'Redraw' : 'Outline green'}
                          </button>
                        </div>
                      </div>
                      {greenBusy[h.id] && <p className="small muted">{greenBusy[h.id]}</p>}
                      {h.green?.stats && shapingFor !== h.id && <GreenReport stats={h.green.stats} />}
                      {h.green && shapingFor !== h.id && (
                        <button className="wide" style={{ marginTop: 6 }} onClick={() => startShaping(h.id)}>
                          {h.green.edits?.length ? `Edit shaping (${h.green.edits.length} change${h.green.edits.length === 1 ? '' : 's'})` : 'Shape this green'}
                        </button>
                      )}
                      {h.green && shapingFor === h.id && (
                        <ShapingPanel
                          green={h.green}
                          tool={tool}
                          setTool={setTool}
                          view={shapeView}
                          setView={setShapeView}
                          busy={shapeBusy}
                          onRemove={(id) => setEdits(h.id, (h.green!.edits ?? []).filter((e) => e.id !== id))}
                          onClear={() => setEdits(h.id, [])}
                          onDone={() => setShapingFor(null)}
                        />
                      )}
                      {!h.green && <p className="small muted">Trace the putting surface to measure its area, slopes and cupping area from LiDAR.</p>}
                    </div>
                    <p className="small muted">Drag the tee, turning points or green on the map to adjust.</p>
                    <div className="row">
                      <button onClick={(e) => { e.stopPropagation(); moveHole(h.id, -1); }}>↑</button>
                      <button onClick={(e) => { e.stopPropagation(); moveHole(h.id, 1); }}>↓</button>
                      <button className="danger" onClick={(e) => { e.stopPropagation(); deleteHole(h.id); }}>Delete</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        <details>
          <summary>Course features (OpenStreetMap)</summary>
          <p className="small muted">Imports greens, tees, fairways, bunkers, water and hole lines that volunteers have mapped. Coverage varies by course.</p>
          <button className="wide" onClick={importOsm} disabled={osmBusy || !bounds || view.zoom < 13}>
            {osmBusy ? 'Importing…' : 'Import features in this view'}
          </button>
          {osmMsg && <p className="small muted">{osmMsg}</p>}
          {osm && (osm.features.features.length > 0 || osm.holes.length > 0) && (
            <>
              <p className="small">
                {Object.entries(osm.counts).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(' · ') || 'No features'}
                {osm.holes.length > 0 && ` · ${osm.holes.length} hole lines`}
              </p>
              {osm.holes.length > 0 && (
                <button className="wide" onClick={useOsmHoles}>Use the {osm.holes.length} mapped holes as routings</button>
              )}
              <button className="wide" style={{ marginTop: 6 }} onClick={() => setOsm(null)}>Hide imported features</button>
            </>
          )}
        </details>

        <details>
          <summary>Greens</summary>
          <label>Green speed (Stimpmeter) {greenSettings.stimpFt.toFixed(1)} ft
            <input type="range" min={7} max={14} step={0.5} value={greenSettings.stimpFt}
              onChange={(e) => setGreenSettings((g) => ({ ...g, stimpFt: Number(e.target.value) }))} />
          </label>
          <label>Hole locations at least {greenSettings.edgeBufferFt} ft from the edge
            <input type="range" min={6} max={21} step={1} value={greenSettings.edgeBufferFt}
              onChange={(e) => setGreenSettings((g) => ({ ...g, edgeBufferFt: Number(e.target.value) }))} />
          </label>
          <p className="small muted">At {greenSettings.stimpFt.toFixed(1)} ft, hole locations need slopes of {maxCuppingSlope(greenSettings.stimpFt).toFixed(2)}% or less (rule of thumb).</p>
          <button className="wide" onClick={() => rerunAllGreens(greenSettings)} disabled={!holes.some((h) => h.green)}>Re-measure all greens</button>
          {holes.some((h) => h.green?.stats) && (
            <table className="greens-table">
              <thead><tr><th>Hole</th><th>Area</th><th>Cupping</th><th>+ Marginal</th><th>Avg slope</th></tr></thead>
              <tbody>
                {holes.filter((h) => h.green?.stats).map((h) => {
                  const g = h.green!.stats!;
                  return (
                    <tr key={h.id} onClick={() => setSelectedId(h.id)}>
                      <td>{h.number}</td>
                      <td>{Math.round(g.areaSqFt).toLocaleString()}</td>
                      <td className={g.cuppingPct < 30 ? 'warn' : ''}>{Math.round(g.cuppingSqFt).toLocaleString()} ({Math.round(g.cuppingPct)}%)</td>
                      <td>{g.marginalSqFt != null ? Math.round(g.marginalSqFt).toLocaleString() : '–'}</td>
                      <td>{g.meanSlopePct.toFixed(1)}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </details>

        <details open>
          <summary>Terrain analysis (1 m LiDAR)</summary>
          <p className="small muted">Loads USGS bare-earth LiDAR for the area on screen, then draws contours and a slope map.</p>
          <button className="wide" onClick={loadTerrain} disabled={demBusy || !bounds || view.zoom < 14}>
            {demBusy ? 'Loading LiDAR…' : dem ? 'Reload for this view' : 'Load LiDAR for this view'}
          </button>
          {view.zoom < 14 && <p className="small muted">Zoom in closer first (one or two holes on screen works best).</p>}
          {demError && <p className="small" style={{ color: 'var(--danger)' }}>{demError}</p>}
          {dem && (
            <>
              <p className="small muted">
                {dem.width}×{dem.height} grid, {dem.cellM.toFixed(1)} m cells, {dem.source}.
              </p>
              <label className="check">
                <input type="checkbox" checked={overlay.showContours} onChange={(e) => setOverlay((o) => ({ ...o, showContours: e.target.checked }))} /> Contours
                <select value={intervalFt} onChange={(e) => changeInterval(Number(e.target.value))} style={{ width: 'auto', marginTop: 0 }}>
                  <option value={0.5}>6 in</option>
                  <option value={1}>1 ft</option>
                  <option value={2}>2 ft</option>
                  <option value={5}>5 ft</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={overlay.showSlope} onChange={(e) => setOverlay((o) => ({ ...o, showSlope: e.target.checked }))} /> Slope map
              </label>
              {overlay.showSlope && (
                <>
                  <div className="legend">
                    {SLOPE_CLASSES.map((c) => (
                      <span key={c.label}><i style={{ background: `rgb(${c.color.join(',')})` }} />{c.label}</span>
                    ))}
                  </div>
                  <p className="small muted">Cupping areas generally need under 3% (2% or less at fast green speeds).</p>
                  <label>Opacity
                    <input type="range" min={0.2} max={1} step={0.05} value={overlay.slopeOpacity} onChange={(e) => setOverlay((o) => ({ ...o, slopeOpacity: Number(e.target.value) }))} />
                  </label>
                </>
              )}
            </>
          )}
        </details>

        <details>
          <summary>View &amp; terrain</summary>
          <label className="check"><input type="checkbox" checked={terrain3d} onChange={(e) => setTerrain3d(e.target.checked)} /> 3D terrain</label>
          {terrain3d && (
            <label>Vertical exaggeration {exaggeration.toFixed(1)}×
              <input type="range" min={1} max={4} step={0.1} value={exaggeration} onChange={(e) => setExaggeration(Number(e.target.value))} />
            </label>
          )}
          <label className="check"><input type="checkbox" checked={hillshade} onChange={(e) => setHillshade(e.target.checked)} /> Hillshade</label>
          <label>Corridor width {corridorYd} yd
            <input type="range" min={30} max={120} step={5} value={corridorYd} onChange={(e) => setCorridorYd(Number(e.target.value))} />
          </label>
          <label>Par guidelines
            <select value={teeSet} onChange={(e) => setTeeSet(e.target.value as TeeSet)}>
              <option value="men">USGA men's yardages</option>
              <option value="women">USGA women's yardages</option>
            </select>
          </label>
        </details>

        <details>
          <summary>Elevation source</summary>
          <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <p className="small muted">{provider.description}</p>
          <p className="small muted">Outside the US, gaps fall back to the worldwide terrain tiles automatically.</p>
          <button className="wide" onClick={checkSite} disabled={site?.busy || view.zoom < 12}>
            {site?.busy ? 'Checking…' : 'Check sources at this site'}
          </button>
          {view.zoom < 12 && <p className="small muted">Zoom in to a site first.</p>}
          {site?.report && !site.busy && <SiteReport report={site.report} />}
        </details>

        <details>
          <summary>Save / load</summary>
          <p className="small muted">Your course saves in this browser automatically. Export to keep a copy.</p>
          <div className="row">
            <button onClick={exportJson}>Export</button>
            <button onClick={() => fileRef.current?.click()}>Import</button>
            <button className="danger" onClick={() => { if (confirm('Clear all holes?')) { setHoles([]); setSelectedId(null); } }}>Clear</button>
          </div>
          <input ref={fileRef} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} />
        </details>
      </aside>

      <main>
        {dem && hover && Number.isFinite(sampleDem(dem, hover)) && (
          <div className="readout">
            {(sampleDem(dem, hover) * 3.28084).toFixed(1)} ft · slope {slopeAt(dem, hover).toFixed(1)}%
          </div>
        )}
        <MapView
          holes={holes}
          draft={draft}
          drawing={drawing || !!shapingFor}
          selectedId={selectedId}
          terrain3d={terrain3d}
          exaggeration={exaggeration}
          hillshade={hillshade}
          corridorYd={corridorYd}
          flyTo={flyTo}
          initialView={initial.view}
          onMapClick={(p) => (shapingFor ? addEdit(p) : setDraft((d) => [...d, p]))}
          onFinishDraft={finishDraft}
          onSelect={setSelectedId}
          onMovePoint={movePoint}
          onView={(center, zoom, b) => { setView({ center, zoom }); setBounds(b); }}
          onHover={setHover}
          courseFeatures={osm?.features ?? null}
          overlay={overlay}
          greens={holes.filter((h) => h.green).map((h) => ({ id: h.id, ring: h.green!.outline }))}
          greenImage={
            shapingFor && shapingFor === selectedId && shapeImages[shapingFor]
              ? shapeImages[shapingFor][shapeView] ?? null
              : selectedId ? greenImages[selectedId] ?? null : null
          }
          drawingGreen={!!greenFor}
        />
      </main>
    </div>
  );
}

const NAMES: Record<string, string> = {
  'usgs-3dep': 'USGS 3DEP LiDAR',
  terrarium: 'AWS Terrain Tiles',
  'open-meteo': 'Copernicus GLO-90',
};

function CheckNote({ check }: { check: NonNullable<Hole['check']> }) {
  const [top] = Object.entries(check.usedCounts).sort((a, b) => b[1] - a[1]);
  if (!top) return <p className="small muted">No elevation data here.</p>;
  const ft = check.medianSpreadM == null ? null : check.medianSpreadM * 3.28084;
  return (
    <p className="small muted">
      Elevation: {NAMES[top[0]] ?? top[0]} ({top[1]}/{check.points} points)
      {ft != null && <> · sources agree within {ft < 1 ? '<1' : Math.round(ft)}′ (median)</>}
      {check.overruled > 0 && <> · {check.overruled} suspect point{check.overruled > 1 ? 's' : ''} replaced</>}
    </p>
  );
}

function SiteReport({ report }: { report: CrossCheckReport }) {
  const best = crossCheckSources.find((s) => {
    const sum = report.sources.find((x) => x.id === s.id);
    return sum && sum.coverage > 0.9;
  });
  const ft = (m: number | null) => (m == null ? '–' : `${(m * 3.28084).toFixed(1)}′`);
  return (
    <div className="site-report">
      <table>
        <thead>
          <tr><th>Source</th><th>Coverage</th><th>Avg diff</th><th>Max diff</th></tr>
        </thead>
        <tbody>
          {report.sources.map((s) => (
            <tr key={s.id} className={s.id === best?.id ? 'best' : ''}>
              <td>{NAMES[s.id] ?? s.id}</td>
              <td>{Math.round(s.coverage * 100)}%</td>
              <td>{ft(s.meanAbsDiffM)}</td>
              <td>{ft(s.maxAbsDiffM)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        {best ? (
          <>Most accurate here: <b>{NAMES[best.id]}</b>. </>
        ) : (
          <>No source covers this whole site. </>
        )}
        {best?.id === 'usgs-3dep'
          ? 'Bare-earth LiDAR, about 4 inches vertical. Good enough for routing and rough grading. No paid data needed.'
          : best?.id === 'terrarium'
            ? 'About a 5 m grid. Fine for routing. For detailed grading, a drone survey would be worth paying for.'
            : 'Coarse 90 m data only. Fine for a first look; get a drone or ground survey before detailed design.'}
        {report.overruled > 0 && ` ${report.overruled} of ${report.values.length} points looked wrong in the best source and were replaced.`}
      </p>
      <p className="small muted">Differences are measured against the cross-checked value at {report.values.length} points across ~1.2 km.</p>
    </div>
  );
}

function GreenReport({ stats: g }: { stats: GreenStats }) {
  const colors = ['#3182bd', '#74c476', '#ffed6f', '#fd8d3c', '#e31a1c'];
  return (
    <div className="small">
      <p style={{ margin: '6px 0' }}>
        <b>{Math.round(g.areaSqFt).toLocaleString()} sq ft</b> · cupping area{' '}
        <b>{Math.round(g.cuppingSqFt).toLocaleString()} sq ft ({Math.round(g.cuppingPct)}%)</b>
        {g.marginalSqFt != null && <> · marginal {Math.round(g.marginalSqFt).toLocaleString()} sq ft ({Math.round(g.marginalPct)}%)</>}
      </p>
      <div className="bar">
        {g.breakdown.map((b, i) => (
          <span key={b.label} style={{ width: `${b.share * 100}%`, background: colors[i] }} title={`${b.label}: ${Math.round(b.share * 100)}%`} />
        ))}
      </div>
      <div className="legend">
        {g.breakdown.map((b, i) => (
          <span key={b.label}><i style={{ background: colors[i] }} />{b.label} {Math.round(b.share * 100)}%</span>
        ))}
      </div>
      <p style={{ margin: '4px 0' }}>
        Average slope {g.meanSlopePct.toFixed(1)}%, steepest areas {g.maxSlopePct.toFixed(1)}%, {g.reliefFt.toFixed(1)} ft of relief.
        Overall the green {g.fall.description} at about {g.fall.pct.toFixed(1)}%.
      </p>
      <p className="muted" style={{ margin: '4px 0' }}>
        On the map: <span style={{ color: '#22c55e' }}>■</span> hole locations ·{' '}
        <span style={{ color: '#fbbf24' }}>■</span> marginal, up to {(g.thresholdPct + 0.75).toFixed(2)}% ·{' '}
        <span style={{ color: '#ef4444' }}>■</span> steeper ·{' '}
        <span style={{ color: '#94a3b8' }}>■</span> flat but within {g.settings.edgeBufferFt} ft of the edge.
        Without the edge rule, {Math.round(g.flatSqFt).toLocaleString()} sq ft is flat enough.
      </p>
    </div>
  );
}

function ShapingPanel(props: {
  green: NonNullable<Hole['green']>;
  tool: { kind: ShapeEdit['kind']; radiusFt: number; slopePct: number; heightIn: number };
  setTool: (f: (t: { kind: ShapeEdit['kind']; radiusFt: number; slopePct: number; heightIn: number }) => { kind: ShapeEdit['kind']; radiusFt: number; slopePct: number; heightIn: number }) => void;
  view: 'design' | 'cutfill' | 'existing';
  setView: (v: 'design' | 'cutfill' | 'existing') => void;
  busy: string;
  onRemove: (id: string) => void;
  onClear: () => void;
  onDone: () => void;
}) {
  const { green: g, tool, setTool } = props;
  const before = g.baseStats ?? g.stats;
  const after = g.designStats;
  const ew = g.earthwork;
  const edits = g.edits ?? [];
  const fmt = (n: number) => Math.round(n).toLocaleString();
  const delta = (a?: number, b?: number, unit = '') => (a == null || b == null ? '' : `${b - a >= 0 ? '+' : '−'}${fmt(Math.abs(b - a))}${unit}`);
  return (
    <div className="shaping small">
      <p className="muted" style={{ margin: '6px 0' }}>Pick a tool, then click on the green to apply it. Backspace undoes the last change.</p>
      <div className="seg-btns" role="radiogroup" aria-label="Shaping tool">
        {(['soften', 'raise', 'lower'] as const).map((k) => (
          <button key={k} role="radio" aria-checked={tool.kind === k} className={tool.kind === k ? 'on' : ''} onClick={() => setTool((t) => ({ ...t, kind: k }))}>
            {k === 'soften' ? 'Soften slope' : k === 'raise' ? 'Raise' : 'Lower'}
          </button>
        ))}
      </div>
      <label>Size: {tool.radiusFt} ft radius
        <input type="range" min={8} max={60} step={1} value={tool.radiusFt} onChange={(e) => setTool((t) => ({ ...t, radiusFt: Number(e.target.value) }))} />
      </label>
      {tool.kind === 'soften' ? (
        <label>New slope: {tool.slopePct.toFixed(1)}%
          <input type="range" min={0.5} max={4} step={0.1} value={tool.slopePct} onChange={(e) => setTool((t) => ({ ...t, slopePct: Number(e.target.value) }))} />
        </label>
      ) : (
        <label>Height: {tool.heightIn} in
          <input type="range" min={1} max={24} step={1} value={tool.heightIn} onChange={(e) => setTool((t) => ({ ...t, heightIn: Number(e.target.value) }))} />
        </label>
      )}
      {tool.kind === 'soften' && tool.slopePct < 1 && <p className="warn-text">Under 1% a green drains poorly. Most architects keep at least 1–1.5%.</p>}
      {props.busy && <p className="muted">{props.busy}</p>}

      {before && after && (
        <table className="compare">
          <thead><tr><th></th><th>Existing</th><th>Proposed</th><th>Change</th></tr></thead>
          <tbody>
            <tr><td>Cupping area</td><td>{fmt(before.cuppingSqFt)}</td><td>{fmt(after.cuppingSqFt)}</td><td className="chg">{delta(before.cuppingSqFt, after.cuppingSqFt)}</td></tr>
            <tr><td>Marginal</td><td>{fmt(before.marginalSqFt ?? 0)}</td><td>{fmt(after.marginalSqFt ?? 0)}</td><td className="chg">{delta(before.marginalSqFt, after.marginalSqFt)}</td></tr>
            <tr><td>Share of green</td><td>{Math.round(before.cuppingPct)}%</td><td>{Math.round(after.cuppingPct)}%</td><td></td></tr>
            <tr><td>Average slope</td><td>{before.meanSlopePct.toFixed(1)}%</td><td>{after.meanSlopePct.toFixed(1)}%</td><td></td></tr>
          </tbody>
        </table>
      )}
      {ew && edits.length > 0 && (
        <p style={{ margin: '6px 0' }}>
          Earthwork: <b>{fmt(ew.cutYd3)} yd³ cut</b>, <b>{fmt(ew.fillYd3)} yd³ fill</b>
          {' '}(net {ew.fillYd3 - ew.cutYd3 >= 0 ? 'import' : 'export'} {fmt(Math.abs(ew.fillYd3 - ew.cutYd3))} yd³).
          Deepest cut {Math.abs(ew.maxCutIn).toFixed(1)} in, highest fill {ew.maxFillIn.toFixed(1)} in, {fmt(ew.disturbedSqFt)} sq ft disturbed.
        </p>
      )}
      <div className="seg-btns" role="radiogroup" aria-label="Map view">
        {(['design', 'cutfill', 'existing'] as const).map((v) => (
          <button key={v} role="radio" aria-checked={props.view === v} className={props.view === v ? 'on' : ''} onClick={() => props.setView(v)}>
            {v === 'design' ? 'Proposed' : v === 'cutfill' ? 'Cut / fill' : 'Existing'}
          </button>
        ))}
      </div>
      {props.view === 'cutfill' && <p className="muted" style={{ margin: '4px 0' }}><span style={{ color: '#dc2626' }}>■</span> cut · <span style={{ color: '#2563eb' }}>■</span> fill (darker = deeper, full colour at 6 in)</p>}
      {edits.length > 0 && (
        <ol className="edits">
          {edits.map((e, i) => (
            <li key={e.id}>
              <span>{i + 1}. {e.kind === 'soften' ? `Soften to ${e.slopePct.toFixed(1)}%` : `${e.kind === 'raise' ? 'Raise' : 'Lower'} ${e.heightIn} in`}, {e.radiusFt} ft radius</span>
              <button onClick={() => props.onRemove(e.id)} aria-label={`Remove change ${i + 1}`}>✕</button>
            </li>
          ))}
        </ol>
      )}
      <div className="row" style={{ marginTop: 6 }}>
        <button className="primary" onClick={props.onDone}>Done</button>
        {edits.length > 0 && <button className="danger" onClick={props.onClear}>Remove all changes</button>}
      </div>
    </div>
  );
}
