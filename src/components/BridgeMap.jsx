import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  LoaderCircle,
  TriangleAlert,
  LocateFixed,
  RefreshCw,
} from "lucide-react";
const symbols = { normal: "●", inspection: "▲", review: "◆", unmodeled: "□" };
export default function BridgeMap({
  bridges,
  selected,
  onSelect,
  region,
  forceState = null,
  networkOffline = false,
  onStateRetry,
}) {
  const host = useRef(),
    map = useRef(),
    markers = useRef([]),
    select = useRef(onSelect),
    data = useRef(bridges),
    [state, setState] = useState("loading"),
    [attempt, setAttempt] = useState(0);
  select.current = onSelect;
  data.current = bridges;
  useEffect(() => {
    let m,
      alive = true;
    setState("loading");
    const timeout = setTimeout(() => {
      if (alive) setState((s) => (s === "loading" ? "error" : s));
    }, 14000);
    try {
      m = new maplibregl.Map({
        container: host.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [-83.725, 42.289],
        zoom: 12.5,
        attributionControl: { compact: true },
        canvasContextAttributes: { antialias: true },
        maxZoom: 18,
      });
      map.current = m;
      m.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "bottom-right",
      );
      m.on("load", () => {
        if (alive) {
          setState("ready");
          clearTimeout(timeout);
        }
      });
      m.on("idle", () => {
        if (alive && m.isStyleLoaded()) {
          setState("ready");
          clearTimeout(timeout);
        }
      });
      m.on("error", () => {
        if (alive) setState("error");
      });
      m.getCanvas().setAttribute(
        "aria-label",
        "Bridge map. Use the bridge list for keyboard navigation.",
      );
      m.on("webglcontextlost", () => {
        if (alive) setState("error");
      });
    } catch {
      setState("error");
    }
    return () => {
      alive = false;
      clearTimeout(timeout);
      markers.current.forEach((x) => x.remove());
      markers.current = [];
      m?.remove();
      map.current = null;
    };
  }, [attempt]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    markers.current.forEach((x) => x.remove());
    markers.current = bridges.map((b) => {
      const el = document.createElement("button");
      el.className =
        "map-pin " + b.status + (selected?.id === b.id ? " selected" : "");
      el.textContent = symbols[b.status];
      el.title = b.name;
      el.setAttribute(
        "aria-label",
        `${b.name}, ${{ normal: "normal", inspection: "inspection needed", review: "awaiting review", unmodeled: "no model" }[b.status]}`,
      );
      el.setAttribute("aria-pressed", String(selected?.id === b.id));
      el.onclick = () => select.current(b);
      return new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat(b.coordinates)
        .addTo(m);
    });
    return () => {
      markers.current.forEach((x) => x.remove());
      markers.current = [];
    };
  }, [bridges, selected?.id, attempt, state]);
  useEffect(() => {
    if (!map.current || !selected) return;
    map.current.flyTo({
      center: selected.coordinates,
      zoom: 14,
      duration: 650,
      essential: false,
    });
  }, [selected?.id, attempt]);
  useEffect(() => {
    map.current?.easeTo({
      center:
        region === "west"
          ? [-83.75, 42.301]
          : region === "east"
            ? [-83.69, 42.278]
            : [-83.725, 42.289],
      zoom: region === "all" ? 12.5 : 13,
      duration: 600,
    });
  }, [region]);
  return (
    <div className="map-view">
      <div ref={host} className="map-host" />
      {(forceState || networkOffline || state !== "ready") && (
        <div
          className={
            "map-state " + (networkOffline ? "offline" : forceState || state)
          }
          role="status"
        >
          {!forceState && !networkOffline && state === "loading" ? (
            <>
              <LoaderCircle className="spin" size={24} />
              <strong>Loading the map…</strong>
              <span>Your bridge list is available while we connect.</span>
            </>
          ) : (
            <>
              <TriangleAlert size={26} />
              <strong>
                {networkOffline
                  ? "Basemap unavailable offline."
                  : "The map couldn't connect."}
              </strong>
              <span>Use the list to explore bridges, or retry.</span>
              <button
                className="btn"
                onClick={() => {
                  onStateRetry?.();
                  setAttempt((n) => n + 1);
                }}
              >
                <RefreshCw size={16} />
                Retry map
              </button>
            </>
          )}
        </div>
      )}
      <button
        className="recenter"
        aria-label="Fit bridges in view"
        onClick={() => {
          if (!map.current) return;
          const rows = data.current;
          if (rows.length) {
            const bounds = new maplibregl.LngLatBounds();
            rows.forEach((b) => bounds.extend(b.coordinates));
            map.current.fitBounds(bounds, {
              padding: 75,
              maxZoom: 14,
              duration: 500,
            });
          }
        }}
      >
        <LocateFixed size={18} />
      </button>
      <div className="map-legend" aria-label="Map marker legend">
        {Object.entries({
          normal: "Normal",
          inspection: "Inspect",
          review: "Review",
          unmodeled: "No model",
        }).map(([key, label]) => (
          <span key={key}>
            <i className={key}>{symbols[key]}</i>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
