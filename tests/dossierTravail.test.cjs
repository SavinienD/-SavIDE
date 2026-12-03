"use strict";
// 0.1.92 — dossier de travail visible dans la barre du haut, même volet de gauche fermé :
// nom du dossier (chemin complet en infobulle), clic = rouvre le volet ; « Sans dossier » en
// conversation sans dossier.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

const ici = path.resolve(__dirname, "..");
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "Element", "HTMLElement", "Node", "MouseEvent", "Event"]) {
  try { global[k] = dom.window[k]; } catch {}
}
global.IS_REACT_ACT_ENVIRONMENT = true;
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (module, filename) => {
    const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    module._compile(js, filename);
  };
}
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "@iconify/react") return { Icon: () => null };
  return charger.call(this, demande, parent, ...reste);
};
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
const D = require(path.join(ici, "src/components/DossierTravail.tsx"));
const lire = (rel) => fs.readFileSync(path.join(ici, rel), "utf8");

test("nom court du dossier : Windows, préfixe \\\\?\\, Linux, espace cloud, sans dossier", () => {
  assert.equal(D.nomDossierTravail("C:\\Users\\Savinien\\Documents\\prime agent"), "prime agent");
  assert.equal(D.nomDossierTravail("\\\\?\\C:\\Projets\\axecode\\"), "axecode");
  assert.equal(D.nomDossierTravail("/home/agent/wt-197"), "wt-197");
  assert.equal(D.nomDossierTravail("axe-cloud://axe-cloud/home/axe-ycheikh/work"), "work");
  assert.equal(D.nomDossierTravail(null), "Sans dossier");
  assert.equal(D.nomDossierTravail(""), "Sans dossier");
  assert.equal(D.infobulleDossierTravail("\\\\?\\C:\\Projets\\axecode", false), "Dossier de travail\u00a0: C:\\Projets\\axecode");
  assert.match(D.infobulleDossierTravail("C:\\x", true), /afficher le volet de gauche/);
  assert.equal(D.infobulleDossierTravail(null, false), "Conversation sans dossier");
});

async function rendre(props) {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  await act(async () => { r.render(React.createElement(D.DossierTravail, props)); });
  return { hote, fin: () => act(async () => { r.unmount(); hote.remove(); }) };
}

test("volet fermé : nom affiché, chemin complet en infobulle, clic = rouvre le volet", async () => {
  let ouvert = 0;
  const v = await rendre({ chemin: "C:\\Users\\Savinien\\Documents\\prime agent", voletFerme: true, onOuvrirVolet: () => ouvert++ });
  const b = v.hote.querySelector('[data-testid="dossier-travail"]');
  assert.equal(b.textContent, "prime agent");
  assert.match(b.title, /C:\\Users\\Savinien\\Documents\\prime agent/);
  await act(async () => { b.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  assert.equal(ouvert, 1);
  await v.fin();
  const w = await rendre({ chemin: "C:\\x\\y", voletFerme: false, onOuvrirVolet: () => ouvert++ });
  await act(async () => { w.hote.querySelector("button").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  assert.equal(ouvert, 1, "volet déjà ouvert : rien");
  await w.fin();
});

test("conversation sans dossier : « Sans dossier »", async () => {
  const v = await rendre({ chemin: null, voletFerme: true, onOuvrirVolet: () => {} });
  assert.equal(v.hote.textContent, "Sans dossier");
  await v.fin();
});

test("branché dans la barre du haut de l'espace et de la conversation sans dossier", () => {
  const w = lire("src/components/Workspace.tsx");
  assert.match(w, /<DossierTravail chemin=\{workspacePath\} voletFerme=\{gaucheReduite\} onOuvrirVolet=\{\(\) => setGaucheReduite\(false\)\} \/>/);
  const f = lire("src/components/freechat/FreechatView.tsx");
  assert.match(f, /<DossierTravail chemin=\{null\} voletFerme=\{sidebarCollapsed\} onOuvrirVolet=\{props\.onToggleSidebar\} \/>/);
  // Dans .titlebar__actions, avant tout autre bouton.
  const iw = w.indexOf('className="titlebar__actions"');
  assert.ok(iw > 0 && w.indexOf("<DossierTravail", iw) < w.indexOf('data-action="accueil"', iw));
  assert.match(lire("src/styles.css"), /\.titlebar__dossier \.titlebar__dossier-nom \{[^}]*text-overflow: ellipsis/);
});
