// l'onglet « Navigateur » dans l'IDE : état ouvert / affiché, bouton de la barre
// de titre, liens du chat et du terminal, demande de l'agent (navigateur.ouvrir). Le
// Workspace n'a que quelques lignes d'accroche : ce hook rend l'onglet spécial pour
// l'éditeur (EditorPane.ongletsSpeciaux) et le bouton de la barre.
// Onglets de pages : la liste vient de l'appli (événement `navigateur://onglets`),
// elle est gardée par dossier (adresses seulement) et rouverte au démarrage.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { infoBulle } from "../../axe/raccourcis";
import type { OngletSpecial } from "../EditorPane";
import { enregistrerOuvreur } from "./liens";
import { ecouterNavigateur, LISTE_VIDE, navigateurApi, type ListeOnglets } from "./navigateurApi";
import { autreDossier, cleDossier, dansNavigateur, lireOngletsSauves, majEtat, sauverOnglets, voisin, type ActionOnglet } from "./onglets";
import { OngletNavigateur, type OngletsNavigateur } from "./OngletNavigateur";
import "./navigateur.css";

type Options = {
  workspacePath: string;
  conversationId: string;
  settingsActive: boolean;
  remoteActive: boolean;
  activeTabIndex: number;
  /** Retire l'état « affiché » des Réglages et de « À distance » (l'onglet Navigateur passe devant). */
  quitterAutres: () => void;
};

export type OngletNavigateurIde = {
  onglets: OngletSpecial[];
  bouton: ReactNode;
  ouvrir: (url?: string) => void;
  /** Un autre onglet de l'éditeur passe devant. */
  quitter: () => void;
  /** Ctrl+W : ferme l'onglet de page actif si le Navigateur est affiché (vrai), sinon rien (faux). */
  fermerSiActif: () => boolean;
  /** Ctrl+T / Ctrl+Tab / Ctrl+Maj+Tab dans le navigateur : vrai si l'action est faite ici. */
  raccourci: (action: ActionOnglet, e?: { target: EventTarget | null }) => boolean;
};

function stockage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function useOngletNavigateur(o: Options): OngletNavigateurIde {
  const [ouvert, setOuvert] = useState(false);
  const [actif, setActif] = useState(false);
  const [demande, setDemande] = useState<{ url: string; n: number } | null>(null);
  const [liste, setListe] = useState<ListeOnglets>(LISTE_VIDE);
  const [pret, setPret] = useState(false);
  const [focusAdresse, setFocusAdresse] = useState(0);
  const quitterAutresRef = useRef(o.quitterAutres);
  quitterAutresRef.current = o.quitterAutres;
  const actifRef = useRef(actif);
  actifRef.current = actif;
  const ouvertRef = useRef(ouvert);
  ouvertRef.current = ouvert;
  const listeRef = useRef(liste);
  listeRef.current = liste;
  const dossierRef = useRef(o.workspacePath);
  dossierRef.current = o.workspacePath;

  // Un navigateur par dossier (17/12/2026) : chaque dossier a ses onglets et ses pages (côté
  // appli), et l'onglet Navigateur (ouvert, affiché) est retenu pour chaque dossier. Changer
  // de dossier sans démontage montre le navigateur du nouveau dossier (fermé s'il n'a jamais
  // été ouvert) ; la barre d'onglets se vide jusqu'à la liste de ce dossier.
  const parDossier = useRef(new Map<string, { ouvert: boolean; actif: boolean }>());
  const [dossierVu, setDossierVu] = useState(o.workspacePath);
  if (cleDossier(dossierVu) !== cleDossier(o.workspacePath)) {
    parDossier.current.set(cleDossier(dossierVu), { ouvert, actif });
    const suivant = parDossier.current.get(cleDossier(o.workspacePath));
    setDossierVu(o.workspacePath);
    setOuvert(suivant?.ouvert ?? false);
    setActif(suivant?.actif ?? false);
    setListe(LISTE_VIDE);
    setDemande(null);
    setPret(false);
  }

  // Un fichier, les Réglages ou « À distance » passent devant : l'onglet Navigateur se retire
  // (pas au changement de dossier : l'état de son Navigateur vient d'être repris).
  const avant = useRef({ s: o.settingsActive, r: o.remoteActive, t: o.activeTabIndex, d: o.workspacePath });
  useEffect(() => {
    const p = avant.current;
    const memeDossier = cleDossier(p.d) === cleDossier(o.workspacePath);
    if (memeDossier && ((o.settingsActive && !p.s) || (o.remoteActive && !p.r) || o.activeTabIndex !== p.t)) setActif(false);
    avant.current = { s: o.settingsActive, r: o.remoteActive, t: o.activeTabIndex, d: o.workspacePath };
  }, [o.settingsActive, o.remoteActive, o.activeTabIndex, o.workspacePath]);

  const fermer = useCallback(() => {
    setOuvert(false);
    setActif(false);
    void navigateurApi.fermer().catch(() => undefined);
  }, []);

  /** Nouvelle liste (réponse d'une commande ou événement) ; le dernier onglet fermé ferme le Navigateur. */
  const appliquer = useCallback(
    (l: ListeOnglets) => {
      if (!l || !Array.isArray(l.onglets)) return;
      // Liste du navigateur d'un autre dossier (son agent travaille) : pas pour cette barre.
      if (autreDossier(l, dossierRef.current)) return;
      const avant = listeRef.current;
      listeRef.current = l;
      setListe(l);
      if (avant.onglets.length > 0 && l.onglets.length === 0 && ouvertRef.current) fermer();
    },
    [fermer],
  );

  const ouvrir = useCallback((url?: string) => {
    setOuvert(true);
    setActif(true);
    quitterAutresRef.current();
    if (url) setDemande({ url, n: Date.now() });
  }, []);

  const quitter = useCallback(() => setActif(false), []);

  const ongletsApi = useMemo<Omit<OngletsNavigateur, "liste" | "pret" | "focusAdresse">>(
    () => ({
      nouveau: async (url?: string) => {
        const l = await navigateurApi.nouvelOnglet(url);
        appliquer(l);
        if (!url) setFocusAdresse((n) => n + 1);
        return l;
      },
      changer: async (id: string) => appliquer(await navigateurApi.changerOnglet(id)),
      fermer: async (id: string) => appliquer(await navigateurApi.fermerOnglet(id)),
      appliquer,
    }),
    [appliquer],
  );

  const fermerSiActif = useCallback(() => {
    if (!actifRef.current) return false;
    const courant = listeRef.current.actif;
    if (courant) void ongletsApi.fermer(courant).catch(() => fermer());
    else fermer();
    return true;
  }, [fermer, ongletsApi]);

  const raccourci = useCallback(
    (action: ActionOnglet, e?: { target: EventTarget | null }) => {
      if (!ouvertRef.current || !actifRef.current) return false;
      if (action === "fermer") return fermerSiActif();
      if (!dansNavigateur(e?.target)) return false;
      if (action === "nouveau") {
        void ongletsApi.nouveau().catch(() => undefined);
        return true;
      }
      const id = voisin(listeRef.current, action === "suivant" ? 1 : -1);
      if (id) void ongletsApi.changer(id).catch(() => undefined);
      return true;
    },
    [fermerSiActif, ongletsApi],
  );

  // Ce dossier est ouvert dans cette fenêtre : l'agent du dossier pilotera ce navigateur ;
  // ses onglets gardés (adresses) reviennent.
  useEffect(() => {
    let vivant = true;
    setPret(false);
    const sauves = lireOngletsSauves(stockage(), o.workspacePath);
    navigateurApi
      .restaurer(o.workspacePath, sauves.urls, sauves.actif)
      .then((l) => vivant && appliquer(l))
      .catch(() => undefined)
      .finally(() => vivant && setPret(true));
    return () => {
      vivant = false;
    };
  }, [o.workspacePath, appliquer]);

  // Onglets gardés pour ce dossier à chaque changement (adresses et onglet actif seulement).
  useEffect(() => {
    if (pret && (liste.fenetre || liste.onglets.length) && !autreDossier(liste, dossierRef.current)) sauverOnglets(stockage(), dossierRef.current, liste);
  }, [liste, pret]);

  // L'agent a ouvert une page (navigateur.ouvrir) : l'onglet s'affiche. Onglets ouverts,
  // fermés ou changés (interface, page, agent) et état de chaque page.
  useEffect(
    () =>
      ecouterNavigateur({
        demande: (c) => {
          // L'agent d'un autre dossier a ouvert SON navigateur : affiché au retour dans ce dossier.
          if (autreDossier(c, dossierRef.current)) {
            const k = cleDossier(c.espace ?? "");
            parDossier.current.set(k, { ouvert: true, actif: parDossier.current.get(k)?.actif ?? true });
            return;
          }
          ouvrir();
        },
        onglets: (l) => appliquer(l),
        etat: (e) => {
          const l = majEtat(listeRef.current, e);
          if (l !== listeRef.current) {
            listeRef.current = l;
            setListe(l);
          }
        },
      }),
    [ouvrir, appliquer],
  );

  // Liens du chat et du terminal (selon Réglages > Navigateur).
  useEffect(() => enregistrerOuvreur((url) => ouvrir(url)), [ouvrir]);

  const etatOnglets: OngletsNavigateur = useMemo(
    () => ({ ...ongletsApi, liste, pret, focusAdresse }),
    [ongletsApi, liste, pret, focusAdresse],
  );

  const vue = useMemo(
    () => (
      <OngletNavigateur
        workspacePath={o.workspacePath}
        actif={actif}
        conversationId={o.conversationId}
        demande={demande}
        onglets={etatOnglets}
      />
    ),
    [o.workspacePath, actif, o.conversationId, demande, etatOnglets],
  );

  const onglets: OngletSpecial[] = ouvert
    ? [{
        cle: "navigateur",
        titre: "Navigateur",
        icone: "solar:global-linear",
        actif,
        vue,
        onActiver: () => {
          setActif(true);
          quitterAutresRef.current();
        },
        onFermer: fermer,
      }]
    : [];

  const bouton = (
    <button
      className="titlebar__btn"
      data-bouton="navigateur"
      data-on={ouvert && actif ? "true" : "false"}
      onClick={() => ouvrir()}
      title={infoBulle("Navigateur intégré", "navigateur")}
      aria-label="Navigateur intégré"
    >
      <Icon icon="solar:global-linear" width={12} height={12} />
      <span className="titlebar__btn-label">Navigateur</span>
    </button>
  );

  return { onglets, bouton, ouvrir, quitter, fermerSiActif, raccourci };
}
