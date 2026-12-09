// Réglages de réflexion par fournisseur et anciens identifiants.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function charger(rel) {
  const p = path.resolve(__dirname, rel);
  const js = ts.transpileModule(fs.readFileSync(p, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const m = new Module(p, module);
  m.filename = p;
  m.paths = Module._nodeModulePaths(path.dirname(p));
  m._compile(js, p);
  return m.exports;
}
const M = charger("../src/lib/models.ts");

test("anciens identifiants Google et Kimi : la conversation s'ouvre sur le remplaçant", () => {
  assert.equal(M.modelIdFromRef({ provider: "google", name: "gemini-3.8-flash" }), "google:gemini-3.8-flash-tiered");
  assert.equal(M.modelIdFromRef({ provider: "google", name: "gemini-3-flash-agent" }), "google:gemini-3.8-flash-tiered");
  assert.equal(M.modelIdFromRef({ provider: "google", name: "claude-opus-4-6-thinking" }), "google:gemini-4-hydrogen-sonar");
  assert.equal(M.modelIdFromRef({ provider: "kimi", name: "kimi-k2.7-code" }), "kimi:k3.1-pro");
  assert.equal(M.modelIdFromRef({ provider: "google", name: "gemini-4-neon" }), "google:gemini-4-neon", "nouveau : tel quel");
});

test("Gemini (app web) retiré : la conversation passe sur le modèle Google équivalent", () => {
  assert.equal(M.modelIdFromRef({ provider: "gemini-web", name: "gemini-argon" }), "google:gemini-4-hydrogen-sonar");
  assert.equal(M.modelIdFromRef({ provider: "gemini-web", name: "gemini-pro" }), "google:gemini-4-hydrogen-sonar");
  assert.equal(M.modelIdFromRef({ provider: "gemini-web", name: "gemini-flash" }), "google:gemini-3.8-flash-tiered");
  assert.equal(M.thinkingFromRef({ provider: "gemini-web", name: "gemini-flash", effort: "low" }), "low");
  assert.ok(!M.PROVIDERS.some((p) => p.value === "gemini-web"));
  assert.ok(!M.MODELS.some((m) => m.provider === "gemini-web"));
});

test("Kimi Code : low / high / max", () => {
  const k = { provider: "kimi", name: "k3.1-pro" };
  assert.equal(M.modelRefWithThinking(k, "max").effort, "max");
  assert.equal(M.modelRefWithThinking(k, "medium").effort, "high");
  assert.equal(M.modelRefWithThinking(k, "low").effort, "low");
  assert.equal(M.thinkingFromRef({ ...k, effort: "max" }), "max");
  assert.equal(M.thinkingFromRef({ ...k, effort: "none" }), "off");
});

test("max pour GPT-5.6 et suivants, versions numérotées comprises", () => {
  for (const id of ["gpt-6.2-astra", "gpt-6-luna", "gpt-6.1-terra", "gpt-5.6-sol", "gpt-7"]) assert.ok(M.supportsOpenAiMaxEffort(id), id);
  for (const id of ["gpt-5.5", "gpt-5.2", "o5-mini"]) assert.ok(!M.supportsOpenAiMaxEffort(id), id);
  assert.equal(M.thinkingFromRef({ provider: "openai", name: "gpt-6.2-astra", effort: "max" }), "max");
});

test("repli : seulement la génération actuelle, réflexion d'après le fournisseur", () => {
  const ids = M.MODELS.map((m) => m.value);
  for (const vieux of ["anthropic:claude-fable-5-1", "openai:gpt-6-astra", "google:gemini-3-flash-agent", "kimi:kimi-k2.7-code"]) {
    assert.ok(!ids.includes(vieux), vieux);
  }
  const g = M.MODELS.find((m) => m.value === "google:gemini-4-hydrogen-sonar");
  assert.ok(g && !g.thinking.includes("xhigh") && !g.thinking.includes("minimal"));
  const opus = M.MODELS.find((m) => m.value === "anthropic:claude-opus-5-5");
  assert.ok(!opus.thinking.includes("off"), "réflexion adaptative toujours active");
});
