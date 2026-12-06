# SmartBridge event service

This is a separate FastAPI **stub** job service. It is included in the source repository, not hosted by the static Sites deployment. It never runs Abaqus, a surrogate, or arbitrary scripts. All result frames carry `Simulated result — not a finite-element result`.

From the repository root:

```sh
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
# Set this server-only variable using your environment/secret manager:
# SMARTBRIDGE_API_TOKENS=<one-or-more-comma-separated-bearer-tokens>
.venv/bin/uvicorn backend.app:create_app --factory --host 127.0.0.1 --port 8001 --workers 1
```

Startup requires `SMARTBRIDGE_API_TOKENS`; no token is embedded in code. Each token owns its jobs (SHA-256 ownership key). Another valid token gets 404 for those jobs. Set `SMARTBRIDGE_CORS_ORIGINS` to a comma-separated list of frontend origins (default `http://localhost:4174`). Set `SMARTBRIDGE_EVENT_DB` to a persistent SQLite file (default `backend/.data/events.sqlite`). Use **one process/worker**: the included development worker resumes persisted running jobs on startup. This is a small durable service, not a distributed queue or multi-machine Abaqus deployment.

Keep inventory in mock mode and connect only event jobs:

```dotenv
VITE_MOCK_MODE=true
VITE_LIVE_MOCK_MODE=false
VITE_ANALYSIS_API_BASE_URL=http://127.0.0.1:8001/api/v1
```

In the live viewer's connection settings, enter a runtime bearer token matching the server. It is stored in sessionStorage and sent in the Authorization header; tokens are not query parameters or VITE values. A deployed HTTPS frontend needs an HTTPS service origin with its CORS origin explicitly configured.

Endpoints (all bearer-authenticated):

- `POST /api/v1/analyses`: `{bridgeId,length,structure,engine:"stub",failureMode:false}` → 202 `{id,bridgeId,createdAt,status,engine}`.
- `GET /api/v1/analyses/{jobId}`: metadata, current durable sequence and progress.
- `GET /api/v1/analyses/{jobId}/events`: `text/event-stream`. `Last-Event-ID: N` (or `?after=N`) returns **only** sequence > N; an ahead-of-log sequence is 409. Each frame has `id`, `event: progress`, and JSON `data`. Heartbeat comments keep idle connections alive.
- `POST /api/v1/analyses/{jobId}/cancel`: idempotently persists a terminal cancellation and stops further production. Disconnecting or pausing client playback does not cancel a job.

Events include `jobId`, `step`, `sequence`, progress 0–1, timestamp, `type`, message and optional payload. Event payloads cover geometry parts/updates, line-mesh chunks, boundary conditions, loads, every stub increment, and result frames. SQLite commits each event before SSE clients can read it. On reconnect or replay, timestamps and payloads are read unchanged from the log. Done/failed/cancelled jobs close their streams after delivering backlog. `failureMode:true` emits a terminal failure at increment 5 and no results. Completed/cancelled/failed records are retained; the service does not silently delete history.

Run checks:

```sh
.venv/bin/python -m unittest backend.test_app -v
npm run check
```

Tests cover authentication/ownership, durable ordering, last-ID replay, invalid resume IDs, restart replay/recovery, explicit failure and idempotent cancellation. Frontend tests additionally cover UTF-8/CRLF chunk framing, reconnect/duplicates/gaps, exact scene reconstruction and real Three.js object identity across updates/rewind.

For a real solver, replace `plan_for` / the stub producer with a validated event adapter and persistent job queue. Keep sequence assignment and commits in the event store. A future Abaqus worker must execute only a fixed validated template; language-model output must never be executed as a script. Do not change the result label to finite-element without actual verified FE results and provenance.

## Supplied SB-0002 synthetic run

`POST /api/v1/analyses` with `{"bridgeId":"SB-0002","length":90,"structure":"concrete","engine":"stub"}` schedules the supplied 66-event fixture against its original `t_ms` (30.9 seconds). Other dimensions for that bridge are rejected with 422 to avoid mislabeling the fixture. Source payloads/timestamps remain in `original`; the canonical SSE envelope carries the new job ID, sequence and publication timestamp. `t_ms` controls frontend playback. Run `npm run prepare:synthetic` after editing `data/synthetic/modeling_events.json`; tests check the generated wire fixture against the original. This dataset is synthetic and is not a finite-element result.
