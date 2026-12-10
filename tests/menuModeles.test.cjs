// choix du modèle : recherche, groupes par compte, place de la liste.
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
const M = charger("../src/lib/menuModeles.ts");

const modeles = [
  { value: "anthropic:claude-opus-5-5", provider: "anthropic", label: "Opus 5.5" },
  { value: "anthropic:claude-sonnet-5-5", provider: "anthropic", label: "Sonnet 5.5" },
  { value: "anthropic~2:claude-opus-5-5", provider: "anthropic~2", label: "Opus 5.5", accountLabel: "b@exemple.fr" },
  { value: "ollama:qwen3:4b", provider: "ollama", label: "qwen3:4b", providerLabel: "Ollama" },
  { value: "ollama:qwen3-coder:30b", provider: "ollama", label: "qwen3-coder:30b", providerLabel: "Ollama" },
];

test("recherche : tous les mots, sans accents ni casse, sur nom, identifiant, fournisseur et compte", () => {
  assert.deepEqual(M.filtrerModeles(modeles, "qwen3").map((m) => m.value), ["ollama:qwen3:4b", "ollama:qwen3-coder:30b"]);
  assert.deepEqual(M.filtrerModeles(modeles, "  OPUS  b@exemple ").map((m) => m.value), ["anthropic~2:claude-opus-5-5"]);
  assert.deepEqual(M.filtrerModeles(modeles, "ollama coder").map((m) => m.value), ["ollama:qwen3-coder:30b"]);
  assert.equal(M.filtrerModeles(modeles, "").length, 5);
  assert.equal(M.filtrerModeles(modeles, "réflexion").length, 0);
});

test("groupes : un par fournisseur et par compte, e-mail en sous-titre", () => {
  const g = M.groupesModeles(modeles, (p) => (p.startsWith("anthropic") ? "Anthropic" : "Ollama"));
  assert.deepEqual(g.map((x) => [x.titre, x.sousTitre, x.modeles.length]), [
    ["Anthropic", null, 2],
    ["Anthropic", "b@exemple.fr", 1],
    ["Ollama", null, 2],
  ]);
});

// Section « Anciens modèles » repliable en bas de chaque groupe.
test("anciens modèles : rangés à part dans leur groupe, section fermée par défaut et mémorisée", () => {
  const liste = [
    { value: "anthropic:claude-fable-5-2", provider: "anthropic", label: "Fable 5.2" },
    { value: "anthropic:claude-opus-5-5", provider: "anthropic", label: "Opus 5.5" },
    { value: "anthropic:claude-opus-4-8", provider: "anthropic", label: "Opus 4.8", masque: true },
    { value: "anthropic:claude-haiku-4-5-20251001", provider: "anthropic", label: "Haiku 4.5", masque: true },
    { value: "openai:gpt-6.2-sol", provider: "openai", label: "GPT-6.2 Sol" },
    { value: "openai:gpt-5.5", provider: "openai", label: "GPT-5.5", masque: true },
  ];
  const g = M.groupesModeles(liste, (p) => p);
  assert.deepEqual(g.map((x) => [x.cle, x.modeles.length, x.anciens.map((m) => m.label)]), [
    ["anthropic", 2, ["Opus 4.8", "Haiku 4.5"]],
    ["openai", 1, ["GPT-5.5"]],
  ]);
  const ferme = M.ordreAffiche(g, new Set(), false).map((m) => m.label);
  assert.deepEqual(ferme, ["Fable 5.2", "Opus 5.5", "GPT-6.2 Sol"], "fermée par défaut");
  assert.deepEqual(M.ordreAffiche(g, new Set(["anthropic"]), false).map((m) => m.label),
    ["Fable 5.2", "Opus 5.5", "Opus 4.8", "Haiku 4.5", "GPT-6.2 Sol"]);
  assert.equal(M.ordreAffiche(g, new Set(), true).length, 6, "recherche : tout visible");
  // État mémorisé (localStorage) ; valeur illisible = tout fermé.
  const memoire = new Map();
  const stockage = { getItem: (k) => memoire.get(k) ?? null, setItem: (k, v) => memoire.set(k, v) };
  assert.equal(M.lireAnciensOuverts(stockage).size, 0);
  M.ecrireAnciensOuverts(stockage, new Set(["openai", "anthropic"]));
  assert.deepEqual([...M.lireAnciensOuverts(stockage)], ["anthropic", "openai"]);
  memoire.set(M.CLE_ANCIENS_OUVERTS, "{pas du json");
  assert.equal(M.lireAnciensOuverts(stockage).size, 0);
  assert.equal(M.lireAnciensOuverts(null).size, 0);
});

test("placement : en haut s'il y a la place, sinon du côté le plus grand, hauteur bornée", () => {
  const fenetre = { haut: 0, bas: 768 };
  assert.deepEqual(M.placementMenu({ top: 700, bottom: 730 }, fenetre), { direction: "haut", hauteurMax: 684 });
  assert.deepEqual(M.placementMenu({ top: 100, bottom: 130 }, fenetre), { direction: "bas", hauteurMax: 622 });
  assert.equal(M.placementMenu({ top: 400, bottom: 430 }, { haut: 0, bas: 600 }).direction, "haut");
  assert.equal(M.placementMenu({ top: 4, bottom: 30 }, { haut: 0, bas: 30 }).hauteurMax, 0);
  // Sous la barre de titre (colonne du chat à 40 px) : la liste ne monte pas dessus.
  assert.deepEqual(M.placementMenu({ top: 700, bottom: 730 }, { haut: 40, bas: 768 }), { direction: "haut", hauteurMax: 644 });
});
