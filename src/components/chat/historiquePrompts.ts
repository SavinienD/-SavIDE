// hist169 - historique des prompts (fleche HAUT/BAS comme un terminal).
const CLE_GLOBALE = "axe:historique-prompts";
const cleConv = (id: string) => `axe:historique-prompts:${id}`;
const MAX = 200;

function lire(cle: string): string[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(cle) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function ecrire(cle: string, liste: string[]) {
  try {
    window.localStorage.setItem(cle, JSON.stringify(liste.slice(-MAX)));
  } catch {
    /* stockage plein : ignore */
  }
}

/** Memorise un prompt envoye (conversation + global, sans doublon consecutif). */
export function memoriserPrompt(conversationId: string, texte: string) {
  const t = texte.trim();
  if (!t) return;
  for (const cle of [cleConv(conversationId), CLE_GLOBALE]) {
    const l = lire(cle);
    if (l[l.length - 1] !== t) l.push(t);
    ecrire(cle, l);
  }
}

/** Global (absents de la conversation) puis conversation ; plus anciens d'abord.
 *  axe:saisie192 - l'historique ne mélange plus les autres conversations ni les autres projets. */
export function historiquePrompts(conversationId: string): string[] {
  return lire(cleConv(conversationId));
}

export type EtatHistorique = { index: number | null; brouillon: string };

/** Nouveau texte + etat, ou null si la touche ne doit pas etre prise.
 *  axe:saisie192 - un message en cours d'écriture n'est JAMAIS remplacé : l'historique ne s'ouvre que
 *  sur une zone vide, et ne continue que tant que le texte affiché est l'entrée rappelée, intacte. */
export function naviguer(
  sens: "haut" | "bas",
  texte: string,
  curseur: number,
  liste: string[],
  etat: EtatHistorique,
): { texte: string; etat: EtatHistorique } | null {
  const enNavigation = etat.index !== null && etat.index < liste.length && texte === liste[etat.index];
  if (!enNavigation) {
    if (sens === "bas" || texte.trim() !== "" || liste.length === 0) return null;
    const index = liste.length - 1;
    return { texte: liste[index], etat: { index, brouillon: texte } };
  }
  const surPremiere = !texte.slice(0, curseur).includes("\n");
  const surDerniere = !texte.slice(curseur).includes("\n");
  if (sens === "haut" ? !surPremiere : !surDerniere) return null;
  const courant = etat.index as number;
  if (sens === "haut") {
    const index = Math.max(0, courant - 1);
    return { texte: liste[index], etat: { index, brouillon: etat.brouillon } };
  }
  const index = courant + 1;
  if (index >= liste.length) return { texte: etat.brouillon, etat: { index: null, brouillon: "" } };
  return { texte: liste[index], etat: { index, brouillon: etat.brouillon } };
}
