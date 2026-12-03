const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

// voix-vocabulaire — vocabulaire de la dictée appris des messages tapés (local, sans secret).
Module._extensions[".ts"] = (module, filename) => {
  const javascript = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  module._compile(javascript, filename);
};
const racine = path.resolve(__dirname, "..");
const V = require(path.join(racine, "src/axe/voix/vocabulaireAuto.ts"));

const apprendre = (messages, etat = V.etatVide()) => messages.reduce((e, m, i) => V.apprendre(e, m, 1000 + i), etat);
const formes = (etat) => V.motsAppris(etat).map((m) => m.forme);

test("noms propres et termes techniques répétés dans deux messages", () => {
  const e = apprendre([
    "Peux-tu regarder le tableau Grafana du client Dupont sur le pfSense ?",
    "Le pfSense de Dupont ne remonte plus dans Grafana.",
  ]);
  assert.deepEqual(formes(e).sort(), ["Dupont", "Grafana", "pfSense"]);
});

test("un mot vu une seule fois n'est pas encore retenu ; début de phrase ignoré", () => {
  const e = apprendre(["Kubernetes est en panne. Regarde GitLab.", "Regarde encore."]);
  assert.deepEqual(formes(e), []);
  const e2 = apprendre(["Bonjour, peux-tu voir GitLab ?", "Bonjour, GitLab encore."], e);
  assert.deepEqual(formes(e2), ["GitLab"]);
});

test("pas de doublon : même mot, casse différente, plusieurs fois dans un message", () => {
  const e = apprendre(["le serveur Zabbix, Zabbix et ZABBIX", "encore Zabbix ici", "et zabbix là avec Zabbix"]);
  const mots = V.motsAppris(e);
  assert.equal(mots.length, 1);
  assert.equal(mots[0].forme, "Zabbix");
  assert.equal(mots[0].n, 3);
});

test("jamais de secret : jetons, clés, mots de passe, entropie, URL avec jeton", () => {
  const secrets = [
    "voici la clé ghp_A1b2C3d4E5f6G7h8I9j0KlMnOpQrStUv et AKIAIOSFODNN7EXAMPLE",
    "voici la clé ghp_A1b2C3d4E5f6G7h8I9j0KlMnOpQrStUv et AKIAIOSFODNN7EXAMPLE",
    "le mot de passe du routeur Dupont est Soleil2024",
    "le mot de passe du routeur Dupont est Soleil2024",
    "token: Xk9QzT7LmP2vB8nR4wY6 et encore Xk9QzT7LmP2vB8nR4wY6",
    "va sur https://exemple.fr/api?token=AbCdEfGh123456 avec Zorglub",
    "va sur https://exemple.fr/api?token=AbCdEfGh123456 avec Zorglub",
    "jeton sk-proj-AbCdEf123456GhIjKl ; hash 3f2a9c8e7d6b5a4f3e2d1c0b",
    "jeton sk-proj-AbCdEf123456GhIjKl ; hash 3f2a9c8e7d6b5a4f3e2d1c0b",
    "eyJhbGciOiJIUzI1NiJ9 QmFzZTY0U2VjcmV0VmFsdWU9 Q7rT9xLp2Wm",
    "eyJhbGciOiJIUzI1NiJ9 QmFzZTY0U2VjcmV0VmFsdWU9 Q7rT9xLp2Wm",
  ];
  const appris = formes(apprendre(secrets)).join(" ");
  for (const interdit of ["ghp_", "AKIA", "Soleil2024", "Xk9QzT7", "AbCdEfGh", "sk-proj", "3f2a9c", "eyJ", "QmFzZT", "Q7rT9xLp2Wm", "Dupont"]) {
    assert.ok(!appris.includes(interdit), `${interdit} ne doit pas être appris (${appris})`);
  }
  // Le seul mot sûr, vu deux fois hors de tout contexte de secret, est gardé.
  assert.deepEqual(formes(apprendre(secrets)), ["Zorglub"]);
});

test("V.estSecret : formes connues et chaînes à forte entropie", () => {
  for (const s of ["ghp_A1b2C3d4E5f6G7h8", "xoxb-12345-abcdef", "sk-ant-api03-Abc", "AKIAIOSFODNN7EXAMPLE", "Soleil2024", "a1B2c3D4e5", "0123456789abcdef0123", "dGhpcyBpcyBhIHNlY3JldA"]) {
    assert.equal(V.estSecret(s), true, s);
  }
  for (const s of ["Grafana", "pfSense", "IPv6", "Win11", "GitLab", "GDMS", "S3"]) {
    assert.equal(V.estSecret(s), false, s);
  }
});

test("code, chemins, adresses et commandes ne sont pas lus", () => {
  const e = apprendre([
    "lance `MonScript.Run` puis ```\nconst MaClasse = FooBar();\n``` dans C:\\Users\\Dupont\\Projet et /home/moi/Truc, écris à jean.Dupuis@exemple.fr /Goal",
    "lance `MonScript.Run` puis ```\nconst MaClasse = FooBar();\n``` dans C:\\Users\\Dupont\\Projet et /home/moi/Truc, écris à jean.Dupuis@exemple.fr /Goal",
  ]);
  assert.deepEqual(formes(e), []);
});

test("retirer un mot : il disparaît et n'est plus réappris", () => {
  let e = apprendre(["voir Grafana et Zabbix", "encore Grafana et Zabbix"]);
  e = V.retirer(e, "grafana");
  assert.deepEqual(formes(e), ["Zabbix"]);
  e = apprendre(["toujours Grafana", "et Grafana"], e);
  assert.deepEqual(formes(e), ["Zabbix"]);
  e = V.toutEffacer(e);
  assert.deepEqual(formes(e), []);
});

test("vocabulaire envoyé à Whisper : manuel d'abord, sans doublon, sans les termes de base, borné", () => {
  let e = V.etatVide();
  for (let i = 0; i < 80; i++) {
    const mot = "Projet" + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)) + "x";
    e = apprendre([`voir le ${mot}`, `encore le ${mot}`], e);
  }
  e = apprendre(["voir Tauri et Grafana", "encore Tauri et Grafana"], e);
  const texte = V.vocabulaireEffectif("Dupont SA, grafana; Kubernetes", e);
  assert.ok(texte.startsWith("Dupont SA, grafana, Kubernetes, "), texte);
  assert.ok(texte.length <= V.LIMITE_VOCABULAIRE, String(texte.length));
  assert.ok(!/\bTauri\b/.test(texte), "Tauri est déjà dans l'amorce de base");
  assert.equal(texte.toLowerCase().split("grafana").length - 1, 1, "pas de doublon");
  assert.ok(!texte.endsWith(", "));
  assert.equal(V.vocabulaireEffectif("", V.etatVide()), "");
});

test("apprentissage désactivé : rien n'est appris ni envoyé", () => {
  let e = V.avecActif(V.etatVide(), false);
  e = apprendre(["voir Grafana", "encore Grafana"], e);
  assert.deepEqual(formes(e), []);
  assert.equal(V.vocabulaireEffectif("", e), "");
});

test("taille bornée : les mots les plus anciens et rares sont oubliés", () => {
  let e = V.etatVide();
  for (let i = 0; i < V.MAX_SUIVIS + 50; i++) {
    const mot = "Mot" + i.toString(36).toUpperCase().replace(/[0-9]/g, (c) => "QRSTUVWXYZ"[Number(c)]) + "z";
    e = V.apprendre(e, `voir ${mot}`, i);
  }
  assert.ok(Object.keys(e.suivis).length <= V.MAX_SUIVIS);
});

test("état stocké illisible ou ancien : repli sur un état vide", () => {
  assert.deepEqual(V.lireEtat("pas du json"), V.etatVide());
  assert.deepEqual(V.lireEtat(JSON.stringify({ suivis: 3 })), V.etatVide());
  const e = apprendre(["voir Grafana", "encore Grafana"]);
  assert.deepEqual(V.lireEtat(JSON.stringify(e)), e);
});

// ---- Vocabulaire utile (0.1.97) : minuscules, mots courants, voisinage secret, amorçage ----

test("mots tapés en minuscules appris ; forme connue ou la plus fréquente", () => {
  const e = apprendre([
    "relance zabbix et regarde le pfsense du client",
    "le pfsense de zabbix ne remonte plus dans grafana",
    "grafana affiche rien depuis la maj de bitwarden, demande à zorblax",
    "bitwarden est synchro, zorblax aussi",
    "Zorblax répond.",
  ]);
  assert.deepEqual(formes(e).sort(), ["Bitwarden", "Grafana", "Zabbix", "pfSense", "zorblax"]);
  const zorblax = V.motsAppris(e).find((m) => m.cle === "zorblax");
  assert.equal(zorblax.n, 3);
});

test("mots courants français et anglais rejetés (accents, flexions, élisions collées)", () => {
  const e = apprendre([
    "Go, ok on teste ça, cest deja fait quil dit, the build is ready, jusqua demain",
    "go go OK cest relancé, quil teste, the deploy is ready, deja vu, réglages publiés",
    "Go : on teste encore, cest fini, quil relance, the commit is ready, les réglages",
  ]);
  assert.deepEqual(formes(e), []);
  for (const mot of ["go", "ok", "the", "deja", "cest", "quil", "relancé", "réglages", "configuration", "visuellement"]) {
    assert.equal(V.estMotCourant(mot), true, mot);
  }
  for (const mot of ["zabbix", "pfsense", "grafana", "gitlab", "centrex", "proxmox", "kibana", "glpi"]) {
    assert.equal(V.estMotCourant(mot), false, mot);
  }
});

test("formes bizarres écartées, noms à casse mêlée gardés", () => {
  for (const s of ["PRIMe", "WhAtsapp", "GrAfAnA", "SaVIDe"]) assert.equal(V.estFormeBizarre(s), true, s);
  for (const s of ["pfSense", "YouTube", "IPv6", "VMs", "iPhone", "SQLite", "GDMS", "Grafana", "grafana", "GitLab", "PoE"]) {
    assert.equal(V.estFormeBizarre(s), false, s);
  }
  const e = apprendre(["voir le GrAfAnA du ZorgLuB", "encore GrAfAnA et ZorgLuB"]);
  assert.deepEqual(formes(e), []);
});

test("contexte secret : seuls les mots voisins sont écartés, le reste du message est lu", () => {
  const loin = "et sinon comme toujours on regarde ensuite";
  const messages = [
    `le mot de passe du routeur est tournesolbleu, ${loin} grafana sur proxmox`,
    `le mot de passe du routeur Dupont est champignonvert, ${loin} grafana sur proxmox`,
    `pour le routeur, le mot de passe c'est : MiNouChat ${loin} grafana`,
    `token: zorglubine ${loin} le centrex chez kibana`,
    `mdp = bidulemachin ${loin} le centrex de kibana`,
    `centrex et kibana ${loin} puis machintruc cest le pin du poste`,
    `la clé ssh trucmuchebidon ${loin} le serveur proxmox`,
    `le wifi farfadetvert marche, le code wifi farfadetvert aussi`,
    `identifiant jdupontaxe ${loin} grafana`,
    `le sésame cest ouvretoibidule pour la porte`,
    `Le Mot De Passe Est Kangourouvert, Merci`,
    `Kangourouvert, cest le mot de passe de la box`,
    `voici ghp_A1b2C3d4E5f6G7h8I9j0KlMnOpQrStUv et Xk9QzT7LmP2vB8nR4wY6 pour Zorglub`,
  ];
  // Chaque message deux fois : un secret répété serait sinon retenu.
  const e = apprendre(messages.flatMap((m) => [m, m]));
  const interdits = ["tournesolbleu", "champignonvert", "minouchat", "zorglubine", "bidulemachin", "machintruc", "trucmuchebidon", "farfadetvert", "jdupontaxe", "ouvretoibidule", "kangourouvert"];
  const appris = formes(e).join(" ").toLowerCase();
  for (const interdit of [...interdits, "ghp_", "xk9qz"]) {
    assert.ok(!appris.includes(interdit), `${interdit} ne doit pas être appris (${appris})`);
  }
  // Aucun mot suivi (même vu une seule fois) n'est un secret.
  for (const interdit of interdits) assert.ok(!(interdit in e.suivis), `${interdit} ne doit même pas être suivi`);
  // Les mots éloignés du contexte secret, eux, sont appris.
  assert.deepEqual(formes(e).sort(), ["Grafana", "Proxmox", "Zorglub", "centrex", "kibana"].sort());
});

test("termes de base : ni appris, ni listés, ni envoyés ; ancien état nettoyé", () => {
  const e = apprendre([
    "SavIDE et Jira sur WhatsApp, Go", "savide jira whatsapp JIRa WHATSAPP Go", "SavIDE, Jira, la VM et Caddy, Go",
  ]);
  assert.deepEqual(formes(e), []);
  assert.equal(V.vocabulaireEffectif("", e), "");
  // État appris par l'ancienne version (SavIDE, Go, WHATSAPP, JIRa) : plus rien de listé ni envoyé.
  const ancien = {
    version: 1, actif: true, retires: [],
    suivis: {
      savide: { forme: "SavIDE", n: 9, vu: 1 }, go: { forme: "Go", n: 4, vu: 2 },
      whatsapp: { forme: "WHATSAPP", n: 3, vu: 3 }, jira: { forme: "JIRa", n: 3, vu: 4 },
      zabbix: { forme: "Zabbix", n: 2, vu: 5 },
    },
  };
  const relu = V.lireEtat(JSON.stringify(ancien));
  assert.deepEqual(formes(relu), ["Zabbix"]);
  assert.equal(V.vocabulaireEffectif("", relu), "Zabbix");
});

test("envoyés triés par fréquence et remplis jusqu'à 400 caractères", () => {
  let e = V.etatVide();
  const mot = (i) => "zorg" + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26)) + "ix";
  for (let i = 0; i < 90; i++) {
    const fois = i < 3 ? 6 - i : 2; // zorgaaix (6), zorgbaix (5), zorgcaix (4), puis 2 fois
    for (let k = 0; k < fois; k++) e = V.apprendre(e, `voir ${mot(i)}`, i * 10 + k);
  }
  const texte = V.vocabulaireEffectif("", e);
  assert.ok(texte.startsWith("zorgaaix, zorgbaix, zorgcaix, "), texte);
  assert.ok(texte.length <= V.LIMITE_VOCABULAIRE && texte.length > V.LIMITE_VOCABULAIRE - 12, String(texte.length));
  // Un terme trop long pour la place restante est sauté, les suivants peuvent encore entrer.
  const court = V.vocabulaireEffectif("a".repeat(380) + ", " + "b".repeat(30), e);
  assert.ok(!court.includes("bbb") && court.length <= V.LIMITE_VOCABULAIRE, court.slice(370));
  assert.ok(court.includes("zorgaaix"));
});

test("textesUtilisateur : seulement les messages tapés (pas de rappels, résumés, réponses)", () => {
  const historique = [
    { role: "user", parts: [{ type: "text", text: "regarde grafana" }] },
    { role: "assistant", parts: [{ type: "text", text: "Je regarde Kibana" }] },
    { role: "user", parts: [{ type: "text", text: "rappel caché", meta: { system_reminder: true } }] },
    { role: "user", parts: [{ type: "text", text: "<heartbeat>point</heartbeat>" }] },
    { role: "user", parts: [{ type: "text", text: "résumé", meta: { compaction_summary: true } }] },
    { role: "user", parts: [{ type: "tool_result", text: "sortie" }, { type: "text", text: "et proxmox" }] },
  ];
  assert.deepEqual(V.textesUtilisateur(historique), ["regarde grafana", "et proxmox"]);
  assert.deepEqual(V.textesUtilisateur(undefined), []);
});

function stockageFactice(initial = {}) {
  const donnees = new Map(Object.entries(initial));
  return {
    getItem: (cle) => (donnees.has(cle) ? donnees.get(cle) : null),
    setItem: (cle, valeur) => donnees.set(cle, String(valeur)),
    removeItem: (cle) => donnees.delete(cle),
    donnees,
  };
}

test("amorçage : une seule fois, mêmes règles, sans double compte", async () => {
  const deja = apprendre(["voir grafana", "encore grafana"]); // appris en direct, aussi dans l'historique
  const stockage = stockageFactice({ [V.CLE_VOCABULAIRE]: JSON.stringify(deja) });
  let lectures = 0;
  const lire = async () => {
    lectures++;
    return [
      "voir grafana", "encore grafana", "le centrex de kibana", "le centrex chez kibana",
      "le mot de passe est tournesolbleu", "le mot de passe est tournesolbleu", "SavIDE et Jira, Go", "savide jira go",
    ];
  };
  assert.equal(await V.amorcerUneFois(lire, stockage), true);
  const apres = V.lireEtat(stockage.getItem(V.CLE_VOCABULAIRE));
  assert.deepEqual(formes(apres).sort(), ["Grafana", "centrex", "kibana"]);
  assert.equal(V.motsAppris(apres).find((m) => m.cle === "grafana").n, 2, "fusion par maximum");
  assert.ok(stockage.getItem(V.CLE_AMORCE));
  // Deuxième lancement : rien n'est relu.
  assert.equal(await V.amorcerUneFois(lire, stockage), false);
  assert.equal(lectures, 1);
});

test("amorçage : borné aux MAX_AMORCE derniers messages, marqué fait même si la lecture échoue", async () => {
  const vieux = Array.from({ length: 10 }, () => "le vieuxmachin du centrex");
  const recents = Array.from({ length: V.MAX_AMORCE }, (_, i) => (i % 2 ? "voir kibana" : "voir proxmox"));
  const e = V.amorcer(V.etatVide(), [...vieux, ...recents], 1e6);
  assert.ok(!("vieuxmachin" in e.suivis));
  assert.deepEqual(formes(e).sort(), ["Proxmox", "kibana"]);
  const stockage = stockageFactice();
  assert.equal(await V.amorcerUneFois(async () => { throw new Error("pas de conversations"); }, stockage), true);
  assert.ok(stockage.getItem(V.CLE_AMORCE));
  // Apprentissage désactivé : rien n'est appris.
  const inactif = stockageFactice({ [V.CLE_VOCABULAIRE]: JSON.stringify(V.avecActif(V.etatVide(), false)) });
  await V.amorcerUneFois(async () => ["voir kibana", "voir kibana"], inactif);
  assert.deepEqual(formes(V.lireEtat(inactif.getItem(V.CLE_VOCABULAIRE))), []);
});
