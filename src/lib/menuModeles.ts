// choix du modèle du chat : groupes (fournisseur, puis compte), recherche
// et place de la liste. Fonctions pures, testées par tests/menuModeles.test.cjs.

/** Au-delà de ce nombre de modèles, un champ de recherche apparaît en tête de liste. */
export const SEUIL_RECHERCHE = 12;
/** Marge gardée entre la liste et le bord de la fenêtre, et écart avec le bouton (px). */
export const MARGE_FENETRE = 8;
export const ECART_BOUTON = 8;
/** En dessous de cette hauteur au-dessus du bouton, la liste s'ouvre vers le bas s'il y a plus de place. */
export const HAUTEUR_CONFORT = 320;

export type EntreeMenu = {
  value: string;
  provider: string;
  label: string;
  providerLabel?: string;
  /** Compte du fournisseur (plusieurs abonnements) : e-mail montré sous le nom du groupe. */
  accountLabel?: string;
  /** Ancien modèle : rangé dans la section « Anciens modèles » du groupe. */
  masque?: boolean;
};

export type GroupeMenu<T extends EntreeMenu> = {
  cle: string;
  titre: string;
  sousTitre: string | null;
  modeles: T[];
  /** Anciens modèles du groupe (section repliable en bas du groupe). */
  anciens: T[];
};

function normaliser(texte: string): string {
  return texte.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Modèles dont le nom, l'identifiant, le fournisseur ou le compte contient tous les mots tapés. */
export function filtrerModeles<T extends EntreeMenu>(
  modeles: readonly T[],
  texte: string,
  titreFournisseur: (provider: string) => string = (p) => p,
): T[] {
  const mots = normaliser(texte).split(/\s+/).filter(Boolean);
  if (!mots.length) return [...modeles];
  return modeles.filter((m) => {
    const botte = normaliser(
      [m.label, m.value, m.providerLabel ?? "", titreFournisseur(m.provider), m.accountLabel ?? ""].join(" "),
    );
    return mots.every((mot) => botte.includes(mot));
  });
}

/** Groupes consécutifs : un par fournisseur (et par compte quand il y en a plusieurs) ; les
 *  anciens modèles (`masque`) vont dans `anciens`, dans leur ordre. */
export function groupesModeles<T extends EntreeMenu>(
  modeles: readonly T[],
  titreFournisseur: (provider: string, entree: T) => string,
): GroupeMenu<T>[] {
  const groupes: GroupeMenu<T>[] = [];
  for (const m of modeles) {
    const dernier = groupes[groupes.length - 1];
    if (dernier && dernier.cle === m.provider) {
      (m.masque ? dernier.anciens : dernier.modeles).push(m);
      continue;
    }
    groupes.push({
      cle: m.provider,
      titre: titreFournisseur(m.provider, m),
      sousTitre: m.accountLabel?.trim() || null,
      modeles: m.masque ? [] : [m],
      anciens: m.masque ? [m] : [],
    });
  }
  return groupes;
}

/** Sections « Anciens modèles » ouvertes, mémorisées d'une ouverture du menu
 *  à l'autre (clé = fournisseur ou compte du groupe). Fermées par défaut. */
export const CLE_ANCIENS_OUVERTS = "menu-modeles:anciens-ouverts";

type Stockage = Pick<Storage, "getItem" | "setItem">;

export function lireAnciensOuverts(stockage: Stockage | null | undefined): Set<string> {
  try {
    const v: unknown = JSON.parse(stockage?.getItem(CLE_ANCIENS_OUVERTS) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function ecrireAnciensOuverts(stockage: Stockage | null | undefined, ouverts: ReadonlySet<string>): void {
  try {
    stockage?.setItem(CLE_ANCIENS_OUVERTS, JSON.stringify([...ouverts].sort()));
  } catch {
    /* stockage indisponible : l'état vaut pour cette ouverture seulement */
  }
}

/** Section ouverte : pendant une recherche (les résultats restent visibles) ou si elle est
 *  ouverte dans `ouverts` (mémorisée, ou contient le modèle de la conversation). */
export function anciensOuverts<T extends EntreeMenu>(
  groupe: GroupeMenu<T>,
  ouverts: ReadonlySet<string>,
  recherche: boolean,
): boolean {
  return groupe.anciens.length > 0 && (recherche || ouverts.has(groupe.cle));
}

/** Ordre affiché (navigation au clavier) : modèles du groupe, puis ses anciens si la section est ouverte. */
export function ordreAffiche<T extends EntreeMenu>(
  groupes: readonly GroupeMenu<T>[],
  ouverts: ReadonlySet<string>,
  recherche: boolean,
): T[] {
  return groupes.flatMap((g) => [...g.modeles, ...(anciensOuverts(g, ouverts, recherche) ? g.anciens : [])]);
}

export type PlacementMenu = { direction: "haut" | "bas"; hauteurMax: number };

/** `zone` : haut et bas de la place utilisable (la colonne du chat, sous la barre de titre, et
 *  jamais hors de la fenêtre). Liste ouverte au-dessus du bouton (le compositeur est en bas), sauf s'il y a trop peu de
 *  place au-dessus et plus en dessous ; hauteur bornée à la place disponible. */
export function placementMenu(
  bouton: { top: number; bottom: number },
  zone: { haut: number; bas: number },
): PlacementMenu {
  const dessus = Math.max(0, bouton.top - zone.haut - ECART_BOUTON - MARGE_FENETRE);
  const dessous = Math.max(0, zone.bas - bouton.bottom - ECART_BOUTON - MARGE_FENETRE);
  const direction = dessus >= HAUTEUR_CONFORT || dessus >= dessous ? "haut" : "bas";
  return { direction, hauteurMax: Math.floor(direction === "haut" ? dessus : dessous) };
}
