"use strict";
// 0.1.91 — « la fenêtre ne répond plus pendant que l'agent travaille » (Windows).
// Cause mesurée sur un poste Windows (0.1.89) : les zones CSS `-webkit-app-region: drag` faisaient créer à
// WebView2 ≈ 45 fenêtres Win32 sous la barre du haut, réordonnées 700 à 1 960 fois par seconde sur
// le fil de l'interface ; et chaque morceau de texte en flux de chaque session partait vers la page,
// où la conversation relançait un appel `daemon_sessions` par événement.
// Banc : la VRAIE ChatPane montée dans jsdom reçoit le flux d'un tour avec trois sous-agents ;
// on compte les appels IPC. `RACINE_BANC=<autre worktree>` mesure une autre version (avant).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

const ici = path.resolve(__dirname, "..");
const racine = path.resolve(process.env.RACINE_BANC || ici);
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "Element", "HTMLElement", "Node", "localStorage", "sessionStorage", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "HTMLTextAreaElement", "Event", "KeyboardEvent", "CustomEvent", "MouseEvent"]) {
  try { global[k] = dom.window[k]; } catch {}
}
global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.ResizeObserver = global.ResizeObserver;
global.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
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

// API Tauri simulées : écouteurs par nom d'événement, appels IPC comptés par commande.
const ecouteurs = new Map();
const appels = new Map();
const fn = () => Promise.resolve(undefined);
let invokeActuel = (cmd) => {
  appels.set(cmd, (appels.get(cmd) ?? 0) + 1);
  return Promise.resolve(cmd === "daemon_sessions" ? [] : undefined);
};
const invoke = (cmd, args) => invokeActuel(cmd, args);
const listen = (nom, f) => {
  ecouteurs.set(nom, [...(ecouteurs.get(nom) ?? []), f]);
  return Promise.resolve(() => ecouteurs.set(nom, (ecouteurs.get(nom) ?? []).filter((g) => g !== f)));
};
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "@tauri-apps/api/event") return { listen, emit: fn, once: () => Promise.resolve(() => {}) };
  if (demande.startsWith("@tauri-apps/")) return new Proxy({ convertFileSrc: (p) => p, invoke }, { get: (t, k) => (k in t ? t[k] : fn) });
  return charger.call(this, demande, parent, ...reste);
};
const emettre = (nom, payload) => (ecouteurs.get(nom) ?? []).forEach((f) => f({ event: nom, payload }));

const R = require(path.join(ici, "src/lib/regroupement.ts"));
const D = require(path.join(ici, "src/lib/deplacementFenetre.ts"));
const lire = (rel) => fs.readFileSync(path.join(ici, rel), "utf8");

test.after(() => { setTimeout(() => process.exit(), 300).unref(); });

function fausseMinuterie() {
  let t = 0, id = 0;
  const att = new Map();
  return {
    setTimeout: (f, ms) => { att.set(++id, { f, quand: t + ms }); return id; },
    clearTimeout: (i) => att.delete(i),
    avancer: (ms) => {
      t += ms;
      for (const [i, a] of [...att]) if (a.quand <= t) { att.delete(i); a.f(); }
    },
  };
}

test("regrouper : 200 demandes en une seconde = un seul appel, aucune perdue", () => {
  const m = fausseMinuterie();
  let n = 0;
  const r = R.regrouper(() => n++, 1000, m);
  for (let i = 0; i < 200; i++) { r(); m.avancer(4); }
  m.avancer(1000);
  assert.equal(n, 1);
  r(); m.avancer(1000);
  assert.equal(n, 2, "une demande après l'appel en refait un");
  r(); r.annuler(); m.avancer(2000);
  assert.equal(n, 2, "annulé au démontage");
});

test("seuls les changements d'état relancent les listes (jamais le texte en flux)", () => {
  assert.equal(R.changeLesSessions({ event: "status" }), true);
  assert.equal(R.changeLesSessions({ event: "daemon" }), true);
  assert.equal(R.changeLesSessions({ event: "stream" }), false);
  assert.equal(R.changeLesSessions({ event: "entry" }), false);
});

function noeud(attrs = {}, parent = null, interactif = false) {
  return { parentElement: parent, getAttribute: (k) => (k in attrs ? attrs[k] : null), matches: () => interactif };
}

test("déplacement : un appui dans la barre (hors bouton) déplace la fenêtre, Tauri garde ses éléments", () => {
  const barre = noeud({ "data-tauri-drag-region": "" });
  const titre = noeud({}, noeud({}, barre));
  assert.equal(D.zoneDe(titre), "glisser");
  assert.equal(D.zoneDe(barre), "tauri");
  assert.equal(D.zoneDe(noeud({}, barre, true)), null, "bouton");
  assert.equal(D.zoneDe(noeud({}, noeud({}, barre, true))), null, "icône dans un bouton");
  assert.equal(D.zoneDe(noeud({}, noeud({ "data-tauri-drag-region": "false" }, barre))), null);
  assert.equal(D.zoneDe(noeud({}, noeud({}))), null, "hors de la barre");
  const ecoutes = new Map();
  const doc = { addEventListener: (t, f) => ecoutes.set(t, f), removeEventListener: (t) => ecoutes.delete(t) };
  const faits = [];
  const retirer = D.brancherDeplacement(doc, () => ({ startDragging: async () => faits.push("glisser"), toggleMaximize: async () => faits.push("agrandir") }));
  const appui = (target, detail) => ecoutes.get("mousedown")({ button: 0, detail, target, defaultPrevented: false, preventDefault() {} });
  appui(titre, 1); appui(titre, 2); appui(barre, 1); appui(noeud({}, barre, true), 1);
  assert.deepEqual(faits, ["glisser", "agrandir"]);
  retirer();
  assert.equal(ecoutes.size, 0);
});

test("plus aucune zone CSS « app-region: drag » (régions WebView2) ; déplacement branché sous Windows", () => {
  const fichiers = [];
  const parcourir = (d) => {
    for (const e of fs.readdirSync(path.join(ici, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name);
      if (e.isDirectory()) parcourir(rel);
      else if (/\.(css|tsx?)$/.test(e.name)) fichiers.push(rel);
    }
  };
  parcourir("src");
  for (const f of fichiers) {
    const s = lire(f);
    assert.doesNotMatch(s, /app-region\s*:\s*drag/, f);
    assert.doesNotMatch(s, /AppRegion\s*:\s*["']drag/, f);
  }
  assert.match(lire("src/main.tsx"), /brancherDeplacement\(document/);
  const rs = lire("src-tauri/src/lib.rs");
  assert.match(rs, /zones_deplacement::couper\(webview\)/);
  assert.match(lire("src-tauri/src/zones_deplacement.rs"), /SetIsNonClientRegionSupportEnabled\(false\)/);
});

test("flux du service regroupé côté Rust, commandes hors du fil de l'interface", () => {
  assert.match(lire("src-tauri/src/daemon_client.rs"), /flux_regroupe::relayer\(rx/);
  assert.match(lire("src-tauri/src/connections.rs"), /flux_regroupe::relayer\(rx/);
  const sync = [];
  for (const f of ["gardien_page.rs", "offline.rs", "custom_providers.rs", "providers.rs", "comptes.rs", "repl_settings.rs", "harness_backup.rs", "import_dossier.rs", "skill_sync.rs", "navigateur/mod.rs"]) {
    const s = lire("src-tauri/src/" + f);
    for (const m of s.matchAll(/#\[tauri::command\]\n(?:\s*\/\/\/[^\n]*\n)*\s*pub(?:\((?:crate|super)\))? fn (\w+)/g)) sync.push(`${f}:${m[1]}`);
  }
  assert.deepEqual(sync, [], "commandes Tauri synchrones (exécutées sur le fil de l'interface)");
});

// React de la version mesurée (une seule copie de React avec la ChatPane chargée).
const depuisRacine = (m) => require(require.resolve(m, { paths: [racine] }));
const React = depuisRacine("react");
const { createRoot } = depuisRacine("react-dom/client");
const { act } = React;

test("banc : tour avec trois sous-agents en flux, appels IPC de la conversation", async () => {
  const { ChatPane } = require(path.join(racine, "src/components/chat/ChatPane.tsx"));
  const m = { provider: "anthropic", name: "claude-sonnet-4-5" };
  const rien = () => Promise.resolve(undefined);
  const props = {
    workspacePath: "/tmp/ws", conversationId: "parent", activeModel: m, modeModelSettings: { act: m, plan: m, goal: m },
    streamingModel: null, planWorkflow: { status: "idle" }, goalWorkflow: { status: "idle" }, isStreaming: true,
    history: [{ role: "user", parts: [{ type: "text", text: "lance trois sous-agents" }] }],
    subscribeEvents: () => () => {}, onSend: rien, onCompact: rien, onModeChange: rien, onModelPreferenceChange: rien,
    onImplementPlanFresh: rien, onStop: rien, onOpenFile: () => {}, onOpenSettings: () => {},
    externalDrops: { subscribe: () => () => {}, subscribeDrag: () => () => {} }, dropZoneRef: { current: null },
  };
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  await act(async () => { r.render(React.createElement(ChatPane, props)); });
  await act(async () => { await new Promise((ok) => setTimeout(ok, 50)); });
  appels.clear();
  // 3 s de flux : 4 sessions x 60 morceaux / s (mesuré sur le poste : 40 à 65 événements / s en
  // moyenne, pointes à 1 431 / s) ; un changement d'état par seconde.
  const sessions = ["parent", "enfant1", "enfant2", "enfant3"];
  let evenements = 0;
  const t0 = Date.now();
  for (let pas = 0; pas < 180; pas++) {
    await act(async () => {
      for (const s of sessions) {
        emettre("axe://daemon", { event: "stream", sessionId: s, data: { event: { type: "text_delta", delta: "mot " } } });
        evenements++;
      }
      if (pas % 60 === 0) {
        emettre("axe://daemon", { event: "status", sessionId: "enfant1", data: { status: "running" } });
        evenements++;
      }
      await new Promise((ok) => setTimeout(ok, 16));
    });
  }
  await act(async () => { await new Promise((ok) => setTimeout(ok, 1100)); });
  const duree = (Date.now() - t0) / 1000;
  const total = [...appels.values()].reduce((a, b) => a + b, 0);
  const sessionsLues = appels.get("daemon_sessions") ?? 0;
  console.log(`MESURE ${path.basename(racine)} : ${evenements} événements du service en ${duree.toFixed(1)} s -> ${total} appels IPC (${(total / duree).toFixed(1)} / s), dont daemon_sessions ${sessionsLues}`);
  await act(async () => { r.unmount(); hote.remove(); });
  if (racine === ici) assert.ok(sessionsLues <= 5, `daemon_sessions relu ${sessionsLues} fois`);
});

test("banc : activité relue sans changement pendant une minute — rendus de Workspace (et de ChatPane)", async (t) => {
  // Workspace s'abonne à useActivite ; ChatPane (non mémoïsée) est redessinée avec lui.
  const { useActivite } = require(path.join(racine, "src/lib/useActivite.ts"));
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const avant = { st: dom.window.setTimeout, ct: dom.window.clearTimeout, si: dom.window.setInterval, ci: dom.window.clearInterval };
  Object.assign(dom.window, { setTimeout, clearTimeout, setInterval, clearInterval });
  const liste = [{ id: "c1", status: "running", workspaceId: "/tmp/ws" }, { id: "sa", status: "running", parentId: "c1", workspaceId: "/tmp/ws" }];
  const invokeAvant = invokeActuel;
  invokeActuel = (cmd, args) => {
    appels.set(cmd, (appels.get(cmd) ?? 0) + 1);
    if (cmd === "daemon_sessions") return Promise.resolve(liste.map((x) => ({ ...x })));
    if (cmd === "daemon_call" && args?.input?.method === "activite.etat") return Promise.resolve({ attentes: [], agentsCli: [] });
    if (cmd === "list_active_turns") return Promise.resolve([]);
    return Promise.resolve(undefined);
  };
  let rendus = 0;
  function Sonde() { useActivite("banc-activite"); rendus++; return null; }
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  try {
    await act(async () => { r.render(React.createElement(Sonde)); });
    const vide = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    await act(async () => { t.mock.timers.tick(100); await vide(); });
    rendus = 0;
    const lectures0 = (appels.get("daemon_call") ?? 0) + (appels.get("daemon_sessions") ?? 0);
    for (let s = 0; s < 60; s++) await act(async () => { t.mock.timers.tick(1000); await vide(); });
    console.log(`MESURE ${path.basename(racine)} : activité inchangée pendant 60 s -> ${rendus} rendus de Workspace (et de ChatPane) par minute (${(appels.get("daemon_call") ?? 0) + (appels.get("daemon_sessions") ?? 0) - lectures0} relectures)`);
    if (racine === ici) assert.equal(rendus, 0);
  } finally {
    await act(async () => { r.unmount(); hote.remove(); });
    invokeActuel = invokeAvant;
    Object.assign(dom.window, { setTimeout: avant.st, clearTimeout: avant.ct, setInterval: avant.si, clearInterval: avant.ci });
  }
});
