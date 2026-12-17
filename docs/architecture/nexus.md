# Stage 5 | Nexus spatial surveillance

Nexus finds groups of districts with recently observed suspected activity. Adjacency describes geography. It cannot establish transmission, direction of spread or a confirmed outbreak. Scores are indices. All examples use fictional data and provisional thresholds.

## Geographic inputs

Run `python -m pipelines.feature_engineering.geography` offline. Supply a GeoJSON FeatureCollection with WGS84 longitude, latitude in degrees, a canonical `properties.district_id` on every feature and one Polygon or MultiPolygon per district. The compiler rejects duplicate identifiers, nonfinite or out-of-range coordinates, unclosed rings, self-intersections, empty polygons and overlapping interiors. Dissolve disconnected parts into one MultiPolygon upstream. Use `geometry: null` for a known missing shape. An optional `--roster` takes the Stage 2 district CSV and inserts null shapes for absent IDs. It rejects unknown IDs.

GeoPandas holds an EPSG:4326 geometry series. Shapely tests up to 630 unordered district pairs. For disjoint interiors, intersect the two boundaries and sum WGS84 geodesic lengths with pyproj. A border requires positive length and at least `--min-border-m` metres (default 0). Corner-only contacts always have zero length. There is no snapping, buffer, centroid or proximity fallback. Topology gaps can remove valid neighbours. Inspect the compiled edges against the source before deployment.

The compiler writes a versioned JSON graph with shape coordinates, source identifier, raw source SHA-256, minimum length, edge lengths and payload checksum. It also exports one row per undirected edge in Stage 2 CSV format. Stage 2 and Nexus must use the same edges within the requested district scope. Mismatches make Nexus unavailable. Missing shapes have no inferred borders and produce partial status. A candidate without a polygon remains a standalone signal, with null map geometry. Valid islands are supported.

Temporary graphs work only in mock mode. For simulation require independent verification of all 36 Maharashtra canonical IDs, boundaries, effective dates, provenance and topology. Compile with `--verified --roster <districts.csv> --source <authoritative-reference> --version <immutable-version>` after review. The flag records an operator attestation. Neither the checksum nor the roster proves authenticity. Pin the version in the source manifest, deploy the matching artifact from trusted storage and restart the service. The v1 payload carries edges only, so operators must pin the correct geography vintage for the replay. No verified boundaries ship here.

## Timing and components

1. Stage 2 produces a snapshot of observations available by the UTC cutoff. Local dates use IST. Echo supplies reporting context. Pulse emits a dated candidate only after its existing history, quality and persistence rules. Its internal daily decisions and current alerts are available within the same registry call. No labels or training jobs enter Nexus.
2. For date t, retain the latest positive Pulse decision per district within [t − W + 1, t], including t. W defaults to 3 calendar days. A later quiet observation does not erase a recent hit before expiry. Coalesce exact duplicate alerts and reject conflicting duplicates or signals outside the snapshot. Missing observations never create a hit.
3. Induce the NetworkX subgraph on these districts. Each connected component of at least `min_members` (default 1) is a cluster. A smaller component remains a candidate in the map diagnostics. Watch districts are immediate graph neighbours minus **all** recent candidates. A shared watch district can refer to multiple cluster IDs. It cannot bridge them.
4. Let n be member count and s the largest of their latest candidate scores. Use critical when n ≥ 4 or s ≥ 0.90, high when n ≥ 2 or s ≥ 0.70, otherwise watch. Change windows, size limits, thresholds and policy version in `configs/models/nexus.toml`. A singleton is explicitly a local candidate. Severity represents suspected activity and remains separate from reporting quality.
5. For observed cases C and positive population P, burden is 100,000 × C / P cases per 100,000 residents per event day. Respect the Stage 2 missing flag even when a numeric input exists. Unknown numerator or population gives null. An observed zero stays zero. Check the provided rate against the count. Reuse the Stage 2 unweighted mean of observed adjacent rates. Neither value is scaled up for underreporting.
6. Flag uncertainty for an unscored day, missing burden, true or unknown Echo blind spot, or absent reliability or reliability below 0.80. All watch districts require surveillance. Increase priority when local or neighbouring mean burden reaches 15 per 100,000, more than one member borders the district, or evidence is uncertain. A reporting failure can trigger verification work but cannot establish cluster membership. These are configurable illustrative rules.

## Replay and identity

Match yesterday's episodes to today's components by descending district overlap, then active before paused, earlier formation, lexical ID and sorted new members. Greedily assign one continuation per parent and child. New IDs use the first 24 SHA-256 hex digits of the run, mode, compiled graph hash, policy, requested district set, formation day and sorted initial membership. Replaying the same inputs reproduces IDs across processes. Start dates follow the continuing identity. End dates in v1 are the current observation horizon.

The event list records formation, expansion, contraction or changed membership. Multiple parents mark a merge and noncontinuing parents are absorbed. Multiple children mark a split, with one inheriting the ID and fresh IDs for unmatched children. A retired component with unscored former members is paused off the active map. A later hit can resume it. Scored clearance after expiry resolves it. Resolution describes the surveillance rule only. A missing member cannot keep two groups geographically connected after its evidence expires.

The service is stateless. Each request reconstructs the supplied history (up to 366 days) as known at its cutoff. Backfilled data or truncating formation history may change that reconstruction. For longitudinal evaluation and stable identities beyond one request, use a new `ml.inference.nexus.replay(settings, requests)` iterator per run, starting before the first possible candidate with a continuous sequence of daily as-of requests and adequate Pulse warm-up. It uses only origin decisions, carries identities forward, emits that day's events and rejects skipped dates or a changed scope. Rebuild after restart from the same immutable snapshots. Store the resulting IDs, events and snapshot versions with the caller. No global replay state or database writes occur.

## Interfaces and evidence

`POST /internal/v1/infer` continues to use `X-Internal-Token`. The Nexus DTO keeps exactly `cluster_id, district_ids, watch_district_ids, start_date, end_date, severity`. Configure `EPIWATCH_NEXUS_GRAPH` before service startup. An absent graph leaves Nexus unregistered. Invalid artifacts, mode mismatch, missing Pulse or inconsistent adjacency fail closed. Partial upstream status propagates. Inspect `engine_statuses.nexus` even on a successful HTTP response.

`ml.inference.nexus` writes a separate GeoJSON FeatureCollection. The same object is available in `registry.infer_with_context(request)[1]["nexus"].context[0]` for trusted consumers. Feature IDs are canonical district IDs. The `role` distinguishes member, watch, candidate, unknown and outside. Each feature includes the latest hit date and score, today's Pulse evidence, measured borders, rate, neighbouring mean, reporting flags, reliability, membership, watch priority and lineage references. The collection includes graph and policy metadata, clusters and events. Use the separate fields for downstream spatial context. A paused ID is historical only. Never fill an unknown rate with zero.

## Evaluation only

`ml.evaluation.nexus.Snapshot.join` pairs frozen decisions with an explicit (run, date) label table. Include labelled negative days as empty dictionaries and a persistent truth episode key across dates. Watch districts are excluded. Use complete onset-to-end timelines for delay. No truth file belongs on the inference host.

| Measure | Definition |
| --- | --- |
| Cluster precision and recall | Each day, match predicted and true district sets one-to-one, requiring IoU ≥ 0.5 by default. Maximize match count, then total IoU. Divide pooled matches by predicted and true cluster-days respectively. |
| Membership accuracy | Correct binary district-days divided by all scoped district-days. |
| Spatial IoU | Sum of intersection sizes divided by sum of union sizes across days. Districts have equal weight. |
| Fragmentation and merging | Count extra overlapping predictions per true set and extra overlapping true sets per prediction, independent of the match cutoff. |
| Delay | Mean calendar days from first labelled onset to first match per detected run and episode. Count missed episodes separately. |
| Incomplete reporting | Repeat snapshot metrics by total received / total expected from Echo, separating complete, incomplete and unknown. Keep delays on full sequences. |
| District-only comparison | One singleton per current positive Pulse district with no geography or time carry. Apply identical scoring. |

Undefined ratios and absent delays are null. The comparison uses synthetic labels and demonstrates mechanics only. The README provides execution commands and the validation folder contains raw outputs.
