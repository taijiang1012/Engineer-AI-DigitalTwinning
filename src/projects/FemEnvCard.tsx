import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, Link2, MinusCircle, RefreshCw } from "lucide-react";
import { useLanguage } from "../design/Language";
import type { FemEnv } from "../setup/connector";
import { savedSetup } from "../setup/runner";
import "./femEnv.css";

export type FemEnvCardProps = {
  env: FemEnv | null;
  connected: boolean;
  paired: boolean;
  busy: boolean;
  onPair(): void;
  onRetry(): void;
};

type RowTone = "ready" | "warn" | "missing" | "info" | "pending";

type EnvRow = {
  id: string;
  label: string;
  tone: RowTone;
  status: string;
  version?: string;
  optional?: boolean;
  hint?: ReactNode;
  action?: ReactNode;
};

function RowIcon({ tone }: { tone: RowTone }) {
  if (tone === "ready") return <CheckCircle2 aria-hidden="true" />;
  if (tone === "missing") return <AlertCircle aria-hidden="true" />;
  if (tone === "warn") return <AlertCircle aria-hidden="true" />;
  if (tone === "info") return <Info aria-hidden="true" />;
  return <MinusCircle aria-hidden="true" />;
}

export default function FemEnvCard({ env, connected, paired, busy, onPair, onRetry }: FemEnvCardProps) {
  const { locale, t } = useLanguage();
  const isEn = locale === "en";
  const copy = (zh: string, en: string) => (isEn ? en : t(zh));

  const assistantReady = connected && paired;
  const claudeReady = env?.claude === "ready";
  const pluginReady = Boolean(env?.plugin);
  const pymupdfReady = Boolean(env?.pymupdf);

  const missingCount = [assistantReady, claudeReady, pluginReady, pymupdfReady].filter((ready) => !ready).length;
  const allReady = missingCount === 0;

  const waitingText = !assistantReady
    ? copy("等待本机助手", "Waiting for helper")
    : busy
      ? copy("检查中…", "Checking…")
      : copy("未读取", "Not checked");

  const assistantRow: EnvRow = assistantReady
    ? {
        id: "assistant",
        label: copy("本地助手", "Local helper"),
        tone: "ready",
        status: copy("已连接并配对", "Connected & paired"),
      }
    : connected
      ? {
          id: "assistant",
          label: copy("本地助手", "Local helper"),
          tone: "warn",
          status: copy("待配对", "Not paired"),
          hint: copy("点击配对以授权此浏览器访问本机助手。", "Pair to let this browser talk to the local helper."),
          action: (
            <button
              type="button"
              className="fem-env-btn fem-env-btn-primary"
              disabled={busy}
              onClick={onPair}
            >
              <Link2 aria-hidden="true" />
              {copy("配对", "Pair")}
            </button>
          ),
        }
      : {
          id: "assistant",
          label: copy("本地助手", "Local helper"),
          tone: "missing",
          status: copy("未连接", "Disconnected"),
          hint: paired
            ? copy("本机助手未运行，请启动后重新检查。", "Local helper is not running. Start it and re-check.")
            : copy("请先启动本机助手，再点击配对。", "Start the local helper first, then pair."),
          action: (
            <button
              type="button"
              className="fem-env-btn fem-env-btn-primary"
              disabled={busy || !connected}
              onClick={onPair}
            >
              <Link2 aria-hidden="true" />
              {copy("配对", "Pair")}
            </button>
          ),
        };

  const claudeRow: EnvRow = !env
    ? {
        id: "claude",
        label: "Claude Code",
        tone: "pending",
        status: waitingText,
      }
    : env.claude === "ready"
      ? {
          id: "claude",
          label: "Claude Code",
          tone: "ready",
          status: copy("已就绪", "Ready"),
        }
      : env.claude === "signedOut"
        ? {
            id: "claude",
            label: "Claude Code",
            tone: "warn",
            status: copy("待登录", "Signed out"),
            hint: isEn ? (
              <>Run <code>claude</code> in a terminal to sign in.</>
            ) : (
              <>
                {t("在终端运行 ")}
                <code>claude</code>
                {t(" 登录")}
              </>
            ),
          }
        : env.claude === "missing"
          ? {
              id: "claude",
              label: "Claude Code",
              tone: "missing",
              status: copy("未安装", "Missing"),
              hint: isEn ? (
                <>Install Claude Code, then run <code>claude</code> in a terminal to sign in.</>
              ) : (
                <>
                  {t("未安装：请先安装 Claude Code，然后在终端运行 ")}
                  <code>claude</code>
                  {t(" 登录")}
                </>
              ),
            }
          : {
              id: "claude",
              label: "Claude Code",
              tone: "warn",
              status:
                env.claude === "pending"
                  ? copy("登录中", "Signing in")
                  : env.claude === "failed"
                    ? copy("登录失败", "Sign-in failed")
                    : env.claude === "other"
                      ? copy("其他认证方式", "Other auth")
                      : copy("状态未知", "Unknown"),
              hint: isEn ? (
                <>Run <code>claude</code> in a terminal to sign in.</>
              ) : (
                <>
                  {t("在终端运行 ")}
                  <code>claude</code>
                  {t(" 登录")}
                </>
              ),
            };

  const rawVersion = env?.version?.trim() ?? "";
  const formattedVersion = rawVersion ? (/^v/i.test(rawVersion) ? rawVersion : `v${rawVersion}`) : "";

  const pluginRow: EnvRow = !env
    ? {
        id: "plugin",
        label: copy("fem 插件", "fem plugin"),
        tone: "pending",
        status: waitingText,
      }
    : env.plugin
      ? {
          id: "plugin",
          label: copy("fem 插件", "fem plugin"),
          tone: "ready",
          version: formattedVersion || undefined,
          status: copy("已就绪", "Ready"),
          hint: env.plugin,
        }
      : {
          id: "plugin",
          label: copy("fem 插件", "fem plugin"),
          tone: "missing",
          status: copy("未找到", "Not found"),
          hint: isEn ? (
            <>
              Not found: place <code>Engineer-AI-DigitalTwinning</code> in <code>~/fem-copilot</code> or set it on{" "}
              <a href="#/setup">One-click setup</a>.
            </>
          ) : (
            <>
              {t("未找到：把 Engineer-AI-DigitalTwinning 放在 ~/fem-copilot 或在")}
              <a href="#/setup">{t("一键部署")}</a>
              {t("页设置")}
            </>
          ),
        };

  const pymupdfRow: EnvRow = !env
    ? {
        id: "pymupdf",
        label: "PyMuPDF",
        tone: "pending",
        status: waitingText,
      }
    : env.pymupdf
      ? {
          id: "pymupdf",
          label: "PyMuPDF",
          tone: "ready",
          status: copy("已就绪", "Ready"),
        }
      : {
          id: "pymupdf",
          label: "PyMuPDF",
          tone: "missing",
          status: copy("未安装", "Missing"),
          hint: isEn ? (
            <>
              Required for reading PDF drawings. Check Python dependencies on{" "}
              <a href="#/setup">One-click setup</a>.
            </>
          ) : (
            <>
              {t("读取 PDF 图纸需要 PyMuPDF，请在")}
              <a href="#/setup">{t("一键部署")}</a>
              {t("页检查环境")}
            </>
          ),
        };

  const setupResult = savedSetup();
  const abaqusTest = setupResult?.abaqus;
  const trialSucceeded = Boolean(abaqusTest && "frequencies" in abaqusTest && Array.isArray(abaqusTest.frequencies) && abaqusTest.frequencies.length > 0);
  const trialFailed = Boolean(abaqusTest && "ok" in abaqusTest && abaqusTest.ok === false);
  const trialLabel = trialSucceeded && abaqusTest && "frequencies" in abaqusTest
    ? copy(`成功（${abaqusTest.frequencies.slice(0, 3).map(f => f.toFixed(3)).join(", ")} Hz）`, `Succeeded (${abaqusTest.frequencies.slice(0, 3).map(f => f.toFixed(3)).join(", ")} Hz)`)
    : trialFailed
      ? copy("失败", "Failed")
      : copy("没有试过", "Not tried");
  const licenseLabel = trialSucceeded
    ? copy("可用（试算通过）", "Available (trial passed)")
    : trialFailed
      ? copy("未确认（试算失败）", "Unconfirmed (trial failed)")
      : copy("没有试过", "Not tried");
  const programLabel = env?.abaqus ? copy("已找到", "Found") : copy("未找到", "Not found");

  const abaqusRow: EnvRow = !env
    ? {
        id: "abaqus",
        label: "Abaqus",
        tone: "pending",
        optional: true,
        status: waitingText,
      }
    : env.abaqus
      ? {
          id: "abaqus",
          label: "Abaqus",
          tone: trialSucceeded ? "ready" : trialFailed ? "warn" : "info",
          optional: true,
          status: trialSucceeded
            ? copy("试算成功", "Trial passed")
            : trialFailed
              ? copy("找到程序，试算失败", "Found; trial failed")
              : copy("找到程序，未试算", "Found; not tried"),
          hint: isEn ? (
            <>
              Program: {programLabel} · License: {licenseLabel} · Real trial solve: {trialLabel}.{" "}
              {!trialSucceeded && <a href="#/setup">Run test on One-click setup</a>}
            </>
          ) : (
            <>
              {t(`找到程序：${programLabel} · 许可可用：${licenseLabel} · 真实试算成功：${trialLabel}。`)}
              {!trialSucceeded && <> <a href="#/setup">{t("前往一键部署试算")}</a></>}
            </>
          ),
        }
      : {
          id: "abaqus",
          label: "Abaqus",
          tone: "info",
          optional: true,
          status: copy("未检测到", "Not detected"),
          hint: copy(
            `找到程序：${programLabel} · 许可可用：没有试过 · 真实试算成功：没有试过。本机没有 Abaqus 时可先读图、填模型表、生成 INP。`,
            `Program: ${programLabel} · License: Not tried · Real trial solve: Not tried. Without Abaqus on this computer you can still read drawings, fill the model sheet, and generate INP files.`,
          ),
        };

  const rows: EnvRow[] = [assistantRow, claudeRow, pluginRow, pymupdfRow, abaqusRow];

  return (
    <section className="fem-env-card" aria-labelledby="fem-env-card-title">
      <header className="fem-env-head">
        <div className="fem-env-title-group">
          <h3 id="fem-env-card-title" className="fem-env-title">
            {copy("本机环境检查", "Local Environment Check")}
          </h3>
          <span
            className={`fem-env-summary ${allReady ? "is-ready" : "is-missing"}`}
            role="status"
            aria-live="polite"
          >
            {allReady ? <CheckCircle2 aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}
            {allReady
              ? copy("可以开始", "Ready to start")
              : isEn
                ? `${missingCount} item${missingCount === 1 ? "" : "s"} remaining`
                : t(`还差 ${missingCount} 项`)}
          </span>
        </div>
        <button
          type="button"
          className={`fem-env-btn fem-env-btn-retry${busy ? " is-busy" : ""}`}
          disabled={busy}
          onClick={onRetry}
        >
          <RefreshCw aria-hidden="true" />
          {copy("重新检查", "Re-check")}
        </button>
      </header>

      <ul className="fem-env-list">
        {rows.map((row) => (
          <li key={row.id} className={`fem-env-row is-${row.tone}`}>
            <span className="fem-env-row-icon">
              <RowIcon tone={row.tone} />
            </span>
            <div className="fem-env-row-body">
              <div className="fem-env-row-title">
                <strong>{row.label}</strong>
                {row.version && <span className="fem-env-version">{row.version}</span>}
                {row.optional && <span className="fem-env-optional">{copy("可选", "Optional")}</span>}
              </div>
              {row.hint && <p className="fem-env-hint">{row.hint}</p>}
            </div>
            <div className="fem-env-row-action">
              {row.action ?? <span className="fem-env-badge">{row.status}</span>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
