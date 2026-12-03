const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

// 0.1.90 — chemins de fichiers TOUJOURS cliquables dans les messages de l'agent : Markdown, code
// inline, texte brut, tableaux, liens [x](chemin) ; absolus Windows/Unix, relatifs, ~/, ../,
// file://, accents, espaces entre guillemets, « :ligne ». Le clic ouvre le bon fichier (à la ligne).
const dom = new JSDOM("<!doctype html><body></body>");
global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.Element = dom.window.Element;
global.IS_REACT_ACT_ENVIRONMENT = true;

const racine = path.resolve(__dirname, "..");
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (module, filename) => {
    const js = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    module._compile(js, filename);
  };
}
const remplacants = {
  "../../lib/ipc": { api: { openExternalUrl: async () => {} } },
  "./MermaidDiagram": { MermaidDiagram: () => null },
  "@iconify/react": { Icon: () => null },
};
const charger = Module.prototype.require;
Module.prototype.require = function (id) {
  if (remplacants[id] && this.filename?.startsWith(path.join(racine, "src"))) return remplacants[id];
  return charger.call(this, id);
};
const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = require("react");
const { Markdown } = require(path.join(racine, "src/components/chat/Markdown.tsx"));
const { decouperLiens, estCheminFichier } = require(path.join(racine, "src/components/chat/liensChat.ts"));
const { resoudreCheminChat, ligneDuChemin } = require(path.join(racine, "src/lib/cheminsChat.ts"));

/** Rend le Markdown, clique chaque lien de fichier, rend les chemins reçus par onOpenFile. */
function cliques(text) {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const root = createRoot(hote);
  const ouverts = [];
  act(() => root.render(React.createElement(Markdown, { text, onOpenFile: (p) => ouverts.push(p) })));
  for (const b of hote.querySelectorAll(".chat-file-link")) act(() => b.click());
  act(() => root.unmount());
  hote.remove();
  return ouverts;
}

test("Markdown : texte brut, gras, listes, titres, citations", () => {
  assert.deepEqual(cliques("Modifié src/components/Workspace.tsx:120 et **src/lib/a.ts**."), ["src/components/Workspace.tsx:120", "src/lib/a.ts"]);
  assert.deepEqual(cliques("- C:\\Users\\Savinien\\Documents\\note.md\n- /home/agent/projets/x/README.md"), ["C:\\Users\\Savinien\\Documents\\note.md", "/home/agent/projets/x/README.md"]);
  assert.deepEqual(cliques("##### Voir `Cargo.toml`\n\n> lire ./docs/guide.md:3"), ["Cargo.toml", "./docs/guide.md:3"]);
});

test("Markdown : tableaux (cellules) et code inline avec espaces, ligne, file://", () => {
  const tableau = "| Fichier | Rôle |\n|---|---|\n| src/main.rs | entrée |\n| `tests/a.test.cjs:4` | test |";
  assert.deepEqual(cliques(tableau), ["src/main.rs", "tests/a.test.cjs:4"]);
  assert.deepEqual(cliques("Voir `C:\\Users\\Savinien\\Documents\\prime agent\\rapport.md`"), ["C:\\Users\\Savinien\\Documents\\prime agent\\rapport.md"]);
  assert.deepEqual(cliques("`file:///C:/Users/Sav/a%20b/c.md`"), ["C:/Users/Sav/a b/c.md"]);
  assert.deepEqual(cliques("commande `git add src/a.ts` puis `npm run build`"), [], "une commande n'est pas un lien");
});

test("Markdown : liens [texte](chemin) gardés cliquables (Windows, Unix, file://, relatif)", () => {
  assert.deepEqual(cliques("[le rapport](C:\\Users\\Sav\\rapport.md) et [la note](/home/agent/n.md)"), ["C:\\Users\\Sav\\rapport.md", "/home/agent/n.md"]);
  assert.deepEqual(cliques("[ici](file:///home/agent/a.txt) et [là](src/b.ts#L4)"), ["/home/agent/a.txt", "src/b.ts#L4"]);
  assert.deepEqual(cliques("[doc](https://exemple.fr/a.md)"), [], "une URL reste un lien web");
});

test("texte brut : accents, fichiers sans extension, guillemets avec espaces", () => {
  const f = (t) => decouperLiens(t).filter((s) => s.genre === "fichier").map((s) => s.texte);
  assert.deepEqual(f("voir Documents/Réunions/compte-rendu.md et src/Makefile"), ["Documents/Réunions/compte-rendu.md", "src/Makefile"]);
  assert.deepEqual(f("le Dockerfile et .gitignore"), ["Dockerfile", ".gitignore"]);
  assert.deepEqual(f("ouvre « C:\\Users\\Savinien\\Documents\\prime agent\\a.md » vite"), ["C:\\Users\\Savinien\\Documents\\prime agent\\a.md"]);
  assert.deepEqual(f('dans "/home/agent/mes docs/b.txt:7".'), ["/home/agent/mes docs/b.txt:7"]);
  assert.deepEqual(f("image logo.png et rapport.pdf"), ["logo.png", "rapport.pdf"]);
  assert.deepEqual(f("version 0.1.90, axe.int et e-mail a@b.md"), []);
});

test("estCheminFichier : valeurs entières (code inline, cible de lien)", () => {
  for (const v of ["src/a.ts", "C:\\a b\\c.md", "/x/y z.txt:3", "~/n.md", "../voisin/a.md", "file:///C:/a.md", "src/a.ts#L12", "Makefile"]) assert.ok(estCheminFichier(v), v);
  for (const v of ["https://a.fr/b.md", "npm run build", "git add src/a.ts", "/usr/bin/python3 /tmp/a.py", "bonjour", "0.1.90"]) assert.ok(!estCheminFichier(v), v);
});

test("resoudreCheminChat : espace, hors espace, ../, ~/, file://, ligne", () => {
  const ws = "C:\\Users\\Sav\\projet";
  assert.deepEqual(resoudreCheminChat("src/a.ts:12", ws), { genre: "espace", relatif: "src/a.ts", ligne: 12, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("C:\\Users\\sav\\PROJET\\src\\b.ts:3:5", ws), { genre: "espace", relatif: "src/b.ts", ligne: 3, colonne: 5 });
  assert.deepEqual(resoudreCheminChat("./docs/../src/c.ts", ws), { genre: "espace", relatif: "src/c.ts", ligne: null, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("../voisin/d.md", ws), { genre: "externe", absolu: "C:/Users/Sav/voisin/d.md", ligne: null, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("D:\\autre\\e.txt", ws), { genre: "externe", absolu: "D:/autre/e.txt", ligne: null, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("~/notes/f.md", "/home/agent/p"), { genre: "externe", absolu: "~/notes/f.md", ligne: null, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("file:///home/agent/p/g.rs#L8", "/home/agent/p"), { genre: "espace", relatif: "g.rs", ligne: 8, colonne: 1 });
  assert.deepEqual(resoudreCheminChat("\\\\?\\C:\\Users\\Sav\\projet\\h.ts", ws), { genre: "espace", relatif: "h.ts", ligne: null, colonne: 1 });
  assert.equal(resoudreCheminChat("https://a.fr/x.md", ws), null);
  assert.deepEqual(ligneDuChemin("a.ts:12:4"), { ligne: 12, colonne: 4 });
  assert.equal(ligneDuChemin("a.ts"), null);
});
