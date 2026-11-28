import type { ElevationProvider } from './types';
import { terrariumProvider } from './terrarium';
import { usgsProvider } from './usgs';
import { openMeteoProvider } from './openmeteo';
import { crossCheckedProvider } from './crosscheck';

/**
 * Registered elevation sources. The first is the default.
 * To plug in a paid or survey source later (Mapbox Terrain-RGB, Google
 * Elevation API, a drone survey GeoTIFF, an RTK topo survey), create a
 * provider file and add it to this list. To make it part of the automatic
 * cross-check, also add it to crossCheckSources in ./crosscheck.ts.
 */
export const providers: ElevationProvider[] = [
  crossCheckedProvider,
  usgsProvider,
  terrariumProvider,
  openMeteoProvider,
];

export function getProvider(id: string): ElevationProvider {
  return providers.find((p) => p.id === id) ?? crossCheckedProvider;
}

export type { ElevationProvider, LngLat } from './types';
