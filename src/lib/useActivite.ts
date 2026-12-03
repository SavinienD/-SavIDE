// indic-travail — collecte de l'activité (voir activiteDossiers.ts) partagée par toute la
// fenêtre : un seul abonnement par connexion (service local, ou connexion cloud d'un espace
// cloud), quel que soit le nombre de composants qui affichent le rond.
// Aucune requête lourde : les tours et les sessions arrivent par événements ; sessions.list
// est relu toutes les 30 s (filet, comme l'accueil) et activite.etat toutes les 5 s, les deux
// seulement quand la fenêtre est visible.
import { useCallback, useSyncExternalStore } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api, cloudConnectionFromPath, cloudSubdirFromPath } from "./ipc";
import { agentsApi } from "../components/agents/agentsApi";
import type { ActiveTurnsChangedPayload } from "../types";
import {
  ACTIVITE_VIDE,
  INTERVALLE_ACTIVITE_MS,
  INTERVALLE_APRES_ECHEC_MS,
  calculerActivite,
  memeActivite,
  compteDossier,
  compteDossierCloud,
  lireEtatService,
  majTableSessions,
  tableSessions,
  type Activite,
  type Compte,
  type EtatService,
  type SessionActivite,
  type TourFenetre,
} from "./activiteDossiers";

const LOCAL = "local";
const RELECTURE_LISTE_MS = 30_000;

type Store = {
  abonnes: Set<() => void>;
  activite: Activite;
  arreter: (() => void) | null;
  /** Arrêt différé du dernier abonné (un composant qui se réabonne aussitôt ne relance rien). */
  arretPrevu: number | null;
};

const stores = new Map<string, Store>();

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function demarrer(cle: string, store: Store): () => void {
  const local = cle === LOCAL;
  const connexion = local ? undefined : cle;
  let fini = false;
  let sessions = new Map<string, SessionActivite>();
  let tours: TourFenetre[] = [];
  let service: EtatService | null = null;
  const ecoutes: UnlistenFn[] = [];
  const minuteries: number[] = [];
  let prochaine: number | null = null;

  const publier = () => {
    if (fini) return;
    const suivante = calculerActivite({ sessions, tours, service });
    if (memeActivite(store.activite, suivante)) return; // 0.1.91 : relecture identique, aucun rendu
    store.activite = suivante;
    for (const f of Array.from(store.abonnes)) f();
  };
  const ecouter = (p: Promise<UnlistenFn>) => {
    void p.then((u) => (fini ? u() : ecoutes.push(u))).catch(() => undefined);
  };

  const relireListe = () => {
    if (fini || !visible()) return;
    void agentsApi
      .list(local ? LOCAL : connexion)
      .then((liste) => {
        sessions = tableSessions(liste as SessionActivite[]);
        publier();
      })
      .catch(() => undefined);
  };
  const lireService = () => {
    prochaine = null;
    if (fini) return;
    if (!visible()) return; // repris au retour au premier plan
    agentsApi
      .call<unknown>("activite.etat", {}, local ? LOCAL : connexion)
      .then((r) => {
        service = lireEtatService(r);
        publier();
        planifier(INTERVALLE_ACTIVITE_MS);
      })
      .catch(() => {
        // Service plus ancien (méthode inconnue) ou coupé : on réessaie rarement.
        if (service) { service = null; publier(); }
        planifier(INTERVALLE_APRES_ECHEC_MS);
      });
  };
  const planifier = (ms: number) => {
    if (fini || prochaine !== null) return;
    prochaine = window.setTimeout(lireService, ms);
  };
  const auPremierPlan = () => {
    if (!visible()) return;
    relireListe();
    if (prochaine !== null) { window.clearTimeout(prochaine); prochaine = null; }
    lireService();
  };

  if (local) {
    void api
      .listActiveTurns()
      .then((t) => { tours = t; publier(); })
      .catch(() => undefined);
    ecouter(listen<ActiveTurnsChangedPayload>("active-turns-changed", (e) => {
      tours = e.payload.activeTurns;
      publier();
    }));
  }
  ecouter(agentsApi.onEvent((ev) => {
    if (local && !ev.connectionId && ev.event === "daemon") {
      sessions = new Map(); // service arrêté : plus rien ne tourne
      service = null;
      publier();
      return;
    }
    const suite = majTableSessions(sessions, ev, local ? null : cle);
    if (suite) { sessions = suite; publier(); }
  }));
  relireListe();
  lireService();
  minuteries.push(window.setInterval(relireListe, RELECTURE_LISTE_MS));
  document.addEventListener("visibilitychange", auPremierPlan);

  return () => {
    fini = true;
    for (const u of ecoutes) u();
    for (const m of minuteries) window.clearInterval(m);
    if (prochaine !== null) window.clearTimeout(prochaine);
    document.removeEventListener("visibilitychange", auPremierPlan);
  };
}

function storeDe(cle: string): Store {
  let s = stores.get(cle);
  if (!s) stores.set(cle, (s = { abonnes: new Set(), activite: ACTIVITE_VIDE, arreter: null, arretPrevu: null }));
  return s;
}

function abonner(cle: string, f: () => void): () => void {
  const s = storeDe(cle);
  s.abonnes.add(f);
  if (s.arretPrevu !== null) { window.clearTimeout(s.arretPrevu); s.arretPrevu = null; }
  if (!s.arreter) s.arreter = demarrer(cle, s);
  return () => {
    s.abonnes.delete(f);
    if (s.abonnes.size > 0 || s.arretPrevu !== null) return;
    s.arretPrevu = window.setTimeout(() => {
      s.arretPrevu = null;
      if (s.abonnes.size === 0 && s.arreter) {
        s.arreter();
        s.arreter = null;
        s.activite = ACTIVITE_VIDE;
      }
    }, 2_000);
  };
}

/**
 * Activité du service local (`connexion` absente) ou d'une connexion cloud.
 * `null` = rien à suivre (rend l'activité vide sans s'abonner).
 */
export function useActivite(connexion?: string | null): Activite {
  const cle = connexion === null ? null : connexion || LOCAL;
  // Abonnement stable par connexion : une fonction neuve à chaque rendu ferait se réabonner
  // React à chaque rendu (et relancerait les lectures du service).
  const abonnement = useCallback((f: () => void) => (cle ? abonner(cle, f) : () => undefined), [cle]);
  const instantane = useCallback(() => (cle ? storeDe(cle).activite : ACTIVITE_VIDE), [cle]);
  return useSyncExternalStore(abonnement, instantane);
}

const RIEN: Compte = { conversations: 0, agents: 0 };

/**
 * Compte « au travail » de chaque dossier d'une liste (chemins locaux, ou espaces cloud
 * `axe-cloud://<connexion>/<racine>/<sous-dossier>` : connexion de la première entrée cloud).
 */
export function useComptesDossiers(chemins: readonly string[]): (chemin: string) => Compte {
  let cloud: string | null = null;
  for (const c of chemins) {
    cloud = cloudConnectionFromPath(c);
    if (cloud) break;
  }
  const local = useActivite();
  const distante = useActivite(cloud);
  return (chemin: string) => {
    const conn = cloudConnectionFromPath(chemin);
    if (!conn) return compteDossier(local, chemin);
    return conn === cloud ? compteDossierCloud(distante, cloudSubdirFromPath(chemin)) : RIEN;
  };
}
