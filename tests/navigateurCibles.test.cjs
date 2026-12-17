// Bibliothèque de la page du navigateur intégré : cibles des actions (référence eN,
// sélecteur CSS ou nom visible), sur un faux DOM minimal.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "src-tauri", "src", "navigateur", "page", "agent.js"), "utf8");

class El {
  constructor(tag, attrs = {}, texte = "", options = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.innerText = texte;
    this.textContent = texte;
    this.nodeType = 1;
    this.isConnected = true;
    this.cache = !!options.cache;
    this.children = [];
    this.parentElement = null;
    this.clics = 0;
    this.labels = options.labels || null;
    this.value = attrs.value || "";
  }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.cache ? 0 : 50, height: this.cache ? 0 : 20 }; }
  getClientRects() { return this.cache ? [] : [1]; }
  dispatchEvent() { return true; }
  focus() {}
  scrollIntoView() {}
  click() { this.clics += 1; }
  ajouter(...enfants) { for (const e of enfants) { e.parentElement = this; this.children.push(e); } return this; }
  tous() { return this.children.flatMap((e) => [e, ...e.tous()]); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  querySelectorAll(s) {
    s = String(s).trim();
    if (!/^[a-z*#\[][\w\-=\]\[#*"' ]*$/i.test(s) || /\s{2,}/.test(s)) {
      const err = new Error(`'${s}' is not a valid selector`);
      err.name = "SyntaxError";
      throw err;
    }
    const tous = this.tous();
    if (s === "*") return tous;
    if (s.startsWith("#")) return tous.filter((e) => e.attrs.id === s.slice(1));
    const attr = s.match(/^(\w*)\[(\w+)=["']?([^"'\]]+)["']?\]$/);
    if (attr) return tous.filter((e) => (!attr[1] || e.tagName === attr[1].toUpperCase()) && e.attrs[attr[2]] === attr[3]);
    if (/^\w+$/.test(s)) return tous.filter((e) => e.tagName === s.toUpperCase());
    return []; // sélecteur valable sans équivalent dans ce faux DOM (ex. « a b »)
  }
}

function page() {
  const body = new El("body");
  const champ = new El("input", { id: "nom", name: "nom" }, "", { labels: [{ innerText: "Votre nom" }] });
  const cache = new El("button", {}, "Envoyer", { cache: true });
  const envoyer = new El("button", { type: "submit" }, "Envoyer");
  const suite = new El("a", { href: "/suite" }, "Lire la suite");
  const texte = new El("p", {}, "Envoyer un message");
  body.ajouter(champ, cache, envoyer, suite, texte);
  const document = {
    body,
    documentElement: body,
    activeElement: body,
    title: "Essai",
    readyState: "complete",
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    getElementById: (id) => body.tous().find((e) => e.attrs.id === id) || null,
  };
  const window = {
    getComputedStyle: (el) => ({ display: el.cache ? "none" : "block", visibility: "visible", cursor: "auto" }),
  };
  const ctx = { window, document, location: { href: "http://a/", origin: "http://a" }, Map, WeakMap, URL, Error, String, Number, Math, Object, Array, JSON };
  vm.createContext(ctx);
  vm.runInContext(SCRIPT, ctx);
  return { api: window.__axecodeNavigateur, champ, cache, envoyer, suite };
}

test("version 2 de la bibliothèque (réinstallée sur les pages déjà ouvertes)", () => {
  assert.match(SCRIPT, /var VERSION = 2;/);
});

test("cible par nom visible : égal d'abord, en ignorant les éléments cachés", () => {
  const { api, envoyer, cache } = page();
  const r = api.cliquer("envoyer");
  assert.equal(r.element, "bouton « Envoyer »");
  assert.equal(envoyer.clics, 1);
  assert.equal(cache.clics, 0);
});

test("cible par nom partiel, puis par sélecteur CSS", () => {
  const { api, suite, envoyer } = page();
  assert.equal(api.cliquer("la suite").element, "lien « Lire la suite »");
  assert.equal(suite.clics, 1);
  api.cliquer("button[type=submit]");
  api.cliquer("button");
  assert.equal(envoyer.clics, 2, "premier élément VISIBLE du sélecteur");
});

test("un champ se trouve par son étiquette, son id ou son name", () => {
  const { api, champ } = page();
  for (const cible of ["Votre nom", "#nom", "input[name=nom]"]) {
    assert.equal(api.cliquer(cible).element, "champ « Votre nom »", cible);
  }
  assert.equal(champ.clics, 3);
});

test("références eN gardées ; cible absente : message clair", () => {
  const { api, envoyer } = page();
  assert.throws(() => api.cliquer("e1"), /élément e1 introuvable : relisez la page/);
  assert.throws(() => api.cliquer("Valider la commande"), /élément « Valider la commande » introuvable \(référence, sélecteur CSS ou nom\)/);
  assert.throws(() => api.cliquer("  "), /introuvable/);
  api.cliquer("Envoyer");
  assert.equal(envoyer.clics, 1);
});
