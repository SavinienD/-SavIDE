// axe:saisie192 - historique des prompts : un message en cours n'est jamais écrasé.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function charger() {
  const ts = require("typescript");
  const fs = require("node:fs");
  const src = fs.readFileSync(path.join(__dirname, "../src/components/chat/historiquePrompts.ts"), "utf8");
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m = { exports: {} };
  new Function("module", "exports", "window", out)(m, m.exports, { localStorage: { getItem: () => null, setItem() {} } });
  return m.exports;
}

test("flèche haut sur un message en cours : rien n'est remplacé", async () => {
  const { naviguer } = await charger();
  const l = ["ancien 1", "ancien 2"];
  assert.equal(naviguer("haut", "mon message", 0, l, { index: null, brouillon: "" }), null);
  assert.equal(naviguer("haut", "mon message", 11, l, { index: null, brouillon: "" }), null);
});

test("flèche bas en fin de message : rien n'est remplacé", async () => {
  const { naviguer } = await charger();
  assert.equal(naviguer("bas", "mon message", 11, ["a"], { index: null, brouillon: "" }), null);
});

test("zone vide : haut rappelle, bas revient au vide", async () => {
  const { naviguer } = await charger();
  const l = ["a", "b"];
  const r1 = naviguer("haut", "", 0, l, { index: null, brouillon: "" });
  assert.equal(r1.texte, "b");
  const r2 = naviguer("haut", r1.texte, 0, l, r1.etat);
  assert.equal(r2.texte, "a");
  const r3 = naviguer("bas", r2.texte, 1, l, r2.etat);
  assert.equal(r3.texte, "b");
  const r4 = naviguer("bas", r3.texte, 1, l, r3.etat);
  assert.equal(r4.texte, "");
  assert.equal(r4.etat.index, null);
});

test("entrée rappelée puis modifiée : plus de navigation, le texte modifié reste", async () => {
  const { naviguer } = await charger();
  const l = ["a", "b"];
  const r1 = naviguer("haut", "", 0, l, { index: null, brouillon: "" });
  assert.equal(naviguer("haut", "b modifié", 0, l, r1.etat), null);
  assert.equal(naviguer("bas", "b modifié", 9, l, r1.etat), null);
});
