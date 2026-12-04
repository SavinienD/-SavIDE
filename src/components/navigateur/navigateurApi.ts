// navigateur intégré : commandes de l'appli (src-tauri/src/navigateur) et
// événements. La page affichée est une vue native posée par l'appli au-dessus de
// l'onglet : ce module ne fait que la placer, la piloter et écouter son état.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type EtatNavigateur = {
  fenetre: string;
  /** Identifiant de l'onglet (« o1 », « o2 »…), vide hors onglet. */
  onglet: string;
  ouvert: boolean;
  url: string;
  titre: string;
  /** Icône du site (`data:image/…`), vide si aucune. */
  icone: string;
  chargement: boolean;
  pret: boolean;
  design: boolean;
  refus: string | null;
};

export type ElementChoisi = {
  url: string;
  titre: string;
  balise: string;
  selecteur: string;
  html: string;
  texte: string;
  largeur: number;
  hauteur: number;
  x: number;
  y: number;
  styles: Record<string, string>;
  attributs: Record<string, string>;
};

/** Les onglets du navigateur d'une fenêtre, dans l'ordre de la barre. */
export type ListeOnglets = { fenetre: string; actif: string | null; onglets: EtatNavigateur[] };

export type PortOuvert = { port: number; adresse: string; pid: number; processus: string; url: string };

/** Rectangle de l'onglet en pixels logiques de la fenêtre (CSS × zoom de l'interface). */
export type Zone = { x: number; y: number; largeur: number; hauteur: number };

export type ActionNavigateur = "precedent" | "suivant" | "recharger" | "arreter" | "devtools";

export const ETAT_VIDE: EtatNavigateur = {
  fenetre: "",
  onglet: "",
  ouvert: false,
  url: "",
  titre: "",
  icone: "",
  chargement: false,
  pret: false,
  design: false,
  refus: null,
};

export const LISTE_VIDE: ListeOnglets = { fenetre: "", actif: null, onglets: [] };

// `onglet` absent (null) = onglet actif de la fenêtre.
export const navigateurApi = {
  enregistrer: (espace: string) => invoke<ListeOnglets>("navigateur_enregistrer", { espace }),
  restaurer: (espace: string, urls: string[], actif: number) => invoke<ListeOnglets>("navigateur_restaurer", { espace, urls, actif }),
  onglets: () => invoke<ListeOnglets>("navigateur_onglets"),
  nouvelOnglet: (adresse?: string) => invoke<ListeOnglets>("navigateur_nouvel_onglet", { adresse: adresse ?? null }),
  changerOnglet: (onglet: string) => invoke<ListeOnglets>("navigateur_changer_onglet", { onglet }),
  fermerOnglet: (onglet: string) => invoke<ListeOnglets>("navigateur_fermer_onglet", { onglet }),
  placer: (espace: string, zone: Zone | null, onglet: string | null = null) => invoke<EtatNavigateur>("navigateur_placer", { espace, zone, onglet }),
  aller: (adresse: string, onglet: string | null = null) => invoke<string>("navigateur_aller", { adresse, onglet }),
  action: (action: ActionNavigateur, onglet: string | null = null) => invoke<void>("navigateur_action", { action, onglet }),
  zoom: (facteur: number, onglet: string | null = null) => invoke<number>("navigateur_zoom", { facteur, onglet }),
  fermer: () => invoke<ListeOnglets>("navigateur_fermer"),
  etat: (onglet: string | null = null) => invoke<EtatNavigateur>("navigateur_etat", { onglet }),
  design: (actif: boolean, onglet: string | null = null) => invoke<EtatNavigateur>("navigateur_design", { actif, onglet }),
  ports: (espace: string) => invoke<PortOuvert[]>("navigateur_ports", { espace }),
};

/** Libellé de la fenêtre courante (les événements de l'appli portent celui de leur fenêtre). */
export async function fenetreCourante(): Promise<string> {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
}

type Rappels = {
  etat?: (etat: EtatNavigateur) => void;
  /** Onglets ouverts, fermés, réordonnés ou changés (par l'interface, la page ou l'agent). */
  onglets?: (liste: ListeOnglets) => void;
  choix?: (element: ElementChoisi) => void;
  /** L'agent a ouvert le navigateur : l'onglet doit s'afficher. */
  demande?: () => void;
  telechargement?: (t: { fichier: string; fini: boolean; ok: boolean }) => void;
};

/** Écoute les événements du navigateur de CETTE fenêtre ; renvoie la fonction d'arrêt. */
export function ecouterNavigateur(rappels: Rappels): () => void {
  let fini = false;
  const arrets: UnlistenFn[] = [];
  void (async () => {
    const fenetre = await fenetreCourante();
    const pour = (charge: { fenetre?: string } | null | undefined) => !!charge && charge.fenetre === fenetre;
    const abonnements: [string, (charge: any) => void][] = [
      ["navigateur://etat", (c: EtatNavigateur) => pour(c) && rappels.etat?.(c)],
      ["navigateur://onglets", (c: ListeOnglets) => pour(c) && rappels.onglets?.(c)],
      ["navigateur://choix", (c: { fenetre: string; element: ElementChoisi }) => pour(c) && rappels.choix?.(c.element)],
      ["navigateur://demande", (c: { fenetre: string }) => pour(c) && rappels.demande?.()],
      ["navigateur://telechargement", (c: { fenetre: string; fichier: string; fini: boolean; ok: boolean }) => pour(c) && rappels.telechargement?.(c)],
    ];
    for (const [nom, f] of abonnements) {
      try {
        const arret = await listen(nom, (e) => f(e.payload));
        if (fini) arret();
        else arrets.push(arret);
      } catch {
        /* hors de l'appli (tests) : pas d'événements */
      }
    }
  })();
  return () => {
    fini = true;
    for (const a of arrets.splice(0)) a();
  };
}
