import { useLanguage } from "../design/Language";
import { useLocation } from "./useLocation";
import { accuracyArea } from "./location";
import "./location.css";
import React, { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import workerURL from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
maplibregl.setWorkerUrl(workerURL);
import { type Map as LibreMap, type Marker as LibreMarker } from "maplibre-gl";
import type { Bridge } from "../api/schema";
export type BridgeMapProps = {
  bridges: Bridge[];
  selected: Bridge | undefined;
  onSelect: (bridge: Bridge) => void;
  region: string;
  forceState?: string | null;
  networkOffline?: boolean;
  onStateRetry?: () => void;
};
import "maplibre-gl/dist/maplibre-gl.css";
import {
  LoaderCircle,
  TriangleAlert,
  LocateFixed,
  RefreshCw,
  Navigation,
  X,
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
}: BridgeMapProps) {
  const { locale, localize, t } = useLanguage();
  const geo = useLocation();
  const [following, setFollowing] = useState(false);
  const followingRef = useRef(following);
  followingRef.current = following;
  const userMarker = useRef<LibreMarker | null>(null);
  const host = useRef<HTMLDivElement>(null),
    map = useRef<LibreMap | null>(null),
    markers = useRef<LibreMarker[]>([]),
    select = useRef(onSelect),
    data = useRef(bridges),
    [state, setState] = useState<"loading" | "ready" | "error">("loading"),
    [attempt, setAttempt] = useState(0);
  select.current = onSelect;
  data.current = bridges;
  useEffect(() => {
    let m: LibreMap | undefined,
      alive = true;
    setState("loading");
    const timeout = setTimeout(() => {
      if (alive) setState((s) => (s === "loading" ? "error" : s));
    }, 14000);
    try {
      m = new maplibregl.Map({
        container: host.current!,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [-83.725, 42.289],
        zoom: 12.5,
        attributionControl: { compact: true },
        canvasContextAttributes: { antialias: true },
        maxZoom: 18,
      });
      map.current = m;
      m.on("dragstart", () => setFollowing(false));
      m.on("zoomstart", (e) => {
        if (e.originalEvent) setFollowing(false);
      });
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
        if (alive && m?.isStyleLoaded()) {
          setState("ready");
          clearTimeout(timeout);
        }
      });
      m.on("error", () => {
        if (alive) setState("error");
      });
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
      userMarker.current?.remove();
      userMarker.current = null;
      m?.remove();
      map.current = null;
    };
  }, [attempt]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.getCanvas().setAttribute("aria-label", t("桥梁地图。可使用键盘浏览桥梁列表。"));
    const controlLabels = {
      ".maplibregl-ctrl-zoom-in": "放大",
      ".maplibregl-ctrl-zoom-out": "缩小",
      ".maplibregl-ctrl-attrib-button": "切换地图署名",
    };
    for (const [selector, label] of Object.entries(controlLabels)) {
      const control = m.getContainer().querySelector(selector);
      control?.setAttribute("aria-label", t(label));
      control?.setAttribute("title", t(label));
    }
  }, [attempt, state, t]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    markers.current.forEach((x) => x.remove());
    markers.current = bridges.map((b) => {
      const el = document.createElement("button");
      el.className =
        "map-pin " + b.status + (selected?.id === b.id ? " selected" : "");
      el.textContent = symbols[b.status];
      el.title = localize(b.name);
      el.setAttribute(
        "aria-label",
        [localize(b.name), t({ normal: "正常", inspection: "待检查", review: "待审核", unmodeled: "暂无模型" }[b.status])].join(locale === "en" ? ", " : "，"),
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
  }, [bridges, selected?.id, attempt, state, locale, localize, t]);
  useEffect(() => {
    if (!map.current || !selected) return;
    setFollowing(false);
    map.current.flyTo({
      center: selected.coordinates,
      zoom: 14,
      duration: 650,
      essential: false,
    });
  }, [selected?.id, attempt]);
  useEffect(() => {
    setFollowing(false);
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
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!geo.fix) {
      userMarker.current?.remove();
      userMarker.current = null;
      if (m.getLayer("user-accuracy-line")) m.removeLayer("user-accuracy-line");
      if (m.getLayer("user-accuracy-fill")) m.removeLayer("user-accuracy-fill");
      if (m.getSource("user-accuracy")) m.removeSource("user-accuracy");
      return;
    }
    if (!userMarker.current) {
      const point = document.createElement("div");
      point.className = "sb-user-position";
      point.setAttribute("role", "img");
      point.setAttribute("aria-label", "我的实时位置");
      point.title = "我的实时位置";
      userMarker.current = new maplibregl.Marker({ element: point })
        .setLngLat([geo.fix.longitude, geo.fix.latitude])
        .addTo(m);
    } else userMarker.current.setLngLat([geo.fix.longitude, geo.fix.latitude]);
    if (m.isStyleLoaded()) {
      const area = accuracyArea(geo.fix);
      const source = m.getSource("user-accuracy") as
        | maplibregl.GeoJSONSource
        | undefined;
      if (source) source.setData(area);
      else {
        m.addSource("user-accuracy", { type: "geojson", data: area });
        m.addLayer({
          id: "user-accuracy-fill",
          type: "fill",
          source: "user-accuracy",
          paint: { "fill-color": "#2876e2", "fill-opacity": 0.13 },
        });
        m.addLayer({
          id: "user-accuracy-line",
          type: "line",
          source: "user-accuracy",
          paint: {
            "line-color": "#2876e2",
            "line-width": 1,
            "line-opacity": 0.55,
          },
        });
      }
    }
    if (followingRef.current)
      m.easeTo({
        center: [geo.fix.longitude, geo.fix.latitude],
        zoom: Math.min(
          16,
          Math.max(10, 16 - Math.log2(Math.max(1, geo.fix.accuracy / 100))),
        ),
        duration: 650,
      });
  }, [geo.fix, attempt, state]);
  const locate = () => {
    setFollowing(true);
    if (geo.status === "tracking" && geo.fix) {
      map.current?.easeTo({
        center: [geo.fix.longitude, geo.fix.latitude],
        zoom: 15,
        duration: 650,
      });
    } else geo.start();
  };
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
              <strong>{t("正在加载地图…")}</strong>
              <span>{t("连接期间仍可浏览桥梁列表。")}</span>
            </>
          ) : (
            <>
              <TriangleAlert size={26} />
              <strong>
                {networkOffline
                  ? t("离线时无法加载底图。")
                  : t("无法连接地图服务。")}
              </strong>
              <span>{t("请浏览桥梁列表，或重试。")}</span>
              <button
                className="btn"
                onClick={() => {
                  onStateRetry?.();
                  setAttempt((n) => n + 1);
                }}
              >
                <RefreshCw size={16} />
                {t("重新加载地图")}</button>
            </>
          )}
        </div>
      )}
      <div className="sb-location-tools">
        <button
          className={
            "sb-locate-button " + (geo.status === "tracking" ? "active" : "")
          }
          onClick={locate}
          disabled={geo.status === "locating"}
          aria-label={
            geo.status === "locating"
              ? t("正在定位")
              : geo.status === "tracking"
                ? t("返回我的位置")
                : t("定位到我")
          }
          title={t("允许定位后，实时更新当前位置")}
        >
          {geo.status === "locating" ? (
            <LoaderCircle size={17} className="spin" />
          ) : (
            <Navigation size={17} />
          )}
          <span>
            {geo.status === "locating"
              ? t("正在定位…")
              : geo.status === "tracking"
                ? following
                  ? t("正在跟随")
                  : t("返回我的位置")
                : t("定位到我")}
          </span>
        </button>
        {(geo.status === "tracking" || geo.status === "locating") && (
          <button
            className="sb-location-stop"
            onClick={() => {
              geo.stop();
              setFollowing(false);
            }}
            aria-label={t("停止定位")}
            title={t("停止定位")}
          >
            <X size={17} />
          </button>
        )}
      </div>
      {geo.status === "error" && (
        <div className="sb-location-message error" role="alert">
          <span>{t(geo.message)}</span>
          <button onClick={locate}>{t("重试")}</button>
          <button onClick={geo.stop} aria-label={t("关闭定位提示")}>
            <X size={16} />
          </button>
        </div>
      )}
      {geo.status === "tracking" && geo.fix && (
        <div className="sb-location-message" role="status">
          <i />
          <span>
            {t("实时位置 · 精度约 ±")}{geo.fix.accuracy >= 1000
              ? (geo.fix.accuracy / 1000).toFixed(1) + " km"
              : Math.ceil(geo.fix.accuracy) + " m"}
            <small>{t("位置不保存到平台 · 拖动地图可暂停跟随")}</small>
          </span>
        </div>
      )}
      <button
        className="recenter"
        aria-label={t("缩放至全部桥梁")}
        onClick={() => {
          if (!map.current) return;
          setFollowing(false);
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
      <div className="map-legend" aria-label={t("地图标记图例")}>
        {Object.entries({
          normal: "正常",
          inspection: "待检查",
          review: "待审核",
          unmodeled: "暂无模型",
        }).map(([key, label]) => (
          <span key={key}>
            <i className={key}>{symbols[key as keyof typeof symbols]}</i>
            {t(label)}
          </span>
        ))}
      </div>
    </div>
  );
}
