"use strict";
// Un navigateur par dossier (17/12/2026) : changer de dossier montre le navigateur du nouveau
// dossier (ses onglets, son onglet Navigateur ouvert ou fermé), revenir retrouve l'ancien tel
// quel ; listes et demandes de l'agent d'un autre dossier ignorées (mais retenues) ; dossier
// retiré de la liste = son navigateur fermé. L'appli est simulée par un registre d'onglets par
// dossier qui suit les règles d'etat.rs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

const ici = path.resolve(__dirname, "..");
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "Element", "HTMLElement", "Node", "localStorage", "sessionStorage", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Event", "KeyboardEvent", "CustomEvent", "MouseEvent"]) {
  try { global[k] = dom.window[k]; } catch {}
}
global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.ResizeObserver = global.ResizeObserver;
dom.window.matchMedia = global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
process.on("unhandledRejection", () => {});
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (module, filename) => {
    const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    module._compile(js, filename);
  };
}
for (const ext of [".css", ".svg", ".png"]) Module._extensions[ext] = (module) => { module.exports = ""; };

// ----- appli simulée : un navigateur par dossier -------------------------------------------
const appels = [];
const ecouteurs = new Map();
const navs = new Map();
let affiche = null;
let n = 0;
const nav = (e) => {
  if (!navs.has(e)) navs.set(e, { onglets: [], actif: null });
  return navs.get(e);
};
const page = (id, url = "", espace = affiche) => ({ fenetre: "main", onglet: id, espace, ouvert: false, url, titre: "", icone: "", chargement: false, pret: false, design: false, refus: null });
const liste = (e = affiche) => ({ fenetre: "main", espace: e, actif: nav(e).actif, onglets: nav(e).onglets.map((o) => ({ ...o })) });
function ajouter(url = "", e = affiche) {
  const id = `o${++n}`;
  nav(e).onglets.push(page(id, url, e));
  nav(e).actif = id;
  return id;
}
const invoke = (cmd, args = {}) => {
  appels.push([cmd, args]);
  const v = nav(affiche);
  switch (cmd) {
    case "navigateur_restaurer":
      affiche = args.espace;
      if (!nav(affiche).onglets.length) for (const u of args.urls) ajouter(u);
      return Promise.resolve(liste());
    case "navigateur_nouvel_onglet":
      ajouter(args.adresse ?? "");
      return Promise.resolve(liste());
    case "navigateur_changer_onglet":
      v.actif = args.onglet;
      return Promise.resolve(liste());
    case "navigateur_fermer_onglet": {
      const i = v.onglets.findIndex((o) => o.onglet === args.onglet);
      v.onglets.splice(i, 1);
      if (v.actif === args.onglet) v.actif = (v.onglets[i] ?? v.onglets.at(-1))?.onglet ?? null;
      return Promise.resolve(liste());
    }
    case "navigateur_aller": {
      const o = v.onglets.find((x) => x.onglet === (args.onglet ?? v.actif));
      if (o) o.url = args.adresse;
      return Promise.resolve(args.adresse);
    }
    case "navigateur_fermer":
      return Promise.resolve(liste());
    case "navigateur_fermer_dossier":
      navs.delete(args.espace);
      return Promise.resolve();
    case "navigateur_ports":
      return Promise.resolve([]);
    default:
      return Promise.resolve(undefined);
  }
};
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "@tauri-apps/api/event") {
    return {
      listen: (nom, f) => {
        if (!ecouteurs.has(nom)) ecouteurs.set(nom, new Set());
        ecouteurs.get(nom).add(f);
        return Promise.resolve(() => ecouteurs.get(nom).delete(f));
      },
      emit: () => Promise.resolve(),
    };
  }
  if (demande === "@tauri-apps/api/window") return { getCurrentWindow: () => ({ label: "main" }) };
  if (demande === "@tauri-apps/api/core") return { invoke, convertFileSrc: (p) => p };
  if (demande === "@iconify/react") return { Icon: () => null };
  return charger.call(this, demande, parent, ...reste);
};

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
const dossierNav = path.join(ici, "src/components/navigateur");
const { useOngletNavigateur } = require(path.join(dossierNav, "useOngletNavigateur.tsx"));
const onglets = require(path.join(dossierNav, "onglets.ts"));
const recents = require(path.join(ici, "src/lib/recents.ts"));
test.after(() => { setTimeout(() => process.exit(), 300).unref(); });

const attendre = () => act(async () => { await new Promise((ok) => setTimeout(ok, 30)); });
const emettre = async (nom, charge) => {
  await act(async () => { for (const f of ecouteurs.get(nom) ?? []) f({ payload: charge }); });
  await attendre();
};
const A = "C:\\Users\\u\\Documents\\site-a";
const B = "C:\\Users\\u\\Documents\\site-b";
const C = "/home/u/notes";
let dossier = A;
let hook = null;
function Banc() {
  hook = useOngletNavigateur({
    workspacePath: dossier, conversationId: "c1", settingsActive: false, remoteActive: false, activeTabIndex: -1, quitterAutres: () => {},
  });
  return React.createElement("div", null, hook.onglets.map((o) => React.createElement("section", { key: o.cle, "data-special": o.cle }, o.vue)));
}
const barre = (hote) => [...hote.querySelectorAll(".nav__onglet")];
const titres = (hote) => barre(hote).map((o) => o.querySelector(".nav__onglet-titre").textContent);
const fait = (cmd) => appels.filter(([c]) => c === cmd);

test("logique : dossiers comparés comme etat.rs ; liste d'un autre dossier reconnue", () => {
  assert.equal(onglets.cleDossier("\\\\?\\C:\\Users\\u\\Site\\"), "c:/users/u/site");
  assert.equal(onglets.memeDossier("C:\\Users\\u\\Site", "c:/users/u/site/"), true);
  assert.equal(onglets.memeDossier("", ""), false);
  assert.equal(onglets.autreDossier({ espace: B }, A), true);
  assert.equal(onglets.autreDossier({ espace: A.toLowerCase() }, A), false);
  assert.equal(onglets.autreDossier({}, A), false, "sans dossier : celui de la fenêtre");
  assert.equal(onglets.autreDossier(null, A), false);
});

test("changer de dossier : le navigateur du nouveau dossier ; revenir retrouve l'ancien tel quel", async () => {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const racine = createRoot(hote);
  const rendre = async () => { await act(async () => { racine.render(React.createElement(Banc)); }); await attendre(); };
  const changer = async (d) => { dossier = d; await rendre(); };
  await rendre();
  assert.deepEqual(fait("navigateur_restaurer").at(-1)[1].espace, A);
  await act(async () => hook.ouvrir("https://site-a.fr/"));
  await attendre();
  await act(async () => hook.ouvrir("https://docs-a.fr/"));
  await attendre();
  assert.deepEqual(titres(hote), ["site-a.fr", "docs-a.fr"]);

  // Dossier B : son navigateur (jamais ouvert : onglet Navigateur fermé, barre vide).
  await changer(B);
  assert.equal(fait("navigateur_restaurer").at(-1)[1].espace, B);
  assert.equal(hook.onglets.length, 0, "le Navigateur de A ne reste pas dans B");
  assert.equal(barre(hote).length, 0);
  assert.equal(fait("navigateur_fermer").length, 0, "les pages de A ne sont pas fermées");
  await act(async () => hook.ouvrir("https://site-b.fr/"));
  await attendre();
  assert.deepEqual(titres(hote), ["site-b.fr"], "onglets de B seulement");

  // Retour dans A : son Navigateur ouvert, ses deux onglets, l'actif gardé.
  await changer(A);
  assert.equal(hook.onglets.length, 1, "Navigateur de A rouvert");
  assert.deepEqual(titres(hote), ["site-a.fr", "docs-a.fr"]);
  assert.equal(hote.querySelector(".nav__onglet[aria-selected='true'] .nav__onglet-titre").textContent, "docs-a.fr");
  assert.equal(nav(B).onglets.length, 1, "le navigateur de B reste (caché)");
  assert.deepEqual(JSON.parse(localStorage.getItem(onglets.cleOnglets(B))).urls, ["https://site-b.fr/"], "chaque dossier garde ses adresses");
  assert.deepEqual(JSON.parse(localStorage.getItem(onglets.cleOnglets(A))).urls, ["https://site-a.fr/", "https://docs-a.fr/"]);

  // L'agent de B travaille pendant que A est affiché : sa liste n'entre pas dans la barre de A.
  ajouter("https://agent-b.fr/", B);
  await emettre("navigateur://onglets", liste(B));
  assert.deepEqual(titres(hote), ["site-a.fr", "docs-a.fr"]);
  assert.deepEqual(JSON.parse(localStorage.getItem(onglets.cleOnglets(A))).urls, ["https://site-a.fr/", "https://docs-a.fr/"], "rien de B gardé sous A");

  // Dossier C jamais ouvert ; l'agent de B ouvre son navigateur : C reste fermé, B l'affiche au retour.
  await changer(C);
  assert.equal(hook.onglets.length, 0);
  await emettre("navigateur://demande", { fenetre: "main", espace: B });
  assert.equal(hook.onglets.length, 0, "demande de l'agent de B : pas dans C");
  await changer(B);
  assert.equal(hook.onglets.length, 1, "Navigateur de B ouvert au retour");
  assert.deepEqual(titres(hote), ["site-b.fr", "agent-b.fr"]);
  await emettre("navigateur://demande", { fenetre: "main" });
  assert.equal(hook.onglets.length, 1);
  await act(async () => { racine.unmount(); hote.remove(); });
});

test("dossier retiré de la liste : son navigateur est fermé dans l'appli", async () => {
  recents.removeRecent(B);
  await attendre();
  assert.deepEqual(fait("navigateur_fermer_dossier").at(-1)?.[1], { espace: B });
});

test("accroches : appli (etat.rs, mod.rs, lib.rs) et banc", () => {
  const lire = (rel) => fs.readFileSync(path.join(ici, rel), "utf8");
  const etat = lire("src-tauri/src/navigateur/etat.rs");
  assert.match(etat, /pub\(crate\) fn cible\(fenetre: &str, espace: &str\) -> String/);
  assert.match(etat, /pub\(crate\) const MAX_DOSSIERS_VIVANTS: usize/);
  assert.match(etat, /fn un_navigateur_par_dossier\(\)/);
  assert.match(etat, /Some\(if espace\.trim\(\)\.is_empty\(\) \{ fenetre \} else \{ cible\(&fenetre, espace\.trim\(\)\) \}\)/, "l'agent vise le navigateur de SON dossier");
  const mod = lire("src-tauri/src/navigateur/mod.rs");
  assert.match(mod, /let bascule = etat::restaurer\(&label, &espace, &urls, actif\);/);
  assert.match(mod, /let zone = zone\.and_then\(Zone::valide\)\.filter\(\|_\| etat::est_affiche\(&nav\)\);/);
  assert.match(mod, /pub\(crate\) async fn navigateur_fermer_dossier\(/);
  assert.match(lire("src-tauri/src/lib.rs"), /navigateur::navigateur_fermer_dossier,/);
  assert.match(lire("scripts/audit-affichage/banc/navigateur.ts"), /navigateur_restaurer: \(a\) => \{\s*basculer\(/);
});
