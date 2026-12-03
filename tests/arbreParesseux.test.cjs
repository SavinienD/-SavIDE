"use strict";
// 0.1.91 — arbre des fichiers paresseux : au montage, seul le dossier de travail est montré,
// replié, sans lecture du disque ; une lecture par clic (un niveau) ; « révéler » ne lit que la
// chaîne des parents ; rafraîchissement = dossiers dépliés seulement, sans redessiner Workspace.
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

const lectures = [];
const appels = new Map();
const ARBRE = {
  "": [{ name: "src", relativePath: "src", kind: "directory" }, { name: "a.txt", relativePath: "a.txt", kind: "file" }],
  src: [{ name: "b.ts", relativePath: "src/b.ts", kind: "file" }],
};
const fn = () => Promise.resolve(undefined);
const invoke = (cmd, args) => {
  appels.set(cmd, (appels.get(cmd) ?? 0) + 1);
  if (cmd === "list_workspace_entries_command") {
    const rel = args?.input?.relativePath ?? "";
    lectures.push(rel);
    return Promise.resolve((ARBRE[rel] ?? []).map((e) => ({ ...e, path: "/tmp/ws/" + e.relativePath })));
  }
  return Promise.resolve(undefined);
};
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "@tauri-apps/api/event") return { listen: () => Promise.resolve(() => {}), emit: fn, once: () => Promise.resolve(() => {}) };
  if (demande.startsWith("@tauri-apps/")) return new Proxy({ convertFileSrc: (p) => p, invoke }, { get: (t, k) => (k in t ? t[k] : fn) });
  if (demande === "@iconify/react") return { Icon: () => null };
  return charger.call(this, demande, parent, ...reste);
};

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = React;
const { FileTree } = require(path.join(ici, "src/components/FileTree.tsx"));
const { rafraichirArbre } = require(path.join(ici, "src/lib/rafraichirArbre.ts"));
test.after(() => { setTimeout(() => process.exit(), 300).unref(); });

const attendre = () => act(async () => { await new Promise((ok) => setTimeout(ok, 30)); });
async function monter() {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  const ref = React.createRef();
  const rien = () => {};
  await act(async () => {
    r.render(React.createElement(FileTree, { ref, workspacePath: "/tmp/ws", activeFile: null, onOpenFile: rien, onDragFile: rien }));
  });
  await attendre();
  return { hote, ref, demonter: () => act(async () => { r.unmount(); hote.remove(); }) };
}
const cliquer = async (el) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, detail: 1 })); }); await attendre(); };
const ligne = (hote, p) => hote.querySelector(`.tree-row[data-entry-path="${p}"]`);

test("montage : dossier de travail replié, aucune lecture ; un clic = une lecture d'un niveau", async () => {
  lectures.length = 0; appels.clear();
  const v = await monter();
  try {
    assert.deepEqual(lectures, [], "lecture du disque au montage");
    assert.equal(appels.get("explorateur_git") ?? 0, 0, "état git lu au montage");
    const racine = v.hote.querySelector('[data-testid="arbre-racine"]');
    assert.ok(racine && /ws/.test(racine.textContent), "dossier de travail affiché");
    assert.equal(ligne(v.hote, "src"), null);
    await cliquer(racine);
    assert.deepEqual(lectures, [""], "clic sur le dossier de travail : sa racine seulement");
    assert.ok(ligne(v.hote, "src"));
    await cliquer(ligne(v.hote, "src"));
    assert.deepEqual(lectures, ["", "src"], "clic sur src : un niveau");
    assert.ok(ligne(v.hote, "src/b.ts"));
    lectures.length = 0;
    await act(async () => { rafraichirArbre(); });
    await attendre();
    assert.deepEqual(lectures.sort(), ["", "src"], "rafraîchissement : dossiers dépliés seulement");
    await cliquer(ligne(v.hote, "src"));
    lectures.length = 0;
    await act(async () => { rafraichirArbre(); });
    await attendre();
    assert.deepEqual(lectures, [""], "dossier replié : non relu");
    await cliquer(v.hote.querySelector('[data-testid="arbre-racine"]'));
    lectures.length = 0;
    await act(async () => { rafraichirArbre(); });
    await attendre();
    assert.deepEqual(lectures, [], "dossier de travail replié : aucune lecture");
  } finally {
    await v.demonter();
  }
});

test("révéler un fichier : seule la chaîne des parents est lue", async () => {
  lectures.length = 0;
  const v = await monter();
  try {
    let ok;
    await act(async () => { ok = await v.ref.current.revealPath("src/b.ts"); });
    await attendre();
    assert.equal(ok, true);
    assert.deepEqual(lectures, ["", "src"]);
    assert.ok(ligne(v.hote, "src/b.ts"));
  } finally {
    await v.demonter();
  }
});

test("le jeton de rafraîchissement n'est plus un état de Workspace", () => {
  const w = fs.readFileSync(path.join(ici, "src/components/Workspace.tsx"), "utf8");
  assert.doesNotMatch(w, /useState[^;]*fileTreeRefreshToken|fileTreeRefreshToken/);
  assert.match(w, /rafraichirArbre\(\)/);
});
