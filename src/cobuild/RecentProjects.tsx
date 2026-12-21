import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useLanguage } from "../design/Language";
import { listProjects, type ProjectInfo } from "./projects";
import "./recent.css";

export default function RecentProjects({ entry = false }: { entry?: boolean }) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const [projects, set] = useState<ProjectInfo[]>([]);
  const [failed, fail] = useState(false);
  useEffect(() => {
    void listProjects().then(set, () => fail(true));
  }, []);
  if (!entry && !projects.length && !failed) return null;
  return (
    <section className="cb-recent">
      <header>
        <h2>{en ? "Co-build projects" : "协同建模项目"}</h2>
        {entry && <Link to="/cobuild">{en ? "New project" : "新建协同项目"}</Link>}
      </header>
      {failed && (
        <p role="alert">
          {en ? "Local storage unavailable. Export before leaving." : "无法访问本地存储，请离开前导出记录。"}
        </p>
      )}
      {!!projects.length && (
        <div>
          {projects.map((p) => (
            <Link key={p.id} to={"/cobuild?project=" + p.id}>
              <b>{p.name}</b>
              <span>
                {p.versions ? "V" + p.versions : en ? "In progress" : "建模中"} ·{" "}
                {new Date(p.updated).toLocaleString(locale)}
              </span>
            </Link>
          ))}
        </div>
      )}
      <p>
        {en
          ? "Saved in this browser. Export a copy before clearing site data."
          : "仅保存在当前浏览器。清理网站数据前请导出记录。"}
      </p>
    </section>
  );
}
