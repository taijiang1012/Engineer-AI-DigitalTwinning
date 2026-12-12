# Development notes

Detailed implementation notes, kept from the original README. For an overview, see the [main README](../README.md).


## Current task workspace (November 2026)

Open `/#/projects` to import component parameters or create a synthetic example. `/#/modeling/:id` now opens the engineering task workspace: actual input checks, interactive parameter geometry, per-field source records, model acknowledgement, browser beam analysis, same-case result comparison, and decision/change history.

- Model and result acknowledgements bind to the exact model snapshot, revision, task purpose and evidence records. Result acknowledgement additionally binds to the complete report. Changing those inputs retains the old records and requires a new acknowledgement.
- The browser solver runs a single rectangular Euler–Bernoulli beam in linear static analysis. Loads, support and mesh settings persist per project. These results do not represent a whole-bridge solution.
- Abaqus uses the existing explicit file handoff: export job parameters, run the local runner against a prepared input/mapping, then import its JSON report. The hosted site does not launch Abaqus or Claude Code on the visitor's computer.
- Imported custom models are retained on reload. Project/task/evidence/chat/result data are browser-local; the task-record JSON export includes the current model, sources, decisions and reports. It is an audit export, not an authenticated cloud record.
- The offline assistant answers from task records and parses explicit parameter edits. Provider-backed assistance uses the existing session-only key flow; proposals require application before changing the model.

Run `npm run check` for the complete state/solver/workflow checks, `npm run check:abaqus` for runner/extraction tests, and `npm run build` for production output. The first version was exercised through model review → nondefault case → real browser solve → parameter change → re-review → same-case recompute/comparison.

The remaining sections document the earlier map/twin/review foundations and their standalone transport.

## Run the standalone mock

Use Node.js 20.19+ or 22+. No backend, Redis, database, provider key, or Abaqus license is needed for Phases 1–2.

```sh
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:4174/#/overview`. The application opens directly into the explorer with Broadway Bridge selected. Hash-based React Router navigation supports static hosting and refreshable links.

```sh
npm run generate:api  # regenerate checked-in types from OpenAPI
npm run check         # strict TS and authenticated API/state tests
npm run build         # strict TS and Vite production output in dist/
```

## Completed foundation

- Top navigation: Overview, My models, read-only Review queue, Activity, workspace identity, and help. Mobile navigation collapses into a menu.
- A compact status strip with global counts, useful secondary metadata, and API-backed filters for map/list views.
- MapLibre with a keyless OpenFreeMap vector basemap and required attribution. Status uses both color and shape. Search, one scope selector, one status selector, map/split/list toggle, zoom and fit controls.
- Selected-bridge indicators, inspection metadata, model metadata, tooltips, CSV/GeoJSON export, and clear no-model states. The glTF viewer now uses React Three Fiber, with component selection and section controls.
- Mobile details sheet supports grip dragging, tap, and Arrow Up/Down. Dialogs trap focus and support Escape. Map markers have accessible names; the list provides a keyboard alternative.
- A state-testing control beside “Mock data” reproduces loading, empty, API error, offline, map failure, and twin-metadata failure. Use Reset mock state to restore the seed. Actual network loss is detected independently.

The review route supports decisions and browser-local Activity writes. “Create digital twin” remains unavailable without a reconstruction service; “Run analysis” is reserved for Phase 3. Result overlays are disabled until results exist. No document extraction, surrogate inference or finite-element jobs run yet.

## API and mock transport

`openapi/openapi.json` is the OpenAPI 3.1 contract. `npm run generate:api` produces `src/api/generated.ts`; `openapi-fetch` uses those generated request/response types. Runtime responses are validated with zod. TanStack Query provides query caching, cancellation, retries, refresh and error handling. `src/api/seed.json` is the sole seed used by the new mock API; UI components do not import it directly.

`VITE_MOCK_MODE=true` selects an in-memory `fetch`-compatible handler. Requests carry a non-secret, mock-only Bearer session. The mock implements bridge listing (bbox/status/query), bridge details, twin metadata, findings, activity, an unavailable language-model record, and an empty surrogate registry. Mutation and analysis endpoints return HTTP 501 because their implementation belongs to later phases. They are included in the contract, not represented as completed features.

The mock runs within the frontend and is not a deployed FastAPI service. No service worker is required. Once application assets are loaded, seeded records can be queried without a network; uncached basemap tiles and glTF assets can still fail offline. This is not a fully installable offline PWA.

## Connect a future real API

```dotenv
VITE_MOCK_MODE=false
VITE_API_BASE_URL=https://research-api.example.edu/api/v1
```

Rebuild after changing Vite environment variables. The API must implement the contract and permit the frontend origin with the Authorization header. Enter an institution-issued access token under Help → Connection; it is kept only in session storage and attached to every request. Missing tokens produce an explicit 401 state. No provider API keys or passwords belong in frontend code or `VITE_` variables. SSO/token refresh and institutional authorization are backend integration work, not implemented sign-in features.

## Data provenance

Eight sample bridge records are seeded in `src/api/seed.json`. Coordinates were obtained from OpenStreetMap bridge-way centers and each record links its source way. They are geographic references, not survey coordinates. Ratings, inspection dates, sensors, alerts, dimensions, construction years, load classes, AI confidence, evidence references and geometry are illustrative.

Per the supplied brief, Broadway Bridge defaults to **151 m concrete arch, built 2004, v2.4, LOD 300**. This is the requested sample definition, not a verified statement about the actual structure. The preview loads the matching local arch glTF. The other schematic glTF types are girder, concrete girder and truss. `npm run models` regenerates these pre-existing sample assets.

Mock findings and activity records are snapshots. The strip's “AI workflows running” count is an illustrative active-workflow snapshot, not running solver jobs. Findings list prior sample observations and their model provenance; no real image, report or sensor stream was analyzed.

## Folder structure

- `src/phase1/`: current TypeScript workspace, typed MapLibre component, route views, state components, and responsive styling.
- `src/api/`: environment-configured typed client, generated OpenAPI types, zod schemas, mock handlers, seed.
- `openapi/openapi.json`: full versioned API contract with `x-smartbridge-phase` markers.
- `scripts/check-phase1.ts`: authenticated handler, filter, validation, cancellation and failure-state tests.
- `public/models/`: original local glTF binary assets.
- `index.html` loads `src/main.tsx`. The earlier JSX prototype (`src/App.jsx`, `src/components/`, `src/data/`) was removed in December 2026; it is still in the git history.

## Remaining delivery gates

Stop after each phase for user review, as requested.

1. **Phase 1 — complete:** layout, status strip, MapLibre explorer, detail panel, mock API, UI states.
2. **Phase 2 — current:** react-three-fiber glTF viewer, result-overlay foundation, actionable review drawer and Activity writes.
3. **Phase 3:** structured parameter/confirmation wizard, engine selection, async stub jobs, cancel/retry, labelled results, CSV/PDF.
4. **Phase 4:** separate FastAPI service, PostgreSQL, Redis with Celery or RQ, provider-agnostic LLM adapter, extraction endpoint and authentication integration.
5. **Phase 5:** separate Abaqus worker running only a fixed parameterized template, validated inputs, result provenance, and surrogate registry with training range/version/error.

An LLM may extract or suggest validated parameters, never execute generated solver scripts. A real Abaqus execution produces finite-element results; surrogate estimates and stub results must retain separate persistent labels. Reproducibility requires retained inputs, engine/model version and timestamps. Abaqus licensing, permitted hosting and institutional worker access must be confirmed with the University before real solver integration.

## Verification limits

Core API behavior and strict types are tested with `npm run check`. Browser QA covers the visible explorer, filters, synchronized selection, routes, failure recovery and responsive controls. This is not a certified WCAG audit, surveyed bridge model, engineering assessment, or deployed backend.

## Phase 2 — interactive viewing and human review

The active UI uses `src/phase2/TwinViewer.tsx` (React Three Fiber 9 / React 19), loading the URL returned by the twin endpoint. GLB geometry is normalized for viewing, **not engineering scale**. Drag/scroll or use keyboard buttons to orbit, zoom, reset and move a Z section plane. Components can be picked in 3D or in a native select. The sample files contain component labels but no verified material properties. External models must be public or use signed, CORS-enabled URLs; API bearer credentials are never forwarded to arbitrary asset origins. Result overlays remain disabled until an analysis supplies actual result data.

`ReviewQueue.tsx` implements evidence/finding comparison, status filtering, approve/reject/request-changes and review history. Evidence references are synthetic fixtures, not attached inspection photographs or measured point clouds. Approval accepts an observation for follow-up; it never certifies bridge safety or clears engineering alerts. Resolved review bridges become `inspection`, retaining existing alert counts. Changes requested stay actionable. Confidence is an AI score, not a safety probability.

Mock decisions and Activity events are stored under `smartbridge.phase2.reviews.v1` in localStorage, scoped to this browser and origin. This is not an institutional audit database. Storage failures return an error without applying the decision. Expected revisions reject stale/duplicate submissions with HTTP 409. Every accepted decision records a comment, actor (`Demo researcher` in mock mode), timestamp and revision. Reject/request-changes require a nonblank comment. For a fresh sample, clear this site's local storage; the test-state reset affects network scenarios only. Real-mode APIs must implement these updated OpenAPI fields and server-derived authenticated actors. The separate backend is Phase 4.

Validation: `npm run check` runs Phase 1 contract/state checks and Phase 2 decision/history/conflict checks. `npm run build` typechecks and produces the deployable app. Phase 3 analysis, jobs and solver results remain unimplemented; no Abaqus or surrogate engine runs in Phase 2.

## Collaborative modeling demo

Open `/#/modeling/SB-0001`, or choose **Modeling studio** on a bridge. This is a separate browser-local prototype of human–AI modeling collaboration; it does not implement the Phase 3 analysis wizard or call a reconstruction/LLM/physics service.

The desktop workbench has a folder-based component explorer, a live Three Fiber model above a prompt composer, and a current/proposed parameter inspector. Seven timed **simulated** stages progressively assemble 13 independently selectable schematic components. The model type follows the selected bridge (arch, girder or truss). Reference points are generated from the same schematic geometry, not an uploaded survey. Stage progress is an in-browser demonstration, not measured backend job progress.

- Pause freezes the stage and unlocks already generated components. A tree click highlights that individual component; a mesh click selects its tree row and parameter record. Pending components remain inspectable but cannot be edited.
- Edit dimensions, X/Z offsets, material label, elastic modulus, density and Poisson ratio. Preview compares proposed geometry with the original, then Apply creates a local revision. Undo restores the last component change. Physical values are inputs only: they do not produce deflection or stress, and changing a material label does not automatically calibrate other physical properties.
- The local prompt interpreter accepts explicit parameter/value instructions, e.g. `宽度改为 2.8 m，弹性模量改为 32 GPa`. It converts common length/modulus units and presents a preview. It is **not an AI provider**; unsupported operations, conflicting values and out-of-range parameters are rejected. It never executes scripts or claims structural validation.
- A simulated low-confidence bearing checkpoint stops the job at stage 4. The user must inspect/adjust the bearing and explicitly confirm it before resuming. Pause/confirm/input limits do not certify structural safety.
- State, revisions, undo and modeling history persist per bridge under `smartbridge.modeling.v1.<bridgeId>`. Reloaded running sessions restore as paused. Unapplied drafts are not persisted; the browser warns before leaving with a draft. Storage errors are visible. Export writes a JSON parameter/session snapshot, not IFC, glTF or FE results. These local sessions do not overwrite the inventory's saved twins or institution-wide review log.
- At mobile widths the three panes become **组件树 / 建模视图 / 参数编辑** tabs. The pause control remains above the tabs. Keyboard buttons cover camera controls and native form editing; a skip link focuses the workbench.

`src/modeling/engine.ts` owns validated data and deterministic state transitions. `ModelScene.tsx` renders procedural schematic meshes; `ModelingWorkspace.tsx` binds folders, edits and workflow controls. `scripts/check-modeling.ts` tests pause freezing, edit guards, per-component apply/undo, intervention, recovery, structure types, prompt parsing and unit/error handling. A real service should replace the timer with stage events and versioned geometry snapshots, and replace the interpreter with a validated proposal adapter, retaining the human confirmation boundary.

## Live event visualization (SSE)

Open `/#/modeling/SB-0001/live`, or click **实时事件流 ↗** in the existing parameter-modeling workbench. The original modeling/editor route remains available. Its parameters are a separate working copy; editing them does not rewrite a recorded event job.

The live viewer adds/upserts Three.js objects by ID, progressively adds mesh chunks, and animates new geometry. Boundary conditions and loads have separate layers. Every stub solver increment updates the timeline/log and increment readout; result events color the deck from the recorded simulated displacement values. Result labels remain visible and never claim a finite-element result. Existing scene objects survive unrelated arrivals and box-geometry updates; backward seeking reconciles only changed/removed objects.

Playback offers pause/resume, 1x/2x/4x, previous/next event, a sequence slider, replay-from-start, and jump-to-latest. Playback uses stored event timestamps. **Pause is playback-only:** ingestion and event persistence continue. Cancel is a distinct backend operation. Failed/cancelled jobs keep their last valid scene and can be replayed. A new task is explicit; replay never regenerates a job or changes its ID, timestamps or payloads.

The SSE transport is a streaming `fetch` reader so it can attach a runtime Authorization header and Last-Event-ID. It handles arbitrary UTF-8 chunks, CRLF/multiline frames, heartbeats, reconnect/backoff, sequence validation, duplicates and gaps. The next connection uses the last successfully persisted sequence, not the playback cursor. A visible **断线测试** button interrupts only the connection; the job keeps running and backlog is recovered.

The default static deployment uses an in-browser SSE-wire-format mock source. Its mock job plan and received-event archives are stored separately in localStorage (`smartbridge.sse-server.v1`, `smartbridge.event-recordings.v1`). Finished recordings can be replayed after reload without regenerating events. Browser/site-data clearing removes these local records; export an event JSON for a portable copy. Persistence failures are surfaced instead of advancing the saved sequence. The separate FastAPI service stores events durably in SQLite; see [backend/README.md](../backend/README.md) for running it and connecting only the live workflow while retaining mocked bridge inventory. The hosted static demo does not automatically host this backend.

`src/live/protocol.ts` defines runtime-validated event payloads; `generator.ts` emits mock events, `transport.ts` handles authenticated SSE/reconnect, `repository.ts` stores per-job recordings, and `sceneGraph.ts` performs incremental object reconciliation/disposal. `openapi/openapi.json` documents `GET /api/v1/analyses/{jobId}/events` and the sidecar's stub-job branch; regenerate its event schema with `tsx scripts/generate-live-contract.ts`, then `npm run generate:api`.


## 分析结果与模型联动

在建模工作台打开「分析结果」，导入新版 `smartbridge-result.json`。
点击结果会按完整构件编号选中并定位部件，同时显示原始位移、用户目标、分析步、帧和相关参数。
「查看原因」展示报告证据与待核查因素，不把超目标值当作已确认原因；「补充数据」记录用户目标及备注，保留原始计算工况。
「让 AI 提出建议」将结果、工况、参数、单位及版本带入现有 GPT/Claude 协作区；配置提供商密钥后发送。分析建议不产生自动参数修改。

- `#/modeling/SB-0002?analysisDemo=1` 为独立联动示例，单独保存示例状态，不覆盖普通建模会话，数值不代表真实 Abaqus 分析。
- 参数、模型快照或构件生成阶段变化后，报告显示「需要重新计算」。缺少快照的旧报告仍可查看运行状态，但不定位或附加当前参数。
- 构件对应关系必须精确匹配；未知编号或没有映射时显示「暂未定位」，不高亮其他构件，也不向 AI 发送旧选择。
- 真实 ODB 结果通过 `public/abaqus/extract_smartbridge.py` 与明确的实例/集合映射导出。单位、目标值和映射由用户提供，详细步骤见同目录 `README.txt`。
- `npm run check` 包括报告和 AI 上下文校验；`npm run check:abaqus` 使用模拟 ODB 测试提取器。尚未进行真实 Abaqus 实机求解验证。
