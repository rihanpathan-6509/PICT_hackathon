# EpiWatch frontend verification

> **Latest connected validation:** See [integration status and live rehearsal guide](../INTEGRATION_STATUS.md). The historical results below describe earlier frontend-only work.

Ran on Windows with Node 24.17.0, npm 11.17.0 and local Chrome via Playwright. Reproduction commands are in README.md. The screenshots are separate review artifacts and contain only demonstration data.

| Check | Observed result |
| --- | --- |
| TypeScript | `npm.cmd run typecheck` completed without diagnostics. |
| Vitest and React Testing Library | 10 of 10 tests passed in one file. Total duration 6.14 seconds. |
| Production build | TypeScript and Vite passed. Vite completed in 10.86 seconds. |
| Geography | Matched the project ADM2 object digest. Validated 36 district shapes and 77 shared-border pairs. Chrome rendered the choropleth with 11 visible labels at the initial zoom. |
| Visual review | Rendered the original Medesk and the adapted console. Captured every workspace at 1440 × 900 and 360 × 800. Additional Command Centre checks at widths 1920, 1366, 820 and 390. No page overflow reported at the tested sizes. |
| Mock interaction run | Passed. Covered navigation, layers, alert details, replay and run changes, district search, missing reporting, planning, proposal review, investigation actions, themes and mobile navigation. No uncaught page errors were reported. |
| Intercepted Express v1 run | Passed. Checked sign-in, refresh, rotating CSRF, inference identifiers, unavailable forecast, failed replay recovery, successful replay, distinct action keys and sign-out. |

## Release considerations

- The lazy MapLibre chunk was 1,057.25 kB minified and 285.92 kB gzip, exceeding Vite's 500 kB warning threshold. Rollup stripped two misplaced annotations from Zod. npm warned about the environment's http-proxy setting and the deprecated Medesk Recharts 2.x dependency.
- No running Express or MongoDB service was available. The intercepted responses verify client behavior only. Operational authorization, capacity and forecast values, simultaneous writes, and production performance require a connected environment.
- Keyboard and responsive interactions were exercised. A full assistive-technology and contrast audit is pending. The original Medesk capture excludes third-party avatar downloads.
- See INTEGRATION.md for unavailable fields, role constraints, pagination limits and remaining service dependencies.
