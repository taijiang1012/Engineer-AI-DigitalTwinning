import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Languages } from "lucide-react";
import { chinese, replayChinese } from "./chinese";
import { translateEnglish } from "./messages";

type Language = "zh-CN" | "en";
const storageKey = "smartbridge.language";
export const siteName = "Engineer-AI-DigitalTwinning";

function browserLanguage(): Language {
  // First visit with no saved choice: follow the browser. Chinese browsers get
  // Chinese; everyone else (most reviewers) gets English.
  const preferred = typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language];
  return preferred.some((tag) => tag?.toLowerCase().startsWith("zh")) ? "zh-CN" : "en";
}

function initialLanguage(): Language {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // Storage blocked: fall through to the browser preference.
  }
  return browserLanguage();
}

function languageStrings(locale: Language) {
  return {
    locale,
    t: (value: string) => locale === "en" ? translateEnglish(value) : value,
    localize: (value: string) => locale === "en" ? translateEnglish(value) : chinese(value),
    replay: (value: string) => locale === "en" ? translateEnglish(value) : replayChinese(value),
    formatMessage: (pattern: string, ...values: unknown[]) => {
      const template = locale === "en" ? translateEnglish(pattern) : pattern;
      // Inserted values (component names, field labels, units) are often Chinese
      // data strings too, so translate them as well in English mode.
      const fill = (value: unknown) => locale === "en" ? translateEnglish(String(value)) : String(value);
      return template.replace(/\{(\d+)\}/g, (match, index) =>
        Number(index) < values.length ? fill(values[Number(index)]) : match);
    },
  };
}

const LanguageContext = createContext({
  ...languageStrings("zh-CN"),
  setLocale: (_language: Language) => {},
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(initialLanguage);
  const strings = useMemo(() => languageStrings(locale), [locale]);
  const context = useMemo(() => ({ ...strings, setLocale }), [strings]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = siteName;
    try {
      localStorage.setItem(storageKey, locale);
    } catch {
      // The selection still applies for the current page when storage is blocked.
    }
  }, [locale, strings]);

  return <LanguageContext.Provider value={context}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  return useContext(LanguageContext);
}

export function LanguagePicker() {
  const { locale, setLocale, t } = useLanguage();
  return (
    <div className="sb-language">
      <Languages size={16} aria-hidden="true" />
      <select className="sb-language-control" aria-label={t("界面语言")} value={locale}
        onChange={(event) => setLocale(event.target.value === "en" ? "en" : "zh-CN")}>
        <option lang="zh-CN" value="zh-CN">中文</option>
        <option lang="en" value="en">English</option>
      </select>
    </div>
  );
}
