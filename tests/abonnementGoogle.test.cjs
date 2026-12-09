// Carte Google : quotas et capacités de l'abonnement, lus chez Google.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function charger(rel) {
  const p = path.resolve(__dirname, rel);
  const js = ts.transpileModule(fs.readFileSync(p, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const m = new Module(p, module);
  m.filename = p;
  m.paths = Module._nodeModulePaths(path.dirname(p));
  m._compile(js, p);
  return m.exports;
}
const A = charger("../src/axe/AbonnementGoogle.tsx");
const sp = (s) => s.replace(/[\u00a0\u202f]/g, " ");

test("quota restant et heure de reprise", () => {
  const maintenant = new Date(2026, 11, 9, 14, 0);
  const plusTard = new Date(2026, 11, 9, 16, 30).toISOString();
  assert.equal(sp(A.texteQuota(0.9642264, plusTard, maintenant)), "96 % restant · reprise vers 16h30");
  const autreJour = new Date(2026, 11, 15, 21, 51).toISOString();
  assert.equal(A.texteQuota(null, autreJour, maintenant), "reprise le 15/12 vers 21h51");
});

test("lignes de la carte : quotas, conversation, images, recherche", () => {
  const lignes = A.lignesAbonnement({
    plan: "Google AI Plus",
    quotas: [{ label: "Gemini Models", detail: "Weekly Limit Remaining · Gemini 4 Hydrogen", remainingFraction: 0.5, resetTime: null }],
    chatModels: [{ id: "gemini-3-flash", label: "Gemini 3 Flash", thinking: true, vision: true }],
    imageModels: [{ id: "gemini-nano-banana-3", label: "Nano Banana 3", thinking: false, vision: true }],
    searchModels: ["gemini-3.5-flash-lite"],
    errors: [],
  }).map((l) => sp(l.texte));
  assert.deepEqual(lignes, [
    "Quota Gemini Models · Weekly Limit Remaining · Gemini 4 Hydrogen · 50 % restant",
    "Conversation : 1 modèle (réflexion, images en entrée)",
    "Images : Nano Banana 3",
    "Recherche Google : oui (web.search)",
  ]);
});

test("plus de carte Gemini (app web) dans Réglages", () => {
  const reglages = fs.readFileSync(path.resolve(__dirname, "../src/components/SettingsPane.tsx"), "utf8");
  assert.ok(!reglages.includes("GeminiWebCard"));
  assert.ok(reglages.includes("AbonnementGoogleDetails"));
  assert.ok(!fs.existsSync(path.resolve(__dirname, "../src/axe/GeminiWebCard.tsx")));
});
