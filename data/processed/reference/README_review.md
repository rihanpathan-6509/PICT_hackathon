# EpiWatch Maharashtra reference package — reviewed

Original processed files retained unchanged. All 15 manifest-listed file SHA-256 hashes verified. The original population PDF and healthcare CSV match source hashes. The original sentinel PDF has now been supplied and its SHA-256 matches the source manifest. All 51 Maharashtra entries (serials 1–51) were compared against pages 9–10 of the PDF, including visual inspection. Source list year: 2025.

New CSVs:
- district_population.csv: all 36 source rows restored, including Chandrapur; source figures in thousands converted to approximate persons (multiply by 1000), per https://trti.maharashtra.gov.in/districtwiseTotalPopulation. Invalid PDF total row excluded; blank means unavailable. Historical district definitions may differ; no population projections made.
- district_name_crosswalk.csv: source-to-geoBoundaries name/shapeID mapping, not new project district IDs.
- healthcare_reporting_areas.csv: 35 reporting areas (34 individual districts plus combined Brihan Mumbai); no arbitrary split. Missing counts blank.
- healthcare_aggregate_totals.csv: six division subtotals and one state total; not additive with reporting-area rows.
- sentinel_hospitals_maharashtra.csv: 51 entries verified against the 2025 source list (including three explicitly named district public health laboratories), source spelling preserved, no unverified district assignment. Inclusion in the list does not verify current operational status, capacity, or historical designation before 2025.
- osm_unmatched_district_review.csv: three candidates lacking a district match; exclude from district calibration until resolved.

State and district simplified GeoJSON: 1 and 36 nonempty valid geometries verified. Taluka index: 357 rows. GeoParquet files retained and hash-verified; no Parquet engine available here to independently validate contents. OSM: 11,717 candidate records (including non-hospital categories), no duplicate source-layer+OSM ID, but real-world duplicate facilities possible. Do not treat all as unique hospitals or historical facility locations. © OpenStreetMap contributors, ODbL: https://www.openstreetmap.org/copyright. Preserve geoBoundaries attribution: https://www.geoboundaries.org/. No synthetic clinical data or calibration was generated.

Keep original raw datasets and original manifest; review_manifest.json records new files. Do not treat this package as a completed canonical facility registry.
