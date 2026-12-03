import { useMemo, useRef } from "react";

// Rappels stables pour les composants mémoïsés (memo) : chaque fonction rendue garde la même
// identité d'un rendu à l'autre et appelle toujours la dernière version reçue. La frappe dans la
// saisie ne recrée donc plus les rappels passés à la liste des messages (qui ne se redessine plus).
// Les clés doivent rester les mêmes d'un rendu à l'autre.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rappels = Record<string, (...args: any[]) => any>;

export function useRappelsStables<T extends Rappels>(rappels: T): T {
  const ref = useRef(rappels);
  ref.current = rappels;
  return useMemo(() => {
    const stables = {} as Record<string, unknown>;
    for (const cle of Object.keys(ref.current)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      stables[cle] = (...args: any[]) => ref.current[cle](...args);
    }
    return stables as T;
  }, []);
}

/** Nombre de messages montés à l'ouverture, et ajoutés par « Afficher les messages précédents ». */
export const TRANCHE_MESSAGES = 150;

/**
 * Premier élément monté de la conversation. `depuis` = null : on suit la fin (les
 * TRANCHE_MESSAGES derniers) ; sinon l'index gelé (lecture plus haut, ou messages précédents
 * demandés), borné au total.
 */
export function debutAffiche(total: number, depuis: number | null, tranche = TRANCHE_MESSAGES): number {
  const fin = Math.max(0, total - tranche);
  if (depuis === null) return fin;
  return Math.max(0, Math.min(depuis, fin));
}
