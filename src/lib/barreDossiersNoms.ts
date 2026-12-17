// barre-dossiers — noms des dossiers numérotés (Ctrl+1…9) affichés dans la barre du haut, à la
// place des anciens boutons « 1 2 3… » (17/12/2026). Fonctions pures (testées sans React).

/** Ce qu'il faut d'un dossier récent pour le nommer. */
export type DossierNomme = { path: string; name?: string | null };

/** Chemin affiché (sans le préfixe \\?\ de Windows). */
export function cheminAffiche(chemin: string): string {
  return chemin.replace(/^\\\\\?\\/, "");
}

/** Dernier segment du chemin (« / » ou « \ » ; espace cloud : son sous-dossier). */
export function dernierSegment(chemin: string): string {
  const sansPrefixe = cheminAffiche(chemin).replace(/^axe-cloud:\/\/[^/]*/, "");
  const morceaux = sansPrefixe.split(/[\\/]+/).filter(Boolean);
  return morceaux.length ? morceaux[morceaux.length - 1] : "";
}

/** Nom court : le nom enregistré (s'il n'est pas un chemin), sinon le dernier segment du chemin,
 *  sinon « Sans dossier ». */
export function nomCourtDossier(d: DossierNomme): string {
  const nom = (d.name ?? "").trim();
  if (nom && !/[\\/]/.test(nom)) return nom;
  return dernierSegment(d.path ?? "").trim() || "Sans dossier";
}

/** Noms de la barre, dans l'ordre : deux dossiers de même nom sont distingués par leur dossier
 *  parent (« clients/site » et « perso/site »). */
export function nomsBarre(dossiers: DossierNomme[]): string[] {
  const noms = dossiers.map(nomCourtDossier);
  const vus = new Map<string, number>();
  for (const n of noms) vus.set(n.toLowerCase(), (vus.get(n.toLowerCase()) ?? 0) + 1);
  return noms.map((n, i) => {
    if ((vus.get(n.toLowerCase()) ?? 0) < 2) return n;
    const morceaux = cheminAffiche(dossiers[i].path ?? "").split(/[\\/]+/).filter(Boolean);
    const parent = morceaux.length >= 2 ? morceaux[morceaux.length - 2] : "";
    return parent && !/:$/.test(parent) ? `${parent}/${n}` : n;
  });
}

/** Ce que ajusterBarre lit et touche (un élément DOM, ou un faux dans les tests). */
type Bouton = {
  getAttribute(nom: string): string | null;
  setAttribute(nom: string, valeur: string): void;
  removeAttribute(nom: string): void;
};
type Barre = Bouton & { scrollWidth: number; clientWidth: number; querySelectorAll(sel: string): ArrayLike<Bouton> };

/** Place comptée : chaque nom garde sa largeur (140 px au plus, ellipse au-delà) et les derniers
 *  dossiers (jamais celui qui est ouvert) sont cachés (data-cache) tant que la barre déborde :
 *  des noms lisibles plutôt que tous coupés, aucun bouton coupé à moitié. Pendant la mesure
 *  (data-mesure), le dossier ouvert ne rétrécit pas non plus ; s'il reste seul et trop long, il
 *  rétrécit ensuite (ellipse). Les dossiers cachés restent joignables par Ctrl+n, l'accueil et
 *  la palette. Rend le nombre de dossiers cachés. */
export function ajusterBarre(nav: Barre): number {
  const boutons = Array.from(nav.querySelectorAll(".barre-dossiers__btn"));
  nav.setAttribute("data-mesure", "true");
  for (const b of boutons) b.removeAttribute("data-cache");
  let caches = 0;
  for (let i = boutons.length - 1; i >= 0 && nav.scrollWidth > nav.clientWidth + 1; i--) {
    if (boutons[i].getAttribute("aria-current") === "true") continue;
    boutons[i].setAttribute("data-cache", "true");
    caches += 1;
  }
  nav.removeAttribute("data-mesure");
  return caches;
}
