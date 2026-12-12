import { LanguagePicker, useLanguage } from "./Language";
import React, { createContext, useContext, useEffect, useState } from "react";
import { Sun, Moon } from "lucide-react";
import "./theme.css";
const Context = createContext({ dark: true, toggle: () => {} });
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("smartbridge.theme") !== "light";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    try {
      localStorage.setItem("smartbridge.theme", dark ? "dark" : "light");
    } catch {}
  }, [dark]);
  return (
    <Context.Provider value={{ dark, toggle: () => setDark((v) => !v) }}>
      {children}
    </Context.Provider>
  );
}
export function useTheme() {
  return useContext(Context);
}
export function HeaderControls() {
  const { t } = useLanguage();
  const { dark, toggle } = useContext(Context);
  return (
    <>
      <LanguagePicker />
      <button
        className="sb-theme-button"
        onClick={toggle}
        aria-label={dark ? t("切换浅色主题") : t("切换深色主题")}
        title={dark ? t("切换浅色主题") : t("切换深色主题")}
      >
        {dark ? <Sun size={19} /> : <Moon size={19} />}
      </button>
    </>
  );
}
