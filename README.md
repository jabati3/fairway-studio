# Fairway Studio

A browser-based golf course architecture tool. Stage 1: site terrain and hole routing.

## What it does today

- Satellite imagery with optional 3D terrain and hillshade
- Find a site by name or by `lat, lng`
- Route holes: click the tee, any turning points, then the green
- For each hole: yardage, length of each leg, elevation change, "plays like" yardage, and par from USGA yardage guidelines
- Elevation profile for each hole
- Drag the tee, turning points or green to adjust a routing
- Fairway corridor overlay with adjustable width
- Courses save in your browser automatically, with JSON export and import

## Run it locally

```bash
npm install
npm run dev
```

Then open the address it prints (usually http://localhost:5173).

## Elevation sources

By default the app uses **Best free source (cross-checked)**. At every sample point it reads three free, independent datasets, then picks a value:

| Source | Coverage | Resolution | Trust |
|---|---|---|---|
| USGS 3DEP LiDAR (`usgs.ts`) | US | 1 m bare earth, ~10 cm vertical | 1st |
| AWS Terrain Tiles (`terrarium.ts`) | Worldwide | ~5 m | 2nd |
| Copernicus GLO-90 via Open-Meteo (`openmeteo.ts`) | Worldwide | 90 m, reads tree tops | 3rd |

The most trusted reading wins unless it sits far from both others, much further than they sit from each other. That pattern means a bad value (a data void or a spike), so the next source takes over. The rule lives in `src/elevation/pick.ts` and is tested by `npm test`.

Each hole shows which source it used and how closely the sources agreed. **Elevation source → Check sources at this site** compares all three across about 1.2 km around the map center and names the most accurate one.

### Adding a paid or survey source later

1. Create `src/elevation/<name>.ts` and export an object that implements `ElevationProvider` (`src/elevation/types.ts`).
2. Add it to `providers` in `src/elevation/index.ts`. To include it in the cross-check, also add it to `crossCheckSources` in `src/elevation/crosscheck.ts`, ranked by accuracy.

## Roadmap

1. **Foundation:** terrain and routing (done)
2. **Shaping:** sculpt greens, bunkers and tees; green slope analysis; earthwork volumes; drainage
3. **Playability:** shot simulation for different skill levels, landing-zone dispersion, difficulty rating
4. **Outputs:** renderings and flyovers, construction drawings (DXF/PDF), simulator export, collaboration and an AI assistant

Imagery © Esri. Terrain from AWS Terrain Tiles and USGS 3DEP.
