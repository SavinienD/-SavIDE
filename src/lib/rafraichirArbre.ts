// 0.1.91 : rafraîchissement de l'arbre des fichiers sans redessiner la fenêtre.
// Le jeton était un état de Workspace : chaque rafraîchissement de l'arbre (fin de tour, retour sur
// la fenêtre, fichier changé) redessinait Workspace et ChatPane. Ici, un petit magasin hors de
// React : seuls l'arbre et la recherche (abonnés) sont redessinés.
import { useSyncExternalStore } from "react";

let jeton = 0;
const abonnes = new Set<() => void>();

/** Demande une relecture de l'arbre (dossiers dépliés seulement) et de la recherche. */
export function rafraichirArbre(): void {
  jeton += 1;
  for (const f of Array.from(abonnes)) f();
}

export function jetonArbre(): number {
  return jeton;
}

export function abonnerArbre(f: () => void): () => void {
  abonnes.add(f);
  return () => abonnes.delete(f);
}

/** Jeton courant (change à chaque `rafraichirArbre`). */
export function useJetonArbre(): number {
  return useSyncExternalStore(abonnerArbre, jetonArbre, jetonArbre);
}
