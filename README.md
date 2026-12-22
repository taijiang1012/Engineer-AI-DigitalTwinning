# Engineer-AI-DigitalTwinning

A human-in-the-loop workspace for building and checking bridge models with AI help. The AI can extract parameters and propose edits, but an engineer decides what goes into the model, and every decision stays traceable.

**Live demo:** https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/ (English or Chinese, follows your browser)

![Task workspace: component inspector, model view and input checks](docs/screenshots/task-workspace.png)

## The problem

AI tools can now read drawings and suggest structural model parameters, but in engineering a wrong value that nobody notices is worse than no help at all. The question this prototype explores is: **where should a person stay in control when an AI helps build an engineering model, and how do we make that control cheap enough that people actually use it?**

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

- Import component parameters (JSON) or start from a synthetic example bridge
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
cp .env.example .env.local
npm run dev          # http://localhost:4174
npm run check        # type checks + state, solver and workflow tests
npm run check:abaqus # Abaqus runner, ODB extraction and connector agent tests (Python)
npm run build        # production build in dist/
```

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
