import assert from "node:assert/strict";
import { get } from "node:http";
import { createServer, preview } from "vite";

// Keep the actual HTTP client for loopback only. All provider calls are synthetic.
const localFetch = globalThis.fetch;
// Never exercise real environment credentials in this test process.
delete process.env.GEMINI_MODEL;
delete process.env.SMARTBRIDGE_TRIAL_CODE;
process.env.GEMINI_API_KEY = "server-synthetic";
const model = "gemini-3.5-flash-lite";
const pdfBytes = Buffer.alloc(5.5 * 1024 * 1024);
pdfBytes.write("%PDF-1.7");
const pdf = { name: "fixture.pdf", data: pdfBytes.toString("base64") };
let receivedPdf = 0;

const sqlite = Boolean(process.getBuiltinModule?.("node:sqlite")?.DatabaseSync);
const options = { host: "0.0.0.0", port: 48173 };
const config = { envFile: false, logLevel: "error", optimizeDeps: { noDiscovery: true } };

async function check(server, mode) {
  const { address, port } = server.httpServer.address();
  assert.equal(address, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  async function api(path, status, body, origin = base, type = "application/json") {
    const response = await localFetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { origin, "Content-Type": type },
      body: body && JSON.stringify(body),
      redirect: "error",
    });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-type"), /^application\/json/);
    return response.json();
  }

  const badHost = await new Promise((resolve, reject) => {
    get(base + "/api/ai/options", { headers: { host: "untrusted.invalid" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  assert.equal(badHost, 403);
  assert.deepEqual(await api("/api/ai/options?check=1", 200), { geminiModel: model, trial: { openai: false, anthropic: false, gemini: mode === "preview" } });
  const personal = { mode: "personal", credential: "synthetic" };
  const plan = { ...personal, provider: "openai", description: "Test" };
  const turn = { ...personal, messages: [{ role: "user", content: [{ type: "text", text: "Test" }] }], pdf: { data: "JVBERi0=" } };
  for (const path of ["/api/ai/plan", "/api/agent/turn"]) {
    await api(path, 403, {}, "http://localhost:1");
    await api(path, 403, {}, base, "text/plain");
    await api(path, 400, {});
  }
  await api("/api/agent/turn", 413, { large: "x".repeat(15 * 1024 * 1024) });
  await api("/api/ai/plan", 403, { ...plan, mode: "trial" });
  assert.equal((await api("/api/ai/plan", 200, plan)).plan, "Mock plan");
  assert.equal((await api("/api/ai/plan", 200, { ...plan, provider: "gemini" })).plan, "Mock Gemini plan");
  assert.equal((await api("/api/agent/turn", 200, turn)).message.content[0].text, "Mock turn");
  await checkModelDrafts(api, plan);
  const trial = { ...plan, mode: "trial", provider: "gemini", credential: "trial-synthetic" };
  await api("/api/ai/plan", 403, { ...trial, credential: "wrong" });
  const trialResponse = await api("/api/ai/plan", mode === "preview" ? 200 : 403, trial);
  if (mode === "preview") assert.equal(trialResponse.plan, "Trial plan");
  assert.ok(!JSON.stringify(trialResponse).includes("server-synthetic"));

  const relay = "/api/calibration/relay";
  const room = { room: "a".repeat(22), token: "b".repeat(22) };
  await api(relay, 403, {}, "http://localhost:1");
  await api(relay, sqlite ? 200 : 503, { ...room, action: "open" });
  if (sqlite) {
    await api(relay, 400, { ...room, action: "poll", packet: "x".repeat(12288) });
    assert.equal((await api(relay, 200, { ...room, action: "poll" })).phase, "waiting");
    await api(relay, 200, { ...room, action: "close" });
    await api(relay, 410, { ...room, action: "poll" });
  }
  console.log(`PASS ${mode} ${base} • mocked AI • relay ${sqlite ? "SQLite" : "503"}`);
}

// Synthetic structure-draft replies, selected by a "SCENARIO:<name>" tag in the plan description.
const deck = { id: "deck", name: "桥面板", kind: "deck", x: 20, y: 1.2, z: 0,
  parameters: { length: 40, width: 12, height: 0.25, elasticModulus: 34500, density: 2500, poisson: 0.2, material: "C50 concrete" },
  source: "图纸第 2 页 总体布置" };
const draftLine = (value) => "MODEL_DRAFT: " + (typeof value === "string" ? value : JSON.stringify(value));
const suspension = { structure: "suspension", components: [
  { id: "C-N", kind: "cable", path: [[-0.5, 0.5], [0, -0.5], [0.5, 0.5]], source: "Sheet 1" },
  { id: "H-N1", kind: "hanger", parameters: { width: 0.0381 }, source: "Sheet 2" },
] };
const scenarios = {
  suspension: ["Suspension", draftLine(suspension)],
  missingPath: ["Suspension", draftLine({components: [{kind: "cable"}]})],
  wrongPath: ["计划正文", draftLine({components: [{ ...deck, path: [[0, 0], [0, 0.5]] }]})],
  bigPath: ["计划正文", draftLine({components: [{ kind:"cable", path: [[0, 0], [0, 0.6]], source:"Sheet 1" }]})],
  noPathSource: ["计划正文", draftLine({components: [{ kind:"cable", path: [[0, 0], [0, 0.5]] }]})],

  valid: ["## 计划\n跨径 40 m 简支梁桥。", "BEAM_PARAMETERS: {\"span\":40,\"elasticModulus\":34500000000}",
    "REVIEW_ITEMS: [\"缺边界：支座约束类型未注明\",\"资料冲突：总体图 40 m 与立面图 42 m 不一致\"]",
    draftLine({ structure: "girder", length: 40, components: [deck,
      { id: "pier-1", name: "1号墩", kind: "pier", x: 0, source: "图纸第 3 页" },
      { name: "支座", kind: "bearing" }] })],
  sections: [draftLine({ components: [
    { ...deck, kind: "girder", section: { type: "box", top: 0.05, web: 0.04 } },
    { id: "B1", kind: "bearing", section: { type: "bearing", plate: 0.02 }, source: "图纸 3" }
  ] })],
  wrongSection: ["计划正文", draftLine({ components: [{ ...deck, section: {type:"t"} }] })],
  badPlate: ["计划正文", draftLine({ components: [{ ...deck, kind: "bearing", section: {type:"bearing", plate:-1} }] })],
  pascal: ["计划正文", draftLine({ structure: "girder", components: [{ ...deck, parameters: { ...deck.parameters, elasticModulus: 34500000000 } }] })],
  noSource: ["计划正文", draftLine({ components: [{ kind: "deck", parameters: { length: 40 } }] })],
  badKind: ["计划正文", draftLine({ components: [deck, { kind: "tower", name: "桥塔" }] })],
  extraKey: ["计划正文", draftLine({ components: [{ ...deck, guess: true }] })],
  duplicateId: ["计划正文", draftLine({ components: [deck, deck] })],
  twoDrafts: ["计划正文", draftLine({ components: [deck] }), draftLine({ components: [{ kind: "arch" }] })],
  empty: ["计划正文", draftLine({ structure: "arch", components: [] })],
  onlyDraft: [draftLine({ components: [{ kind: "arch", name: "拱肋" }] })],
  truncated: ["计划正文被截断", draftLine(JSON.stringify({ components: [deck] }).slice(0, 60))],
};
function scenarioReply(url, body) {
  const name = JSON.stringify(body).match(/SCENARIO:(\w+)/)?.[1];
  const text = scenarios[name]?.join("\n");
  if (!text) return null;
  const cut = name === "truncated";
  if (url.startsWith("https://api.openai.com/"))
    return { output: [{ content: [{ type: "output_text", text }] }], status: cut ? "incomplete" : "completed" };
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    const fields = { plan: scenarios[name][0], REVIEW_ITEMS: [] };
    if (!cut) for (const line of scenarios[name].slice(1)) {
      const [key, json] = line.split(": ");
      fields[key] = JSON.parse(json);
    }
    return { candidates: [{ content: { parts: [{ thought: true, text: "ignore" },
      { text: cut ? text : JSON.stringify(fields, null, 2) }] }, finishReason: cut ? "MAX_TOKENS" : "STOP" }] };
  }
  return { content: [{ type: "text", text }], stop_reason: cut ? "max_tokens" : "end_turn" };
}

async function checkModelDrafts(api, plan) {
  const run = (name, provider = "openai", extra = {}) =>
    api("/api/ai/plan", 200, { ...plan, provider, description: "SCENARIO:" + name, ...extra });
  const legacy = await api("/api/ai/plan", 200, plan);
  assert.equal(legacy.modelDraft, undefined);
  assert.deepEqual(legacy.reviewItems, []);

  for (const provider of ["openai", "anthropic", "gemini"]) {
    const result = await run("valid", provider);
    assert.equal(result.incomplete, false, provider);
    assert.doesNotMatch(result.plan, /MODEL_DRAFT|BEAM_PARAMETERS|REVIEW_ITEMS/);
    assert.match(result.plan, /跨径 40 m/);
    assert.deepEqual(result.beamDraft, { span: 40, elasticModulus: 34500000000 });
    assert.equal(result.modelDraft.structure, "girder");
    assert.equal(result.modelDraft.length, 40);
    assert.deepEqual(result.modelDraft.components[0], deck);
    // Missing values stay missing: nothing is filled with defaults.
    assert.deepEqual(result.modelDraft.components[1], { id: "pier-1", name: "1号墩", kind: "pier", x: 0, source: "图纸第 3 页" });
    assert.deepEqual(result.modelDraft.components[2], { name: "支座", kind: "bearing" });
    assert.equal(result.reviewItems[0], "缺边界：支座约束类型未注明");
    assert.match(result.reviewItems[1], /^资料冲突/);
    assert.ok(result.reviewItems.some((item) => /^缺尺寸：.*1号墩.*支座/.test(item)), provider);
    assert.ok(result.reviewItems.some((item) => /^缺材料：.*1号墩/.test(item)), provider);
    assert.ok(result.reviewItems.some((item) => /^缺位置：.*1号墩/.test(item)), provider);
    assert.ok(result.reviewItems.every((item) => !item.includes("桥面板")), provider);
  }

  const bridge = await run("suspension", "gemini", { pdf });
  assert.equal(bridge.model, model);
  assert.deepEqual(bridge.modelDraft, suspension);
  assert.equal(receivedPdf > 0, true);
  assert.match((await run("missingPath", "gemini")).reviewItems[0], /抛物线/);
  for (const description of ["malformed", "blocked", "missingReview"])
    await api("/api/ai/plan", 502, { ...plan, provider: "gemini", description });
  const sections = await run("sections");
  assert.deepEqual(sections.modelDraft.components[0].section, { type: "box", top: 0.05, web: 0.04 });
  assert.equal(sections.modelDraft.components[1].section.plate, 0.02);
  assert.ok(sections.reviewItems.some(q => q.includes("截面厚度")));
  const rejected = {
    wrongPath: /主缆线形/, bigPath: /主缆线形/, noPathSource: /没有证据出处/,
    wrongSection: /截面与构件类型不符/, badPlate: /厚度不合法/,
    pascal: /弹性模量.*MPa.*检查单位/, noSource: /没有证据出处/, badKind: /类型不在/, extraKey: /未约定字段 guess/,
    duplicateId: /id deck 重复/, twoDrafts: /多份/, empty: /没有构件/,
  };
  for (const [name, reason] of Object.entries(rejected)) {
    const result = await run(name);
    assert.equal(result.modelDraft, undefined, name);
    assert.equal(result.plan, "计划正文", name);
    assert.equal(result.reviewItems.length, 1, name);
    assert.match(result.reviewItems[0], /^未生成结构草稿/, name);
    assert.match(result.reviewItems[0], reason, name);
  }

  const english = await run("pascal", "openai", { locale: "en" });
  assert.match(english.reviewItems[0], /^Structure draft not generated/);

  const only = await run("onlyDraft", "anthropic");
  assert.equal(only.modelDraft.components[0].name, "拱肋");
  assert.match(only.plan, /仅返回了结构化字段/);

  for (const provider of ["openai", "anthropic", "gemini"]) {
    const result = await run("truncated", provider);
    assert.equal(result.incomplete, true, provider);
    assert.equal(result.modelDraft, undefined, provider);
    assert.equal(result.plan, provider === "gemini" ? "" : "计划正文被截断", provider);
    assert.match(result.reviewItems[0], /未生成结构草稿.*截断|截断.*未生成结构草稿/, provider);
  }
}

globalThis.fetch = async (url, init) => {
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent");
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.match(body.systemInstruction.parts[0].text, /suspension/);
    assert.equal(body.generationConfig.thinkingConfig, undefined);
    assert.ok(!init.body.includes("synthetic"));
    const parts = body.contents[0].parts;
    if (parts[0].inlineData) {
      assert.equal(parts[0].inlineData.mimeType, "application/pdf");
      assert.ok(parts[0].inlineData.data === pdf.data);
      receivedPdf++;
    }
    const prompt = parts.at(-1).text;
    if (/malformed|blocked|missingReview/.test(prompt))
      return Response.json({ candidates: [{ content: { parts: [{text: prompt.includes("malformed") ? "{" :
        JSON.stringify({plan:"plan", REVIEW_ITEMS: prompt.endsWith("blocked") ? [] : undefined}) }] },
        finishReason: prompt.endsWith("blocked") ? "SAFETY" : "STOP" }] });
  }
  const scenario = typeof init?.body === "string" && scenarioReply(url, JSON.parse(init.body));
  if (scenario) return Response.json(scenario);
  if (url === "https://api.openai.com/v1/responses")
    return Response.json({ output: [{ content: [{ type: "output_text", text: "Mock plan" }] }] });
  if (url.startsWith("https://generativelanguage.googleapis.com/")) {
    const key = init.headers["x-goog-api-key"];
    assert.ok(["server-synthetic", "synthetic"].includes(key));
    const text = JSON.stringify({ plan: key === "server-synthetic" ? "Trial plan" : "Mock Gemini plan", REVIEW_ITEMS: [] });
    return Response.json({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] });
  }
  if (url === "https://api.anthropic.com/v1/messages")
    return Response.json({ content: [{ type: "text", text: "Mock turn" }] });
  throw Error("Unexpected fetch");
};
try {
  for (const mode of ["dev", "preview"]) {
    if (mode === "preview") process.env.SMARTBRIDGE_TRIAL_CODE = "trial-synthetic";
    const server = mode === "dev"
      ? await createServer({ ...config, server: { ...options, watch: null, hmr: false } })
      : await preview({ ...config, preview: { ...options, port: 48174 } });
    try {
      if (mode === "dev") await server.listen();
      await check(server, mode);
      assert.equal(receivedPdf, mode === "dev" ? 1 : 2);
    } finally {
      await server.close();
    }
  }
} finally {
  globalThis.fetch = localFetch;
}
