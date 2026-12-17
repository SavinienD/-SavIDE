"use strict";
// barre-dossiers — le nom de chaque dossier numéroté dans la barre du haut (au lieu des
// boutons 1 2 3…, 17/12/2026) : clic = bascule, dossier courant marqué, chemin complet et
// Ctrl+n au survol, même ordre que Ctrl+1…9 et les cartes de l'accueil.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const lire = (rel) => fs.readFileSync(path.resolve(__dirname, rel), "utf8");

test("composant : ordre des numéros, courant marqué, info-bulle « nom · Ctrl+n »", () => {
  const s = lire("../src/components/BarreDossiers.tsx");
  assert.match(s, /dossiersNumerotes\(\)/);
  assert.match(s, /ecouterOrdre/);
  assert.match(s, /aria-current/);
  assert.match(s, /infoBulleNumero\(/);
  assert.match(s, /NB_NUMEROTES/);
});

test("à droite des boutons de la barre : avant Terminal / Volets (IDE), après Réglages (sans dossier)", () => {
  const w = lire("../src/components/Workspace.tsx");
  assert.match(w, /<BarreDossiers[^\n]*\/>\s*<button\s+className="titlebar__btn"\s+data-barre="terminal"/);
  assert.doesNotMatch(w, /<BarreDossiers[\s\S]{0,120}?\/>\s*<QuotaIndicator \/>/);
  const f = lire("../src/components/freechat/FreechatView.tsx");
  assert.match(f, /Réglages<\/span>\s*<\/button>\s*\{\/\*[^*]*\*\/\}\s*<BarreDossiers[^\n]*\/>\s*<\/div>/);
  assert.doesNotMatch(f, /<BarreDossiers[\s\S]{0,120}?\/>\s*<QuotaIndicator \/>/);
});

// 17/12/2026 — le nom du dossier au lieu du numéro ; place comptée.
const Module = require("node:module");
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
const N = charger("../src/lib/barreDossiersNoms.ts");

test("nom court : nom enregistré, sinon dernier segment (Windows, Linux, \\\\?\\, cloud), sinon « Sans dossier »", () => {
  assert.equal(N.nomCourtDossier({ path: "C:\\Users\\S\\Documents\\Clients\\cabinet-martin", name: "cabinet-martin" }), "cabinet-martin");
  assert.equal(N.nomCourtDossier({ path: "C:\\Users\\S\\Documents\\Clients\\atelier-durand", name: "" }), "atelier-durand");
  assert.equal(N.nomCourtDossier({ path: "C:\\Users\\S\\projet", name: "C:\\Users\\S\\projet" }), "projet");
  assert.equal(N.nomCourtDossier({ path: "\\\\?\\C:\\Users\\S\\mes documents\\" }), "mes documents");
  assert.equal(N.nomCourtDossier({ path: "/home/user/projets/atelier/" }), "atelier");
  assert.equal(N.nomCourtDossier({ path: "axe-cloud://espace/work/site" }), "site");
  assert.equal(N.nomCourtDossier({ path: "" }), "Sans dossier");
  assert.equal(N.cheminAffiche("\\\\?\\C:\\Users\\S\\x"), "C:\\Users\\S\\x");
});

test("deux dossiers de même nom : distingués par leur dossier parent", () => {
  const noms = N.nomsBarre([
    { path: "C:\\Clients\\site", name: "site" },
    { path: "C:\\Perso\\site", name: "site" },
    { path: "C:\\Clients\\autre", name: "autre" },
  ]);
  assert.deepEqual(noms, ["Clients/site", "Perso/site", "autre"]);
});

test("place comptée : les derniers dossiers se cachent (jamais l'ouvert), tout revient quand la place revient", () => {
  const bouton = (largeur, ouvert = false) => {
    const a = new Map(ouvert ? [["aria-current", "true"]] : []);
    return { largeur, getAttribute: (k) => a.get(k) ?? null, setAttribute: (k, v) => a.set(k, v), removeAttribute: (k) => a.delete(k), cache: () => a.get("data-cache") === "true" };
  };
  const boutons = [bouton(80), bouton(80), bouton(80, true), bouton(80), bouton(80)];
  const attributs = new Map();
  const nav = { clientWidth: 250, querySelectorAll: () => boutons,
    getAttribute: (k) => attributs.get(k) ?? null, setAttribute: (k, v) => attributs.set(k, v), removeAttribute: (k) => attributs.delete(k),
    get scrollWidth() {
      assert.equal(attributs.get("data-mesure"), "true", "mesure faite sans rétrécissement");
      return boutons.filter((b) => !b.cache()).reduce((s, b) => s + b.largeur, 0);
    } };
  assert.equal(N.ajusterBarre(nav), 2);
  assert.deepEqual(boutons.map((b) => b.cache()), [false, false, false, true, true]);
  nav.clientWidth = 170; // plus étroit : le 2 part aussi, l'ouvert (3) reste
  assert.equal(N.ajusterBarre(nav), 3);
  assert.deepEqual(boutons.map((b) => b.cache()), [false, true, false, true, true]);
  nav.clientWidth = 1000;
  assert.equal(N.ajusterBarre(nav), 0);
  assert.ok(boutons.every((b) => !b.cache()));
  assert.equal(attributs.has("data-mesure"), false, "plus de mesure en cours après l'ajustement");
});

test("composant : le nom (ellipse) remplace le chiffre ; chemin complet et Ctrl+n dans l'infobulle", () => {
  const s = lire("../src/components/BarreDossiers.tsx");
  assert.match(s, /nomsBarre\(dossiers\)/);
  assert.match(s, /className="barre-dossiers__nom">\{nom\}</);
  assert.match(s, /infoBulleNumero\(libelle, "dossierRecent", n\)\}\\n\$\{cheminAffiche\(d\.path\)\}/);
  assert.match(s, /data-numero=\{n\}/);
  assert.match(s, /ajusterBarre\(/);
  assert.doesNotMatch(s, /\)\s*:\s*\(\s*n\s*\)/, "plus de chiffre affiché à la place du nom");
  const c = lire("../src/components/barreDossiers.css");
  assert.match(c, /\.barre-dossiers__nom \{[^}]*text-overflow: ellipsis/);
  assert.match(c, /\.barre-dossiers__btn\[data-cache="true"\] \{ display: none; \}/);
  assert.match(c, /\.barre-dossiers \{[^}]*flex: 0 1000 auto/);
  assert.match(c, /\.barre-dossiers__btn \{[^}]*flex: 0 0 auto; max-width: 140px/, "les noms gardent leur largeur");
  assert.match(c, /\.barre-dossiers\[data-mesure="true"\] \.barre-dossiers__btn \{ flex-shrink: 0; \}/);
});
