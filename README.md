# Engineer-AI-DigitalTwinning

A human-in-the-loop workspace for building and checking bridge models with AI help. The AI can extract parameters and propose edits, but an engineer decides what goes into the model, and every decision stays traceable.

**Live demo:** https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/ (English or Chinese, follows your browser)

![Task workspace: component inspector, model view and input checks](docs/screenshots/task-workspace.png)

## The problem

AI tools can now read drawings and suggest structural model parameters, but in engineering a wrong value that nobody notices is worse than no help at all. The question this prototype explores is: **where should a person stay in control when an AI helps build an engineering model, and how do we make that control cheap enough that people actually use it?**

## Build from project files (`#/projects`)

Open **Modeling workspace** for new and saved projects. **Examples** includes the 41-part UIUC teaching model and a nine-part sample. The separate FEM import uses the plugin’s current model sheet and build geometry. It can contain different components, reference spans and unresolved questions. Reimporting creates a separate project. Keep the original INP for detailed connections, boundary conditions and masses.

For local Claude Code drawing intake, use the preview and helper below, authorize browser pairing and check that the Ziluo fem plugin, PyMuPDF and Claude Code are available. The plugin uses the signed-in Claude service. Only supply documents you may share. Set the helper process variable `FEM_PLUGIN` to the plugin directory if detection fails. Use the expandable API key option for one drawing with Gemini, Anthropic or OpenAI. The Gemini programming account in Antigravity does not provide a Gemini API key.

1. Choose **Try 9 parts** to open a synthetic two-span bridge, or use the [example schedule](public/smartbridge-schedule.csv) as a template. The browser reads UTF-8 CSV/TSV, the first sheet of an XLSX, or a SmartBridge JSON with a `components` array. Local review accepts up to 500 components in a file up to 5 MB. Keep drawing IDs in text cells, especially when they start with zeros. Blank IDs get a type prefix and a free number. When comparing the schedule with an AI draft, check these automatic IDs manually even if the drawing contains an identical ID.
2. For API key review, attach a PDF (up to 10 MB), add notes (TXT/MD or pasted text), or enable AI on the schedule. Submitting sends the drawing, notes and schedule values to the selected provider through `/api/ai/plan`. Notes and serialized table values share a 20,000-character limit. Use a personal API key or an enabled project trial. The offline schedule reader requires neither. The AI draft is limited to 200 components and the provider's output budget.
3. Check each component's centre in metres (X along the bridge, Y vertical, Z transverse). Enter length, width and height in metres, X/Z offsets in mm, elastic modulus in MPa, density in kg/m³ and dimensionless Poisson ratio. The material choices are C40 concrete, C50 concrete and structural steel. Offsets start at zero. Missing geometry and material fields require input. If the schedule and AI disagree, the schedule stays editable and the discrepancy appears for review.
4. Approve the values for the initial 3D draft. Unanswered questions stay in the task overview until you record a decision. A note alone never edits a parameter. Amber markers flag components awaiting review. Select a part or its label, choose **Ask AI**, then send an instruction. The offline assistant accepts explicit values such as `Set height to 1.6 m`. Connected assistants must echo the selected ID for edits. Inspect the before/after values and pink outline, then apply or discard. Open **Bridge changes (initial → current)** to jump to each changed component and inspect the fields that differ from the initial model. The list excludes unapplied suggestions and updates after undo in the records tab.
5. Export editable JSON or download a GLB with metre-scale geometry and named component groups. After edits you can export the original JSON separately. Reopening an exported model through **Open SmartBridge JSON** creates a fresh project with no prior sign-off. Older JSON without vertical centres uses schematic elevations and has no GLB export.

### Detailed sections and bearing alignment

In **Try 9 parts**, select G1 or G2 for an I-girder, or B1 or B2 for a bearing. During schedule review, choose a section and enter plate thicknesses in metres. Missing thicknesses require input. A blank section keeps the original solid envelope. All centres refer to the outer envelope. The section is constant along X.

| Schedule `section` | Kind | Required columns (m) |
| --- | --- | --- |
| `box` | girder, single cell | `web_m` per side, `top_m`, `bottom_m` |
| `t` | girder, centred web | `web_m`, `top_m` |
| `i` | girder, equal flange widths | `web_m`, `top_m`, `bottom_m` |
| `bearing` | bearing | `plate_m` per plate |

JSON uses a component field such as `"section":{"type":"i","web":0.025,"top":0.045,"bottom":0.045}`. The bearing core spans 85% of the footprint in each direction for illustration. Select a layered bearing to inspect the nearest overlapping girder or deck above and pier or abutment below. A gap or overlap is measured vertically in the applied model. Verify the actual connection and restraint separately.

The [girder view](outputs/bridge-twin/girder-section.png) and [bearing view](outputs/bridge-twin/bearing-section.png) show synthetic data. Geometry is axis-aligned, with simplified arches and trusses. The viewer and GLB preserve section plates. The rectangular beam analysis does not calculate detailed section stiffness or bearing contact. The original examples below use solid envelopes.

[Example assembly](outputs/bridge-twin/assembly.png) · [Edit preview](outputs/bridge-twin/edit-preview.png) · [Model JSON](outputs/bridge-twin/example-v0.json) · [Model GLB](outputs/bridge-twin/example-v0.glb)

## AI Co-Build (`#/cobuild`)

Generative modeling tools are usually a black box: you get a finished model and can only correct it in text. The co-build page makes the AI build the model **in front of the engineer, one tool call at a time**:

- **Every step is visible.** Each component the AI places appears in the 3D view and in a step list with the drawing sheets it came from. Values the AI is unsure of are highlighted for review.
- **The AI stops and asks.** When the drawings are missing a value or contradict each other (cable anchorage, cable area, slab concrete, end supports in the example), it pauses with 2–4 concrete options and its recommendation.
- **Pause and redirect at any time.** The engineer's instruction interrupts the plan: steps the AI had not run yet are dropped and it re-plans around the instruction.
- **Point at a part and ask.** Clicking a component sends the instruction about that component.
- **Every change is analysed and compared.** A 2D cable–hanger–girder model (cable with tension stiffening) runs DL, SIDL+LL and TL; each run is compared with any earlier run and with the design office's tables.
![AI Co-Build: the AI stops to ask about the slab concrete while building](docs/screenshots/cobuild-question.png)

- **Research log.** The full interaction (steps, questions, answers, instructions, pauses, analysis runs, transcript) exports as JSON.

Two agents drive the same loop: **Claude** (reads the uploaded PDF through `/api/agent/turn`, key kept server-side or supplied per request) and an **offline demo agent** that replays a fixed plan from values already read from the drawings and only understands a few instructions. The example drawings are not in this repository; see `src/cobuild/drawing.ts` for the values used and the sheets they came from.

## One-click setup (`#/setup`)

Connects the AI and Abaqus on the engineer's own computer and tests them before any modeling starts. One button runs four checks and only stops where a person has to act:

![One-click setup after all checks passed](docs/screenshots/setup-complete.png)

1. **Local helper**: finds the connector on `127.0.0.1:8789`; if it is missing or older than this page expects, offers the installer and continues by itself once it is running. The installer replaces an older connector.
2. **Pairing**: reuses this browser's pairing or asks for approval in a dialog on the computer.
3. **AI test**: sends a question with a random token through Claude Code and/or Codex (the user's own sign-in) and checks the answer carries the token back.
4. **Abaqus test**: solves the connector's small modal beam model and shows the frequencies.

When it passes, Co-Build can run on the user's own **Claude Code**. The connector starts it with no tools, no MCP servers and no customizations (`--tools "" --safe-mode --strict-mcp-config`), so the page can only send it the drawings and the session and receive JSON tool calls back. A web page cannot install software, so the first run of the installer is always manual. The macOS disk image must be rebuilt on a Mac (`python3 scripts/local-assistant/build-launchers.py`); until then Macs get `local-assistant.zip`.

## Modeling workbench (`#/workbench`)

Brings the **fem plugin** (`taijiang1012/Engineer-AI-DigitalTwinning002`, forked from `Arlo011/Engineer-AI-DigitalTwinning`) into the website. In the plugin, Claude Code reads the drawings, builds the Abaqus model, solves it, compares it with measured modes and calibrates, with three engineer stops and a decision record. The engineer no longer opens Claude Code: the local connector finds the plugin, keeps one folder per task under `~/SmartBridge-FEM/`, and starts the plugin's dashboard (`tools/host.py`) for the task. The website shows that dashboard in a frame. Uploading files, answering the stops, the chat box, pausing and the results all happen there.

![Modeling workbench with a task's fem dashboard](docs/screenshots/workbench.png)

The page checks the plugin, Claude Code, PyMuPDF, Bash and Abaqus, and says how to fix what is missing. The plugin folder is set from the page and confirmed in a dialog on the computer. The plugin's dashboard refuses requests that other web sites make (see `serve.refusal` in the plugin).

## From drawings to a calibrated model (`#/projects`)

A task runs in stages and stops three times for the engineer: **Stop A** (is the model right?), **Stop B** (which measured modes, what tolerance, which parameters may change) and **Stop C** (accept, repair or add information). Measured data stays closed until Stop A is signed, and a changed model needs a new signature.

- **Solving.** On a computer with Abaqus, one click solves the current version, checks its self-weight and imports the results. Without Abaqus the site exports a solve package to run elsewhere and matches the returned results to the exact model file by SHA-256.
- **Calibration.** Rounds are approved one by one, or once for a bounded number of rounds. The site then changes only the approved parameters inside their registered ranges, solves, compares with the measurement and stops when the plan is met, nothing improves, a bound is reached or the approval runs out. Hold-out modes are never used for the search.
- **Evidence.** Nine credibility checks, an audit of every model change, versions and a delivery package.

**Status:** prototype. Reading drawings and building the model ran on real bridge drawings. Solving and calibration from the website have so far been tested with a stand-in Abaqus; a complete run on a real bridge is still to be done.

## Key human–AI design decisions

1. **The AI proposes, the person applies.** Assistant output (offline parser or GPT/Claude) is shown as a preview diff against the current parameters. Nothing changes the model until the user presses *Apply*, and every change can be undone.
2. **Stop at low-confidence steps.** During the assembly walkthrough, a low-confidence bearing pauses the job. The user has to inspect the component and confirm it before work continues.
3. **Approvals expire when their evidence changes.** Model and result acknowledgements are bound to the exact model snapshot, revision, task purpose and source records. Edit any of these and the old approval is kept in history but no longer counts.
4. **Every value has a source.** Each parameter can carry a source record (drawing page, document, assumption). The workspace shows how many values are still unsupported.
5. **Language-model output is never executed.** The AI may suggest validated parameters; it never writes or runs solver scripts. Simulated and real results are labelled separately.

## Iterative modal calibration

Open [Modal calibration](https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/#/calibration) directly, or use the Calibration view in a saved Co-Build version. Calibration trials have their own R0, R1, … history. The selected INP supplies the full bridge model. A two-dimensional static snapshot only identifies the workbench version.

1. On the solver computer, pair the assistant (build 2026.12.4 or later). Select a trusted, self-contained INP with a frequency step, displacement field output and simple isotropic elastic properties. Place `sensor_mapping.json` and optionally `measured.json` beside the deck. You can also use project measurements or import a measurement file on the page.
2. Review node labels, displacement components, left/right pairs, input units and material bounds. Approve R0. The connector runs Abaqus, reads the ODB, and tries to save a CAE alongside the trial INP. A missing CAE is reported separately.
3. Codex or Claude Code receives six pairs of signed relative frequency errors and MAC values per round, normalized stiffness candidates and run metadata. It can select a candidate or ask for review. Numerical search is an explicit alternative. The initial stiffness estimate is refined using observed frequency sensitivities.
4. Approve one solve or a bounded series. Each copy changes one material's Young’s modulus by at most 6% per step, within the chosen limits (up to ±20% of the original). The default is five trials, with a maximum of eight. Stop on six passes, missing matches, errors, no remaining candidates, three non-improving trials, or a request for review. Passing requires three vertical and three torsional matches, each with absolute relative frequency error below 5% and MAC above 0.8. A pass is a numerical target check only.
5. Keep the calibration view open for automatic continuation. Leaving or pausing does not cancel a running Abaqus process. Reopen to resume the same job with subsequent approvals reset to manual. If the assistant was restarted, reselect the original INP when prompted. Browser records stay local. Download each retained model on the original solver computer.

The synthetic demo solves two coupled spring chains independently of Abaqus. `npm run check:abaqus` uses simulated ODB data to test the local protocol, approval gates, extraction and artifact retrieval. A live license and a separate engineering check are needed to validate an actual bridge.

### AI and Abaqus on different computers

1. On the computer signed into Codex or Claude Code, open [Provide AI advice](https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/#/advisor). Pair the local assistant if needed. Choose the AI and allow a single pairing. Keep this page open and the computer awake.
2. On the solver PC, use the existing assistant or extract the [portable Windows solver](https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/abaqus/Start-Solver.zip) and run `Start-Solver.cmd`. The portable launcher requires Python 3.9+ and a working Abaqus installation. It registers no login service. Close it after all jobs have finished. The solver saves its pairing digest in the local user profile and jobs in the extracted folder under `results`.
3. In Modal calibration, pair the local assistant, choose **Connect AI on another computer**, and paste the one-time code within ten minutes. Verify the remote advisor selection. Approval and artifacts stay on the solver PC. A synthetic trial is available without Abaqus. Reconnect with a fresh code after reloading, an interruption, eight requests or one hour.

The two browsers encrypt normalized numerical evidence and advice with a fresh AES-GCM key. The advisor sees six error/MAC pairs per round, normalized factors, language, baseline index and a synthetic flag. It cannot submit jobs. The relay stores at most one encrypted message per session. Acknowledgment clears the message, closing removes the session, and expired records are inaccessible and purged on subsequent session creation. Pair only your own devices. Only start a session if the project permits sharing these numerical summaries with your AI provider.

The deployed Worker requires a D1 binding named `DB` with `drizzle/0000_advisor_sessions.sql` applied. The relay is optional for single-computer use. Run `npm run check:relay` on Node 22.13+ and Python 3.9+ for isolated SQL, encryption and two-endpoint solver tests. The solver simulator never consumes a real Abaqus license.

## My role

> **TODO (Tai):** replace this block with an accurate description before sharing. Suggested structure:
>
> - **Project context:** built for the bridge digital twin demo in the UbiHealth Lab, UIUC (Prof. Yiwen Dong; mentor: Ziluo Yao). *Confirm with your mentor that the repository may be public and how the lab should be credited.*
> - **What I designed:** e.g. the review workflow, the checkpoints and approval rules above, the requirements for each phase.
> - **What AI coding agents implemented:** most of the TypeScript/React/Three.js code was written with AI coding assistants under my direction.
> - **How I verified it:** the test suites below, plus manual walkthroughs of model review → solve → edit → re-review → comparison.

## What works today

- Import a component schedule or use AI to review drawings and structural notes
- Interactive 3D parametric model with per-component editing, undo and change history
- Input checks with jump-to-field hints, and per-field source records
- In-browser Euler–Bernoulli beam analysis (single rectangular beam, linear static) and same-case before/after comparison
- Modal calibration view comparing measured and revised mode shapes (MAC)
- Abaqus hand-off through explicit files: export job parameters, run a local runner, import its JSON report
- Optional bridge map, review queue and replayable live event stream (simulated)

## Limits (read before judging the numbers)

Apart from the co-build example, all bridges, inspections, loads and results in the demo are **synthetic**. The co-build solver is a linear 2D model of one cable plane with point loads at the hangers and no self-weight; it lands within roughly 10–25% of the design office's cable tensions and displacements, which is useful for comparing edits but is not a design check. The browser solver models one rectangular beam, not a whole bridge, and nothing here is an engineering assessment. The hosted site does not run Abaqus. Project data is stored in your browser only.

## Run locally

Node.js 20.19+ or 22+.

```sh
npm install

npm run dev          # http://localhost:4174
npm run check        # type checks + state, solver and workflow tests
npm run check:local-api  # local dev and preview servers with synthetic provider responses
python3 scripts/check-browser.py --only intake  # running dev server, Playwright and Chrome
npm run check:abaqus # Abaqus runner, ODB extraction and connector agent tests (Python)
npm run check:relay
npm run build        # production build in dist/
npm run preview      # http://127.0.0.1:4278
# In separate terminals, when needed
npm run helper:preview  # paired preview origin only, on 127.0.0.1:8790
python3 -B scripts/check-browser.py --origin http://127.0.0.1:4278
python3 -B scripts/check-key-browser.py
python3 -B scripts/check-fem-browser.py
python3 -B scripts/check-calibration-browser.py
```

Local preview reads server environment variables when starting. To enable a shared Gemini trial, supply both `GEMINI_API_KEY` and `SMARTBRIDGE_TRIAL_CODE` to the server process. Personal keys can be entered directly in the API option. Local relay tests need Node with built-in SQLite and the browser tests need Playwright with Chrome.

After model review, **Results** supports a rectangular single-member beam calculation or an Abaqus file handoff. **Calibration** requires an independently checked INP, measurements and matching sensor map. A project link identifies where to return. It never remaps sensors or submits a solve.

The optional FastAPI event service lives in [`backend/`](backend/README.md).

## Repository map

| Path | What it is |
|---|---|
| `src/cobuild/` | AI Co-Build: agent loop, tools, offline agent, 2D suspension-bridge solver, UI |
| `worker/agentTools.js` | Tool definitions and system prompt sent to Claude |
| `src/workbench/` | Modeling workbench: fem plugin checks, task folders, the task's dashboard in a frame |
| `src/setup/` | One-click setup: connector client, check sequence, page |
| `public/abaqus/smartbridge_connector.py` | Local connector (Abaqus jobs, pairing, agent sign-in, self-tests, local Claude steps) |
| `src/task/` | Engineering task workspace (review, analysis, decisions) |
| `src/modeling/` | Modeling studio, 3D scene, beam solver, analysis linking |
| `src/projects/` | Project list, import, Abaqus connector, modal calibration |
| `src/phase1/`, `src/phase2/` | Bridge map, twin viewer, review queue |
| `src/live/` | Live event (SSE) transport and replay |
| `src/design/` | Shared header, theme, language and translations |
| `backend/` | Stub job/event service (FastAPI + SQLite) |
| `scripts/` | Test suites and data preparation |
| `docs/DEVELOPMENT_NOTES.md` | Detailed implementation notes and phase history |
