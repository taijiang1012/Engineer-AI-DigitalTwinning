import React, { useState } from "react";
import {
  Check,
  X,
  ChevronRight,
  FileText,
  Clock,
  ShieldCheck,
} from "lucide-react";
export default function ReviewQueue({
  records,
  bridges,
  onDecide,
  initialPending = false,
  onOpenBridge,
}) {
  const [filter, setFilter] = useState(initialPending ? "pending" : "all"),
    [active, setActive] = useState(
      records.find((w) => (initialPending ? w.state === "pending" : true))
        ?.id || records[0]?.id,
    ),
    [comment, setComment] = useState(""),
    [error, setError] = useState("");
  const rows = records.filter((r) => filter === "all" || r.state === "pending");
  const item = records.find((r) => r.id === active),
    bridge = bridges.find((b) => b.id === item?.bridgeId);
  const decide = (decision) => {
    if (!comment.trim()) {
      setError("Add a review note so the decision can be audited.");
      return;
    }
    onDecide(item, decision, comment);
    setComment("");
    setError("");
  };
  return (
    <div className="review-workspace">
      <aside className="review-list">
        <div className="review-tabs">
          <button
            aria-pressed={filter === "pending"}
            onClick={() => setFilter("pending")}
          >
            Pending ({records.filter((r) => r.state === "pending").length})
          </button>
          <button
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            All workflows
          </button>
        </div>
        {rows.length ? (
          rows.map((w) => (
            <button
              key={w.id}
              className={"review-row " + (w.id === active ? "selected" : "")}
              onClick={() => {
                setActive(w.id);
                setComment("");
                setError("");
              }}
            >
              <span className={"workflow-state " + w.state}>
                {w.state === "pending" ? (
                  <Clock size={14} />
                ) : (
                  <ShieldCheck size={14} />
                )}{" "}
                {w.state}
              </span>
              <strong>{w.title}</strong>
              <span>{bridges.find((b) => b.id === w.bridgeId)?.name}</span>
              <small>
                {w.state === "pending"
                  ? "Waiting " + w.waiting
                  : w.confidence + "% confidence"}
              </small>
            </button>
          ))
        ) : (
          <div className="empty-inline">
            <Check size={24} />
            <strong>You're all caught up.</strong>
            <p>No findings await review.</p>
          </div>
        )}
      </aside>
      <section className="review-detail">
        {item ? (
          <>
            <div className="review-title">
              <div>
                <span className="overline">{item.id} · SAMPLE WORKFLOW</span>
                <h3>{item.title}</h3>
                <button
                  className="text-btn"
                  onClick={() => onOpenBridge(bridge)}
                >
                  {bridge?.name}
                  <ChevronRight size={15} />
                </button>
              </div>
              <div
                className={
                  "confidence " + (item.confidence < 80 ? "caution" : "")
                }
              >
                <strong>{item.confidence}%</strong>
                <span>confidence</span>
              </div>
            </div>
            <div className="review-section">
              <h4>AI finding</h4>
              <p>{item.finding}</p>
              <h4>Basis & limitations</h4>
              <p>{item.basis}</p>
            </div>
            <div className="evidence">
              <div>
                <FileText size={19} />
                <strong>{item.evidence.name}</strong>
              </div>
              <p>{item.evidence.detail}</p>
              <div
                className="evidence-bars"
                aria-label={
                  "Sample " +
                  item.evidence.kind +
                  " values: " +
                  item.evidence.values.join(", ")
                }
              >
                {item.evidence.values.map((v, i) => (
                  <div key={i}>
                    <span
                      style={{
                        height:
                          12 + (v / Math.max(...item.evidence.values)) * 48,
                      }}
                    />
                    <small>{v}</small>
                  </div>
                ))}
              </div>
              <p className="small-note">
                Illustrative evidence · not an uploaded photo, scan, or live
                sensor stream.
              </p>
            </div>
            {item.state === "pending" ? (
              <div className="decision">
                <label htmlFor="review-note">Your review note</label>
                <textarea
                  id="review-note"
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Record your reasoning or follow-up…"
                />
                {error && (
                  <p role="alert" className="inline-warning">
                    {error}
                  </p>
                )}
                <div className="decision-actions">
                  <button
                    className="btn navy"
                    onClick={() => decide("accepted")}
                  >
                    <Check size={16} />
                    Accept finding
                  </button>
                  <button className="btn" onClick={() => decide("rejected")}>
                    <X size={16} />
                    Reject finding
                  </button>
                </div>
                <p className="small-note">
                  Accepting keeps the issue open for inspection. It does not
                  certify the structure.
                </p>
              </div>
            ) : (
              <div className="decision-complete">
                <ShieldCheck size={18} />{" "}
                {item.state === "completed"
                  ? "Workflow completed"
                  : `Finding ${item.state} · decision recorded`}
              </div>
            )}
            <details className="audit-details">
              <summary>Review history ({item.history.length})</summary>
              {item.history.map((h, i) => (
                <div key={i}>
                  <strong>{h.action}</strong>
                  <p>
                    {h.by} · {h.date}
                  </p>
                  {h.note && <p>{h.note}</p>}
                </div>
              ))}
            </details>
          </>
        ) : (
          <div className="empty-inline">
            Choose a workflow to review its evidence.
          </div>
        )}
      </section>
    </div>
  );
}
