"use strict";
// navigateur intégré à plusieurs onglets : barre d'onglets (ouvrir, changer, fermer,
// clic du milieu), raccourcis (Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+Maj+Tab), liens du chat, état
// venu de l'appli (agent, page) et onglets gardés par dossier. L'appli (src-tauri/src/navigateur)
// est simulée par un petit registre d'onglets qui suit les mêmes règles qu'etat.rs.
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

// ----- appli simulée -----------------------------------------------------------------
const appels = [];
const ecouteurs = new Map();
const appli = { onglets: [], actif: null, n: 0, espace: null };
const page = (id, url = "") => ({ fenetre: "main", onglet: id, ouvert: false, url, titre: "", icone: "", chargement: false, pret: false, design: false, refus: null });
const liste = () => ({ fenetre: "main", actif: appli.actif, onglets: appli.onglets.map((o) => ({ ...o })) });
const normaliser = (a) => (/^https?:\/\//.test(a) ? a : `https://${a}/`);
function ajouter(url = "") {
  const id = `o${++appli.n}`;
  appli.onglets.push(page(id, url));
  appli.actif = id;
  return id;
}
function retirer(id) {
  const i = appli.onglets.findIndex((o) => o.onglet === id);
  if (i < 0) throw new Error(`onglet « ${id} » introuvable`);
  appli.onglets.splice(i, 1);
  if (appli.actif === id) appli.actif = (appli.onglets[i] ?? appli.onglets.at(-1))?.onglet ?? null;
}
const invoke = (cmd, args = {}) => {
  appels.push([cmd, args]);
  switch (cmd) {
    case "navigateur_restaurer":
      if (!(appli.onglets.length && appli.espace === args.espace)) {
        appli.onglets = [];
        appli.actif = null;
        for (const u of args.urls) ajouter(u);
        appli.actif = appli.onglets[Math.min(args.actif, appli.onglets.length - 1)]?.onglet ?? null;
        appli.espace = args.espace;
      }
      return Promise.resolve(liste());
    case "navigateur_nouvel_onglet":
      ajouter(args.adresse ? normaliser(args.adresse) : "");
      return Promise.resolve(liste());
    case "navigateur_changer_onglet":
      if (!appli.onglets.some((o) => o.onglet === args.onglet)) return Promise.reject(`onglet « ${args.onglet} » introuvable`);
      appli.actif = args.onglet;
      return Promise.resolve(liste());
    case "navigateur_fermer_onglet":
      retirer(args.onglet);
      return Promise.resolve(liste());
    case "navigateur_aller": {
      const o = appli.onglets.find((x) => x.onglet === (args.onglet ?? appli.actif));
      if (o) o.url = normaliser(args.adresse);
      return Promise.resolve(normaliser(args.adresse));
    }
    case "navigateur_fermer":
      return Promise.resolve(liste());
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
test.after(() => { setTimeout(() => process.exit(), 300).unref(); });

const attendre = () => act(async () => { await new Promise((ok) => setTimeout(ok, 30)); });
const emettre = async (nom, charge) => {
  await act(async () => { for (const f of ecouteurs.get(nom) ?? []) f({ payload: charge }); });
  await attendre();
};
const DOSSIER = "/tmp/projet-onglets";
let hook = null;
function Banc() {
  hook = useOngletNavigateur({
    workspacePath: DOSSIER, conversationId: "c1", settingsActive: false, remoteActive: false, activeTabIndex: -1, quitterAutres: () => {},
  });
  return React.createElement("div", null, hook.onglets.map((o) => React.createElement("section", { key: o.cle, "data-special": o.cle }, o.vue)));
}
async function monter() {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  await act(async () => { r.render(React.createElement(Banc)); });
  await attendre();
  return { hote, demonter: () => act(async () => { r.unmount(); hote.remove(); }) };
}
const barre = (hote) => [...hote.querySelectorAll(".nav__onglet")];
const titres = (hote) => barre(hote).map((o) => o.querySelector(".nav__onglet-titre").textContent);
const actifDom = (hote) => hote.querySelector(".nav__onglet[aria-selected='true']")?.dataset.onglet ?? null;
const souris = async (el, type, button = 0) => {
  await act(async () => { el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button })); });
  await attendre();
};
const sauve = () => JSON.parse(localStorage.getItem(onglets.cleOnglets(DOSSIER)) ?? "null");
const fait = (cmd) => appels.filter(([c]) => c === cmd);

test("logique sans React : sauvegarde, titres, voisins, icônes, raccourcis", () => {
  const l = { fenetre: "main", actif: "o2", onglets: [page("o1", "https://a.fr/x"), page("o2", ""), page("o3", "http://localhost:5173/")] };
  assert.deepEqual(onglets.ongletsASauver(l), { urls: ["https://a.fr/x", "http://localhost:5173/"], actif: 0 }, "onglet vide non gardé");
  assert.deepEqual(onglets.ongletsASauver({ ...l, actif: "o3" }).actif, 1);
  const st = new Map();
  const stockage = { getItem: (k) => st.get(k) ?? null, setItem: (k, v) => st.set(k, v) };
  assert.equal(onglets.sauverOnglets(stockage, "C:\\p\\", l), true);
  assert.equal(onglets.sauverOnglets(stockage, "C:/p", l), false, "même clé, rien de neuf");
  assert.deepEqual(onglets.lireOngletsSauves(stockage, "C:/p"), { urls: ["https://a.fr/x", "http://localhost:5173/"], actif: 0 });
  st.set(onglets.cleOnglets("/q"), JSON.stringify({ urls: ["javascript:alert(1)", "file:///etc/passwd", "https://ok.fr/", 3], actif: 9 }));
  assert.deepEqual(onglets.lireOngletsSauves(stockage, "/q"), { urls: ["https://ok.fr/"], actif: 0 }, "seulement http(s), actif borné");
  st.set(onglets.cleOnglets("/r"), "{pas du json");
  assert.deepEqual(onglets.lireOngletsSauves(stockage, "/r"), { urls: [], actif: 0 });
  assert.equal(onglets.titreOnglet({ titre: " Démo ", url: "http://x/" }), "Démo");
  assert.equal(onglets.titreOnglet({ titre: "", url: "http://localhost:5173/a" }), "localhost:5173");
  assert.equal(onglets.titreOnglet({ titre: "", url: "about:blank" }), "Nouvel onglet");
  assert.equal(onglets.voisin(l, 1), "o3");
  assert.equal(onglets.voisin({ ...l, actif: "o3" }, 1), "o1", "en boucle");
  assert.equal(onglets.voisin(l, -1), "o1");
  assert.equal(onglets.voisin({ ...l, onglets: [page("o1")] }, 1), null);
  assert.equal(onglets.iconeSure("data:image/png;base64,iVBORw0KGgo="), "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(onglets.iconeSure("https://a.fr/favicon.ico"), null);
  assert.equal(onglets.iconeSure("data:image/png;base64,x\" onerror=\"alert(1)"), null);
  const maj = onglets.majEtat(l, { ...page("o3", "http://localhost:5173/"), titre: "Vite" });
  assert.equal(maj.onglets[2].titre, "Vite");
  assert.equal(onglets.majEtat(l, page("o9")), l, "onglet inconnu : liste inchangée");
  assert.equal(onglets.majEtat(l, { ...page("o1"), fenetre: "autre" }), l, "autre fenêtre");
  const dansNav = { closest: (s) => (s === ".nav" ? {} : null) };
  assert.equal(onglets.dansNavigateur(dansNav), true);
  assert.equal(onglets.dansNavigateur({ closest: () => null }), false);
  assert.equal(onglets.dansNavigateur(null), false);
});

test("restauration au démarrage, barre d'onglets, ouvrir / changer / fermer / clic du milieu", async () => {
  localStorage.setItem(onglets.cleOnglets(DOSSIER), JSON.stringify({ urls: ["https://exemple.fr/doc", "http://localhost:5173/"], actif: 1 }));
  const { hote, demonter } = await monter();
  assert.deepEqual(fait("navigateur_restaurer").at(-1)[1], { espace: DOSSIER, urls: ["https://exemple.fr/doc", "http://localhost:5173/"], actif: 1 });
  assert.equal(barre(hote).length, 0, "Navigateur pas encore affiché");
  await act(async () => hook.ouvrir());
  await attendre();
  assert.deepEqual(titres(hote), ["exemple.fr", "localhost:5173"], "onglets rouverts (adresses seulement)");
  assert.equal(actifDom(hote), "o2");
  assert.equal(hote.querySelector(".nav__onglets").getAttribute("role"), "tablist");

  // + : nouvel onglet vide, actif, la barre d'adresse prend le focus.
  await souris(hote.querySelector(".nav__onglet-nouveau"), "click");
  assert.deepEqual(titres(hote), ["exemple.fr", "localhost:5173", "Nouvel onglet"]);
  assert.equal(actifDom(hote), "o3");
  assert.equal(document.activeElement, hote.querySelector(".nav__champ"));
  assert.ok(hote.querySelector(".nav__accueil"), "onglet vide : page d'accueil (serveurs du dossier)");

  // Clic sur un onglet : il devient actif ; la vue de la page est placée pour lui.
  await souris(barre(hote)[0], "click");
  assert.equal(actifDom(hote), "o1");
  assert.deepEqual(fait("navigateur_changer_onglet").at(-1)[1], { onglet: "o1" });
  assert.equal(hote.querySelector(".nav__champ").value, "https://exemple.fr/doc");
  assert.ok(fait("navigateur_placer").some(([, a]) => a.onglet === "o1"), "placer vise l'onglet actif");

  // × ferme ; clic du milieu ferme aussi.
  await souris(barre(hote)[2].querySelector(".nav__onglet-fermer"), "click");
  assert.deepEqual(titres(hote), ["exemple.fr", "localhost:5173"]);
  await souris(barre(hote)[1], "auxclick", 1);
  assert.deepEqual(titres(hote), ["exemple.fr"]);
  assert.deepEqual(fait("navigateur_fermer_onglet").map(([, a]) => a.onglet), ["o3", "o2"]);
  assert.deepEqual(sauve(), { urls: ["https://exemple.fr/doc"], actif: 0 }, "gardé pour ce dossier");
  await demonter();
});

test("raccourcis : Ctrl+T, Ctrl+Tab, Ctrl+Maj+Tab dans le navigateur ; Ctrl+W ferme l'onglet puis le Navigateur", async () => {
  const { hote, demonter } = await monter();
  await act(async () => hook.ouvrir());
  await attendre();
  const avant = barre(hote).length;
  const dedans = { target: hote.querySelector(".nav__champ") };
  const dehors = { target: document.body };
  assert.equal(hook.raccourci("nouveau", dehors), false, "hors du navigateur : Ctrl+T reste « nouvelle conversation »");
  let r;
  await act(async () => { r = hook.raccourci("nouveau", dedans); });
  await attendre();
  assert.equal(r, true);
  assert.equal(barre(hote).length, avant + 1);
  const ids = barre(hote).map((o) => o.dataset.onglet);
  assert.equal(actifDom(hote), ids.at(-1));
  await act(async () => { hook.raccourci("suivant", dedans); });
  await attendre();
  assert.equal(actifDom(hote), ids[0], "Ctrl+Tab : suivant, en boucle");
  await act(async () => { hook.raccourci("precedent", dedans); });
  await attendre();
  assert.equal(actifDom(hote), ids.at(-1), "Ctrl+Maj+Tab : précédent");
  // Ctrl+W : ferme l'onglet actif, puis le dernier ferme le Navigateur.
  for (let i = ids.length; i > 0; i--) {
    await act(async () => { assert.equal(hook.fermerSiActif(), true); });
    await attendre();
  }
  assert.equal(hook.onglets.length, 0, "dernier onglet fermé : Navigateur fermé");
  assert.ok(fait("navigateur_fermer").length >= 1);
  assert.equal(hook.fermerSiActif(), false, "Navigateur fermé : Ctrl+W ferme le fichier");
  assert.equal(hook.raccourci("suivant", dedans), false);
  // Rouvert sans onglet : un onglet vide est créé.
  await act(async () => hook.ouvrir());
  await attendre();
  assert.deepEqual(titres(hote), ["Nouvel onglet"]);
  await demonter();
});

test("liens du chat : dans l'onglet vide, sinon un nouvel onglet ; agent et page via les événements", async () => {
  const { hote, demonter } = await monter();
  await act(async () => hook.ouvrir());
  await attendre();
  const vide = actifDom(hote);
  await act(async () => hook.ouvrir("https://docs.rs/"));
  await attendre();
  assert.deepEqual(fait("navigateur_aller").at(-1)[1], { adresse: "https://docs.rs/", onglet: vide }, "onglet vide réutilisé");
  // L'appli confirme l'adresse (événement d'état de l'onglet).
  await emettre("navigateur://etat", { ...page(vide, "https://docs.rs/"), ouvert: true, titre: "Docs.rs", icone: "data:image/png;base64,iVBORw0KGgo=" });
  assert.equal(titres(hote).at(-1), "Docs.rs");
  assert.equal(barre(hote).at(-1).querySelector("img.nav__onglet-icone").getAttribute("src"), "data:image/png;base64,iVBORw0KGgo=");
  await emettre("navigateur://etat", { ...page(vide, "https://docs.rs/"), ouvert: true, titre: "Docs.rs", icone: "https://pistage.fr/i.png" });
  assert.equal(barre(hote).at(-1).querySelector("img"), null, "icône hors data: jamais chargée");
  appli.onglets.find((o) => o.onglet === vide).url = "https://docs.rs/";
  const n = barre(hote).length;
  await act(async () => hook.ouvrir("http://localhost:3000/"));
  await attendre();
  assert.deepEqual(fait("navigateur_nouvel_onglet").at(-1)[1], { adresse: "http://localhost:3000/" });
  assert.equal(barre(hote).length, n + 1);

  // L'agent (ou un lien _blank de la page) ouvre un onglet : l'appli diffuse la liste.
  ajouter("https://agent.fr/");
  await emettre("navigateur://onglets", liste());
  assert.equal(titres(hote).at(-1), "agent.fr");
  assert.equal(actifDom(hote), appli.actif);
  await emettre("navigateur://onglets", { ...liste(), fenetre: "autre-fenetre", onglets: [] });
  assert.equal(barre(hote).length, appli.onglets.length, "liste d'une autre fenêtre ignorée");
  assert.ok(sauve().urls.includes("https://agent.fr/"));
  await demonter();
});

test("accroches : Workspace, appli, module du noyau", () => {
  const ws = fs.readFileSync(path.join(ici, "src/components/Workspace.tsx"), "utf8");
  assert.match(ws, /nouvelleConversation: \(e\) => \{ if \(navigateur\.raccourci\("nouveau", e\)\) return;/);
  assert.match(ws, /conversationSuivante: \(e\) => \(navigateur\.raccourci\("suivant", e\)/);
  assert.match(ws, /conversationPrecedente: \(e\) => \(navigateur\.raccourci\("precedent", e\)/);
  const lib = fs.readFileSync(path.join(ici, "src-tauri/src/lib.rs"), "utf8");
  for (const c of ["navigateur_restaurer", "navigateur_onglets", "navigateur_nouvel_onglet", "navigateur_changer_onglet", "navigateur_fermer_onglet"]) {
    assert.ok(lib.includes(`navigateur::${c},`), c);
  }
  const vue = fs.readFileSync(path.join(ici, "src-tauri/src/navigateur/vue.rs"), "utf8");
  assert.ok(vue.includes("onglet_depuis_page"), "lien _blank / clic du milieu : nouvel onglet");
  assert.ok(vue.includes("axecode-onglet://") && vue.includes("SCRIPT_RACCOURCIS"), "raccourcis tapés dans la page");
  const py = fs.readFileSync(path.join(ici, "python/axecode_kernel/navigateur.py"), "utf8");
  for (const f of ["onglets", "nouvel_onglet", "changer_onglet", "fermer_onglet"]) assert.match(py, new RegExp(`^def ${f}\\(`, "m"), f);
});
