// barre-dossiers — le NOM de chaque dossier numéroté (Ctrl+1…9) dans la barre du haut, à la
// place des anciens boutons « 1 2 3… » (17/12/2026) : nom court (ellipse s'il est long), chemin
// complet et raccourci Ctrl+n dans l'infobulle ; le numéro reste celui des raccourcis.
// À droite des boutons (juste avant Terminal / Volets ; après Réglages sans dossier). Même ordre
// que Ctrl+1…9 et les cartes de l'accueil (lib/recents.ts : figé tant qu'on ne revient pas à
// l'accueil). Clic = bascule vers ce dossier ; le dossier ouvert est marqué. Place comptée
// (lib/barreDossiersNoms.ts) : les derniers dossiers se cachent plutôt que d'être coupés.
// indic-travail : quand quelque chose travaille dans un dossier (conversation, sous-agent,
// guet, agent CLI…, même dans un autre dossier que celui affiché), un rond tourne devant son nom.
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { NB_NUMEROTES, dossiersNumerotes, ecouterOrdre, versionOrdreDossiers } from "../lib/recents";
import { ajusterBarre, cheminAffiche, nomsBarre } from "../lib/barreDossiersNoms";
import { infoBulleNumero } from "../axe/raccourcis";
import { samePath } from "./freechat/freechatApi";
import { useComptesDossiers } from "../lib/useActivite";
import { occupe, texteEnCours } from "../lib/activiteDossiers";
import "./barreDossiers.css";

type Props = {
  /** Dossier ouvert (marqué), absent dans la conversation sans dossier. */
  courant?: string;
  onOuvrir: (path: string) => void;
};

export function BarreDossiers({ courant, onOuvrir }: Props) {
  useSyncExternalStore(ecouterOrdre, versionOrdreDossiers);
  const dossiers = dossiersNumerotes().slice(0, NB_NUMEROTES);
  const compte = useComptesDossiers(dossiers.map((d) => d.path));
  const navRef = useRef<HTMLElement>(null);
  const present = dossiers.length > 0;
  // Après chaque rendu (noms, dossier ouvert, ronds) et à chaque changement de place.
  useLayoutEffect(() => {
    if (navRef.current) ajusterBarre(navRef.current);
  });
  // La place change avec la fenêtre, mais aussi avec les boutons voisins (polices chargées,
  // libellés, boutons ajoutés ou retirés) : tous sont observés.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    let attente = 0;
    let vivant = true;
    const bientot = () => {
      if (attente || !vivant) return;
      attente = window.requestAnimationFrame(() => {
        attente = 0;
        if (vivant) ajusterBarre(nav);
      });
    };
    const taille = new ResizeObserver(bientot);
    const observer = () => {
      taille.disconnect();
      taille.observe(nav);
      const parent = nav.parentElement;
      if (!parent) return;
      taille.observe(parent);
      for (const voisin of Array.from(parent.children)) if (voisin !== nav) taille.observe(voisin);
    };
    observer();
    const voisins = typeof MutationObserver !== "undefined" ? new MutationObserver(() => {
      observer();
      bientot();
    }) : null;
    if (voisins && nav.parentElement) voisins.observe(nav.parentElement, { childList: true });
    void document.fonts?.ready.then(bientot);
    window.addEventListener("resize", bientot);
    return () => {
      vivant = false;
      taille.disconnect();
      voisins?.disconnect();
      window.removeEventListener("resize", bientot);
      if (attente) window.cancelAnimationFrame(attente);
    };
  }, [present]);
  if (!present) return null;
  const noms = nomsBarre(dossiers);
  return (
    <nav className="barre-dossiers" aria-label="Dossiers récents" ref={navRef}>
      {dossiers.map((d, i) => {
        const n = i + 1;
        const actif = Boolean(courant && samePath(courant, d.path));
        const nom = noms[i];
        const libelle = nom + (d.epingle ? " (épinglé)" : "") + (actif ? " (ouvert)" : "");
        const c = compte(d.path);
        const travail = occupe(c);
        const base = `${infoBulleNumero(libelle, "dossierRecent", n)}\n${cheminAffiche(d.path)}`;
        return (
          <button
            key={d.path}
            type="button"
            className="barre-dossiers__btn"
            data-numero={n}
            data-epingle={d.epingle ? "true" : undefined}
            data-travail={travail ? "true" : undefined}
            aria-current={actif ? "true" : undefined}
            aria-label={`Dossier ${n} : ${nom}`}
            title={travail ? `${base}\n${texteEnCours(c)}` : base}
            onClick={() => {
              if (!actif) onOuvrir(d.path);
            }}
          >
            {travail ? <span className="barre-dossiers__travail" role="status" aria-label={texteEnCours(c)} /> : null}
            <span className="barre-dossiers__nom">{nom}</span>
          </button>
        );
      })}
    </nav>
  );
}
