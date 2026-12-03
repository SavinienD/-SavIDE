
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");

// Frappe fluide et rendu limité de la conversation (0.1.94) : la vraie ChatPane est montée dans jsdom
// (API Tauri et service remplacés par des fonctions vides). ChatBlocks est instrumenté au chargement
// (compteur de rendus ajouté au source transpilé, rien dans le code livré).
const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "Element", "HTMLElement", "Node", "localStorage", "sessionStorage", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "HTMLTextAreaElement", "Event", "KeyboardEvent", "CustomEvent"]) {
  try { global[k] = dom.window[k]; } catch {}
}
global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.ResizeObserver = global.ResizeObserver;
global.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
dom.window.matchMedia = global.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
process.on("unhandledRejection", () => {});

const racine = path.resolve(__dirname, "..");
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (module, filename) => {
    let s = fs.readFileSync(filename, "utf8");
    if (filename.endsWith(path.join("chat", "ChatPane.tsx"))) {
      s = s.replace(/(function ChatBlocks\(\{[^]*?\n\}\) \{\n)/, "$1  globalThis.__rendusChatBlocks = (globalThis.__rendusChatBlocks || 0) + 1;\n");
    }
    const js = ts.transpileModule(s, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    module._compile(js, filename);
  };
}
for (const ext of [".css", ".svg", ".png"]) Module._extensions[ext] = (module) => { module.exports = ""; };
const fn = () => Promise.resolve(undefined);
const proxyApi = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : fn) });
const charger = Module._load;
Module._load = function (demande, parent, ...reste) {
  if (demande === "@tauri-apps/api/event") return { listen: () => Promise.resolve(() => {}), emit: fn, once: () => Promise.resolve(() => {}) };
  if (demande.startsWith("@tauri-apps/")) return new Proxy({ convertFileSrc: (p) => p, invoke: fn }, { get: (t, k) => (k in t ? t[k] : fn) });
  return charger.call(this, demande, parent, ...reste);
};

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = require("react");
const { ChatPane } = require(path.join(racine, "src/components/chat/ChatPane.tsx"));
const { debutAffiche, TRANCHE_MESSAGES } = require(path.join(racine, "src/components/chat/rappelsStables.ts"));
const rien = () => Promise.resolve(undefined);

function historique(n, depuis = 0) {
  const h = [];
  for (let i = depuis; i < depuis + n; i++) {
    h.push({ role: "user", parts: [{ type: "text", text: "question " + i }] });
    h.push({ role: "assistant", parts: [{ type: "text", text: "réponse **" + i + "**" }] });
  }
  return h;
}

function proprietes(history) {
  const m = { provider: "anthropic", name: "claude-sonnet-4-5" };
  return {
    workspacePath: "/tmp/ws", conversationId: "c1", activeModel: m, modeModelSettings: { act: m, plan: m, goal: m },
    streamingModel: null, planWorkflow: { status: "idle" }, goalWorkflow: { status: "idle" }, isStreaming: false, history,
    subscribeEvents: () => () => {}, onSend: rien, onCompact: rien, onModeChange: rien, onModelPreferenceChange: rien,
    onImplementPlanFresh: rien, onStop: rien, onOpenFile: () => {}, onOpenSettings: () => {},
    externalDrops: { subscribe: () => () => {}, subscribeDrag: () => () => {} }, dropZoneRef: { current: null },
  };
}

async function monter(history) {
  const hote = document.createElement("div");
  document.body.appendChild(hote);
  const r = createRoot(hote);
  const t0 = performance.now();
  await act(async () => { r.render(React.createElement(ChatPane, proprietes(history))); });
  const ms = performance.now() - t0;
  await act(async () => { await new Promise((ok) => setTimeout(ok, 20)); });
  return {
    hote, ms,
    rendre: (h) => act(async () => { r.render(React.createElement(ChatPane, proprietes(h))); }),
    demonter: () => act(async () => { r.unmount(); hote.remove(); }),
  };
}

// Des minuteries de modules chargés (files, agents) gardent le processus en vie : sortie forcée à la fin.
test.after(() => { setTimeout(() => process.exit(), 300).unref(); });

const msgs = (hote) => hote.querySelectorAll(".chat-body .msg").length;

test("instrumentation de ChatBlocks présente", () => {
  const s = fs.readFileSync(path.join(racine, "src/components/chat/ChatPane.tsx"), "utf8");
  assert.match(s, /function ChatBlocks\(\{[^]*?\n\}\) \{\n/);
  assert.match(s, /const ChatBlocks = memo\(function ChatBlocks/);
  assert.match(s, /const BlockView = memo\(function BlockView/);
  const appel = s.match(/<ChatBlocks[^]*?\/>/)[0];
  assert.ok(!appel.includes("=>"), "aucun rappel recréé à chaque rendu dans l'appel de ChatBlocks");
});

test("50 frappes dans la saisie : 0 rendu de la liste des messages", async () => {
  const v = await monter(historique(200));
  try {
    assert.ok(globalThis.__rendusChatBlocks > 0, "compteur branché");
    const ta = v.hote.querySelector("textarea");
    assert.ok(ta, "zone de saisie");
    const ecrire = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set;
    globalThis.__rendusChatBlocks = 0;
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      await act(async () => {
        ecrire.call(ta, "x".repeat(i + 1));
        ta.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    }
    const ms = performance.now() - t0;
    assert.equal(ta.value.length, 50);
    assert.equal(globalThis.__rendusChatBlocks, 0, "ChatBlocks redessiné pendant la frappe");
    console.log(`MESURE frappe : 50 touches en ${ms.toFixed(0)} ms (${(ms / 50).toFixed(1)} ms/touche), rendus de ChatBlocks = 0`);
  } finally {
    await v.demonter();
  }
});

test("10 000 blocs : 150 montés au plus, « Afficher les messages précédents » en ajoute 150", async () => {
  const v = await monter(historique(5000));
  try {
    const n = msgs(v.hote);
    console.log(`MESURE ouverture 10 000 blocs : ${v.ms.toFixed(0)} ms, ${n} messages montés`);
    assert.ok(n <= TRANCHE_MESSAGES && n >= 100, `montés : ${n}`);
    assert.match(v.hote.textContent, /réponse 4999/, "dernier message affiché");
    assert.doesNotMatch(v.hote.textContent, /question 0\b/);
    const bouton = v.hote.querySelector('[data-testid="chat-messages-precedents"]');
    assert.ok(bouton && /Afficher les messages précédents/.test(bouton.textContent));
    await act(async () => { bouton.click(); });
    assert.equal(msgs(v.hote), n + TRANCHE_MESSAGES);
    assert.match(v.hote.textContent, /réponse 4999/);
  } finally {
    await v.demonter();
  }
});

test("lecture plus haut : rien ne disparaît au-dessus pendant que la conversation avance ; retour en bas : 150", async () => {
  const h = historique(400);
  const v = await monter(h);
  try {
    const corps = v.hote.querySelector(".chat-body");
    let haut = 0;
    Object.defineProperty(corps, "scrollHeight", { configurable: true, get: () => 20000 });
    Object.defineProperty(corps, "clientHeight", { configurable: true, get: () => 500 });
    Object.defineProperty(corps, "scrollTop", { configurable: true, get: () => haut, set: (x) => { haut = x; } });
    const n = msgs(v.hote);
    const premier = v.hote.querySelector(".chat-body .msg").textContent;
    await act(async () => { haut = 1000; corps.dispatchEvent(new dom.window.Event("scroll")); });
    await v.rendre(h.concat(historique(10, 400)));
    assert.equal(msgs(v.hote), n + 20, "début gelé pendant la lecture");
    assert.equal(v.hote.querySelector(".chat-body .msg").textContent, premier);
    assert.match(v.hote.textContent, /réponse 409/);
    await act(async () => { haut = 19500; corps.dispatchEvent(new dom.window.Event("scroll")); });
    assert.equal(msgs(v.hote), n, "retour en bas : de nouveau les derniers seulement");
    assert.match(v.hote.textContent, /réponse 409/);
  } finally {
    await v.demonter();
  }
});

test("debutAffiche : suit la fin, début gelé borné", () => {
  assert.equal(debutAffiche(10, null), 0);
  assert.equal(debutAffiche(10000, null), 10000 - TRANCHE_MESSAGES);
  assert.equal(debutAffiche(10000, 500), 500);
  assert.equal(debutAffiche(10000, -3), 0);
  assert.equal(debutAffiche(100, 9000), 0, "conversation raccourcie (rembobinage) : borné");
  assert.equal(debutAffiche(1000, 990), 1000 - TRANCHE_MESSAGES);
});
