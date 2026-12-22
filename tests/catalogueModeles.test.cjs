// catalogue des fournisseurs intégrés complété par GET /v1/models.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

function charger(rel) {
  const p = path.resolve(__dirname, rel);
  const js = ts.transpileModule(fs.readFileSync(p, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const m = new Module(p, module);
  m.filename = p;
  m.paths = Module._nodeModulePaths(path.dirname(p));
  m._compile(js, p);
  return m.exports;
}
const C = charger("../src/lib/catalogueModeles.ts");

const T = ["off", "low", "medium", "high"];
const base = [
  { value: "anthropic:claude-opus-5-5", provider: "anthropic", label: "Opus 5.5", thinking: T, defaultThinking: "medium" },
  { value: "anthropic:claude-haiku-5-5", provider: "anthropic", label: "Haiku 5.5", thinking: T, defaultThinking: "medium" },
  { value: "openai:gpt-6-sol", provider: "openai", label: "GPT-6 Sol", thinking: T, defaultThinking: "medium", supportsFast: true },
  { value: "google:gemini-3.8-flash", provider: "google", label: "Gemini", thinking: T, defaultThinking: "high" },
];

test("nouveaux modèles ajoutés après ceux du fournisseur, sans doublon ni version datée", () => {
  const out = C.completerCatalogue(base, {
    fournisseurs: {
      anthropic: [
        { id: "claude-opus-6", label: "Claude Opus 6" },
        { id: "claude-opus-5-5", label: "Claude Opus 5.5 (nouveau nom)" },
        { id: "claude-opus-5-5-20261001" },
        { id: "claude-opus-6" },
      ],
      openai: [{ id: "gpt-6-nova" }, { id: "text-embedding-4" }, { id: "gpt-6-sol-2026-10-01" }, { id: "gpt-6-tts" }],
    },
  });
  assert.deepEqual(out.map((m) => m.value), [
    "anthropic:claude-opus-5-5", "anthropic:claude-haiku-5-5", "anthropic:claude-opus-6",
    "openai:gpt-6-sol", "openai:gpt-6-nova", "google:gemini-3.8-flash",
  ]);
  // Réglages connus gardés (nom de la liste en dur) ; réglages du fournisseur pour les nouveaux.
  assert.equal(out[0].label, "Opus 5.5");
  assert.equal(out[2].label, "Opus 6");
  assert.deepEqual(out[2].thinking, T);
  assert.equal(out[4].label, "GPT-6 Nova");
  assert.equal(out[4].supportsFast, true);
});

test("rien de découvert (hors ligne, pas connecté) : la liste en dur telle quelle", () => {
  assert.deepEqual(C.completerCatalogue(base, null), base);
  assert.deepEqual(C.completerCatalogue(base, { fournisseurs: {} }), base);
});

test("noms tirés de l'identifiant", () => {
  assert.equal(C.libelleModele("anthropic", "claude-sonnet-6-1"), "Sonnet 6.1");
  assert.equal(C.libelleModele("anthropic", "claude-fable-6", "Claude Fable 6"), "Fable 6");
  assert.equal(C.libelleModele("openai", "gpt-7"), "GPT-7");
  assert.equal(C.modeleDeChat("openai", "o5-mini"), true);
  assert.equal(C.modeleDeChat("openai", "whisper-2"), false);
});

// Liste calculée par le moteur (compte + models.dev) : elle remplace le repli.
const cat = (id, extra = {}) => ({ id, label: id, reflexion: ["low", "medium", "high"], reflexionDefaut: "medium", masque: false, defaut: false, ...extra });

test("liste du compte : remplace le repli, défaut en tête, anciens masqués hors du choix", () => {
  const out = C.completerCatalogue(base, {
    modeles: {
      openai: [
        cat("gpt-6.2-sol", { label: "GPT-6.2 Sol", defaut: true }),
        cat("gpt-6-luna", { label: "GPT-6 Luna", reflexion: ["off", "low", "max", "ultra"], reflexionDefaut: "max" }),
        cat("gpt-5.5", { masque: true }),
      ],
    },
  });
  assert.deepEqual(out.map((m) => m.value), [
    "anthropic:claude-opus-5-5", "anthropic:claude-haiku-5-5",
    "openai:gpt-6.2-sol", "openai:gpt-6-luna", "openai:gpt-5.5", "google:gemini-3.8-flash",
  ]);
  assert.ok(!out.some((m) => m.value === "openai:gpt-6-sol"), "repli remplacé : seul le compte compte");
  assert.equal(out[2].supportsFast, true);
  assert.deepEqual(out[3].thinking, ["off", "low", "max"], "niveaux inconnus écartés");
  assert.equal(out[3].defaultThinking, "max");
  assert.equal(out[4].masque, true);
  // Les anciens restent proposés (section « Anciens modèles » du menu), marqués.
  assert.ok(C.modelesProposes(out).some((m) => m.value === "openai:gpt-5.5" && m.masque));
  assert.ok(C.modelesProposes(out, "openai:gpt-5.5").some((m) => m.value === "openai:gpt-5.5"));
});

// Anciens modèles Claude de nouveau dans le choix.
const claudeCompte = {
  modeles: {
    anthropic: [
      cat("claude-fable-5-2", { defaut: true }), cat("claude-haiku-5-5"), cat("claude-sonnet-5-5"), cat("claude-opus-5-5"),
      cat("claude-fable-5-1", { masque: true }), cat("claude-opus-5", { masque: true }), cat("claude-opus-4-8", { masque: true }),
      cat("claude-opus-4-5-20251101", { label: "Opus 4.5", masque: true }),
      cat("claude-haiku-4-5-20250101", { masque: true }), cat("claude-haiku-4-5-20251001", { label: "Haiku 4.5", masque: true }),
      cat("claude-sonnet-4-6-20260217", { masque: true }), cat("claude-sonnet-4-6", { masque: true }),
    ],
  },
};

test("anciens Claude : tous proposés, marqués, après les actuels", () => {
  const out = C.completerCatalogue(base, claudeCompte).filter((m) => m.provider === "anthropic");
  const proposes = C.modelesProposes(out);
  assert.deepEqual(proposes.filter((m) => !m.masque).map((m) => m.value.slice(10)),
    ["claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]);
  assert.deepEqual(proposes.filter((m) => m.masque).map((m) => m.value.slice(10)),
    ["claude-fable-5-1", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-5-20251101", "claude-haiku-4-5-20251001", "claude-sonnet-4-6"]);
});

test("versions datées regroupées sous leur nom : la plus récente, ou le nom sans date s'il est annoncé", () => {
  const out = C.completerCatalogue(base, claudeCompte).map((m) => m.value);
  assert.ok(out.includes("anthropic:claude-haiku-4-5-20251001"));
  assert.ok(!out.includes("anthropic:claude-haiku-4-5-20250101"), "version datée plus ancienne écartée");
  assert.ok(out.includes("anthropic:claude-sonnet-4-6") && !out.includes("anthropic:claude-sonnet-4-6-20260217"));
  assert.equal(out.filter((v) => v.includes("haiku-4-5")).length, 1);
  assert.deepEqual(C.regrouperDatees([{ id: "gpt-5-2025-08-07" }, { id: "gpt-5-2025-10-01" }, { id: "gpt-6" }]).map((m) => m.id),
    ["gpt-5-2025-10-01", "gpt-6"]);
});

test("conversation sur un ancien modèle : gardée telle quelle (pas de remplacement)", () => {
  const out = C.completerCatalogue(base, claudeCompte);
  for (const v of ["anthropic:claude-opus-4-8", "anthropic:claude-opus-4-5-20251101", "anthropic:claude-fable-5-1"]) {
    assert.equal(C.modeleDeRemplacement(v, out).value, v);
  }
});

test("compte gratuit : un modèle absent de la liste du compte n'est pas proposé", () => {
  const out = C.completerCatalogue(base, { modeles: { openai: [cat("gpt-6.2-sol", { defaut: true })] } });
  assert.deepEqual(out.filter((m) => m.provider === "openai").map((m) => m.value), ["openai:gpt-6.2-sol"]);
});

test("conversation sur un modèle retiré : remplaçant de la même famille, sinon défaut du fournisseur", () => {
  const out = C.completerCatalogue(base, {
    modeles: { anthropic: [cat("claude-fable-5-2", { defaut: true }), cat("claude-opus-5-5"), cat("claude-opus-4-8", { masque: true })] },
  });
  assert.equal(C.modeleDeRemplacement("anthropic:claude-opus-4-8", out).value, "anthropic:claude-opus-4-8", "masqué mais connu : gardé");
  assert.equal(C.modeleDeRemplacement("anthropic:claude-opus-4-1", out).value, "anthropic:claude-opus-5-5");
  assert.equal(C.modeleDeRemplacement("anthropic:claude-instant-1", out).value, "anthropic:claude-fable-5-2");
  assert.equal(C.modeleDeRemplacement("inconnu:x", out).value, out[0].value);
});

test("compte déconnecté : le même modèle sur un autre compte du même fournisseur", () => {
  const out = C.completerCatalogue(base, { modeles: { anthropic: [cat("claude-fable-5-2", { defaut: true }), cat("claude-opus-5-5")] } })
    .filter((m) => m.provider === "openai")
    .concat([
      { value: "anthropic~2:claude-fable-5-2", provider: "anthropic~2", label: "Fable", thinking: ["off"], defaultThinking: "off" },
      { value: "anthropic~2:claude-opus-5-5", provider: "anthropic~2", label: "Opus", thinking: ["off"], defaultThinking: "off" },
    ]);
  assert.equal(C.modeleDeRemplacement("anthropic:claude-opus-5-5", out).value, "anthropic~2:claude-opus-5-5");
  assert.equal(C.modeleDeRemplacement("anthropic:claude-instant-1", out).value, "anthropic~2:claude-fable-5-2");
  assert.equal(C.modeleDeRemplacement("anthropic~3:claude-opus-4-1", out).value, "anthropic~2:claude-opus-5-5");
});

test("panne réseau ou moteur ancien : sans liste calculée, le repli (et l'ancien complément)", () => {
  assert.deepEqual(C.completerCatalogue(base, { modeles: {} }), base);
  assert.deepEqual(C.completerCatalogue(base, { modeles: { openai: [] } }), base);
});

// Modèles nouveaux visibles sans nouvelle version de l'appli.
test("modèle annoncé par le compte mais inconnu de la liste en dur : proposé tel que le moteur le calcule", () => {
  const out = C.completerCatalogue(base, {
    modeles: {
      openai: [
        cat("gpt-6.3-astra", { label: "GPT-6.3 Astra", defaut: true }),
        cat("gpt-6.2-sol", { label: "GPT-6.2 Sol" }),
        cat("gpt-6.6-luna", { label: "GPT-6.6 Luna", reflexion: ["low", "medium", "high", "xhigh", "max"], reflexionDefaut: "medium" }),
        cat("gpt-6-luna", { label: "GPT-6 Luna", masque: true }),
      ],
    },
  });
  const openai = out.filter((m) => m.provider === "openai");
  assert.deepEqual(openai.map((m) => m.value), ["openai:gpt-6.3-astra", "openai:gpt-6.2-sol", "openai:gpt-6.6-luna", "openai:gpt-6-luna"]);
  const luna = openai.find((m) => m.value === "openai:gpt-6.6-luna");
  assert.equal(luna.label, "GPT-6.6 Luna");
  assert.deepEqual(luna.thinking, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(luna.defaultThinking, "medium");
  assert.equal(luna.supportsFast, true);
  assert.ok(!luna.masque);
  assert.ok(!openai.some((m) => m.value === "openai:gpt-6.1-terra"), "liste du compte, pas la liste en dur");
});

test("Sol et Luna visibles, nouveaux Claude et Google aussi", () => {
  const out = C.completerCatalogue(base, {
    modeles: {
      anthropic: [cat("claude-opus-6-1", { label: "Opus 6.1", defaut: true }), cat("claude-opus-5-5", { label: "Opus 5.5", masque: true })],
      openai: [cat("gpt-6.3-astra", { defaut: true }), cat("gpt-6.2-sol"), cat("gpt-6.1-terra"), cat("gpt-6-luna")],
      google: [cat("gemini-5-flash", { label: "Gemini 5 Flash", defaut: true })],
    },
  });
  const visibles = out.filter((m) => !m.masque).map((m) => m.value);
  for (const v of ["openai:gpt-6.2-sol", "openai:gpt-6-luna", "anthropic:claude-opus-6-1", "google:gemini-5-flash"]) {
    assert.ok(visibles.includes(v), v);
  }
  assert.ok(!visibles.includes("google:gemini-3.8-flash"), "Google : la liste du compte remplace le repli");
});

test("actualisation : nouvel essai rapproché après une panne réseau, jamais après un refus du compte", () => {
  const reseau = { openai: "network error: openai oauth refresh failed: error sending request for url (https://auth.openai.com/oauth/token)" };
  const refus = { openai: "auth error: openai oauth refresh failed with 401 Unauthorized: invalid_refresh_token" };
  assert.equal(C.nouvelEssaiApres(reseau, 0), C.NOUVEL_ESSAI_RESEAU_MS);
  assert.equal(C.nouvelEssaiApres(reseau, C.ESSAIS_RESEAU_MAX), null, "au plus cinq essais rapprochés");
  assert.equal(C.nouvelEssaiApres(refus, 0), null);
  assert.equal(C.nouvelEssaiApres({}, 0), null);
  assert.equal(C.nouvelEssaiApres(undefined, 0), null);
});

test("avis du menu : compte à reconnecter, ou liste non relue (ancienne gardée)", () => {
  const titre = (p) => ({ openai: "ChatGPT", anthropic: "Claude" })[p] ?? p;
  // Une panne réseau n'est plus passée sous silence : la liste affichée est l'ancienne.
  assert.deepEqual(
    C.avisCatalogue({ openai: "auth error: openai oauth refresh failed with 401 Unauthorized", anthropic: "network error: model list failed: error sending request" }, titre),
    [
      { provider: "openai", texte: "ChatGPT\u00a0: compte à reconnecter pour lire ses modèles" },
      { provider: "anthropic", texte: "Claude\u00a0: liste non relue (hors ligne), dernière liste gardée" },
    ],
  );
  assert.deepEqual(C.avisCatalogue({ google: "models HTTP 403 Forbidden: PERMISSION_DENIED" }, titre).map((a) => a.provider), ["google"]);
  assert.deepEqual(C.avisCatalogue({ anthropic: "models HTTP 529 Overloaded" }, titre),
    [{ provider: "anthropic", texte: "Claude\u00a0: liste non relue, dernière liste gardée" }]);
  assert.deepEqual(C.avisCatalogue(null, titre), []);
  assert.deepEqual(C.avisCatalogue({}, titre), []);
});

// Opus 5.6 absent le 22/12/2026 : relecture au démarrage et à l'ouverture du menu.
test("menu ouvert : liste relue si la dernière lecture a plus d'une heure ou a échoué", () => {
  const h = C.RELECTURE_MENU_MS;
  assert.equal(h, 3_600_000);
  assert.equal(C.relireALOuverture(null, null, 1_000), true, "jamais lue");
  assert.equal(C.relireALOuverture(0, {}, h - 1), false, "lue il y a moins d'une heure");
  assert.equal(C.relireALOuverture(0, {}, h), true, "une heure");
  assert.equal(C.relireALOuverture(10_000, {}, 5_000), true, "horloge revenue en arrière");
  const reseau = { anthropic: "network error: error sending request" };
  assert.equal(C.relireALOuverture(0, reseau, C.NOUVEL_ESSAI_RESEAU_MS - 1), false, "pas à chaque ouverture");
  assert.equal(C.relireALOuverture(0, reseau, C.NOUVEL_ESSAI_RESEAU_MS), true, "échec il y a deux minutes");
});

test("menu des modèles : relecture à l'ouverture, bouton Actualiser, avis sous le bouton", () => {
  const menu = fs.readFileSync(path.resolve(__dirname, "../src/components/chat/MenuModeles.tsx"), "utf8");
  assert.match(menu, /useEffect\(\(\) => \{\s*relireSiAncienne\(\);\s*\}, \[\]\)/);
  assert.match(menu, /data-action="actualiser-modeles"/);
  assert.match(menu, /Actualiser la liste/);
  assert.match(menu, /data-avis-catalogue=\{a\.provider\}/);
  const hook = fs.readFileSync(path.resolve(__dirname, "../src/lib/useCatalogueModeles.ts"), "utf8");
  assert.match(hook, /luLe = c\.fetchedAtMs \?\? null;/);
  assert.match(hook, /export function relireSiAncienne\(\): void \{\s*if \(enCours \|\| !relireALOuverture\(luLe, erreurs, Date\.now\(\)\)\) return;\s*void relireForce\(\);/);
});

test("liste de repli (sans réseau) : Opus 5.6 en tête, Sonnet 5.6, réglages de la génération 5.5", () => {
  const M = charger("../src/lib/models.ts").MODELS;
  const claude = M.filter((m) => m.provider === "anthropic");
  assert.deepEqual(claude.slice(0, 2).map((m) => [m.value, m.label]),
    [["anthropic:claude-opus-5-6", "Opus 5.6"], ["anthropic:claude-sonnet-5-6", "Sonnet 5.6"]]);
  const opus55 = M.find((m) => m.value === "anthropic:claude-opus-5-5");
  const sonnet55 = M.find((m) => m.value === "anthropic:claude-sonnet-5-5");
  assert.deepEqual([claude[0].thinking, claude[0].defaultThinking], [opus55.thinking, opus55.defaultThinking]);
  assert.deepEqual([claude[1].thinking, claude[1].defaultThinking], [sonnet55.thinking, sonnet55.defaultThinking]);
  // Liste du compte lue : elle remplace le repli, dans l'ordre du moteur (Opus 5.6 défaut en tête).
  const out = C.completerCatalogue(M, { modeles: { anthropic: [cat("claude-opus-5-6", { label: "Opus 5.6", defaut: true }),
    cat("claude-sonnet-5-6", { label: "Sonnet 5.6" }), cat("claude-opus-5-5", { label: "Opus 5.5", masque: true })] } });
  const a = out.filter((m) => m.provider === "anthropic");
  assert.deepEqual(a.map((m) => [m.value.slice(10), !!m.masque]), [["claude-opus-5-6", false], ["claude-sonnet-5-6", false], ["claude-opus-5-5", true]]);
});

test("hook : lecture forcée au démarrage, à la connexion, au retour du réseau ; Actualiser relit aussi les détails", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../src/lib/useCatalogueModeles.ts"), "utf8");
  assert.match(src, /invoke<CatalogueDecouvert>\("catalogue_modeles", \{ forcer, details \}\)/);
  assert.match(src, /if \(minuterie === null\) \{\s*void relireForce\(\);/, "démarrage : lecture forcée");
  assert.match(src, /addEventListener\(PROVIDERS_CHANGED_EVENT, \(\) => void relireForce\(\)\)/, "connexion d'un compte");
  assert.match(src, /addEventListener\("online", \(\) => void relireForce\(\)\)/, "retour du réseau");
  assert.match(src, /export async function actualiserCatalogue\(\): Promise<void> \{\s*await relireForce\(true\);/);
});
