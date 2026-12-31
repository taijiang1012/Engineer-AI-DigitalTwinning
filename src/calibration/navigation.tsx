import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { useLanguage } from "../design/Language";
import { isPreview, siteOrigin } from "../setup/connector";
import seed from "../api/seed.json";
import { findProject } from "../projects/store";

// A project link is navigation context only. It never selects an INP or supplies measurements.
export function useCalibrationOrigin() {
  const [query] = useSearchParams();
  const id = query.get("project");
  const project = useMemo(() => id ? findProject(id) ?? seed.find((row) => row.id === id) : undefined, [id]);
  return {
    project,
    fromUnknown: !!id && !project,
    suffix: project ? "?project=" + encodeURIComponent(project.id) : "",
    back: project ? "/modeling/" + encodeURIComponent(project.id) : "/projects",
  };
}

export function HelperNotice({ page }: { page: "advisor" | "calibration" }) {
  const en = useLanguage().locale === "en";
  if (location.origin === siteOrigin) return null;
  if (isPreview) return (
    <p className="it-muted">
      {en ? "To pair the local helper, run " : "如需连接本机助手，在项目目录运行 "}
      <code>npm run helper:preview</code>
      {en ? " in the project directory, then click Pair." : "，然后点击授权。"}
    </p>
  );
  return (
    <p className="it-muted">
      {en ? "The standard helper accepts connections only from the hosted site. " : "标准助手只接受正式站点的连接。"}
      <a href={siteOrigin + "/#/" + page} target="_blank" rel="noopener noreferrer">
        {en ? "Open hosted site" : "在正式站点打开"} ↗
      </a>
    </p>
  );
}
