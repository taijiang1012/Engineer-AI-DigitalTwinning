import React, { useState, useEffect } from "react";
import {
  Upload,
  ArrowRight,
  Pause,
  Play,
  Check,
  File,
  TriangleAlert,
} from "lucide-react";
import Bridge3D from "./Bridge3D";
export default function BuildFlow({ bridge, onComplete, onLog }) {
  const [step, setStep] = useState("upload"),
    [files, setFiles] = useState([]),
    [progress, setProgress] = useState(0),
    [paused, setPaused] = useState(false),
    [reviewed, setReviewed] = useState(false),
    [connection, setConnection] = useState(""),
    [note, setNote] = useState(""),
    [notice, setNotice] = useState(""),
    [name, setName] = useState(bridge?.name || ""),
    [type, setType] = useState(bridge?.model || "concrete");
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (step !== "build" || paused) return;
    const timer = setInterval(
      () => setProgress((p) => Math.min(100, p + 4)),
      440,
    );
    return () => clearInterval(timer);
  }, [step, paused]);
  useEffect(() => {
    if (progress >= 44 && !reviewed && step === "build") {
      setPaused(true);
      setStep("review");
    }
    if (progress === 100 && step === "build") {
      setStep("done");
      setResult({
        name,
        type,
        connection,
        note,
        files: files.map((f) => ({ name: f.name, size: f.size })),
        progress,
      });
    }
  }, [progress, reviewed, step]);
  const start = (sample) => {
    if (!sample && (!name.trim() || !files.length)) {
      setNotice("Enter a bridge name and add a file, or use sample data.");
      return;
    }
    if (!name.trim()) setName("New bridge");
    setStep("build");
    setNotice("");
  };
  return (
    <div className="build-body">
      <div className="wizard-steps">
        <span className={step === "upload" ? "current" : "done"}>
          1 · Add data
        </span>
        <i />
        <span
          className={
            ["build", "review"].includes(step)
              ? "current"
              : step === "done"
                ? "done"
                : ""
          }
        >
          2 · Build & review
        </span>
        <i />
        <span className={step === "done" ? "current" : ""}>3 · Open model</span>
      </div>
      {step === "upload" ? (
        <>
          <h3>
            {bridge?.hasModel ? "Update the model." : "Start with your data."}
          </h3>
          <p>Add photos, point clouds, drawings, or survey files.</p>
          <label htmlFor="new-name">Bridge name</label>
          <input
            id="new-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name this bridge"
          />
          {!bridge && (
            <>
              <label htmlFor="new-type">Structure type</label>
              <select
                id="new-type"
                value={type}
                onChange={(e) => setType(e.target.value)}
              >
                <option value="concrete">Concrete girder</option>
                <option value="girder">Steel girder</option>
                <option value="truss">Steel truss</option>
                <option value="arch">Concrete arch</option>
              </select>
            </>
          )}
          <label
            className="dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              setFiles((f) => [...f, ...e.dataTransfer.files]);
            }}
          >
            <Upload size={26} />
            <strong>Drop files here, or browse</strong>
            <span>Photos · LAS / PLY · IFC · CSV</span>
            <input
              type="file"
              multiple
              accept="image/*,.las,.laz,.ply,.pcd,.xyz,.ifc,.obj,.pdf,.csv,.json"
              onChange={(e) => setFiles((f) => [...f, ...e.target.files])}
            />
          </label>
          {files.length > 0 && (
            <div className="file-list">
              {files.map((f, i) => (
                <div key={i}>
                  <File size={15} />
                  <span>{f.name}</span>
                  <button
                    aria-label={"Remove " + f.name}
                    onClick={() => setFiles((v) => v.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="small-note">
            Files stay in this browser. Reconstruction is simulated.
          </p>
          {notice && (
            <p className="inline-warning" role="alert">
              {notice}
            </p>
          )}
          <button className="btn yellow full" onClick={() => start(false)}>
            Start modeling
            <ArrowRight size={17} />
          </button>
          <button className="text-btn full" onClick={() => start(true)}>
            Try a sample dataset
          </button>
        </>
      ) : step === "done" ? (
        <>
          <div className="success-icon">
            <Check />
          </div>
          <h3>Your demo model is ready.</h3>
          <p>Review the geometry, inspect a component, or add a new dataset.</p>
          <Bridge3D model={type} />
          <p className="small-note">
            Illustrative geometry, not reconstruction from the uploaded files.
          </p>
          <button className="btn navy full" onClick={() => onComplete(result)}>
            Open digital twin
            <ArrowRight size={17} />
          </button>
        </>
      ) : (
        <>
          <h3>
            {step === "review"
              ? "Human input needed."
              : paused
                ? "Modeling paused."
                : "Building your digital twin."}
          </h3>
          <Bridge3D model={type} />
          <div className="progress-label">
            <strong>
              {step === "review"
                ? "Confirm the pier connection"
                : paused
                  ? "Paused for your correction"
                  : [
                      "Aligning data",
                      "Reconstructing geometry",
                      "Segmenting components",
                      "Checking parameters",
                      "Assembling model",
                    ][Math.min(4, Math.floor(progress / 20))]}
            </strong>
            <span>{progress}%</span>
          </div>
          <div className="progress">
            <span style={{ width: progress + "%" }} />
          </div>
          {step === "review" ? (
            <div className="human-review">
              <h4>
                <TriangleAlert size={18} /> Connection type is unclear.
              </h4>
              <p>
                Sample scan confidence: 68%. The bearing is partly occluded in
                sample region P2.
              </p>
              <label htmlFor="connection">Confirm the connection</label>
              <select
                id="connection"
                value={connection}
                onChange={(e) => setConnection(e.target.value)}
              >
                <option value="">Choose a connection…</option>
                <option>Elastomeric bearing</option>
                <option>Fixed connection</option>
                <option>Sliding bearing</option>
              </select>
              <button
                className="btn yellow full"
                disabled={!connection}
                onClick={() => {
                  setReviewed(true);
                  setPaused(false);
                  setStep("build");
                  onLog(
                    "Confirmed modeling assumption",
                    name + " · " + connection,
                  );
                }}
              >
                Confirm & continue
                <ArrowRight size={16} />
              </button>
              <p className="small-note">
                Simulated checkpoint; not an analysis of uploaded files.
              </p>
            </div>
          ) : (
            <>
              <button className="btn full" onClick={() => setPaused((p) => !p)}>
                {paused ? <Play size={16} /> : <Pause size={16} />}{" "}
                {paused ? "Resume modeling" : "Pause modeling"}
              </button>
              {paused && (
                <>
                  <label htmlFor="correction">Correction note</label>
                  <textarea
                    id="correction"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Describe the detail to correct…"
                  />
                  <p className="small-note">
                    Notes are retained in the model history. Demo geometry is
                    not automatically rebuilt.
                  </p>
                </>
              )}
            </>
          )}
          <p className="small-note">
            Closing this dialog ends this unsaved demo run.
          </p>
        </>
      )}
    </div>
  );
}
