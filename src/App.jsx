import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowLeft,
  Box,
  Check,
  ChevronDown,
  Download,
  FileText,
  HelpCircle,
  Layers,
  List,
  Map as MapIcon,
  Plus,
  Search,
  ShieldCheck,
  TriangleAlert,
  Upload,
  X,
  SlidersHorizontal,
  RefreshCw,
  LoaderCircle,
  Radio,
  Calendar,
  Weight,
} from "lucide-react";
import Bridge3D from "./components/Bridge3D";
import Modal from "./components/Modal";
import ModelWorkspace, { Term } from "./components/ModelWorkspace";
import BuildFlow from "./components/BuildFlow";
import ReviewQueue from "./components/ReviewQueue";
import { workflows as initialWorkflows } from "./data/workflows";
import { filterBridges, exportBridges, download } from "./utils";
import { makeIfc } from "./ifc";
const BridgeMap = lazy(() => import("./components/BridgeMap"));
const labels = {
  normal: "Normal",
  inspection: "Needs inspection",
  review: "Awaiting review",
  unmodeled: "No model",
};
const symbols = { normal: "●", inspection: "▲", review: "◆", unmodeled: "□" };
function stored(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}
export default function App() {
  const [page, setPage] = useState(
      location.hash === "#explore" ? "explore" : "welcome",
    ),
    [bridges, setBridges] = useState([]),
    [loading, setLoading] = useState(true),
    [loadError, setLoadError] = useState(false),
    [attempt, setAttempt] = useState(0),
    [selectedId, setSelectedId] = useState("SB-0001"),
    [status, setStatus] = useState("all"),
    [query, setQuery] = useState(""),
    [region, setRegion] = useState("all"),
    [view, setView] = useState("map"),
    [drawer, setDrawer] = useState(false),
    [dialog, setDialog] = useState(null),
    [records, setRecords] = useState(() =>
      stored("smartbridge-reviews-v3", initialWorkflows),
    ),
    [logs, setLogs] = useState(() => stored("smartbridge-activity-v3", [])),
    [toast, setToast] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let alive = true;
    setLoading(true);
    setLoadError(false);
    fetch("/data/bridges.json", { signal: abort.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        if (!Array.isArray(data) || data.length !== 8) throw Error();
        const old = stored("smartbridge-assets-v3", null);
        if (alive) {
          setBridges(Array.isArray(old) && old.length ? old : data);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (e.name !== "AbortError" && alive) {
          setLoadError(true);
          setLoading(false);
        }
      });
    return () => {
      alive = false;
      abort.abort();
    };
  }, [attempt]);
  useEffect(() => {
    const fn = () =>
      setPage(location.hash === "#explore" ? "explore" : "welcome");
    addEventListener("hashchange", fn);
    return () => removeEventListener("hashchange", fn);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  const filtered = useMemo(
    () => filterBridges(bridges, { status, query, region }),
    [bridges, status, query, region],
  );
  const selected = bridges.find((b) => b.id === selectedId);
  const pending = records.filter((w) => w.state === "pending");
  useEffect(() => {
    if (
      page === "explore" &&
      !loading &&
      !filtered.some((b) => b.id === selectedId)
    )
      setSelectedId(filtered[0]?.id || null);
  }, [filtered, selectedId, page, loading]);
  const persist = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      setToast(
        "Changes retained for this session; browser storage is unavailable.",
      );
    }
  };
  const updateBridge = (b) =>
    setBridges((old) => {
      const next = old.map((x) => (x.id === b.id ? b : x));
      persist("smartbridge-assets-v3", next);
      return next;
    });
  const addLog = (title, detail) =>
    setLogs((old) => {
      const next = [
        {
          id: crypto.randomUUID(),
          title,
          detail,
          by: "You",
          time: new Date().toLocaleString("en-US", {
            timeZone: "America/Detroit",
          }),
        },
        ...old,
      ];
      persist("smartbridge-activity-v3", next);
      return next;
    });
  const select = (b) => {
    setSelectedId(b.id);
    setDrawer(true);
    document
      .getElementById("row-" + b.id)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const changeFilter = (value) => {
    setStatus(value);
    setQuery("");
    const rows = filterBridges(bridges, { status: value, region });
    if (!rows.some((b) => b.id === selectedId))
      setSelectedId(rows[0]?.id || null);
  };
  const enter = () => {
    location.hash = "explore";
    setPage("explore");
  };
  const home = () => {
    location.hash = "";
    setPage("welcome");
    setDialog(null);
  };
  const decide = (item, decision, note) => {
    const time = new Date().toLocaleString("en-US", {
      timeZone: "America/Detroit",
    });
    const next = records.map((w) =>
      w.id === item.id
        ? {
            ...w,
            state: decision,
            history: [
              ...w.history,
              {
                action:
                  decision === "accepted"
                    ? "Finding accepted"
                    : "Finding rejected",
                by: "You",
                date: time,
                note,
              },
            ],
          }
        : w,
    );
    setRecords(next);
    persist("smartbridge-reviews-v3", next);
    const b = bridges.find((b) => b.id === item.bridgeId);
    if (b) {
      const stillPending = next.some(
        (w) => w.bridgeId === b.id && w.state === "pending",
      );
      updateBridge({
        ...b,
        status: stillPending
          ? "review"
          : decision === "accepted"
            ? "inspection"
            : b.hasModel
              ? "normal"
              : "unmodeled",
        alerts:
          decision === "accepted"
            ? Math.max(1, b.alerts)
            : Math.max(0, b.alerts - 1),
      });
    }
    addLog(
      decision === "accepted" ? "AI finding accepted" : "AI finding rejected",
      b?.name + " · " + item.title + " · " + note,
    );
    setToast("Review decision recorded in Activity.");
  };
  const completeBuild = (result) => {
    const existing = dialog.bridge;
    const b = existing
      ? {
          ...existing,
          hasModel: true,
          status:
            existing.status === "unmodeled" ? "inspection" : existing.status,
          version: (Number(existing.version || 0) + 0.1).toFixed(1),
          sourceFiles: result.files,
          connection: result.connection,
          correction: result.note,
        }
      : {
          id: "SB-" + String(bridges.length + 1).padStart(4, "0"),
          name: result.name,
          coordinates: [-83.72, 42.29],
          status: "inspection",
          hasModel: true,
          model: result.type,
          type: {
            concrete: "Concrete girder",
            girder: "Steel girder",
            truss: "Steel truss",
            arch: "Concrete arch",
          }[result.type],
          length: 120,
          year: 2026,
          condition: null,
          inspection: null,
          load: "Not assessed",
          sensor: "Not installed",
          alerts: 0,
          version: "1.0",
          location: "Ann Arbor, Michigan · demo placement",
          source: {
            engineering: "Illustrative demo data",
            coordinates: "Demo placement, not a surveyed location",
          },
          parts: {},
          sourceFiles: result.files,
          connection: result.connection,
          correction: result.note,
          inspectionRecords: [],
        };
    if (existing) updateBridge(b);
    else
      setBridges((old) => {
        const next = [...old, b];
        persist("smartbridge-assets-v3", next);
        return next;
      });
    addLog(
      existing ? "Digital twin updated" : "Digital twin created",
      b.name + " · Sample geometry · " + result.files.length + " files",
    );
    setStatus("all");
    setQuery("");
    setRegion("all");
    setSelectedId(b.id);
    setDialog({ type: "model", bridge: b });
  };
  const activeModel = dialog?.bridge
    ? bridges.find((b) => b.id === dialog.bridge.id) || dialog.bridge
    : null;
  const openWorkflow = () => setDialog({ type: "review", pending: true });
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="app-header">
        <button className="brand" onClick={home} aria-label="SmartBridge home">
          <span className="brand-mark">
            <Bridge size={25} />
          </span>
          smartbridge<span className="brand-dot">.</span>
        </button>
        {page === "explore" ? (
          <nav aria-label="Main navigation">
            <button className="nav-active" onClick={() => setDialog(null)}>
              <MapIcon size={16} />
              Explorer
            </button>
            <button onClick={openWorkflow}>
              <ShieldCheck size={16} />
              Review<span className="nav-count">{pending.length}</span>
            </button>
            <button onClick={() => setDialog({ type: "activity" })}>
              <Activity size={16} />
              Activity
            </button>
          </nav>
        ) : (
          <span className="header-tagline">
            Bridge data. Human judgment. One workspace.
          </span>
        )}
        <div className="header-end">
          <span className="prototype-pill">Demo workspace</span>
          <button
            className="icon-btn"
            aria-label="About SmartBridge"
            onClick={() => setDialog({ type: "about" })}
          >
            <HelpCircle size={19} />
          </button>
          <span className="avatar" aria-label="Demo user">
            TJ
          </span>
        </div>
      </header>
      {page === "welcome" ? (
        <main className="landing" id="main-content">
          <div className="landing-copy">
            <div className="overline">
              <span className="eyebrow-dot" /> BRIDGE INTELLIGENCE, CONNECTED
            </div>
            <h1>
              Every bridge.
              <br />A <span>living model.</span>
            </h1>
            <p>
              Find a bridge. Explore its digital twin.
              <br />
              Build and update it with AI, on your terms.
            </p>
            <button className="btn yellow hero-cta" onClick={enter}>
              Start exploring
              <ArrowRight size={20} />
            </button>
            <div className="landing-steps">
              <span>Explore</span>
              <ArrowRight size={13} />
              <span>Inspect</span>
              <ArrowRight size={13} />
              <span>Build & review</span>
            </div>
          </div>
          <div className="landing-visual">
            <div className="visual-label">
              <i /> FROM REAL PLACES TO DIGITAL TWINS <Plus size={18} />
            </div>
            <Suspense
              fallback={
                <div className="loading-block">
                  <LoaderCircle className="spin" />
                </div>
              }
            >
              <Bridge3D model="concrete" hero />
            </Suspense>
            <div className="visual-caption">
              <strong>Explore a new perspective.</strong>
              <span>Drag to rotate the model.</span>
            </div>
            <div className="visual-coordinates">
              <span>ANN ARBOR, MICHIGAN</span>
              <span>42.2886° N &nbsp; 83.7404° W</span>
            </div>
          </div>
          <footer className="landing-footer">
            <span>
              Maize, blue, and a clearer picture of your infrastructure.
            </span>
            <span>INTERACTIVE PROTOTYPE · SAMPLE ENGINEERING DATA</span>
          </footer>
        </main>
      ) : (
        <main className="dashboard" id="main-content">
          <section className="status-bar" aria-label="Workspace summary">
            <div className="status-links">
              <button
                className={status === "all" ? "active" : ""}
                onClick={() => changeFilter("all")}
              >
                <Bridge size={17} />
                <strong>{bridges.length}</strong> bridges
              </button>
              <span className="status-divider" />
              <button
                className={status === "models" ? "active" : ""}
                onClick={() => changeFilter("models")}
              >
                <Box size={17} />
                <strong>{bridges.filter((b) => b.hasModel).length}</strong>{" "}
                models available
              </button>
              <span className="status-divider" />
              <button
                className={
                  "review-status " + (status === "review" ? "active" : "")
                }
                onClick={() => {
                  changeFilter("review");
                  openWorkflow();
                }}
              >
                <TriangleAlert size={17} />
                <strong>{pending.length}</strong> awaiting review
              </button>
              <span className="status-divider" />
              <button
                onClick={() => setDialog({ type: "review", pending: false })}
              >
                <Layers size={17} />
                <strong>{records.length}</strong> AI workflows
              </button>
            </div>
            <button
              className="text-btn"
              onClick={() => setDialog({ type: "export" })}
            >
              <Download size={16} />
              Export
            </button>
          </section>
          <section className="workspace-controls">
            <div className="scope-controls">
              <select
                aria-label="Geographic scope"
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                  setSelectedId(null);
                }}
              >
                <option value="all">Ann Arbor · all areas</option>
                <option value="west">West Ann Arbor</option>
                <option value="east">East Ann Arbor</option>
              </select>
              <select
                aria-label="Filter bridges by status"
                value={status}
                onChange={(e) => changeFilter(e.target.value)}
              >
                <option value="all">All statuses</option>
                <option value="normal">Normal</option>
                <option value="inspection">Needs inspection</option>
                <option value="review">Awaiting review</option>
                <option value="unmodeled">No model</option>
                <option value="models">Model available</option>
              </select>
              <span className="results-count">{filtered.length} shown</span>
            </div>
            <div className="view-controls">
              <div className="segmented" aria-label="Explorer view">
                <button
                  aria-pressed={view === "map"}
                  onClick={() => setView("map")}
                >
                  <MapIcon size={16} />
                  <span>Map</span>
                </button>
                <button
                  aria-pressed={view === "split"}
                  onClick={() => setView("split")}
                >
                  <List size={16} />
                  <span>Map + list</span>
                </button>
                <button
                  aria-pressed={view === "list"}
                  onClick={() => setView("list")}
                >
                  <List size={16} />
                  <span>List</span>
                </button>
              </div>
              <button
                className="btn yellow"
                onClick={() => setDialog({ type: "build", bridge: null })}
              >
                <Plus size={17} />
                <span>New model</span>
              </button>
            </div>
          </section>
          {loading ? (
            <div className="data-loading" role="status">
              <LoaderCircle className="spin" />
              <h2>Loading your bridge inventory…</h2>
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : loadError ? (
            <div className="data-loading">
              <TriangleAlert size={30} />
              <h2>Bridge data couldn't load.</h2>
              <p>Check your connection and try again.</p>
              <button
                className="btn navy"
                onClick={() => setAttempt((n) => n + 1)}
              >
                <RefreshCw size={16} />
                Retry inventory
              </button>
            </div>
          ) : (
            <div
              className={
                "workspace " +
                (view === "split" ? "with-list " : "") +
                (view === "list" ? "list-only " : "")
              }
            >
              <section className="geographic-workspace">
                <div className="map-search">
                  <Search size={19} />
                  <input
                    type="search"
                    aria-label="Search bridges"
                    placeholder="Search a bridge or ID…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      aria-label="Clear search"
                      onClick={() => setQuery("")}
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
                <div className="geo-content">
                  {view !== "map" && (
                    <div className="bridge-list" aria-label="Bridge list">
                      <div className="list-heading">
                        BRIDGE INVENTORY <span>{filtered.length}</span>
                      </div>
                      {filtered.length ? (
                        filtered.map((b) => (
                          <button
                            key={b.id}
                            id={"row-" + b.id}
                            aria-pressed={selectedId === b.id}
                            className={
                              "bridge-row " +
                              (selectedId === b.id ? "selected" : "")
                            }
                            onClick={() => select(b)}
                          >
                            <span className={"row-status " + b.status}>
                              {symbols[b.status]}
                            </span>
                            <span className="bridge-row-text">
                              <strong>{b.name}</strong>
                              <span>
                                {b.id} · {labels[b.status]}
                              </span>
                              {view === "list" && (
                                <span>
                                  {b.condition ?? "—"}/9 · Inspected{" "}
                                  {b.inspection || "Not available"} · {b.sensor}
                                </span>
                              )}
                            </span>
                            {b.hasModel && (
                              <Box size={15} className="row-model" />
                            )}
                            <ArrowRight size={15} />
                          </button>
                        ))
                      ) : (
                        <div className="empty-inline">
                          <Search size={25} />
                          <strong>No bridges found.</strong>
                          <p>Try a different name, area, or status.</p>
                          <button
                            className="btn"
                            onClick={() => {
                              setQuery("");
                              setStatus("all");
                              setRegion("all");
                            }}
                          >
                            Reset filters
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                  {view !== "list" && (
                    <div className="map-container">
                      <Suspense
                        fallback={
                          <div className="loading-block">
                            <LoaderCircle className="spin" />
                            Loading map…
                          </div>
                        }
                      >
                        <BridgeMap
                          bridges={filtered}
                          selected={filtered.find((b) => b.id === selectedId)}
                          onSelect={select}
                          region={region}
                        />
                      </Suspense>
                      {!filtered.length && (
                        <div className="map-empty">
                          <strong>No matching bridges</strong>
                          <button
                            className="text-btn"
                            onClick={() => {
                              setQuery("");
                              setStatus("all");
                              setRegion("all");
                            }}
                          >
                            Reset filters
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </section>
              <aside
                className={"detail-panel " + (drawer ? "expanded" : "")}
                aria-label="Selected bridge details"
              >
                <button
                  className="drawer-handle"
                  aria-label={
                    drawer ? "Collapse bridge details" : "Expand bridge details"
                  }
                  aria-expanded={drawer}
                  onClick={() => setDrawer((d) => !d)}
                >
                  <span />
                  {selected?.name || "Select a bridge"}
                  <ChevronDown size={17} />
                </button>
                {selected ? (
                  <>
                    <div className="detail-scroll">
                      <div className="detail-topline">
                        <span>{selected.id}</span>
                        <Status bridge={selected} />
                      </div>
                      <h2>{selected.name}</h2>
                      <p className="bridge-location">
                        {selected.location}
                        {selected.alerts === 0 && (
                          <span className="no-alerts">
                            <Check size={12} />
                            No alerts
                          </span>
                        )}
                      </p>
                      <div className="engineering-metrics">
                        <Metric
                          label="Condition rating"
                          value={
                            selected.condition
                              ? selected.condition + " / 9"
                              : "Not assessed"
                          }
                          icon={<ShieldCheck size={15} />}
                          tone={
                            selected.condition && selected.condition <= 5
                              ? "warning"
                              : ""
                          }
                        />
                        <Metric
                          label="Last inspection"
                          value={selected.inspection || "Not available"}
                          icon={<Calendar size={15} />}
                        />
                        <Metric
                          label="Sensor status"
                          value={selected.sensor}
                          icon={<Radio size={15} />}
                          tone={
                            ["Offline", "Degraded"].includes(selected.sensor)
                              ? "warning"
                              : ""
                          }
                        />
                        <Metric
                          label="Load class"
                          value={selected.load}
                          icon={<Weight size={15} />}
                        />
                      </div>
                      {selected.alerts > 0 && (
                        <button
                          className="alert-banner"
                          onClick={() =>
                            setDialog({ type: "review", pending: false })
                          }
                        >
                          <TriangleAlert size={16} />
                          {selected.alerts} issue
                          {selected.alerts > 1 ? "s" : ""} need attention
                          <ArrowRight size={15} />
                        </button>
                      )}
                      <div className="preview-heading">
                        <h3>Digital twin</h3>
                        {selected.hasModel && (
                          <Term
                            text="LOD 300"
                            description="Design-level component geometry. This demo is illustrative and is not a certified LOD deliverable."
                          />
                        )}
                      </div>
                      {selected.hasModel ? (
                        <Suspense
                          fallback={
                            <div className="preview-loading">
                              <LoaderCircle className="spin" />
                              Loading preview…
                            </div>
                          }
                        >
                          <Bridge3D
                            model={selected.model}
                            parts={selected.parts}
                          />
                        </Suspense>
                      ) : (
                        <div className="no-model">
                          <Box size={29} />
                          <strong>No digital twin yet.</strong>
                          <span>Add data to create the first model.</span>
                        </div>
                      )}
                      <dl className="basic-info">
                        <div>
                          <dt>Structure</dt>
                          <dd>{selected.type}</dd>
                        </div>
                        <div>
                          <dt>Length</dt>
                          <dd>{selected.length} m</dd>
                        </div>
                        <div>
                          <dt>Year built</dt>
                          <dd>{selected.year}</dd>
                        </div>
                        <div>
                          <dt>
                            <Term
                              text="Model version"
                              description="A saved revision of the digital twin. Accepted edits create a new demo revision."
                            />
                          </dt>
                          <dd>
                            {selected.hasModel
                              ? "v" + selected.version
                              : "Not created"}
                          </dd>
                        </div>
                        <div>
                          <dt>Load class</dt>
                          <dd>{selected.load}</dd>
                        </div>
                      </dl>
                      <details className="source-details">
                        <summary>Data provenance</summary>
                        <p>
                          Coordinates:{" "}
                          <a
                            href={selected.source.coordinates}
                            target="_blank"
                            rel="noreferrer"
                          >
                            OpenStreetMap ↗
                          </a>
                        </p>
                        <p>
                          Engineering indicators and geometry are sample data,
                          not verified inspection results.
                        </p>
                        {selected.correction && (
                          <p>Modeling note: {selected.correction}</p>
                        )}
                      </details>
                    </div>
                    <div className="detail-actions">
                      <button
                        className="btn navy full"
                        onClick={() =>
                          setDialog({
                            type: selected.hasModel ? "model" : "build",
                            bridge: selected,
                          })
                        }
                      >
                        {selected.hasModel ? (
                          <Box size={17} />
                        ) : (
                          <Plus size={17} />
                        )}{" "}
                        {selected.hasModel
                          ? "Open digital twin"
                          : "Create digital twin"}
                        <ArrowRight size={17} />
                      </button>
                      <div>
                        <button
                          className="text-btn"
                          onClick={() =>
                            setDialog({ type: "inspections", bridge: selected })
                          }
                        >
                          <FileText size={15} />
                          Inspections
                        </button>
                        <button
                          className="text-btn"
                          onClick={() =>
                            setDialog({ type: "export", bridge: selected })
                          }
                        >
                          <Download size={15} />
                          Export
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="detail-empty">
                    <MapIcon size={28} />
                    <h2>Select a bridge.</h2>
                    <p>
                      Choose a map marker or a bridge in the list to view its
                      engineering data.
                    </p>
                    {view === "map" && (
                      <button className="btn" onClick={() => setView("split")}>
                        <List size={16} />
                        Show bridge list
                      </button>
                    )}
                  </div>
                )}
              </aside>
            </div>
          )}
          <footer className="workspace-footer">
            <span>
              <span className="footer-dot" /> Demo workspace · Engineering data
              is illustrative
            </span>
            <span>Geography: © OpenStreetMap contributors</span>
          </footer>
        </main>
      )}
      {dialog && (
        <Modal
          wide={["model", "review"].includes(dialog.type)}
          title={
            {
              about: "About SmartBridge",
              model: activeModel?.name,
              build: dialog.bridge?.hasModel
                ? "Update digital twin"
                : "Create digital twin",
              review: dialog.pending ? "Human review queue" : "AI workflows",
              activity: "Workspace activity",
              inspections: dialog.bridge?.name + " · inspections",
              export: "Export your data",
            }[dialog.type]
          }
          subtitle={
            dialog.type === "model"
              ? "Digital twin workspace · illustrative model"
              : dialog.type === "review"
                ? "Review evidence, record your judgment, and keep an audit trail."
                : undefined
          }
          onClose={() => setDialog(null)}
        >
          {dialog.type === "about" && (
            <div className="modal-body">
              <h3>One bridge. One next step.</h3>
              <p>
                Explore a bridge, open its digital twin, and inspect or edit a
                component with AI assistance.
              </p>
              <p>React · Tailwind · MapLibre · Three.js</p>
              <div className="notice">
                <strong>Prototype boundaries</strong>
                <p>
                  Geographic coordinates are from OpenStreetMap. Engineering
                  metrics, AI confidences, evidence, and model geometry are
                  illustrative. No live sensor feeds, reconstruction, or
                  engineering solver is connected. Files and edits stay in this
                  browser.
                </p>
              </div>
            </div>
          )}
          {dialog.type === "model" && activeModel && (
            <ModelWorkspace
              key={activeModel.id}
              bridge={activeModel}
              onChange={updateBridge}
              onUpdate={() => setDialog({ type: "build", bridge: activeModel })}
              onLog={addLog}
            />
          )}
          {dialog.type === "build" && (
            <BuildFlow
              bridge={dialog.bridge}
              onComplete={completeBuild}
              onLog={addLog}
            />
          )}
          {dialog.type === "review" && (
            <ReviewQueue
              records={records}
              bridges={bridges}
              onDecide={decide}
              initialPending={dialog.pending}
              onOpenBridge={(b) => {
                setStatus("all");
                setQuery("");
                setRegion("all");
                select(b);
                setDialog(null);
              }}
            />
          )}
          {dialog.type === "activity" && (
            <div className="modal-body">
              <p className="subtle">
                Your edits and review decisions are stored in this browser.
              </p>
              {logs.length ? (
                logs.map((log) => (
                  <article key={log.id} className="activity-entry">
                    <span>
                      <Check size={17} />
                    </span>
                    <div>
                      <h3>{log.title}</h3>
                      <p>{log.detail}</p>
                      <small>
                        {log.by} · {log.time}
                      </small>
                    </div>
                  </article>
                ))
              ) : (
                <div className="empty-inline">
                  <Activity size={30} />
                  <h3>No activity yet.</h3>
                  <p>
                    Review an AI finding or edit a model to start the audit
                    trail.
                  </p>
                  <button className="btn" onClick={openWorkflow}>
                    Open review queue
                  </button>
                </div>
              )}
            </div>
          )}
          {dialog.type === "inspections" && (
            <div className="modal-body">
              <div className="notice">
                Sample inspection records · not official bridge inspection
                documentation
              </div>
              {dialog.bridge.inspectionRecords?.length ? (
                dialog.bridge.inspectionRecords.map((r, i) => (
                  <article className="inspection-record" key={i}>
                    <Calendar size={19} />
                    <div>
                      <h3>{r.title}</h3>
                      <p>
                        {r.date} · {r.result}
                      </p>
                      <p>Load classification: {dialog.bridge.load}</p>
                    </div>
                  </article>
                ))
              ) : (
                <div className="empty-inline">
                  <FileText size={26} />
                  <h3>No inspection records.</h3>
                  <p>Add inspection data when connecting a real data source.</p>
                </div>
              )}
              <button
                className="btn full"
                onClick={() =>
                  setDialog({ type: "build", bridge: dialog.bridge })
                }
              >
                <Upload size={16} />
                Add inspection data
              </button>
            </div>
          )}
          {dialog.type === "export" && (
            <div className="modal-body export-body">
              <p>
                {dialog.bridge
                  ? dialog.bridge.name
                  : `${filtered.length} bridges in the current view`}
              </p>
              <button
                className="export-option"
                onClick={() => {
                  exportBridges(
                    dialog.bridge ? [dialog.bridge] : filtered,
                    "csv",
                  );
                  setToast("CSV exported.");
                }}
              >
                <FileText />
                <span>
                  <strong>CSV</strong>
                  <small>Bridge attributes and engineering indicators</small>
                </span>
                <Download size={18} />
              </button>
              <button
                className="export-option"
                onClick={() => {
                  exportBridges(
                    dialog.bridge ? [dialog.bridge] : filtered,
                    "geojson",
                  );
                  setToast("GeoJSON exported.");
                }}
              >
                <MapIcon />
                <span>
                  <strong>GeoJSON</strong>
                  <small>Coordinates and bridge attributes for GIS</small>
                </span>
                <Download size={18} />
              </button>
              {dialog.bridge?.hasModel && (
                <>
                  <button
                    className="export-option"
                    onClick={() => {
                      download(
                        makeIfc(dialog.bridge),
                        "smartbridge-demo.ifc",
                        "application/x-step",
                      );
                      setToast(
                        "Simplified IFC4 coordination geometry exported.",
                      );
                    }}
                  >
                    <Box />
                    <span>
                      <strong>IFC4 · simplified geometry</strong>
                      <small>
                        Deck and supports · illustrative coordination solids
                      </small>
                    </span>
                    <Download size={18} />
                  </button>
                  <a
                    className="export-option"
                    href={"/models/" + dialog.bridge.model + ".glb"}
                    download
                  >
                    <Box />
                    <span>
                      <strong>glTF / GLB · base geometry</strong>
                      <small>
                        Original illustrative 3D asset · edits are in parameter
                        export
                      </small>
                    </span>
                    <Download size={18} />
                  </a>
                </>
              )}
              <p className="small-note">
                Exports include sample data. IFC4 contains simplified proxy
                solids, not an as-built model or a certified engineering
                deliverable.
              </p>
            </div>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}
    </>
  );
}
function Status({ bridge }) {
  return (
    <span className={"status-badge " + bridge.status}>
      <i>{symbols[bridge.status]}</i>
      {labels[bridge.status]}
    </span>
  );
}
function Metric({ label, value, icon, tone = "" }) {
  return (
    <div className={"engineering-metric " + tone}>
      <span>
        {icon}
        {label}
      </span>
      <strong>{value}</strong>
    </div>
  );
}

function Bridge({ size = 24, ...props }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      {...props}
    >
      <path d="M3 19V6m18 13V6M3 9c5 9 13 9 18 0M2 19h20M7 14v5m5-3v3m5-5v5" />
    </svg>
  );
}
