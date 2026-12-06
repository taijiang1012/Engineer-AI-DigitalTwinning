import { useLanguage } from "../design/Language";
import type { BeamDraft } from "./beamDemo";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

type Provider = "openai" | "anthropic";
type Mode = "personal" | "trial";
const limit = 10 * 1024 * 1024;

function encodePdf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取 PDF。"));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export default function AiPlanning({ onBeamDraft, onReview }: { onBeamDraft: (draft: BeamDraft) => void; onReview: (items: string[]) => void }) {
  const { locale, t } = useLanguage();
  const [provider, setProvider] = useState<Provider>("openai");
  const [mode, setMode] = useState<Mode>("personal");
  const [trial, setTrial] = useState<Partial<Record<Provider, boolean>>>({});
  const [credential, setCredential] = useState("");
  const [description, setDescription] = useState("");
  const [pdf, setPdf] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ plan: string; model: string; incomplete: boolean; beamDraft?: BeamDraft }>();

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/ai/options", { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data?.trial) setTrial(data.trial); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (mode === "trial" && !trial[provider])) return;
    setError("");
    setBusy(true);
    try {
      const response = await fetch("/api/ai/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider, mode, locale, credential: credential.trim(), description,
          pdf: pdf ? { name: pdf.name, data: await encodePdf(pdf) } : undefined,
        }),
      });
      if (!response.headers.get("Content-Type")?.includes("application/json")) {
        throw new Error("无法连接平台的 AI 服务。");
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "生成建模计划失败。");
      setResult(data);
      onReview(Array.isArray(data.reviewItems) ? data.reviewItems : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "生成建模计划失败。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pr-start-card pr-ai" aria-labelledby="pr-ai-title">
      <div className="pr-card-heading"><h2 id="pr-ai-title">{t("AI 建模计划")}</h2></div>
      <p className="pr-card-description">{t("上传图纸和说明，先审阅建模方案、暂定假设和可修改的地方。此步骤无需连接 Abaqus。")}</p>
      <form className="pr-card-body" onSubmit={submit}>
        <fieldset disabled={busy}>
          <label>{t("AI 服务")}<select className="pr-name-input" value={provider} onChange={event => {
              const next = event.target.value as Provider;
              setProvider(next);
              setCredential("");
            }}>
              <option value="openai">ChatGPT (OpenAI) · GPT-4.1 mini</option>
              <option value="anthropic">Claude (Anthropic) · Haiku 4.5</option>
            </select>
          </label>
          <label>{t("使用方式")}<select className="pr-name-input" value={mode} onChange={event => {
              setMode(event.target.value as Mode);
              setCredential("");
            }}>
              <option value="personal">{t("使用自己的 API Key")}</option>
              <option value="trial">{t("项目免费试用")}</option>
            </select>
          </label>
          {mode === "trial" && !trial[provider] ? <p>{t("该服务的项目免费试用暂未开放。")}</p> :
            <label>{mode === "trial" ? t("实验访问码") : "API Key"}
              <input className="pr-name-input" type="password" autoComplete="off" required maxLength={512}
                value={credential} onChange={event => setCredential(event.target.value)} />
            </label>}
          <label>{t("桥梁图纸（PDF，最多 10 MB）")}<input type="file" accept=".pdf,application/pdf" onChange={event => {
              const selected = event.target.files?.[0];
              setError("");
              if (selected && (!selected.name.toLowerCase().endsWith(".pdf") || selected.size > limit)) {
                event.target.value = "";
                setPdf(undefined);
                setError("请选择 10 MB 以内的 PDF。");
              } else setPdf(selected);
            }} />
          </label>
          <label>{t("结构说明或建模要求")}<textarea className="pr-name-input" rows={4} maxLength={20000} value={description}
              placeholder={t("可以粘贴 description.txt 的内容，也可以写你希望分析什么。")}
              onChange={event => setDescription(event.target.value)} />
          </label>
          <p className="pr-file-note">{t("图纸与说明会发送给所选 AI 服务。平台 API 用量由对应账户计费。本平台不保存 API Key。")}</p>
          <button type="submit" className="pr-primary"
            disabled={busy || !credential.trim() || (!pdf && !description.trim()) || (mode === "trial" && !trial[provider])}>
            {busy ? t("正在分析资料…") : t("生成建模计划")}
          </button>
        </fieldset>
      </form>
      {error && <p className="pr-ai-error" role="alert">{t(error)}</p>}
      {result && <article className="pr-ai-result" aria-live="polite">
        <h3>{t("建模计划草稿")}</h3>
        <p className="pr-file-note">{result.model}{result.incomplete ? t(" · 达到输出上限，草稿可能不完整") : ""}</p>
        <div>{result.plan}</div>
        {result.beamDraft && <button type="button" className="pr-secondary" onClick={() => {
          onBeamDraft(result.beamDraft ?? {});
          document.getElementById("pr-beam-demo")?.scrollIntoView();
        }}>{t("将建议值填入简支梁任务")}</button>}
      </article>}
    </section>
  );
}
