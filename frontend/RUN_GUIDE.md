# EpiWatch Frontend Run Guide

> **Latest connected validation:** See [integration status and live rehearsal guide](../INTEGRATION_STATUS.md). The historical results below describe earlier frontend-only work.

Fictional synthetic dengue surveillance prototype frontend supporting local mock mode (`VITE_DATA_MODE=mock`) and Express API backend mode (`VITE_DATA_MODE=backend`).

## Prerequisites

- Node.js 22+ and npm
- For `VITE_DATA_MODE=backend`: running EpiWatch Express API + MongoDB 8 backend (default proxy target `API_ORIGIN=http://127.0.0.1:4000`; `vite.config.ts` proxies `/api/*` with `changeOrigin: false` to preserve `Origin` for CSRF checks).

## Install

```bash
cd frontend
npm ci
```

## Configure Environment

Copy `.env.example` to `.env`:

- `VITE_DATA_MODE=mock` — standalone local fixture mode (analytics, reporting portals, CSV workflow, monitoring, and account management fixtures).
- `VITE_DATA_MODE=backend` — live Express `/api/*` integration with HttpOnly cookie auth, rotating `X-CSRF-Token`, `Idempotency-Key` headers, and pinned `inference_run_id` consistency checks.
- `API_ORIGIN=http://127.0.0.1:4000` — backend origin used by the Vite dev server proxy.

## Development & Production Build

Mock mode:

```bash
VITE_DATA_MODE=mock npm run dev
```

Backend mode:

```bash
VITE_DATA_MODE=backend API_ORIGIN=http://127.0.0.1:4000 npm run dev
```

Production build (backend mode):

```bash
VITE_DATA_MODE=backend npm run build
```

Serve `dist/` behind Nginx/Express with SPA fallback (`try_files $uri /index.html;`) and `/api` proxied on the same origin without rewriting `Origin` or stripping `Set-Cookie`.

## Roles & Routes

| Role | Default Route | Permitted Routes |
| --- | --- | --- |
| `hospital_reporter` | `/portal` | `/portal`, `/portal/csv`, `/portal/history`, `/portal/facility`, `/settings`, `/help` |
| `laboratory_reporter` | `/portal` | `/portal`, `/portal/csv`, `/portal/history`, `/portal/facility`, `/settings`, `/help` |
| `analyst` | `/` | `/`, `/pulse`, `/echo`, `/nexus`, `/horizon`, `/prism`, `/data-quality`, `/bridge` (progress view only), `/settings`, `/help` |
| `district_officer` | `/` | Analytics routes + `/monitoring`, `/shield` (simulate), `/bridge` (cases, receive allocations) |
| `state_admin` | `/` | Analytics routes + `/monitoring`, `/accounts`, `/shield`, `/bridge` |

## Verification Commands

```bash
npm run typecheck
npm test
VITE_DATA_MODE=backend npm run build
```

Browser verification scripts (write PNGs to `../screens`):

```bash
VITE_DATA_MODE=mock node ./scripts/screens.mjs
node ./scripts/contract.mjs
VITE_DATA_MODE=backend npm run build && node ./scripts/portal-acceptance.mjs
```

> **Note:** `scripts/contract.mjs` and `scripts/portal-acceptance.mjs` exercise the frontend against intercepted/in-process contract HTTP handlers and do not replace testing against a live Express + MongoDB 8 deployment.
