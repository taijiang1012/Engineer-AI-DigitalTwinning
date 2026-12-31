import { useEffect, useRef, useState } from "react";
import { Layers, Menu, X } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { siteName, useLanguage } from "./Language";
import { HeaderControls } from "./Theme";

export default function WorkbenchHeader() {
  const { locale } = useLanguage();
  const { pathname } = useLocation();
  const en = locale === "en";
  const [open, setOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const inWorkspace =
    pathname === "/projects" ||
    pathname.startsWith("/projects/") ||
    pathname.startsWith("/modeling/");

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const closeMenu = () => setOpen(false);

  return (
    <header
      className="wb-header"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          menuButtonRef.current?.focus();
        }
      }}
    >
      <div className="wb-container wb-header-inner">
        <NavLink end to="/" className="wb-brand" onClick={closeMenu}>
          <span className="sb-brand-mark">
            <Layers size={20} aria-hidden="true" />
          </span>
          <span>{siteName}</span>
        </NavLink>
        <button
          ref={menuButtonRef}
          type="button"
          id="wb-menu"
          aria-controls="wb-links"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          {en ? "Menu" : "菜单"}
        </button>
        <nav id="wb-links" aria-label={en ? "Primary" : "主导航"} data-open={open}>
          <NavLink end to="/" onClick={closeMenu}>
            {en ? "Home" : "首页"}
          </NavLink>
          <NavLink
            to="/projects"
            onClick={closeMenu}
            aria-current={inWorkspace ? "page" : undefined}
          >
            {en ? "Workbench" : "建模工作台"}
          </NavLink>
          <NavLink to="/examples" onClick={closeMenu}>
            {en ? "Examples" : "实例"}
          </NavLink>
        </nav>
        <div className="wb-controls">
          <HeaderControls />
        </div>
      </div>
    </header>
  );
}
