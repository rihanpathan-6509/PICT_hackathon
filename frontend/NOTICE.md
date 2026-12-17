# Sources and notices

## UI

- Watermelon UI, Medesk Dashboard, https://registry.watermelon.sh/dashboard/medesk-dashboard. Installed from the [official registry item](https://registry.watermelon.sh/r/medesk-dashboard.json) (SHA-256 f7d0ac58d5b4341cf7d5fe693c1d60138a6644a8c6c40c0dbd25b9b85267a1e7). The 11 source files were installed from the JSON targets and the dependency manifests were resolved directly. The original dashboard was rendered in Chrome before adaptation. Remote avatar images were blocked for that local reference capture. The adapted UI has no remote avatar requirement.
- Adapted the Medesk theme provider, scoped light and dark variables, SidebarProvider layout, typography, inset content surface, navigation, metric bars, card spacing and chart styling. Appointment and staff data, sample actions, placeholder navigation and unrelated graphics were removed.
- shadcn/ui New York v4 registry, https://ui.shadcn.com/r/styles/new-york-v4/. Components and hooks use project-local aliases. Geist and Geist Mono are loaded locally from Fontsource. See npm packages for additional licenses.
- MIT license for the UI sources. Copyright Watermelon UI contributors and shadcn (2023).

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions.

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Geographic reference

The derived district database in public/geography/maharashtra.json is distributed under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Source attribution goes to geoBoundaries, India gbOpen ADM2, boundary ID IND-ADM2-76128533, Pathways Data Pvt. Ltd. and lgdirectory.gov.in. The dataset represents 2021 boundaries.

The repository includes a Git LFS pointer at data/raw/real/11_district_boundaries_adm2/geoBoundaries-IND-ADM2.geojson. The [publisher's snapshot](https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/IND/ADM2/geoBoundaries-IND-ADM2.geojson) matched the repository object byte for byte by SHA-256. The source file is 48,607,442 bytes. See scripts/geography.py for the exact digest, 36-name selection, centroid filter to disambiguate duplicate names, display aliases, shared-border validation and topology-preserving simplification. The result contains 36 shapes and 77 undirected shared-border links. Raw geometry, source datasets and generated screenshots are excluded from the frontend commit.

District names in operational responses must match a known name or alias. Do not associate synthetic DEMO-D identifiers with a real district by ordering or code suffix. No fictitious district polygons are included.
