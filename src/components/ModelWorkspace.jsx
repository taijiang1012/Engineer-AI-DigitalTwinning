import React, { useEffect, useRef, useState } from "react";
import {
  MousePointer2,
  Sparkles,
  ArrowLeft,
  ArrowRight,
  Check,
  Upload,
  Download,
  Info,
} from "lucide-react";
import Bridge3D from "./Bridge3D";
import { validateChange, download } from "../utils";
export default function ModelWorkspace({ bridge, onChange, onUpdate, onLog }) {
  const [part, setPart] = useState(null),
    [edit, setEdit] = useState(false),
    [prompt, setPrompt] = useState(""),
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState(null);
  const alive = useRef(true);
  const generation = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => (alive.current = false);
  }, []);
  const parts =
    bridge.model === "truss"
      ? [
          "Deck slab",
          "Support piers",
          "Truss chords",
          "Truss diagonals",
          "Safety railings",
        ]
      : bridge.model === "arch"
        ? ["Deck slab", "Arch girders", "Support piers", "Safety railings"]
        : ["Deck slab", "Main girders", "Support piers", "Safety railings"];
  const p = bridge.parts?.[part] || {
    thickness:
      part === "Deck slab" ? 250 : part === "Support piers" ? 800 : 350,
    material:
      part === "Safety railings" ||
      bridge.model === "girder" ||
      bridge.model === "truss"
        ? "S355 steel"
        : "C40 concrete",
  };
  const pick = (v) => {
    generation.current++;
    setBusy(false);
    setPart(v);
    setEdit(false);
    setFeedback(null);
    setPrompt("");
  };
  const run = async () => {
    if (!prompt.trim()) return;
    const change = validateChange(prompt);
    if (change.error) {
      setFeedback({ error: change.error });
      return;
    }
    const gen = generation.current,
      asset = bridge,
      current = part;
    setBusy(true);
    setFeedback(null);
    await new Promise((r) => setTimeout(r, 750));
    if (!alive.current || gen !== generation.current) return;
    const next = {
      ...p,
      ...Object.fromEntries(
        Object.entries(change).filter(([, v]) => v !== undefined),
      ),
    };
    onChange({
      ...asset,
      version: (Number(asset.version || 1) + 0.1).toFixed(1),
      parts: { ...asset.parts, [current]: next },
    });
    onLog(
      "AI parameter edit",
      asset.name +
        " · " +
        current +
        " · " +
        next.thickness +
        " mm / " +
        next.material,
    );
    setFeedback({
      ok: `${current} updated.`,
      detail: `${next.thickness} mm · ${next.material}`,
    });
    setBusy(false);
  };
  return (
    <>
      <div className="model-workspace">
        <section className="model-main">
          <div className="model-topline">
            <span>
              v{bridge.version}{" "}
              <Term
                text="Model version"
                description="A saved revision of the digital twin. Each accepted parameter edit increments the demo revision."
              />
            </span>
            <span>
              glTF 2.0 ·{" "}
              <Term
                text="LOD 300"
                description="Level of Development 300 describes approximate design-level component geometry. This illustrative demo is not a certified LOD 300 deliverable."
              />
            </span>
          </div>
          <Bridge3D
            model={bridge.model}
            large
            onSelect={pick}
            selectedPart={part}
            parts={bridge.parts}
          />
          <p className="viewer-guide">
            Drag to orbit · Scroll to zoom · Select a component to inspect
          </p>
        </section>
        <aside className="model-inspector">
          {!part ? (
            <>
              <div className="side-symbol">
                <MousePointer2 />
              </div>
              <h3>Choose a component.</h3>
              <p>Click the model, or select from the list.</p>
              <div className="component-list">
                {parts.map((name) => (
                  <button key={name} onClick={() => pick(name)}>
                    {name}
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <button
                className="text-btn back"
                onClick={() => (edit ? setEdit(false) : pick(null))}
              >
                <ArrowLeft size={15} />
                {edit ? "Component details" : "All components"}
              </button>
              <h3>{part}</h3>
              {!edit ? (
                <>
                  <dl className="metric-pair">
                    <div>
                      <dt>Material</dt>
                      <dd>{p.material}</dd>
                    </div>
                    <div>
                      <dt>Section / thickness</dt>
                      <dd>{p.thickness} mm</dd>
                    </div>
                  </dl>
                  <button
                    className="btn yellow full"
                    onClick={() => setEdit(true)}
                  >
                    <Sparkles size={16} />
                    Edit with AI
                  </button>
                  <p className="small-note">
                    Parameter edits are simulated. Deck thickness changes update
                    the 3D deck geometry.
                  </p>
                  <button
                    className="text-btn"
                    onClick={() =>
                      download(
                        JSON.stringify(
                          {
                            bridge: bridge.name,
                            parts: bridge.parts,
                            illustrative: true,
                          },
                          null,
                          2,
                        ),
                        "smartbridge-parameters.json",
                      )
                    }
                  >
                    <Download size={16} />
                    Export parameters
                  </button>
                </>
              ) : (
                <>
                  <label htmlFor="ai-prompt">Describe your change</label>
                  <textarea
                    id="ai-prompt"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Set deck thickness to 300 mm…"
                  />
                  <button
                    className="prompt-chip"
                    onClick={() => setPrompt("Set thickness to 300 mm")}
                  >
                    Try: Set thickness to 300 mm ↗
                  </button>
                  <button
                    className="btn yellow full"
                    disabled={busy || !prompt.trim()}
                    onClick={run}
                  >
                    <Sparkles size={16} />
                    {busy ? "Checking request…" : "Apply change"}
                  </button>
                  {feedback && (
                    <div
                      className={
                        "change-result " +
                        (feedback.error ? "warning" : "success")
                      }
                      role="status"
                    >
                      <strong>{feedback.error || feedback.ok}</strong>
                      {feedback.detail && <p>{feedback.detail}</p>}
                      {feedback.ok && (
                        <>
                          <p>
                            Demo range check passed. Loads, materials, and
                            structural adequacy remain unverified.
                          </p>
                          <button
                            className="btn full"
                            onClick={() => setEdit(false)}
                          >
                            Done
                            <Check size={16} />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </aside>
      </div>
      <footer className="model-bottom">
        <span>Illustrative geometry · no physical solver connected</span>
        <button className="text-btn" onClick={onUpdate}>
          <Upload size={16} />
          Update model data
        </button>
      </footer>
    </>
  );
}
export function Term({ text, description }) {
  return (
    <span
      className="term"
      tabIndex="0"
      role="note"
      aria-label={text + ": " + description}
    >
      {text}
      <Info size={12} />
      <span role="tooltip">{description}</span>
    </span>
  );
}
