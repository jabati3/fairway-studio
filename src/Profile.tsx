import type { Hole } from './golf/golf';

/** Small elevation profile of a hole, tee on the left, green on the right. */
export default function Profile({ hole }: { hole: Hole }) {
  const pr = hole.profile?.filter((p) => Number.isFinite(p.elevM));
  if (!pr || pr.length < 2) return <div className="profile muted">Loading elevation…</div>;
  const W = 300, H = 110, pad = 26;
  const ft = pr.map((p) => p.elevM * 3.28084);
  let lo = Math.min(...ft), hi = Math.max(...ft);
  if (hi - lo < 10) { const m = (hi + lo) / 2; lo = m - 5; hi = m + 5; }
  const maxD = pr[pr.length - 1].distYd || 1;
  const x = (d: number) => pad + (d / maxD) * (W - pad - 6);
  const y = (e: number) => 8 + (1 - (e - lo) / (hi - lo)) * (H - 28);
  const path = pr.map((p, i) => `${i ? 'L' : 'M'}${x(p.distYd).toFixed(1)},${y(ft[i]).toFixed(1)}`).join('');
  const area = `${path}L${x(maxD)},${H - 20}L${x(0)},${H - 20}Z`;
  return (
    <svg className="profile" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Elevation profile for hole ${hole.number}`}>
      <path d={area} fill="var(--profile-fill)" />
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} />
      <text x={2} y={y(hi) + 4} className="axis">{Math.round(hi)}′</text>
      <text x={2} y={y(lo) + 4} className="axis">{Math.round(lo)}′</text>
      <text x={pad} y={H - 6} className="axis">Tee</text>
      <text x={W - 6} y={H - 6} className="axis" textAnchor="end">Green · {Math.round(maxD)} yd</text>
    </svg>
  );
}
