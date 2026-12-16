import { useState } from "react";
import { Layers, Menu, X } from "lucide-react";
import { NavLink } from "react-router-dom";
import { siteName, useLanguage } from "./Language";
import { HeaderControls } from "./Theme";

export default function WorkbenchHeader() {
  const { t, locale } = useLanguage();
  const [open, setOpen] = useState(false);
  return <header className="wb-header" onKeyDown={e => {
    if (e.key === "Escape" && open) {
      setOpen(false);
      document.getElementById("wb-menu")?.focus();
    }
  }}>
    <div className="wb-container wb-header-inner">
      <NavLink end to="/" className="wb-brand"><span className="sb-brand-mark"><Layers size={20}/></span><span>{siteName}</span></NavLink>
      <div className="wb-subtitle">{t("结构分析与工程决策")}<small>{t("人机协作工程工作台")}</small></div>
      <button id="wb-menu" aria-controls="wb-links" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X/> : <Menu/>}{locale === "en" ? "Menu" : "菜单"}
      </button>
      <nav id="wb-links" data-open={open} onClick={()=>setOpen(false)}>
        <NavLink to="/workbench">{t("建模工作台")}</NavLink>
        <NavLink to="/cobuild">{t("AI 协同建模")}</NavLink>
        <NavLink to="/projects">{t("工程任务")}</NavLink>
        <NavLink to="/setup">{t("一键部署")}</NavLink>
        <NavLink to="/overview">{t("桥梁地图")}</NavLink>
      </nav>
      <div className="wb-controls"><HeaderControls/></div>
    </div>
  </header>;
}
