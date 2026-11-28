/**
 * Pure logic for choosing among several elevation readings of the same point.
 * No browser or network code here, so it can be tested on its own.
 */

export interface SourceReading {
  id: string;
  /** Lower rank = more trusted (finer resolution, bare earth). */
  rank: number;
  value: number;
}

export interface Pick {
  value: number;
  sourceId: string | null;
  /** True when the most trusted source was rejected as an outlier. */
  overruled: boolean;
}

/** Readings further apart than this (meters) are treated as disagreeing. */
export const AGREE_M = 6;

export function pickReading(readings: SourceReading[]): Pick {
  const ok = readings.filter((r) => Number.isFinite(r.value)).sort((a, b) => a.rank - b.rank);
  if (ok.length === 0) return { value: NaN, sourceId: null, overruled: false };
  if (ok.length < 3) return { value: ok[0].value, sourceId: ok[0].id, overruled: false };
  // With three or more sources, the most trusted one wins unless it is far away
  // from every other source, much further than those sources are from each
  // other. That pattern points to a bad value in the best dataset (a void,
  // a spike, a water-surface artifact), not to real detail it resolves better.
  for (const cand of ok) {
    const others = ok.filter((r) => r !== cand).map((r) => r.value);
    const nearest = Math.min(...others.map((v) => Math.abs(v - cand.value)));
    const othersSpread = Math.max(...others) - Math.min(...others);
    const outlier = nearest > AGREE_M && nearest > 2 * othersSpread;
    if (!outlier) return { value: cand.value, sourceId: cand.id, overruled: cand !== ok[0] };
  }
  return { value: ok[0].value, sourceId: ok[0].id, overruled: false };
}

export interface SourceSummary {
  id: string;
  coverage: number; // 0..1 share of points with data
  meanAbsDiffM: number | null; // vs the chosen value, where both exist
  maxAbsDiffM: number | null;
}

export function summarize(ids: string[], values: number[][], chosen: number[]): SourceSummary[] {
  return ids.map((id, s) => {
    const diffs: number[] = [];
    let have = 0;
    values[s].forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      have++;
      if (Number.isFinite(chosen[i])) diffs.push(Math.abs(v - chosen[i]));
    });
    return {
      id,
      coverage: values[s].length ? have / values[s].length : 0,
      meanAbsDiffM: diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : null,
      maxAbsDiffM: diffs.length ? Math.max(...diffs) : null,
    };
  });
}
