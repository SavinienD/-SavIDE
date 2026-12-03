const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

// 0.1.90 — fichier ouvert révélé dans l'arbre : dossiers parents dépliés, ligne surlignée
// (active + sélectionnée) et amenée dans la vue. Le vrai FileTree est monté dans jsdom, l'API
// Tauri est remplacée par un faux disque.
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "Element", "HTMLElement", "Node", "localStorage", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Event", "KeyboardEvent", "MouseEvent", "CustomEvent"]) {
  try { global[k] = dom.window[k]; } catch {}
}
global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const defiles = [];
dom.window.HTMLElement.prototype.scrollIntoView = function () { defiles.push(this.dataset.entryPath); };
process.on("unhandledRejection", () => {});

const racine = path.resolve(__dirname, "..");
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (module, filename) => {
    const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    module._compile(js, filename);
  };
}
for (const ext of [".css", ".svg", ".png"]) Module._extensions[ext] = (module) => { module.exports = ""; };

// Faux disque : src/ > deep/ > a.ts, plus des voisins.
const disque = {
  "": [["src", "directory"], ["docs", "directory"], ["README.md", "file"]],
  src: [["deep", "directory"], ["main.ts", "file"]],
  "src/deep": [["a.ts", "file"], ["b.ts", "file"]],
  docs: [["guide.md", "file"]],
};
const lectures = [];
const entree = (parent, [name, kind]) => {
  const rel = parent ? `${parent}/${name}` : name;
  return { name, relativePath: rel, absolutePath: `/ws/${rel}`, kind, hasChildren: kind === "directory" };
};
const fn = () => Promise.resolve(undefined);
const api = new Proxy(
  {
    listEntries: async (_ws, rel) => {
      lectures.push(rel ?? "");
      return (disque[rel ?? ""] ?? []).map((e) => entree(rel ?? "", e));
    },
  },
  { get: (t, k) => (k in t ? t[k] : fn) },
);
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "../lib/ipc" && parent?.filename?.endsWith("FileTree.tsx")) return { api };
  if (demande === "./palette/useEtatGit") return { useEtatGit: () => null };
  if (demande === "@iconify/react") return { Icon: () => null };
  if (demande === "@tauri-apps/api/event") return { listen: () => Promise.resolve(() => {}), emit: fn };
  if (demande.startsWith("@tauri-apps/")) return new Proxy({ convertFileSrc: (p) => p, invoke: fn }, { get: (t, k) => (k in t ? t[k] : fn) });
  return charger.call(this, demande, parent, ...reste);
};

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = require("react");
const { FileTree } = require(path.join(racine, "src/components/FileTree.tsx"));

const attendre = () => new Promise((r) => setTimeout(r, 0));
const ligne = (hote, p) => hote.querySelector(`.tree-row[data-entry-path="${p}"]`);

test("révéler un fichier profond : parents dépliés, ligne surlignée et défilée dans la vue", async () => {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const root = createRoot(hote);
  const ref = React.createRef();
  const props = { ref, workspacePath: "/ws", onOpenFile: () => {}, activeFile: null };
  await act(async () => { root.render(React.createElement(FileTree, props)); await attendre(); });
  assert.equal(ligne(hote, "src"), null, "0.1.91 : dossier de travail replié au départ, rien lu");
  assert.equal(ligne(hote, "src/deep"), null, "src replié au départ");

  let ok;
  await act(async () => { ok = await ref.current.revealPath("src/deep/a.ts"); await attendre(); });
  // L'espace passe le fichier ouvert en activeFile (onglet actif).
  await act(async () => { root.render(React.createElement(FileTree, { ...props, activeFile: "src/deep/a.ts" })); await attendre(); });
  assert.equal(ok, true);
  assert.ok(ligne(hote, "src/deep"), "src déplié");
  const cible = ligne(hote, "src/deep/a.ts");
  assert.ok(cible, "src/deep déplié");
  assert.equal(cible.dataset.active, "true", "surbrillance du fichier ouvert");
  assert.equal(cible.dataset.selected, "true", "fichier sélectionné");
  assert.equal(ligne(hote, "src/deep/b.ts").dataset.active, "false");
  assert.equal(ligne(hote, "docs/guide.md"), null, "les autres dossiers restent repliés");
  assert.ok(defiles.includes("src/deep/a.ts"), "ligne amenée dans la vue (scrollIntoView)");
  assert.ok(lectures.includes("src") && lectures.includes("src/deep"), "chaque parent lu une fois");
  await act(async () => root.unmount());
});

test("l'espace révèle tout fichier ouvert et rouvre le volet de gauche", () => {
  const ws = fs.readFileSync(path.join(racine, "src/components/Workspace.tsx"), "utf8");
  const ouvrir = ws.slice(ws.indexOf("  const openFile = useCallback("), ws.indexOf("  const activateFileTab"));
  assert.equal((ouvrir.match(/revelerFichierRef\.current\(entry\.relativePath\)/g) ?? []).length, 2, "onglet déjà ouvert et nouvel onglet");
  assert.match(ws, /revelerFichierRef\.current = \(relativePath: string\) => \{\n\s+setGaucheReduite\(false\);\n\s+setRevelationEnAttente\(\{ chemin: relativePath, silencieux: true \}\);/);
});

test("volet de gauche rétabli : arbre, conversations et bouton ; sans relecture chaque seconde", () => {
  const ws = fs.readFileSync(path.join(racine, "src/components/Workspace.tsx"), "utf8");
  assert.match(ws, /const \[gaucheReduite, setGaucheReduite\] = useState\(dispositionInitiale\.gaucheReduite\);/);
  assert.ok(!ws.includes("const gaucheReduite = true"));
  assert.match(ws, /aria-label=\{gaucheReduite \? "Afficher le volet de gauche" : "Réduire le volet de gauche"\}/);
  assert.match(ws, /<ConversationList\n/);
  assert.match(ws, /\{panneauBasDetache \? null : voletPanneauBas\}/);
  assert.ok(!/setInterval\(refreshFileTreeSoon/.test(ws), "pas de relecture en boucle");
  assert.match(ws, /const ARBRE_ANTI_REBOND_MS = 500;/);
  assert.match(ws, /markConversationStreaming\(conversationId, false\);\n\s+refreshFileTreeSoon\(\);/);
  assert.match(ws, /title="Rafraîchir l'arbre"/);
});
