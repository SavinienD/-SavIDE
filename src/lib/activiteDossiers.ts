// indic-travail — « ça travaille » pour un dossier ou une conversation, même quand ce sont
// seulement ses agents (demande utilisateur, 24/11/2026) : le chiffre d'un dossier (barre
// 1 2 3…) et l'icône d'une conversation deviennent un rond animé dès que quelque chose y
// travaille. Partie pure (testée sous node, sans Tauri) ; la collecte est dans useActivite.ts.
//
// Sources, toutes déjà reçues par la fenêtre :
// - les tours envoyés par la fenêtre (list_active_turns / active-turns-changed) ;
// - les sessions du service (sessions.list puis événements « status ») : conversations,
//   sous-agents rlm (parentId), agents d'équipe, tours relancés par le service ;
// - `activite.etat` du service (au plus toutes les 5 s, fenêtre visible) : guets en cours,
//   mode sans fin, relance /goal programmée, agents en ligne de commande d'un dossier.
// Un sous-agent compte pour le dossier de sa conversation racine (même s'il travaille dans
// un worktree ailleurs) et rend sa conversation racine « occupée ».

export type SessionActivite = {
  id: string;
  parentId?: string | null;
  workspaceId?: string;
  status?: string;
  archived?: boolean;
  scratch?: boolean;
};
export type TourFenetre = { conversationId: string; workspaceId?: string };
export type AttenteService = { id: string; workspaceId?: string; guets?: number; sansFin?: boolean; goal?: boolean };
export type AgentsCliService = { workspaceId: string; enCours: number };
export type EtatService = { attentes?: AttenteService[]; agentsCli?: AgentsCliService[] };

export type EntreeActivite = {
  sessions: Map<string, SessionActivite>;
  tours: TourFenetre[];
  service: EtatService | null;
};

/** Ce qui travaille : conversations dont le tour tourne, agents (sous-agents, guets, agents CLI…). */
export type Compte = { conversations: number; agents: number };
export type Activite = {
  /** Conversation (session racine) → son tour tourne / nombre d'agents qui travaillent pour elle. */
  conversations: Map<string, { tour: boolean; agents: number }>;
  /** Dossier (chemin normalisé) → compte. */
  dossiers: Map<string, Compte>;
};

export const ACTIVITE_VIDE: Activite = { conversations: new Map(), dossiers: new Map() };

/** Même activité (relecture sans changement) : rien à redessiner. Lecture de activite.etat toutes
 *  les 5 s et de sessions.list toutes les 30 s : avant, chaque relecture publiait un nouvel objet et
 *  la fenêtre (Workspace, ChatPane, liste des conversations, onglets) était redessinée pour rien. */
export function memeActivite(a: Activite, b: Activite): boolean {
  if (a === b) return true;
  if (a.conversations.size !== b.conversations.size || a.dossiers.size !== b.dossiers.size) return false;
  for (const [id, c] of a.conversations) {
    const d = b.conversations.get(id);
    if (!d || d.tour !== c.tour || d.agents !== c.agents) return false;
  }
  for (const [id, c] of a.dossiers) {
    const d = b.dossiers.get(id);
    if (!d || d.conversations !== c.conversations || d.agents !== c.agents) return false;
  }
  return true;
}

/** Même règle que samePath (préfixe \\?\ de Windows, barres, casse), sans Tauri. */
export function normChemin(p: string): string {
  return (p || "").replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function racine(sessions: Map<string, SessionActivite>, id: string): string {
  let courant = id;
  const vus = new Set<string>([id]);
  for (let i = 0; i < 64; i += 1) {
    const parent = sessions.get(courant)?.parentId;
    if (!parent || vus.has(parent) || !sessions.has(parent)) break;
    vus.add(parent);
    courant = parent;
  }
  return courant;
}

export function calculerActivite(e: EntreeActivite): Activite {
  const conversations = new Map<string, { tour: boolean; agents: number }>();
  const dossiers = new Map<string, Compte>();
  const toursParId = new Map<string, TourFenetre>();
  for (const t of e.tours) if (t && t.conversationId) toursParId.set(t.conversationId, t);

  const conv = (id: string) => {
    let c = conversations.get(id);
    if (!c) conversations.set(id, (c = { tour: false, agents: 0 }));
    return c;
  };
  const dossierDe = (rootId: string, repli?: string) =>
    e.sessions.get(rootId)?.workspaceId || toursParId.get(rootId)?.workspaceId || repli || "";
  const estLibre = (rootId: string) => Boolean(e.sessions.get(rootId)?.scratch);
  const compter = (chemin: string, champ: keyof Compte, n: number, rootId?: string) => {
    if (!chemin || n <= 0 || (rootId && estLibre(rootId))) return;
    const cle = normChemin(chemin);
    const c = dossiers.get(cle) ?? { conversations: 0, agents: 0 };
    c[champ] += n;
    dossiers.set(cle, c);
  };

  // 1. Tours : sessions « running » du service et tours de la fenêtre (une seule fois chacun).
  const enMarche = new Set<string>();
  for (const s of e.sessions.values()) if (s.status === "running" && !s.archived) enMarche.add(s.id);
  for (const id of toursParId.keys()) enMarche.add(id);
  for (const id of enMarche) {
    const r = racine(e.sessions, id);
    const repli = e.sessions.get(id)?.workspaceId || toursParId.get(id)?.workspaceId;
    if (r === id && !e.sessions.get(id)?.parentId) {
      conv(r).tour = true;
      compter(dossierDe(r, repli), "conversations", 1, r);
    } else {
      conv(r).agents += 1;
      compter(dossierDe(r, repli), "agents", 1, r);
    }
  }
  // 2. Attentes du service : guets, mode sans fin, relance /goal (la session ne tourne pas).
  for (const a of e.service?.attentes ?? []) {
    if (!a || !a.id) continue;
    const n = Math.max(0, Number(a.guets) || 0) + (!enMarche.has(a.id) && (a.sansFin || a.goal) ? 1 : 0);
    if (n === 0) continue;
    const r = racine(e.sessions, a.id);
    conv(r).agents += n;
    compter(dossierDe(r, a.workspaceId), "agents", n, r);
  }
  // 3. Agents en ligne de commande : rattachés au dossier seulement.
  for (const a of e.service?.agentsCli ?? []) {
    if (a && a.workspaceId) compter(a.workspaceId, "agents", Math.max(0, Number(a.enCours) || 0));
  }
  for (const [id, c] of conversations) if (!c.tour && c.agents === 0) conversations.delete(id);
  return { conversations, dossiers };
}

/** Compte d'un dossier local (chemin comparé comme samePath). */
export function compteDossier(a: Activite, chemin: string): Compte {
  return a.dossiers.get(normChemin(chemin)) ?? { conversations: 0, agents: 0 };
}

/**
 * Compte d'un dossier de l'espace cloud : `sousDossier` relatif à la racine du service
 * (vide = toute la racine). Le service rend des chemins absolus (…/work/<sous-dossier>).
 */
export function compteDossierCloud(a: Activite, sousDossier: string): Compte {
  const sub = normChemin(sousDossier).replace(/^\/+/, "");
  const total = { conversations: 0, agents: 0 };
  for (const [cle, c] of a.dossiers) {
    if (sub && cle !== sub && !cle.endsWith(`/${sub}`) && !cle.includes(`/${sub}/`)) continue;
    total.conversations += c.conversations;
    total.agents += c.agents;
  }
  return total;
}

export function occupe(c: Compte | null | undefined): boolean {
  return Boolean(c && (c.conversations > 0 || c.agents > 0));
}

/** La conversation travaille-t-elle (son tour ou un de ses agents) ? */
export function conversationOccupee(a: Activite, id: string): boolean {
  const c = a.conversations.get(id);
  return Boolean(c && (c.tour || c.agents > 0));
}

/** Identifiants des conversations occupées, plus `enPlus` (tours connus de la vue). */
export function idsOccupes(a: Activite, enPlus: Iterable<string> = []): Set<string> {
  const ids = new Set(enPlus);
  for (const [id, c] of a.conversations) if (c.tour || c.agents > 0) ids.add(id);
  return ids;
}

/** Infobulle : « En cours : 2 conversations, 3 agents » (parties à zéro omises). */
export function texteEnCours(c: Compte): string {
  const parts: string[] = [];
  if (c.conversations > 0) parts.push(`${c.conversations} conversation${c.conversations > 1 ? "s" : ""}`);
  if (c.agents > 0) parts.push(`${c.agents} agent${c.agents > 1 ? "s" : ""}`);
  return parts.length ? `En cours : ${parts.join(", ")}` : "";
}

/** Infobulle d'une conversation : « En cours : la réponse, 2 agents ». */
export function texteConversation(a: Activite, id: string, tourVue = false): string {
  const c = a.conversations.get(id);
  const tour = tourVue || Boolean(c?.tour);
  const agents = c?.agents ?? 0;
  const parts: string[] = [];
  if (tour) parts.push("la réponse");
  if (agents > 0) parts.push(`${agents} agent${agents > 1 ? "s" : ""}`);
  return parts.length ? `En cours : ${parts.join(", ")}` : "";
}

// --- Table des sessions du service ---------------------------------------------------------

export type EvenementActivite = { event?: string; sessionId?: string; data?: unknown; connectionId?: string };

/** Table initiale d'après sessions.list (sessions archivées ignorées). */
export function tableSessions(liste: SessionActivite[] | null | undefined): Map<string, SessionActivite> {
  const m = new Map<string, SessionActivite>();
  for (const s of Array.isArray(liste) ? liste : []) {
    if (s && s.id && !s.archived) {
      m.set(s.id, { id: s.id, parentId: s.parentId ?? undefined, workspaceId: s.workspaceId, status: s.status, scratch: s.scratch });
    }
  }
  return m;
}

/**
 * Applique un événement « status » (fiche de la session) de la connexion `connexion`
 * (`null` = service local : événements sans connectionId). Rend une nouvelle table si
 * quelque chose change, sinon `null`.
 */
export function majTableSessions(
  table: Map<string, SessionActivite>,
  ev: EvenementActivite | null | undefined,
  connexion: string | null = null,
): Map<string, SessionActivite> | null {
  if (!ev || ev.event !== "status") return null;
  if ((ev.connectionId ?? null) !== connexion) return null;
  const data = (ev.data ?? {}) as Partial<SessionActivite>;
  const id = ev.sessionId ?? data.id;
  if (!id) return null;
  const avant = table.get(id);
  if (data.archived) {
    if (!avant) return null;
    const suite = new Map(table);
    suite.delete(id);
    return suite;
  }
  const apres: SessionActivite = {
    id,
    parentId: data.parentId !== undefined ? data.parentId ?? undefined : avant?.parentId,
    workspaceId: data.workspaceId ?? avant?.workspaceId,
    status: data.status ?? avant?.status,
    scratch: data.scratch ?? avant?.scratch,
  };
  if (avant && avant.parentId === apres.parentId && avant.workspaceId === apres.workspaceId
    && avant.status === apres.status && avant.scratch === apres.scratch) return null;
  return new Map(table).set(id, apres);
}

/** Réponse de `activite.etat` mise en forme (entrées illisibles ignorées). */
export function lireEtatService(r: unknown): EtatService {
  const o = (r ?? {}) as { attentes?: unknown; agentsCli?: unknown };
  const attentes = Array.isArray(o.attentes)
    ? (o.attentes as AttenteService[]).filter((a) => a && typeof a.id === "string")
    : [];
  const agentsCli = Array.isArray(o.agentsCli)
    ? (o.agentsCli as AgentsCliService[]).filter((a) => a && typeof a.workspaceId === "string")
    : [];
  return { attentes, agentsCli };
}

/** Délai avant la prochaine lecture de `activite.etat` : 5 s, 60 s après un échec (vieux service). */
export const INTERVALLE_ACTIVITE_MS = 5_000;
export const INTERVALLE_APRES_ECHEC_MS = 60_000;
