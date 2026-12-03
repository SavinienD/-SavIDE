/**
 * voix-vocabulaire — amorçage du vocabulaire de la dictée : au premier lancement de la
 * version qui l'apporte, les messages déjà TAPÉS dans les conversations locales (dossiers
 * récents, conversations les plus récentes d'abord, MAX_AMORCE messages au plus) sont lus
 * une fois avec les mêmes règles que les messages envoyés (vocabulaireAuto.ts), puis
 * l'amorçage est noté fait dans le localStorage. Lecture seule, en tâche de fond, après un
 * délai, une conversation à la fois : le démarrage n'est pas ralenti.
 */
import { api, cloudConnectionFromPath } from "../../lib/ipc";
import { loadRecents } from "../../lib/recents";
import { amorcerUneFois, CLE_AMORCE, MAX_AMORCE, textesUtilisateur } from "./vocabulaireAuto";

/** Conversations relues au plus. */
const MAX_CONVERSATIONS = 400;
/** Délai avant l'amorçage (l'appli finit de s'ouvrir d'abord). */
const DELAI_MS = 20_000;

const souffle = () => new Promise<void>((fin) => window.setTimeout(fin, 10));

/** Messages tapés des conversations locales, du plus ancien au plus récent (MAX_AMORCE derniers). */
export async function lireMessagesTapes(dossierCourant?: string): Promise<string[]> {
  const dossiers = [...new Set([dossierCourant, ...loadRecents().map((r) => r.path)])].filter(
    (dossier): dossier is string => Boolean(dossier) && !cloudConnectionFromPath(dossier as string),
  );
  const resumes: { dossier: string; id: string; maj: number }[] = [];
  for (const dossier of dossiers) {
    try {
      for (const c of await api.listConversations(dossier)) {
        if (!c.archived) resumes.push({ dossier, id: c.id, maj: c.updatedAtMs });
      }
    } catch {
      /* dossier disparu ou illisible : ignoré */
    }
  }
  resumes.sort((a, b) => b.maj - a.maj);
  const lots: string[][] = [];
  let total = 0;
  for (const resume of resumes.slice(0, MAX_CONVERSATIONS)) {
    if (total >= MAX_AMORCE) break;
    try {
      const conversation = await api.loadConversation(resume.dossier, resume.id);
      const textes = textesUtilisateur(conversation.history);
      lots.push(textes);
      total += textes.length;
    } catch {
      /* conversation illisible : ignorée */
    }
    await souffle();
  }
  return lots.reverse().flat().slice(-MAX_AMORCE);
}

/** Programme l'amorçage unique (rien si déjà fait) ; renvoie de quoi l'annuler. */
export function programmerAmorceVocabulaire(dossierCourant?: string): () => void {
  try {
    if (window.localStorage.getItem(CLE_AMORCE)) return () => {};
  } catch {
    return () => {};
  }
  const minuteur = window.setTimeout(() => {
    void amorcerUneFois(() => lireMessagesTapes(dossierCourant));
  }, DELAI_MS);
  return () => window.clearTimeout(minuteur);
}
