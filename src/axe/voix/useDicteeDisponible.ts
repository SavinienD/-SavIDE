// 0.1.71 — disponibilité de la dictée (voix_etat), mise en cache une minute.
// voix-rapide — un échec (espace cloud pas encore connecté au démarrage, réseau coupé,
// sortie de veille) n'est plus gardé : le micro réapparaît dès que le moteur répond
// (nouvel essai toutes les 15 s et au retour sur la fenêtre), au lieu de rester masqué
// jusqu'au prochain changement de dossier.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

import { dicteeDisponible, type EtatVoix, type OptionsDisponibilite } from "./disponibilite";

const DUREE_CACHE_MS = 60_000;
/** Un état en échec n'est réutilisé que quelques secondes. */
export const DUREE_CACHE_ECHEC_MS = 5_000;
/** Micro masqué : nouvel essai à cet intervalle. */
export const REESSAI_DISPONIBILITE_MS = 15_000;
const cache = new Map<string, { quand: number; promesse: Promise<EtatVoix | null>; echec?: boolean }>();

export function lireEtatVoix(workspacePath?: string, forcer = false): Promise<EtatVoix | null> {
  const cle = workspacePath ?? "";
  const deja = cache.get(cle);
  const duree = deja?.echec ? DUREE_CACHE_ECHEC_MS : DUREE_CACHE_MS;
  if (!forcer && deja && Date.now() - deja.quand < duree) return deja.promesse;
  const entree: { quand: number; promesse: Promise<EtatVoix | null>; echec?: boolean } = { quand: Date.now(), promesse: Promise.resolve(null) };
  entree.promesse = invoke<EtatVoix>("voix_etat", { input: { workspacePath: workspacePath ?? null } })
    .then((etat) => {
      entree.echec = !dicteeDisponible(etat) && !dicteeDisponible(etat, { localSeulement: true });
      return etat;
    })
    .catch(() => {
      entree.echec = true;
      return null;
    });
  cache.set(cle, entree);
  return entree.promesse;
}

/** null tant que l'état n'est pas connu, puis vrai/faux (revérifié tant que c'est faux). */
export function useDicteeDisponible(workspacePath?: string, options: OptionsDisponibilite = {}): boolean | null {
  const [dispo, setDispo] = useState<boolean | null>(null);
  const dernier = useRef<boolean | null>(null);
  const local = options.localSeulement === true;
  useEffect(() => {
    let fini = false;
    const verifier = (forcer: boolean) => {
      void lireEtatVoix(workspacePath, forcer).then((etat) => {
        if (fini) return;
        const ok = dicteeDisponible(etat, { localSeulement: local });
        dernier.current = ok;
        setDispo(ok);
      });
    };
    verifier(false);
    const reessayer = () => {
      if (dernier.current !== true) verifier(true);
    };
    const minuterie = window.setInterval(reessayer, REESSAI_DISPONIBILITE_MS);
    window.addEventListener("focus", reessayer);
    return () => {
      fini = true;
      window.clearInterval(minuterie);
      window.removeEventListener("focus", reessayer);
    };
  }, [workspacePath, local]);
  return dispo;
}
