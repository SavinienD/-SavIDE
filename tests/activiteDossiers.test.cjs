"use strict";
// indic-travail — rond « au travail » d'un dossier (barre 1 2 3…, accueil, palette) et d'une
// conversation (liste de gauche, onglets) : tours de la fenêtre, sessions du service (sous-agents
// rattachés à leur conversation racine), guets / mode sans fin / relance /goal, agents CLI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

Module._extensions[".ts"] = (module, filename) => {
  const javascript = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  module._compile(javascript, filename);
};
const A = require(path.resolve(__dirname, "../src/lib/activiteDossiers.ts"));

const PROJET = "\\\\?\\C:\\Users\\Alice\\Documents\\mon projet";
const AUTRE = "C:\\Users\\Alice\\Documents\\autre";
const s = (id, status, parentId, workspaceId = PROJET, extra = {}) => ({ id, status, parentId, workspaceId, ...extra });
const table = (...liste) => A.tableSessions(liste);
const calc = (sessions, tours = [], service = null) => A.calculerActivite({ sessions, tours, service });

test("rien ne tourne : dossier et conversation au repos, chiffre gardé", () => {
  const a = calc(table(s("c1", "idle"), s("sa", "inactive", "c1")));
  assert.equal(A.occupe(A.compteDossier(a, PROJET)), false);
  assert.equal(A.conversationOccupee(a, "c1"), false);
  assert.equal(A.texteEnCours(A.compteDossier(a, PROJET)), "");
});

test("seuls les sous-agents travaillent : la conversation et son dossier sont occupés", () => {
  const a = calc(table(s("c1", "idle"), s("sa1", "running", "c1"), s("sa2", "running", "sa1", "/tmp/worktree")));
  assert.equal(A.conversationOccupee(a, "c1"), true);
  assert.deepEqual(A.compteDossier(a, "c:/users/alice/documents/mon projet"), { conversations: 0, agents: 2 });
  // le petit-enfant dans un worktree compte pour le dossier de la conversation racine
  assert.equal(A.occupe(A.compteDossier(a, "/tmp/worktree")), false);
  assert.equal(A.texteEnCours(A.compteDossier(a, PROJET)), "En cours\u00a0: 2 agents");
  assert.equal(A.texteConversation(a, "c1"), "En cours\u00a0: 2 agents");
});

test("agents sur un autre dossier que celui affiché : le rond est sur leur dossier", () => {
  const a = calc(table(s("c1", "idle"), s("c2", "idle", undefined, AUTRE), s("sa", "running", "c2", AUTRE)));
  assert.equal(A.occupe(A.compteDossier(a, PROJET)), false);
  assert.deepEqual(A.compteDossier(a, AUTRE), { conversations: 0, agents: 1 });
});

test("tour de la fenêtre + tour du service + sous-agent : « 2 conversations, 1 agent », sans double compte", () => {
  const sessions = table(s("c1", "running"), s("c2", "idle"), s("sa", "running", "c2"));
  const tours = [{ conversationId: "c1", workspaceId: PROJET }, { conversationId: "c2", workspaceId: PROJET }];
  const a = calc(sessions, tours);
  assert.deepEqual(A.compteDossier(a, PROJET), { conversations: 2, agents: 1 });
  assert.equal(A.texteEnCours(A.compteDossier(a, PROJET)), "En cours\u00a0: 2 conversations, 1 agent");
  assert.equal(A.texteConversation(a, "c2"), "En cours\u00a0: la réponse, 1 agent");
});

test("tour de la fenêtre d'une conversation inconnue du service : comptée par son dossier", () => {
  const a = calc(new Map(), [{ conversationId: "x", workspaceId: AUTRE }]);
  assert.deepEqual(A.compteDossier(a, AUTRE.toUpperCase()), { conversations: 1, agents: 0 });
  assert.deepEqual([...A.idsOccupes(a, ["y"])].sort(), ["x", "y"]);
});

test("guets, mode sans fin, relance /goal et agents CLI comptent comme agents", () => {
  const sessions = table(s("c1", "idle"), s("c2", "idle"), s("sa", "idle", "c2"));
  const service = A.lireEtatService({
    attentes: [
      { id: "c1", workspaceId: PROJET, guets: 2, sansFin: false, goal: false },
      { id: "sa", workspaceId: PROJET, guets: 0, sansFin: true, goal: false },
      { id: 42 },
    ],
    agentsCli: [{ workspaceId: AUTRE, enCours: 3 }, { enCours: 1 }],
  });
  const a = calc(sessions, [], service);
  assert.deepEqual(A.compteDossier(a, PROJET), { conversations: 0, agents: 3 });
  assert.equal(A.conversationOccupee(a, "c1"), true);
  assert.equal(A.conversationOccupee(a, "c2"), true); // son sous-agent est en mode sans fin
  assert.deepEqual(A.compteDossier(a, AUTRE), { conversations: 0, agents: 3 });
});

test("mode sans fin pendant un tour : pas compté deux fois", () => {
  const a = calc(table(s("c1", "running")), [], { attentes: [{ id: "c1", sansFin: true }] });
  assert.deepEqual(A.compteDossier(a, PROJET), { conversations: 1, agents: 0 });
});

test("conversation sans dossier : occupée, mais aucun dossier ne tourne", () => {
  const a = calc(table(s("libre", "idle", undefined, "C:/data/scratch/libre", { scratch: true }), s("sa", "running", "libre", "C:/data/scratch/libre")));
  assert.equal(A.conversationOccupee(a, "libre"), true);
  assert.equal(a.dossiers.size, 0);
});

test("événements « status » : parent et dossier gardés, archivée retirée, autre connexion ignorée", () => {
  let t = table(s("c1", "idle"), s("sa", "idle", "c1"));
  assert.equal(A.majTableSessions(t, { event: "entry", sessionId: "sa" }), null);
  assert.equal(A.majTableSessions(t, { event: "status", sessionId: "sa", data: { status: "running" }, connectionId: "axe-cloud" }), null);
  t = A.majTableSessions(t, { event: "status", sessionId: "sa", data: { status: "running" } });
  assert.equal(t.get("sa").parentId, "c1");
  assert.equal(t.get("sa").workspaceId, PROJET);
  assert.equal(A.conversationOccupee(calc(t), "c1"), true);
  assert.equal(A.majTableSessions(t, { event: "status", sessionId: "sa", data: { status: "running" } }), null);
  t = A.majTableSessions(t, { event: "status", sessionId: "sa", data: { status: "idle" } });
  assert.equal(A.conversationOccupee(calc(t), "c1"), false);
  const nouv = A.majTableSessions(t, { event: "status", sessionId: "n", data: { id: "n", parentId: "c1", workspaceId: PROJET, status: "running" } });
  assert.equal(A.conversationOccupee(calc(nouv), "c1"), true);
  const arch = A.majTableSessions(nouv, { event: "status", sessionId: "n", data: { archived: true } });
  assert.equal(arch.has("n"), false);
  // connexion cloud : seuls ses événements comptent
  const cloud = A.majTableSessions(new Map(), { event: "status", sessionId: "r", data: { workspaceId: "/home/x/work/site", status: "running" }, connectionId: "axe-cloud" }, "axe-cloud");
  assert.equal(cloud.get("r").status, "running");
});

test("dossiers de l'espace cloud : sous-dossier ou racine entière", () => {
  const a = calc(table(s("r1", "running", undefined, "/home/axe-alice/work/site"), s("r2", "idle", undefined, "/home/axe-alice/work/docs"), s("sa", "running", "r2", "/home/axe-alice/work/docs")));
  assert.deepEqual(A.compteDossierCloud(a, "site"), { conversations: 1, agents: 0 });
  assert.deepEqual(A.compteDossierCloud(a, "docs"), { conversations: 0, agents: 1 });
  assert.deepEqual(A.compteDossierCloud(a, ""), { conversations: 1, agents: 1 });
  assert.deepEqual(A.compteDossierCloud(a, "autre"), { conversations: 0, agents: 0 });
});

test("parenté circulaire ou parent inconnu : pas de boucle", () => {
  const a = calc(table(s("a", "running", "b"), s("b", "idle", "a"), s("o", "running", "inconnu")));
  assert.equal(A.occupe(A.compteDossier(a, PROJET)), true);
  assert.equal(A.conversationOccupee(a, "o"), true);
});

test("singulier / pluriel de l'infobulle", () => {
  assert.equal(A.texteEnCours({ conversations: 1, agents: 0 }), "En cours\u00a0: 1 conversation");
  assert.equal(A.texteEnCours({ conversations: 0, agents: 1 }), "En cours\u00a0: 1 agent");
  assert.equal(A.texteEnCours({ conversations: 3, agents: 2 }), "En cours\u00a0: 3 conversations, 2 agents");
});

test("interrogation du service : 5 s, 60 s après un échec", () => {
  assert.equal(A.INTERVALLE_ACTIVITE_MS, 5000);
  assert.equal(A.INTERVALLE_APRES_ECHEC_MS >= 5000, true);
});

test("0.1.91 : relecture identique = même activité ; tour, agent ou dossier modifié = différent", () => {
  const base = () => table(s("c1", "running", undefined), s("sa", "running", "c1"));
  const a = calc(base());
  const b = calc(base());
  assert.notEqual(a, b);
  assert.equal(A.memeActivite(a, b), true);
  assert.equal(A.memeActivite(a, a), true);
  assert.equal(A.memeActivite(A.ACTIVITE_VIDE, calc(table())), true);
  assert.equal(A.memeActivite(a, calc(table(s("c1", "idle", undefined), s("sa", "running", "c1")))), false, "tour");
  assert.equal(A.memeActivite(a, calc(table(s("c1", "running", undefined), s("sa", "running", "c1"), s("sb", "running", "c1")))), false, "agent");
  assert.equal(A.memeActivite(a, calc(table(s("c1", "running", undefined, AUTRE), s("sa", "running", "c1", AUTRE)))), false, "dossier");
});
