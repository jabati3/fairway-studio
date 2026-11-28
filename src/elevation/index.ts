import type { ElevationProvider } from './types';
import { terrariumProvider } from './terrarium';
import { usgsProvider } from './usgs';

/**
 * Registered elevation sources. To plug in a paid or survey source later
 * (Mapbox Terrain-RGB, Google Elevation API, a drone survey GeoTIFF, an
 * RTK topo survey), create a provider file and add it to this list.
 */
export const providers: ElevationProvider[] = [usgsProvider, terrariumProvider];

export function getProvider(id: string): ElevationProvider {
  return providers.find((p) => p.id === id) ?? terrariumProvider;
}

export type { ElevationProvider, LngLat } from './types';
