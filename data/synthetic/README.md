# Supplied synthetic fixtures

`bridges.json` and `modeling_events.json` are unchanged copies of the supplied files. All names, coordinates, ratings, inspection dates, sensor status, geometry, loads, displacements and stresses are synthetic placeholders. No finite-element computation or inspection evidence is supplied. Truck loads are not code loads.

The bridge API maps the dataset into its existing contract. Version prefixes are normalized for the existing `v` display. Missing load classifications remain “Not provided”. The 3 AI workflows comprise **2 running + 1 queued**, not 3 running. The two review findings retain their source reference IDs; the referenced photo/sensor data are not attached. Review decisions for this dataset use a new local-storage namespace; previous demo review records are retained in their old namespace.

## Replay

Open `/#/modeling/SB-0002/live`. “开始实时建模” emits the 66 supplied events over 30.9 seconds via the browser mock SSE transport. “播放导入的 66 条事件” archives the complete supplied run and immediately starts playback; 1x/2x/4x, pause, seek, step and replay operate on the stored events. Playback pause does not pause event production. The original file is downloadable; recording exports include every original event in `original`.

`src/live/synthetic.ts` adapts events into the existing SSE/viewer envelope while preserving all original fields, timestamps, sequence numbers, payloads and animation durations. Playback uses `t_ms`. Normalized timestamp/job ID refer to the new run; source timestamp/job ID remain in `original`. Materials, mesh statistics, support descriptions, loads, section displacement arrays, stress peaks and AI summary remain available. The mesh draws surface grid lines from compact specifications; displayed node/element totals are the source totals, not counts of rendered lines. Each axle-group event has one representative load arrow; exact axle locations and magnitudes remain in the source payload. The stress result provides only a peak/range, so the UI does not fabricate a spatial stress contour.

The physical coordinates are centered at x=45m and uniformly scaled by 0.2 for the camera. Existing vertex buffers update from rest coordinates using piecewise linear interpolation of the 13 provided stations. Displacement is magnified **100×**, clearly labeled; rewind restores rest positions exactly. Color is a per-part qualitative displacement indication, not a spatially resolved stress field. Fade/grow uses source `duration_ms`.

Run `npm run prepare:synthetic` after changing the source fixture. This regenerates `normalized_events.json`, shared with the Python stub. Its SB-0002 endpoint requires length=90 and structure=concrete and schedules events against `t_ms`. SSE replay/resume and SQLite persistence remain unchanged. Other bridges retain the original procedural mock generator. The hosted static demo uses the browser mock; the separate Python backend must be hosted independently for real HTTP SSE.

The generator script described in the request was not supplied with these two files; the original data is preserved without attempting to recreate that generator.
