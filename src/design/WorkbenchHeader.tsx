import { Boxes, Layers, Map, Rocket, Sparkles } from "lucide-react";
import { NavLink } from "react-router-dom";
import { siteName, useLanguage } from "./Language";
import { HeaderControls } from "./Theme";

export default function WorkbenchHeader() {
  const { t } = useLanguage();
  return <header className="wb-header">
    <div className="wb-container wb-header-inner">
      <NavLink end to="/" className="wb-brand"><span className="sb-brand-mark"><Layers size={20}/></span><span>{siteName}</span></NavLink>
      <div className="wb-subtitle">{t("结构分析与工程决策")}<small>{t("人机协作工程工作台")}</small></div>
      <nav>
        <NavLink to="/workbench"><Boxes size={16}/>{t("建模工作台")}</NavLink>
        <NavLink to="/cobuild"><Sparkles size={16}/>{t("AI 协同建模")}</NavLink>
        <NavLink to="/projects">{t("工程任务")}</NavLink>
        <NavLink to="/setup"><Rocket size={16}/>{t("一键部署")}</NavLink>
        <NavLink to="/overview"><Map size={16}/>{t("桥梁地图")}</NavLink>
      </nav>
      <div className="wb-controls"><HeaderControls/></div>
    </div>
  </header>;
}
