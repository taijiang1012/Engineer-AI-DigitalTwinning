import { useLanguage } from "../design/Language";
import React, {
  Component,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ErrorInfo,
} from "react";
import {
  LoaderCircle,
  TriangleAlert,
  RefreshCw,
  Info,
  X,
  Search,
  WifiOff,
} from "lucide-react";
export function StateCard({
  kind = "loading",
  title,
  description,
  onRetry,
  action,
}: {
  kind?: "loading" | "error" | "empty" | "offline";
  title: string;
  description?: string;
  onRetry?: () => void;
  action?: ReactNode;
}) {
  const { t } = useLanguage();
  const Icon =
    kind === "loading"
      ? LoaderCircle
      : kind === "empty"
        ? Search
        : kind === "offline"
          ? WifiOff
          : TriangleAlert;
  return (
    <div
      className={"p-state " + kind}
      role={kind === "error" ? "alert" : "status"}
    >
      <span className="p-state-icon">
        <Icon size={24} className={kind === "loading" ? "spin" : ""} />
      </span>
      <strong>{t(title)}</strong>
      {description && <p>{t(description)}</p>}
      {onRetry && (
        <button className="p-btn" onClick={onRetry}>
          <RefreshCw size={15} />
          {t("重试")}</button>
      )}
      {action}
    </div>
  );
}
export function Term({
  text,
  description,
}: {
  text: string;
  description: string;
}) {
  const { t } = useLanguage();
  return (
    <span
      className="p-term"
      tabIndex={0}
      role="note"
      aria-label={`${t(text)}: ${t(description)}`}
    >
      {t(text)}
      <Info size={13} />
      <span role="tooltip">{t(description)}</span>
    </span>
  );
}
export function Dialog({
  title,
  subtitle,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useLanguage();
  const ref = useRef<HTMLElement>(null),
    close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const last = document.activeElement as HTMLElement;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab") {
        const nodes = [
          ...(ref.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input,select,textarea,a[href],[tabindex="0"]',
          ) || []),
        ].filter((n) => n.offsetParent !== null);
        const first = nodes[0],
          end = nodes.at(-1);
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          end?.focus();
        } else if (!e.shiftKey && document.activeElement === end) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = old;
      document.removeEventListener("keydown", key);
      if (last?.isConnected) last.focus();
    };
  }, []);
  return (
    <div
      className="p-dialog-shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={ref}
        className={"p-dialog " + (wide ? "wide" : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby="p-dialog-title"
      >
        <header>
          <div>
            <h2 id="p-dialog-title">{t(title)}</h2>
            {subtitle && <p>{t(subtitle)}</p>}
          </div>
          <button
            className="p-icon-button"
            onClick={onClose}
            aria-label={t("关闭对话框")}
          >
            <X size={19} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}
export class ViewBoundary extends Component<
  { children: ReactNode; label: string; onRetry?: () => void },
  { error: boolean }
> {
  state = { error: false };
  static getDerivedStateFromError() {
    return { error: true };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {}
  render() {
    return this.state.error ? (
      <StateCard
        kind="error"
        title={`${this.props.label} 无法显示`}
        description="桥梁数据仍可访问，请重试当前视图。"
        onRetry={() => {this.props.onRetry?.();this.setState({ error: false })}}
      />
    ) : (
      this.props.children
    );
  }
}
export function useNetwork() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const yes = () => setOnline(true),
      no = () => setOnline(false);
    addEventListener("online", yes);
    addEventListener("offline", no);
    return () => {
      removeEventListener("online", yes);
      removeEventListener("offline", no);
    };
  }, []);
  return online;
}
