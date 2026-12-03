// 0.1.92 : le dossier de travail reste visible dans la barre du haut, même volet de gauche fermé
// (chemin complet en infobulle, clic = rouvre le volet). Conversation sans dossier : « Sans dossier ».
import { Icon } from "@iconify/react";

/** Nom court du dossier de travail (dernier segment ; espace cloud : son sous-dossier). */
export function nomDossierTravail(chemin: string | null | undefined): string {
  if (!chemin) return "Sans dossier";
  const sansPrefixe = chemin.replace(/^\\\\\?\\/, "").replace(/^axe-cloud:\/\/[^/]*/, "");
  const morceaux = sansPrefixe.split(/[\\/]+/).filter(Boolean);
  return morceaux.length ? morceaux[morceaux.length - 1] : chemin;
}

/** Infobulle : chemin complet (sans le préfixe \\?\ de Windows). */
export function infobulleDossierTravail(chemin: string | null | undefined, voletFerme: boolean): string {
  const base = chemin ? `Dossier de travail\u00a0: ${chemin.replace(/^\\\\\?\\/, "")}` : "Conversation sans dossier";
  return voletFerme ? `${base}\nCliquer pour afficher le volet de gauche` : base;
}

type Props = {
  /** Chemin du dossier de travail ; absent pour une conversation sans dossier. */
  chemin?: string | null;
  /** Le volet de gauche est fermé (le clic le rouvre). */
  voletFerme: boolean;
  onOuvrirVolet: () => void;
};

export function DossierTravail({ chemin, voletFerme, onOuvrirVolet }: Props) {
  const nom = nomDossierTravail(chemin);
  return (
    <button
      type="button"
      className="titlebar__btn titlebar__dossier"
      data-testid="dossier-travail"
      data-volet-ferme={voletFerme ? "true" : "false"}
      title={infobulleDossierTravail(chemin, voletFerme)}
      aria-label={chemin ? `Dossier de travail ${nom}` : "Conversation sans dossier"}
      onClick={() => {
        if (voletFerme) onOuvrirVolet();
      }}
    >
      <Icon icon={chemin ? "solar:folder-open-linear" : "solar:chat-round-line-linear"} width={12} height={12} />
      <span className="titlebar__dossier-nom">{nom}</span>
    </button>
  );
}
