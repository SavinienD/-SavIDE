// Onglets du navigateur intégré : logique sans React (sauvegarde par dossier, titres,
// voisins, mise à jour d'un onglet, raccourcis). La liste fait foi côté appli
// (src-tauri/src/navigateur/etat.rs) ; l'interface la reçoit par `navigateur://onglets`.
import type { EtatNavigateur, ListeOnglets } from "./navigateurApi";

/** Préfixe des clés de stockage (une par dossier). */
export const CLE_ONGLETS = "axecode.navigateur.onglets.v1:";
/** Onglets gardés au plus par dossier (comme l'appli). */
export const MAX_ONGLETS = 30;

export type OngletsSauves = { urls: string[]; actif: number };
export type ActionOnglet = "nouveau" | "fermer" | "suivant" | "precedent";
type Stockage = { getItem: (cle: string) => string | null; setItem: (cle: string, valeur: string) => void };

export function cleOnglets(dossier: string): string {
  return CLE_ONGLETS + dossier.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

/** Onglet sans page (accueil : serveurs du dossier). */
export function pageVide(etat: { url: string } | null | undefined): boolean {
  return !etat || !etat.url || etat.url === "about:blank";
}

function adresseWeb(url: unknown): url is string {
  return typeof url === "string" && url.length <= 4096 && /^https?:\/\//i.test(url);
}

/** Ce qui est gardé d'une liste : les adresses web (pas les onglets vides) et l'actif. */
export function ongletsASauver(liste: ListeOnglets): OngletsSauves {
  const gardes = liste.onglets.filter((o) => adresseWeb(o.url)).slice(0, MAX_ONGLETS);
  const actif = gardes.findIndex((o) => o.onglet === liste.actif);
  return { urls: gardes.map((o) => o.url), actif: Math.max(actif, 0) };
}

export function lireOngletsSauves(stockage: Pick<Stockage, "getItem"> | null | undefined, dossier: string): OngletsSauves {
  try {
    const brut = stockage?.getItem(cleOnglets(dossier));
    const v = brut ? JSON.parse(brut) : null;
    const urls = Array.isArray(v?.urls) ? (v.urls as unknown[]).filter(adresseWeb).slice(0, MAX_ONGLETS) : [];
    const actif = Number.isInteger(v?.actif) ? Math.min(Math.max(v.actif, 0), Math.max(urls.length - 1, 0)) : 0;
    return { urls, actif };
  } catch {
    return { urls: [], actif: 0 };
  }
}

/** Garde les onglets du dossier (seulement si ça change) ; rend vrai si écrit. */
export function sauverOnglets(stockage: Stockage | null | undefined, dossier: string, liste: ListeOnglets): boolean {
  if (!stockage || !dossier.trim()) return false;
  const texte = JSON.stringify(ongletsASauver(liste));
  try {
    if (stockage.getItem(cleOnglets(dossier)) === texte) return false;
    stockage.setItem(cleOnglets(dossier), texte);
    return true;
  } catch {
    return false;
  }
}

/** Titre affiché dans la barre : titre de la page, sinon le site, sinon « Nouvel onglet ». */
export function titreOnglet(etat: Pick<EtatNavigateur, "titre" | "url">): string {
  const titre = etat.titre.trim();
  if (titre) return titre;
  if (pageVide(etat)) return "Nouvel onglet";
  try {
    return new URL(etat.url).host || etat.url;
  } catch {
    return etat.url;
  }
}

/** Icône utilisable telle quelle dans l'interface (image `data:` seulement). */
export function iconeSure(icone: string | undefined): string | null {
  return icone && /^data:image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|gif|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(icone) && icone.length <= 90000 ? icone : null;
}

export function etatActif(liste: ListeOnglets): EtatNavigateur | null {
  return liste.onglets.find((o) => o.onglet === liste.actif) ?? null;
}

/** Onglet voisin de l'actif (1 : suivant, -1 : précédent), en boucle. */
export function voisin(liste: ListeOnglets, sens: 1 | -1): string | null {
  const n = liste.onglets.length;
  if (n < 2) return null;
  const i = Math.max(liste.onglets.findIndex((o) => o.onglet === liste.actif), 0);
  return liste.onglets[(i + sens + n) % n].onglet;
}

/** Un onglet a changé (chargement, titre, icône) : la liste suit, sans réordonner. */
export function majEtat(liste: ListeOnglets, etat: EtatNavigateur): ListeOnglets {
  const i = liste.onglets.findIndex((o) => o.onglet === etat.onglet);
  if (i < 0 || (liste.fenetre && etat.fenetre !== liste.fenetre)) return liste;
  const onglets = liste.onglets.slice();
  onglets[i] = etat;
  return { ...liste, onglets };
}

/** Le focus est dans le navigateur (barre d'onglets, adresse, volets). */
export function dansNavigateur(cible: EventTarget | null | undefined): boolean {
  const el = cible as { closest?: (s: string) => unknown } | null | undefined;
  return typeof el?.closest === "function" && Boolean(el.closest(".nav"));
}


/** Dossier comparable (préfixe \\?\, séparateurs, casse ; comme etat.rs). */
export function cleDossier(dossier: string | null | undefined): string {
  return (dossier ?? "").trim().replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Même dossier (deux chemins vides ne sont pas « le même dossier »). */
export function memeDossier(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && cleDossier(a) === cleDossier(b);
}

/** Un navigateur par dossier : vrai si `l` (liste, état ou demande) est celui d'un AUTRE
 *  dossier que `dossier` (sans dossier indiqué : celui de la fenêtre, donc pas un autre). */
export function autreDossier(l: { espace?: string } | null | undefined, dossier: string): boolean {
  return !!l?.espace && !memeDossier(l.espace, dossier);
}
