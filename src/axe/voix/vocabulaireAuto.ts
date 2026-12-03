/**
 * voix-vocabulaire — vocabulaire de la dictée appris des messages TAPÉS dans
 * SavIDE (noms propres, sigles, termes techniques, mots peu courants répétés), gardé
 * sur ce poste (localStorage) et ajouté à l'amorce de Whisper, après les termes saisis
 * à la main.
 *
 * Règles :
 * - candidat = mot de 3 lettres ou plus ABSENT des mots courants
 *   français et anglais (motsCourants.json, listes de fréquence libres, accents ignorés,
 *   formes fléchies et élisions sans apostrophe reconnues), même tapé en minuscules
 *   (savide, pfsense, grafana) ; un mot courant n'est gardé que s'il a une majuscule
 *   interne (pfSense, GitLab) ; les formes bizarres (PRIMe, WhAtsapp) sont écartées ;
 * - il est retenu quand il apparaît dans au moins 2 messages différents ; la forme
 *   gardée est la plus fréquente (ou la forme connue : pfSense, GitLab, Bitwarden…) ;
 * - les termes déjà dans l'amorce de base (SavIDE, Jira, WhatsApp…) ne sont ni appris ni listés ;
 * - jamais de secret : autour d'un mot de « contexte secret » (mot de passe, jeton, clé,
 *   pin…), les mots voisins sont écartés (au moins 3 de chaque côté, jusqu'à 8 tant que
 *   2 mots peu courants n'ont pas été écartés) ; le reste du message est lu ; le mot qui suit « : » ou « = » aussi ; les liens, adresses, chemins, code et
 *   les chaînes qui ressemblent à une clé (préfixes connus, chiffres mêlés aux lettres,
 *   forte entropie) sont écartés ;
 * - sans doublon (casse ignorée), borné (MAX_SUIVIS mots suivis, LIMITE_VOCABULAIRE
 *   caractères envoyés, les plus fréquents d'abord) ;
 * - un mot retiré dans les réglages n'est plus réappris ;
 * - amorçage : une seule fois, les derniers messages tapés des conversations locales
 *   (MAX_AMORCE) sont lus avec les mêmes règles (voir amorceVocabulaire.ts).
 */
import * as donnees from "./motsCourants.json";

export type MotSuivi = { forme: string; n: number; vu: number; formes?: Record<string, number> };
export type EtatVocabulaire = {
  version: 1;
  actif: boolean;
  suivis: Record<string, MotSuivi>;
  retires: string[];
};
export type MotAppris = MotSuivi & { cle: string };

/** Taille maximale du vocabulaire ajouté à l'amorce (le service coupe au-delà). */
export const LIMITE_VOCABULAIRE = 400;
/** Nombre de mots suivis (vus au moins une fois) gardés en mémoire. */
export const MAX_SUIVIS = 1500;
/** Nombre de messages différents où le mot doit apparaître pour être retenu. */
export const SEUIL_APPRIS = 2;
/** Mots écartés au moins de chaque côté d'un mot de contexte secret (voir rangsSensibles). */
export const VOISINAGE_SECRET = 3;
/** Au plus, de chaque côté (on va au-delà de VOISINAGE_SECRET tant que 2 mots rares n'ont pas été écartés). */
const MAX_VOISINAGE = 8;
/** Nombre de messages lus à l'amorçage (les plus récents). */
export const MAX_AMORCE = 2000;
/** Au-delà, le message est très probablement un collage (journal, code) : ignoré. */
const MAX_MESSAGE = 4000;
/** Formes différentes gardées par mot (pour choisir la plus fréquente). */
const MAX_FORMES = 4;

/** Déjà dans l'amorce de base de Whisper (voice_rpc BASE_PROMPT) : ni appris, ni listés. */
export const TERMES_DE_BASE = [
  "savide", "vm", "caddy", "forgejo", "tauri", "jira", "whatsapp",
  "sous-agent", "sous-agents", "harness", "worktree", "worktrees", "commit", "commits", "push",
  "installeur", "dictée", "technique", "français",
];

/** Écriture connue de noms qui mêlent les casses (prioritaire sur la forme tapée). */
const FORMES_CONNUES: Record<string, string> = Object.fromEntries(
  [
    "pfSense", "OPNsense", "Bitwarden", "Vaultwarden", "GitHub", "GitLab", "Grafana",
    "Proxmox", "ESXi", "UniFi", "OpenVPN", "WireGuard", "Syncthing", "Seafile",
    "Obsidian", "DynFi", "Grandstream", "GDMS", "Yealink", "Fanvil", "Asterisk", "FreePBX", "MikroTik",
    "FortiGate", "Debian", "Ubuntu", "macOS", "iOS", "PowerShell", "JavaScript", "TypeScript",
    "PostgreSQL", "SQLite", "MySQL", "ChatGPT", "OpenAI", "Anthropic", "DeepSeek", "OpenCode",
    "ElevenLabs", "Cloudflare", "SharePoint", "OneDrive", "Zabbix", "Ghidra", "WinBox", "ComfyUI",
    "GLPI", "OVH", "Scaleway", "Docker", "Kubernetes", "Nginx", "Gmail", "VoIP", "IPsec", "iPhone",
    "YouTube", "LinkedIn", "Whisper", "PoE", "WiFi", "eSIM", "IPv4", "IPv6",
  ].map((forme) => [forme.toLowerCase(), forme]),
);

/** Formes familières sans apostrophe ni accent, abréviations de messagerie. */
const FAMILIERS = new Set([
  "cest", "jai", "jsuis", "chui", "quil", "quils", "quon", "quelle", "lautre", "jusqua", "jusquau",
  "aujourdhui", "ducoup", "bcp", "pcq", "pck", "tkt", "jsp", "mtn", "cad", "stp", "svp", "dsl",
  "rdv", "tjrs", "tjs", "qqch", "qqn", "ptet", "nimporte", "quelquun", "presquile", "etc", "cad",
  "lol", "mdr", "btw", "asap", "fyi", "thx", "pls", "plz", "ouais", "ouai", "bah", "ben", "bof",
  "nan", "okay", "okey", "yes", "yep", "nope", "hmm", "euh", "voila", "ca", "deja", "meme",
  // Abréviations courantes du français parlé et termes informatiques que Whisper connaît déjà.
  "maj", "conv", "convs", "notif", "notifs", "dispo", "infos", "perso", "appli", "applis", "config",
  "configs", "instal", "ref", "refs", "doc", "docs", "tel", "exple", "url", "urls", "api", "apis", "pdf",
  "json", "html", "css", "csv", "xml", "http", "https", "usb", "cpu", "ram", "ssd", "app", "apps", "web",
  "bug", "bugs", "faq", "wifi", "email", "emails", "mail", "mails", "gps", "sms", "todo", "admin",
]);

/** Élisions tapées sans apostrophe (« cest », « lautre », « quil », « sil ») : avant une voyelle seulement. */
const ELISIONS_COLLEES = /^(?:jusqu|lorsqu|puisqu|qu|[cdjlmnt])([aeiouyh].+)$|^s(ils?)$/;
/** Terminaisons de mots ordinaires (français et anglais) : un mot assez long qui finit ainsi est courant. */
const SUFFIXES_COURANTS = /(ions?|ements?|ments?|iques?|ables?|ibles?|ités?|eurs?|euses?|ismes?|istes?|ifs?|ives?|elles?|ances?|ences?|ings?|ness|ly)$/;
/** Terminaisons flexionnelles essayées pour retrouver un mot de la liste. */
const FLEXIONS = [
  "", "s", "e", "es", "er", "é", "ée", "és", "ées", "ent", "ait", "aient", "ais", "ai", "ons", "ez",
  "era", "eront", "erai", "ant", "ir", "it", "is", "ions", "iez", "re", "age", "ages", "ing", "ed",
].map(sansAccents);

/** Mots de « contexte secret » : un secret peut se trouver tout près (mots entiers, casse ignorée). */
const CONTEXTE_SECRET =
  /(?<![\p{L}\p{N}])(?:mots? de passe|mdp|pass(?:e)?words?|passwd|pwd|pass|passphrase|tokens?|jetons?|secrets?|secr[eè]tes?|api[\s_-]?keys?|(?:cl[ée]|clef|cle)s?|keys?|bearer|authorization|auth|identifiants?|logins?|username|credentials?|code (?:pin|d['’]acc[eè]s|secret|wi-?fi)|pin|otp|totp|2fa|ssid|wi-?fi|s[ée]sames?)(?![\p{L}\p{N}])/giu;

const PREFIXES_SECRETS = /^(ghp_|gho_|ghu_|ghs_|github_pat_|glpat-|sk-|sk_|pk_|rk_|xox[abposr]-|akia|asia|aiza|eyj|ya29\.|hf_|npm_|pypi-|shpat_|ssh-|age1)/i;

export function etatVide(): EtatVocabulaire {
  return { version: 1, actif: true, suivis: {}, retires: [] };
}

function entropie(mot: string): number {
  const compte = new Map<string, number>();
  for (const c of mot) compte.set(c, (compte.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of compte.values()) {
    const p = n / mot.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Vrai si la chaîne ressemble à une clé, un jeton, un mot de passe ou un hash. */
export function estSecret(brut: string): boolean {
  const mot = brut.trim();
  if (!mot) return false;
  if (PREFIXES_SECRETS.test(mot)) return true;
  if (/[_=+/\\]/.test(mot)) return true;
  if (/^[0-9a-f-]{12,}$/i.test(mot) && /\d/.test(mot)) return true;
  const chiffres = (mot.match(/\d/g) ?? []).length;
  if (chiffres > 0 && /\p{L}/u.test(mot) && (mot.length > 6 || chiffres > 2)) return true;
  const majInternes = (mot.slice(1).match(/\p{Lu}/gu) ?? []).length;
  const minuscules = (mot.match(/\p{Ll}/gu) ?? []).length;
  if (mot.length >= 12 && majInternes >= 4 && minuscules >= 3) return true;
  if (/^\p{Lu}+$/u.test(mot) && mot.length > 12) return true;
  if (mot.length >= 16 && entropie(mot) >= 3.6) return true;
  return false;
}

// ---- Mots courants -----------------------------------------------------------------

function sansAccents(mot: string): string {
  return mot.normalize("NFD").replace(/\p{M}/gu, "").replace(/’/g, "'");
}

let courants: Set<string> | null = null;
function listeCourants(): Set<string> {
  if (!courants) {
    courants = new Set<string>();
    for (const liste of [donnees.fr, donnees.en]) {
      for (const mot of String(liste ?? "").split(/\s+/)) if (mot) courants.add(sansAccents(mot));
    }
  }
  return courants;
}

function motCourantSimple(mot: string): boolean {
  const liste = listeCourants();
  if (liste.has(mot) || FAMILIERS.has(mot)) return true;
  for (const fin of FLEXIONS) {
    if (!fin || !mot.endsWith(fin) || mot.length - fin.length < 3) continue;
    const racine = mot.slice(0, -fin.length);
    if (FLEXIONS.some((autre) => liste.has(racine + autre))) return true;
  }
  return false;
}

/**
 * Vrai pour un mot courant du français ou de l'anglais (casse et accents ignorés). `sigle` :
 * mot tapé en capitales (NAS) — les élisions collées (« nas » = « n'as ») ne comptent pas.
 */
export function estMotCourant(brut: string, sigle = false): boolean {
  const mot = sansAccents(brut.toLowerCase());
  if (!mot) return true;
  if (mot.includes("-")) return mot.split("-").every((partie) => !partie || estMotCourant(partie, sigle));
  if (motCourantSimple(mot)) return true;
  if (mot.length >= 7 && SUFFIXES_COURANTS.test(mot)) return true;
  if (sigle) return false;
  const elision = ELISIONS_COLLEES.exec(mot);
  const reste = elision ? (elision[1] ?? elision[2]) : "";
  return reste.length >= 2 && (reste === "il" || reste === "ils" || motCourantSimple(reste));
}

/**
 * Forme « bizarre » : casse mêlée qui n'est ni un nom en deux mots (GitLab, pfSense,
 * iPhone), ni un sigle suivi d'un mot (IPsec, SQLite, PostgreSQL), ni un pluriel de sigle (VMs).
 */
export function estFormeBizarre(mot: string): boolean {
  if (!/\p{Lu}/u.test(mot) || !/\p{Ll}/u.test(mot)) return false;
  if (FORMES_CONNUES[mot.toLowerCase()] === mot) return false;
  const suites = mot.match(/\p{Lu}+|\p{Ll}+|[^\p{Lu}\p{Ll}]+/gu) ?? [];
  const lettres = suites.filter((suite) => /\p{L}/u.test(suite)).length;
  if (lettres > 4) return true;
  for (let i = 0; i < suites.length; i++) {
    const suite = suites[i];
    if (!/^\p{Ll}$/u.test(suite)) continue;
    const premiere = i === 0; // iPhone, eSIM
    const suivi = suites[i + 1];
    const avantChiffre = suivi !== undefined && /^\p{N}/u.test(suivi); // IPv6
    const pluriel = suivi === undefined && suite === "s" && (suites[i - 1]?.length ?? 0) >= 2; // VMs
    if (!premiere && !avantChiffre && !pluriel) return true; // PRIMe, WhAtsapp
  }
  return false;
}

// ---- Lecture d'un message ----------------------------------------------------------

/** Texte débarrassé de ce qui n'est pas de la langue tapée : code, liens, adresses. */
function nettoyer(texte: string): string {
  return texte
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ");
}

function debutDePhrase(avant: string): boolean {
  return avant.trim() === "" || /[.!?…:]["»”)\]]?\s*$/.test(avant) || /\n\s*$/.test(avant);
}

function estToutMajuscules(mot: string): boolean {
  return mot.length > 1 && mot === mot.toUpperCase() && mot !== mot.toLowerCase();
}

/** Vrai si le jeton est un simple mot courant (« le », « du », « routeur », « est ») : il ne compte pas dans le voisinage. */
function jetonOrdinaire(brut: string): boolean {
  const mot = brut.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  if (!mot || mot !== brut.replace(/^[\s"'«»“”‘’(\[{<.,;:!?…*-]+|[\s"'«»“”‘’)\]}>.,;:!?…*-]+$/g, "")) return !/[\p{L}\p{N}]/u.test(brut);
  return mot.split(/['’]/).every((partie) => !partie || (estMotCourant(partie) && partie === partie.toLowerCase()));
}

/**
 * Rangs des mots à écarter : autour de chaque mot de contexte secret, au moins
 * VOISINAGE_SECRET mots de chaque côté, et plus loin tant que moins de 2 mots non courants
 * ont été écartés (« le mot de passe du routeur Dupont est X » écarte X), au plus
 * MAX_VOISINAGE mots ; puis le mot qui suit « : » ou « = ».
 */
function rangsSensibles(texte: string, jetons: { debut: number; fin: number; brut: string }[]): Set<number> {
  const ecartes = new Set<number>();
  const ordinaire = jetons.map((jeton) => jetonOrdinaire(jeton.brut));
  const ecarterVers = (depart: number, pas: 1 | -1) => {
    let rares = 0;
    for (let j = depart + pas, k = 0; j >= 0 && j < jetons.length && k < MAX_VOISINAGE && (k < VOISINAGE_SECRET || rares < 2); j += pas, k++) {
      ecartes.add(j);
      if (!ordinaire[j]) rares++;
    }
  };
  for (const m of texte.matchAll(CONTEXTE_SECRET)) {
    const debut = m.index ?? 0;
    const fin = debut + m[0].length;
    const touches = jetons.map((jeton, i) => (jeton.fin > debut && jeton.debut < fin ? i : -1)).filter((i) => i >= 0);
    if (!touches.length) continue;
    touches.forEach((i) => ecartes.add(i));
    ecarterVers(touches[0], -1);
    ecarterVers(touches[touches.length - 1], 1);
  }
  jetons.forEach((jeton, i) => {
    if (/[:=]$/.test(jeton.brut)) ecartes.add(i + 1);
  });
  return ecartes;
}

type Candidat = { forme: string; poids: number };

/** Mots candidats d'un message : clé (minuscules) -> forme vue et poids (0,5 en début de phrase). */
export function candidatsPonderes(message: string): Map<string, Candidat> {
  const trouves = new Map<string, Candidat>();
  if (!message || message.length > MAX_MESSAGE) return trouves;
  const texte = nettoyer(message);
  const jetons = [...texte.matchAll(/\S+/g)].map((m) => ({ brut: m[0], debut: m.index ?? 0, fin: (m.index ?? 0) + m[0].length }));
  const ecartes = rangsSensibles(texte, jetons);
  const base = new Set(TERMES_DE_BASE);
  jetons.forEach((jeton, rang) => {
    if (ecartes.has(rang)) return;
    let bloc = jeton.brut.replace(/^[\s"'«»“”‘’(\[{<.,;:!?…*]+|[\s"'«»“”‘’)\]}>.,;:!?…*]+$/g, "");
    if (!bloc || /[/\\@#$%&|<>=~^]/.test(bloc) || /\.\p{L}/u.test(bloc)) return;
    if (estSecret(bloc)) return;
    // Élision : « d’GitLab » -> « GitLab » (une majuscule après l'apostrophe n'est pas un début de phrase).
    const elision = bloc.split(/['’]/);
    const apresElision = elision.length > 1;
    bloc = elision[elision.length - 1];
    if (!/^\p{L}[\p{L}\p{N}-]*$/u.test(bloc) || bloc.length < 2 || bloc.length > 30) return;
    if (/-$|--/.test(bloc)) return;
    const cle = bloc.toLowerCase();
    if (base.has(cle) || estFormeBizarre(bloc)) return;
    const casseMelee = /\p{Lu}/u.test(bloc.slice(1)) && /\p{Ll}/u.test(bloc); // pfSense, GitLab
    const sigle = estToutMajuscules(bloc);
    const majInitiale = /^\p{Lu}/u.test(bloc);
    // h24, e17, L8, P2 : pas des noms (IPv6, Win11, Debian13 passent).
    if (/\p{N}/u.test(bloc) && !casseMelee && !(majInitiale && bloc.length >= 4 && !sigle)) return;
    if (estMotCourant(cle, sigle) && !casseMelee) return;
    if (bloc.length < 3) return;
    const debut = !apresElision && debutDePhrase(texte.slice(0, jeton.debut));
    const poids = majInitiale && debut && !casseMelee && !sigle ? 0.5 : 1;
    const deja = trouves.get(cle);
    if (!deja || poids > deja.poids || (poids === deja.poids && estToutMajuscules(deja.forme) && !sigle)) {
      trouves.set(cle, { forme: bloc, poids });
    }
  });
  return trouves;
}

/** Mots candidats d'un message (forme vue), sans doublon de casse. */
export function candidats(message: string): Map<string, string> {
  return new Map([...candidatsPonderes(message)].map(([cle, c]) => [cle, c.forme]));
}

/** Forme affichée et envoyée : forme connue, sinon la plus fréquente (à égalité, la plus récente). */
function meilleureForme(cle: string, formes: Record<string, number>, defaut: string): string {
  const connue = FORMES_CONNUES[cle];
  if (connue) return connue;
  let meilleure = defaut;
  let score = formes[defaut] ?? -1;
  for (const [forme, n] of Object.entries(formes)) {
    if (n > score) {
      meilleure = forme;
      score = n;
    }
  }
  return meilleure;
}

function borner(suivis: Record<string, MotSuivi>): void {
  const cles = Object.keys(suivis);
  if (cles.length <= MAX_SUIVIS) return;
  cles
    .sort((a, b) => suivis[a].n - suivis[b].n || suivis[a].vu - suivis[b].vu)
    .slice(0, cles.length - MAX_SUIVIS)
    .forEach((cle) => delete suivis[cle]);
}

/** Ajoute les mots d'un message tapé (horodaté `maintenant`) ; renvoie un nouvel état. */
export function apprendre(etat: EtatVocabulaire, message: string, maintenant: number): EtatVocabulaire {
  if (!etat.actif) return etat;
  const trouves = candidatsPonderes(message);
  if (trouves.size === 0) return etat;
  const retires = new Set(etat.retires);
  const suivis: Record<string, MotSuivi> = { ...etat.suivis };
  let change = false;
  for (const [cle, { forme, poids }] of trouves) {
    if (retires.has(cle)) continue;
    const avant = suivis[cle];
    const formes: Record<string, number> = { ...(avant?.formes ?? (avant ? { [avant.forme]: avant.n } : {})) };
    formes[forme] = (formes[forme] ?? 0) + poids;
    const triees = Object.entries(formes).sort((a, b) => b[1] - a[1]).slice(0, MAX_FORMES);
    const gardees = Object.fromEntries(triees);
    suivis[cle] = { forme: meilleureForme(cle, gardees, forme), n: (avant?.n ?? 0) + 1, vu: maintenant, formes: gardees };
    change = true;
  }
  if (!change) return etat;
  borner(suivis);
  return { ...etat, suivis };
}

/** Vrai si un mot suivi peut être montré et envoyé (règles actuelles : anciens états compris). */
function motValable(cle: string, forme: string): boolean {
  if (TERMES_DE_BASE.includes(cle) || estSecret(forme) || estFormeBizarre(forme)) return false;
  const casseMelee = /\p{Lu}/u.test(forme.slice(1)) && /\p{Ll}/u.test(forme);
  return casseMelee || !estMotCourant(cle, estToutMajuscules(forme));
}

/** Mots retenus (vus dans au moins SEUIL_APPRIS messages), les plus fréquents et récents d'abord. */
export function motsAppris(etat: EtatVocabulaire): MotAppris[] {
  if (!etat.actif) return [];
  const retires = new Set(etat.retires);
  return Object.entries(etat.suivis)
    .filter(([cle, mot]) => mot.n >= SEUIL_APPRIS && !retires.has(cle) && motValable(cle, mot.forme))
    .map(([cle, mot]) => ({ cle, ...mot }))
    .sort((a, b) => b.n - a.n || b.vu - a.vu || a.cle.localeCompare(b.cle));
}

export function retirer(etat: EtatVocabulaire, mot: string): EtatVocabulaire {
  const cle = mot.trim().toLowerCase();
  const suivis = { ...etat.suivis };
  delete suivis[cle];
  const retires = etat.retires.includes(cle) ? etat.retires : [...etat.retires, cle].slice(-MAX_SUIVIS);
  return { ...etat, suivis, retires };
}

/** Oublie tous les mots appris (les mots retirés restent exclus). */
export function toutEffacer(etat: EtatVocabulaire): EtatVocabulaire {
  return { ...etat, suivis: {} };
}

export function avecActif(etat: EtatVocabulaire, actif: boolean): EtatVocabulaire {
  return { ...etat, actif };
}

/**
 * Termes saisis à la main puis mots appris (les plus fréquents d'abord), séparés par des
 * virgules, sans doublon ; on remplit jusqu'à `limite` caractères (un mot trop long est
 * sauté, les suivants peuvent encore entrer).
 */
export function vocabulaireEffectif(manuel: string, etat: EtatVocabulaire, limite = LIMITE_VOCABULAIRE): string {
  const vus = new Set<string>();
  const termes: string[] = [];
  for (const brut of manuel.split(/[,;\n]/)) {
    const terme = brut.trim();
    if (!terme || vus.has(terme.toLowerCase())) continue;
    vus.add(terme.toLowerCase());
    termes.push(terme);
  }
  for (const mot of motsAppris(etat)) {
    if (vus.has(mot.cle)) continue;
    vus.add(mot.cle);
    termes.push(mot.forme);
  }
  let texte = "";
  for (const terme of termes) {
    const suite = texte ? `${texte}, ${terme}` : terme;
    if (suite.length > limite) continue;
    texte = suite;
  }
  return texte;
}

// ---- Amorçage (messages déjà présents dans les conversations) ---------------------------

type PartieMessage = { type?: string; text?: unknown; meta?: unknown };
type MessageHistorique = { role?: string; parts?: PartieMessage[] };

const META_CACHEES = ["ui_only", "compaction_retained_user", "compaction_summary", "system_reminder", "attachment_context"];

/** Textes tapés par l'utilisateur dans un historique (sans rappels système, résumés, pièces jointes). */
export function textesUtilisateur(historique: MessageHistorique[] | null | undefined): string[] {
  const textes: string[] = [];
  for (const message of historique ?? []) {
    if (!message || message.role !== "user" || !Array.isArray(message.parts)) continue;
    for (const partie of message.parts) {
      if (!partie || partie.type !== "text" || typeof partie.text !== "string") continue;
      const meta = (partie.meta && typeof partie.meta === "object" ? partie.meta : {}) as Record<string, unknown>;
      if (META_CACHEES.some((cle) => meta[cle] === true) || typeof meta.plan_control === "string") continue;
      const texte = partie.text.trim();
      if (!texte || texte.startsWith("<")) continue; // <system_reminder>, <heartbeat>, <guet>…
      textes.push(texte);
    }
  }
  return textes;
}

/**
 * Apprend d'un lot de messages anciens (du plus ancien au plus récent, MAX_AMORCE derniers),
 * avec les mêmes règles ; fusion avec l'état courant par maximum (un message déjà appris
 * en direct n'est pas compté deux fois).
 */
export function amorcer(etat: EtatVocabulaire, messages: string[], maintenant: number): EtatVocabulaire {
  if (!etat.actif) return etat;
  const lot = messages.slice(-MAX_AMORCE);
  let appris: EtatVocabulaire = { ...etatVide(), retires: etat.retires };
  lot.forEach((message, i) => {
    appris = apprendre(appris, message, maintenant - lot.length + i);
  });
  const suivis: Record<string, MotSuivi> = { ...etat.suivis };
  for (const [cle, mot] of Object.entries(appris.suivis)) {
    const avant = suivis[cle];
    if (!avant) {
      suivis[cle] = mot;
      continue;
    }
    const formes: Record<string, number> = { ...(avant.formes ?? { [avant.forme]: avant.n }) };
    for (const [forme, n] of Object.entries(mot.formes ?? {})) formes[forme] = Math.max(formes[forme] ?? 0, n);
    const gardees = Object.fromEntries(Object.entries(formes).sort((a, b) => b[1] - a[1]).slice(0, MAX_FORMES));
    suivis[cle] = {
      forme: meilleureForme(cle, gardees, avant.forme),
      n: Math.max(avant.n, mot.n),
      vu: Math.max(avant.vu, mot.vu),
      formes: gardees,
    };
  }
  borner(suivis);
  return { ...etat, suivis };
}

/** Relit l'état stocké ; tout contenu illisible ou d'une autre forme donne un état vide. */
export function lireEtat(brut: string | null): EtatVocabulaire {
  try {
    if (!brut) return etatVide();
    const lu = JSON.parse(brut) as Partial<EtatVocabulaire>;
    if (!lu || typeof lu !== "object" || !lu.suivis || typeof lu.suivis !== "object" || Array.isArray(lu.suivis)) {
      return etatVide();
    }
    const suivis: Record<string, MotSuivi> = {};
    for (const [cle, mot] of Object.entries(lu.suivis)) {
      if (mot && typeof mot.forme === "string" && typeof mot.n === "number" && typeof mot.vu === "number" && !estSecret(mot.forme)) {
        const formes: Record<string, number> = {};
        if (mot.formes && typeof mot.formes === "object") {
          for (const [forme, n] of Object.entries(mot.formes)) {
            if (typeof n === "number" && forme.toLowerCase() === cle && !estSecret(forme)) formes[forme] = n;
          }
        }
        suivis[cle] = Object.keys(formes).length ? { forme: mot.forme, n: mot.n, vu: mot.vu, formes } : { forme: mot.forme, n: mot.n, vu: mot.vu };
      }
    }
    const retires = Array.isArray(lu.retires) ? lu.retires.filter((r): r is string => typeof r === "string") : [];
    return { version: 1, actif: typeof lu.actif === "boolean" ? lu.actif : true, suivis, retires };
  } catch {
    return etatVide();
  }
}

// ---- Stockage local (navigateur) -------------------------------------------------

export const CLE_VOCABULAIRE = "axe.voix.vocabulaireAuto";
/** Amorçage fait (une seule fois par poste). */
export const CLE_AMORCE = "axe.voix.vocabulaireAuto.amorce";
export const EVENEMENT_VOCABULAIRE = "voix:vocabulaire";

export function chargerVocabulaire(): EtatVocabulaire {
  try {
    return lireEtat(window.localStorage.getItem(CLE_VOCABULAIRE));
  } catch {
    return etatVide();
  }
}

export function enregistrerVocabulaire(etat: EtatVocabulaire): void {
  try {
    window.localStorage.setItem(CLE_VOCABULAIRE, JSON.stringify(etat));
  } catch {
    /* stockage plein ou interdit : vocabulaire non conservé */
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENEMENT_VOCABULAIRE));
  } catch {
    /* hors navigateur */
  }
}

/** À l'envoi d'un message tapé : apprend ses mots (jamais bloquant). */
export function apprendreDuMessage(message: string): void {
  try {
    const avant = chargerVocabulaire();
    const apres = apprendre(avant, message, Date.now());
    if (apres !== avant) enregistrerVocabulaire(apres);
  } catch {
    /* l'apprentissage ne doit jamais gêner l'envoi */
  }
}

let amorceEnCours = false;

/**
 * Amorçage unique : lit les messages déjà tapés (fournis par `lireMessages`, du plus ancien
 * au plus récent) et les apprend, puis le note dans le localStorage. Renvoie vrai s'il a
 * eu lieu. Une erreur de lecture le marque quand même fait (pas de nouvelle tentative à
 * chaque lancement).
 */
export async function amorcerUneFois(lireMessages: () => Promise<string[]>, stockage: Storage = window.localStorage): Promise<boolean> {
  if (amorceEnCours) return false;
  try {
    if (stockage.getItem(CLE_AMORCE)) return false;
  } catch {
    return false;
  }
  amorceEnCours = true;
  try {
    let messages: string[] = [];
    try {
      messages = await lireMessages();
    } catch {
      messages = [];
    }
    const etat = lireEtat(stockage.getItem(CLE_VOCABULAIRE));
    if (etat.actif && messages.length > 0) {
      const apres = amorcer(etat, messages, Date.now());
      stockage.setItem(CLE_VOCABULAIRE, JSON.stringify(apres));
      try {
        window.dispatchEvent(new CustomEvent(EVENEMENT_VOCABULAIRE));
      } catch {
        /* hors navigateur */
      }
    }
    stockage.setItem(CLE_AMORCE, String(Date.now()));
    return true;
  } catch {
    return false;
  } finally {
    amorceEnCours = false;
  }
}
