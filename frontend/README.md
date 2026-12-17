# EpiWatch | Maharashtra surveillance console

The Frontend branch contains the React application in this directory. It uses Vite, TypeScript, Tailwind, shadcn/ui, Watermelon UI's Medesk layout and theme, Geist, React Router, TanStack Query, Zustand, Recharts, MapLibre, Axios, Zod and React Hook Form. No backend credentials are required for the local demonstration.

## Run on Windows

Use Node.js 24 LTS and PowerShell. From the repository root or the root of the extracted source ZIP, run the following commands.

```powershell
Set-Location .\frontend
npm.cmd ci
$env:VITE_DATA_MODE = "mock"
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

Open http://localhost:5173. The default mode is a labelled local demo. The initial historical date is 19 September 2023. The browser starts in the demo officer session. Sign out to view the local entry screen. No login credentials are needed in this mode.

- Step through the Monsoon or Recovery run, change speed or press Play. The date and district filter apply across all nine workspaces. Ctrl K searches pages and districts. Ctrl B toggles the sidebar.
- Open Pune for the suspected signal, Jalna for a reporting interruption, and Nexus for neighbouring watch districts. Change layers, hover or click a district and press Escape to exit the enlarged map.
- Switch Horizon between 7 and 14 days. Shield compares additional staff against a selected district gap. A staffing proposal uses the state reserve and appears in Bridge for separate review.
- Bridge actions require confirmation. Local changes are scoped to the displayed snapshot and browser session. Changing snapshots or reloading resets local reviews. The demo does not send requests to the operational API.
- The facility names, reports, model outputs, conditional trajectories, contribution examples and users in this mode are fictional. Do not use them for clinical or operational decisions.

## Use Express v1

Run the Express service separately using the Backend branch guide. Configure its APP_ORIGIN to match http://localhost:5173. In the frontend directory restart Vite with the following settings.

```powershell
$env:VITE_DATA_MODE = "backend"
$env:API_ORIGIN = "http://127.0.0.1:4000"
npm.cmd run dev -- --host localhost --port 5173 --strictPort
```

The environment example can also be copied to .env.local. Set the mode before building. In production serve dist with browser history fallback to index.html and route /api to Express on the same origin. A Vite development proxy is not included in the built assets. Keep backend secrets out of frontend variables. See INTEGRATION.md for data availability and API coverage.

## Verification

Run in a second PowerShell session in the frontend directory. The browser scripts use local Google Chrome via Playwright. They start temporary local Vite servers. The contract exercise intercepts API requests and makes no external writes.

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
$env:VITE_DATA_MODE = "mock"
node .\scripts\screens.mjs
node .\scripts\contract.mjs
```

The screenshot scripts write PNGs to the sibling screens directory. Do not commit generated captures. The original reference capture in the review package predates adaptation.

## Reproduce the map

The built-in map is ready for use. To regenerate it, supply the actual project ADM2 object from Git LFS and use Python with Shapely 2.1. The script rejects a pointer, a different source digest, duplicate mappings, invalid shapes and overlaps. It checks the coverage and simplifies shared boundaries together. Run from frontend.

```powershell
python .\scripts\geography.py ..\data\raw\real\11_district_boundaries_adm2\geoBoundaries-IND-ADM2.geojson
```

The browser reads only public/geography/maharashtra.json. Source credits and license details are in NOTICE.md.
