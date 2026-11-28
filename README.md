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

All elevation goes through one interface, `ElevationProvider`, in `src/elevation/types.ts`.

| Source | Cost | Coverage | Accuracy |
|---|---|---|---|
| USGS 3DEP point queries (`usgs.ts`) | Free, no key | US | About 10 cm vertical where 1 m LiDAR exists |
| AWS Terrain Tiles (`terrarium.ts`) | Free, no key | Worldwide | About 5 m grid; 1–3 m vertical in the US |

To add a paid or survey source later, such as Mapbox, Google, a drone survey GeoTIFF or an RTK topographic survey:

1. Create `src/elevation/<name>.ts` and export an object that implements `ElevationProvider`.
2. Add it to the `providers` list in `src/elevation/index.ts`.

It then appears in the app under "Elevation source".

## Roadmap

1. **Foundation:** terrain and routing (done)
2. **Shaping:** sculpt greens, bunkers and tees; green slope analysis; earthwork volumes; drainage
3. **Playability:** shot simulation for different skill levels, landing-zone dispersion, difficulty rating
4. **Outputs:** renderings and flyovers, construction drawings (DXF/PDF), simulator export, collaboration and an AI assistant

Imagery © Esri. Terrain from AWS Terrain Tiles and USGS 3DEP.
