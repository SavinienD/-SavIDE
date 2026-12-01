// catalogue des fournisseurs intégrés complété par GET /v1/models.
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
const C = charger("../src/lib/catalogueModeles.ts");

const T = ["off", "low", "medium", "high"];
const base = [
  { value: "anthropic:claude-opus-5-5", provider: "anthropic", label: "Opus 5.5", thinking: T, defaultThinking: "medium" },
  { value: "anthropic:claude-haiku-5-5", provider: "anthropic", label: "Haiku 5.5", thinking: T, defaultThinking: "medium" },
  { value: "openai:gpt-6-sol", provider: "openai", label: "GPT-6 Sol", thinking: T, defaultThinking: "medium", supportsFast: true },
  { value: "google:gemini-3.8-flash", provider: "google", label: "Gemini", thinking: T, defaultThinking: "high" },
];

test("nouveaux modèles ajoutés après ceux du fournisseur, sans doublon ni version datée", () => {
  const out = C.completerCatalogue(base, {
    fournisseurs: {
      anthropic: [
        { id: "claude-opus-6", label: "Claude Opus 6" },
        { id: "claude-opus-5-5", label: "Claude Opus 5.5 (nouveau nom)" },
        { id: "claude-opus-5-5-20261001" },
        { id: "claude-opus-6" },
      ],
      openai: [{ id: "gpt-6-nova" }, { id: "text-embedding-4" }, { id: "gpt-6-sol-2026-10-01" }, { id: "gpt-6-tts" }],
    },
  });
  assert.deepEqual(out.map((m) => m.value), [
    "anthropic:claude-opus-5-5", "anthropic:claude-haiku-5-5", "anthropic:claude-opus-6",
    "openai:gpt-6-sol", "openai:gpt-6-nova", "google:gemini-3.8-flash",
  ]);
  // Réglages connus gardés (nom de la liste en dur) ; réglages du fournisseur pour les nouveaux.
  assert.equal(out[0].label, "Opus 5.5");
  assert.equal(out[2].label, "Opus 6");
  assert.deepEqual(out[2].thinking, T);
  assert.equal(out[4].label, "GPT-6 Nova");
  assert.equal(out[4].supportsFast, true);
});

test("rien de découvert (hors ligne, pas connecté) : la liste en dur telle quelle", () => {
  assert.deepEqual(C.completerCatalogue(base, null), base);
  assert.deepEqual(C.completerCatalogue(base, { fournisseurs: {} }), base);
});

test("noms tirés de l'identifiant", () => {
  assert.equal(C.libelleModele("anthropic", "claude-sonnet-6-1"), "Sonnet 6.1");
  assert.equal(C.libelleModele("anthropic", "claude-fable-6", "Claude Fable 6"), "Fable 6");
  assert.equal(C.libelleModele("openai", "gpt-7"), "GPT-7");
  assert.equal(C.modeleDeChat("openai", "o5-mini"), true);
  assert.equal(C.modeleDeChat("openai", "whisper-2"), false);
});

// Liste calculée par le moteur (compte + models.dev) : elle remplace le repli.
const cat = (id, extra = {}) => ({ id, label: id, reflexion: ["low", "medium", "high"], reflexionDefaut: "medium", masque: false, defaut: false, ...extra });

test("liste du compte : remplace le repli, défaut en tête, anciens masqués hors du choix", () => {
  const out = C.completerCatalogue(base, {
    modeles: {
      openai: [
        cat("gpt-6.2-sol", { label: "GPT-6.2 Sol", defaut: true }),
        cat("gpt-6-luna", { label: "GPT-6 Luna", reflexion: ["off", "low", "max", "ultra"], reflexionDefaut: "max" }),
        cat("gpt-5.5", { masque: true }),
      ],
    },
  });
  assert.deepEqual(out.map((m) => m.value), [
    "anthropic:claude-opus-5-5", "anthropic:claude-haiku-5-5",
    "openai:gpt-6.2-sol", "openai:gpt-6-luna", "openai:gpt-5.5", "google:gemini-3.8-flash",
  ]);
  assert.ok(!out.some((m) => m.value === "openai:gpt-6-sol"), "repli remplacé : seul le compte compte");
  assert.equal(out[2].supportsFast, true);
  assert.deepEqual(out[3].thinking, ["off", "low", "max"], "niveaux inconnus écartés");
  assert.equal(out[3].defaultThinking, "max");
  assert.equal(out[4].masque, true);
  // Le choix ne montre pas les anciens… sauf celui de la conversation ouverte.
  assert.ok(!C.modelesProposes(out).some((m) => m.value === "openai:gpt-5.5"));
  assert.ok(C.modelesProposes(out, "openai:gpt-5.5").some((m) => m.value === "openai:gpt-5.5"));
});

test("compte gratuit : un modèle absent de la liste du compte n'est pas proposé", () => {
  const out = C.completerCatalogue(base, { modeles: { openai: [cat("gpt-6.2-sol", { defaut: true })] } });
  assert.deepEqual(out.filter((m) => m.provider === "openai").map((m) => m.value), ["openai:gpt-6.2-sol"]);
});

test("conversation sur un modèle retiré : remplaçant de la même famille, sinon défaut du fournisseur", () => {
  const out = C.completerCatalogue(base, {
    modeles: { anthropic: [cat("claude-fable-5-2", { defaut: true }), cat("claude-opus-5-5"), cat("claude-opus-4-8", { masque: true })] },
  });
  assert.equal(C.modeleDeRemplacement("anthropic:claude-opus-4-8", out).value, "anthropic:claude-opus-4-8", "masqué mais connu : gardé");
  assert.equal(C.modeleDeRemplacement("anthropic:claude-opus-4-1", out).value, "anthropic:claude-opus-5-5");
  assert.equal(C.modeleDeRemplacement("anthropic:claude-instant-1", out).value, "anthropic:claude-fable-5-2");
  assert.equal(C.modeleDeRemplacement("inconnu:x", out).value, out[0].value);
});

test("panne réseau ou moteur ancien : sans liste calculée, le repli (et l'ancien complément)", () => {
  assert.deepEqual(C.completerCatalogue(base, { modeles: {} }), base);
  assert.deepEqual(C.completerCatalogue(base, { modeles: { openai: [] } }), base);
});
