# Engineer-AI-DigitalTwinning

A human-in-the-loop workspace for building and checking bridge models with AI help. The AI can extract parameters and propose edits, but an engineer decides what goes into the model, and every decision stays traceable.

**Live demo:** https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site/ (English or Chinese, follows your browser)

![Task workspace: component inspector, model view and input checks](docs/screenshots/task-workspace.png)

## The problem

AI tools can now read drawings and suggest structural model parameters, but in engineering a wrong value that nobody notices is worse than no help at all. The question this prototype explores is: **where should a person stay in control when an AI helps build an engineering model, and how do we make that control cheap enough that people actually use it?**

## Key human–AI design decisions

1. **The AI proposes, the person applies.** Assistant output (offline parser or GPT/Claude) is shown as a preview diff against the current parameters. Nothing changes the model until the user presses *Apply*, and every change can be undone.
2. **Stop at low-confidence steps.** During the assembly walkthrough, a low-confidence bearing pauses the job. The user has to inspect the component and confirm it before work continues.
3. **Approvals expire when their evidence changes.** Model and result acknowledgements are bound to the exact model snapshot, revision, task purpose and source records. Edit any of these and the old approval is kept in history but no longer counts.
4. **Every value has a source.** Each parameter can carry a source record (drawing page, document, assumption). The workspace shows how many values are still unsupported.
5. **Language-model output is never executed.** The AI may suggest validated parameters; it never writes or runs solver scripts. Simulated and real results are labelled separately.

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

All bridges, inspections, loads and results in the demo are **synthetic**. The browser solver models one rectangular beam, not a whole bridge, and nothing here is an engineering assessment. The hosted site does not run Abaqus. Project data is stored in your browser only.

## Run locally

Node.js 20.19+ or 22+.

```sh
npm install
cp .env.example .env.local
npm run dev          # http://localhost:4174
npm run check        # type checks + state, solver and workflow tests
npm run check:abaqus # Abaqus runner / ODB extraction tests (Python)
npm run build        # production build in dist/
```

The optional FastAPI event service lives in [`backend/`](backend/README.md).

## Repository map

| Path | What it is |
|---|---|
| `src/task/` | Engineering task workspace (review, analysis, decisions) |
| `src/modeling/` | Modeling studio, 3D scene, beam solver, analysis linking |
| `src/projects/` | Project list, import, Abaqus connector, modal calibration |
| `src/phase1/`, `src/phase2/` | Bridge map, twin viewer, review queue |
| `src/live/` | Live event (SSE) transport and replay |
| `src/design/` | Shared header, theme, language and translations |
| `backend/` | Stub job/event service (FastAPI + SQLite) |
| `scripts/` | Test suites and data preparation |
| `docs/DEVELOPMENT_NOTES.md` | Detailed implementation notes and phase history |
