export type LngLat = [number, number];

/**
 * Every elevation source (free or paid) implements this one interface.
 * To add a new source, write a file that exports an ElevationProvider
 * and register it in ./index.ts. Nothing else in the app has to change.
 */
export interface ElevationProvider {
  id: string;
  name: string;
  /** Plain-language note on accuracy and coverage, shown in the UI. */
  description: string;
  /** Rough vertical accuracy in meters, for display. */
  verticalAccuracyM: number;
  /** Elevations in meters, one per input point (NaN where no data). */
  getElevations(points: LngLat[]): Promise<number[]>;
}
