// Catalogue des fournisseurs intégrés : MODELS complété par les modèles que
// l'API annonce (commande `catalogue_modeles`).
// Liste des comptes relue à CHAQUE démarrage et à chaque connexion d'un compte
// (lecture forcée), deux minutes après une panne réseau (au plus cinq fois de suite), au retour du
// réseau, et par « Actualiser » (qui relit aussi models.dev) ; sinon le moteur relit une fois par
// jour (demandé ici toutes les heures).
// Aussi à l'ouverture du menu des modèles quand la dernière lecture a plus d'une
// heure ou a échoué (`relireSiAncienne`, règle `relireALOuverture`).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { MODELS, type ModelEntry } from "./models";
import { completerCatalogue, nouvelEssaiApres, relireALOuverture, type CatalogueDecouvert } from "./catalogueModeles";
import { PROVIDERS_CHANGED_EVENT } from "../axe/providers";

const HEURE_MS = 3_600_000;
let actuel: readonly ModelEntry[] = MODELS;
let erreurs: Record<string, string> = {};
const abonnes = new Set<(c: readonly ModelEntry[]) => void>();
const abonnesErreurs = new Set<(e: Record<string, string>) => void>();
let enCours: Promise<void> | null = null;
let minuterie: number | null = null;
let essai: number | null = null;
let essais = 0;
/** Heure de la dernière lecture faite par le moteur (réussie ou non), null : jamais reçue. */
let luLe: number | null = null;

function relire(forcer = false, details = false): Promise<void> {
  enCours ??= invoke<CatalogueDecouvert>("catalogue_modeles", { forcer, details })
    .then((c) => {
      luLe = c.fetchedAtMs ?? null;
      const e = c.erreurs ?? {};
      if (JSON.stringify(e) !== JSON.stringify(erreurs)) {
        erreurs = e;
        abonnesErreurs.forEach((f) => f(erreurs));
      }
      planifierEssai(e);
      const suivant = completerCatalogue(MODELS, c);
      if (JSON.stringify(suivant) === JSON.stringify(actuel)) return;
      actuel = suivant;
      abonnes.forEach((f) => f(actuel));
    })
    .catch(() => {
      /* moteur ancien ou hors ligne : la liste en dur reste */
    })
    .finally(() => {
      enCours = null;
    });
  return enCours;
}

/** Panne réseau : nouvel essai rapproché (le moteur ne relit qu'après deux minutes). */
function planifierEssai(e: Record<string, string>): void {
  if (essai !== null) window.clearTimeout(essai);
  essai = null;
  const delai = nouvelEssaiApres(e, essais);
  if (delai === null) {
    if (!Object.keys(e).length) essais = 0;
    return;
  }
  essais += 1;
  essai = window.setTimeout(() => {
    essai = null;
    void relire();
  }, delai);
}

/** Lecture forcée après celle en cours (démarrage, connexion d'un compte, retour du réseau). */
async function relireForce(details = false): Promise<void> {
  if (enCours) await enCours;
  await relire(true, details);
}

/** Bouton « Actualiser » : relit tout de suite la liste des comptes et models.dev. */
export async function actualiserCatalogue(): Promise<void> {
  await relireForce(true);
}

/** Menu des modèles ouvert : relit la liste des comptes si elle date de plus d'une
 *  heure ou si la dernière lecture a échoué (au plus toutes les deux minutes). */
export function relireSiAncienne(): void {
  if (enCours || !relireALOuverture(luLe, erreurs, Date.now())) return;
  void relireForce();
}

/** Liste des modèles des fournisseurs intégrés (MODELS + découverts). */
export function useCatalogueModeles(): readonly ModelEntry[] {
  const [catalogue, setCatalogue] = useState(actuel);
  useEffect(() => {
    abonnes.add(setCatalogue);
    setCatalogue(actuel);
    if (minuterie === null) {
      void relireForce();
      minuterie = window.setInterval(() => void relire(), HEURE_MS);
      window.addEventListener(PROVIDERS_CHANGED_EVENT, () => void relireForce());
      window.addEventListener("online", () => void relireForce());
    }
    return () => {
      abonnes.delete(setCatalogue);
    };
  }, []);
  return catalogue;
}

/** Erreurs de la dernière lecture, par fournisseur (avis du menu des modèles). */
export function useErreursCatalogue(): Record<string, string> {
  const [e, setE] = useState(erreurs);
  useEffect(() => {
    abonnesErreurs.add(setE);
    setE(erreurs);
    return () => {
      abonnesErreurs.delete(setE);
    };
  }, []);
  return e;
}
