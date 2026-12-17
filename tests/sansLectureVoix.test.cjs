"use strict";
// 17/12/2026 — « Lire à voix haute » retiré : plus de bouton 🔊 dans le
// compositeur, plus de synthèse vocale du navigateur dans l'interface.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

function fichiers(dossier) {
  const out = [];
  for (const e of fs.readdirSync(dossier, { withFileTypes: true })) {
    const p = path.join(dossier, e.name);
    if (e.isDirectory()) out.push(...fichiers(p));
    else if (/\.(tsx?|css)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("aucune lecture à voix haute dans l'interface", () => {
  const src = path.resolve(__dirname, "../src");
  for (const f of fichiers(src)) {
    const s = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(s, /speechSynthesis|SpeechSynthesisUtterance/, path.relative(src, f));
    assert.doesNotMatch(s, /[Ll]ire (la dernière réponse )?à voix haute|aria-label="Lire la réponse"/, path.relative(src, f));
  }
});
