// Quel compte servent la recherche web et les images du REPL (web.*, images.*).
// Même règle que le service (crates/axecode-app/src/openai_compte.rs) :
// clé API OpenAI saisie d'abord sauf si la case « Utiliser l'abonnement ChatGPT » est cochée
// (elle l'est d'office quand on connecte ChatGPT), sinon abonnement ChatGPT connecté, sinon rien
// (images : message qui dit quoi connecter ; recherche web : Exa, gratuit).

export type RouteOpenAi = "cle" | "abonnement" | "aucun";

export function routeOpenAi(o: { cle?: string | null; connecte: boolean; forcerAbonnement?: boolean }): RouteOpenAi {
  const cle = (o.cle ?? "").trim() !== "";
  if (o.connecte && (o.forcerAbonnement || !cle)) return "abonnement";
  return cle ? "cle" : "aucun";
}

export const A_CONNECTER =
  "Connectez ChatGPT dans Réglages > Fournisseurs > OpenAI (l'abonnement est alors utilisé) ou saisissez une clé API OpenAI ci-dessous.";

/// Phrase affichée sous « Recherche web » (fournisseur auto, exa ou linkup).
/// `googleLie` : la recherche Google de l'abonnement Google lié vient après OpenAI.
export function libelleRecherche(fournisseur: string, route: RouteOpenAi, googleLie = false): string {
  if (fournisseur === "linkup") return "LinkUp, avec la clé ci-dessous.";
  if (fournisseur === "exa") return "Exa (gratuit, sans compte).";
  const secours = googleLie ? "Recherche Google (abonnement Google lié), puis Exa," : "Exa";
  if (route === "cle") return `Utilisé maintenant : OpenAI avec la clé API (outil web_search). ${secours} si OpenAI ne répond pas.`;
  if (route === "abonnement") return `Utilisé maintenant : abonnement ChatGPT du compte connecté (outil web_search). ${secours} si OpenAI ne répond pas.`;
  if (googleLie) return "Utilisé maintenant : recherche Google de l'abonnement Google lié (réponse sourcée). Exa si Google ne répond pas.";
  return "Utilisé maintenant : Exa (gratuit). Connectez ChatGPT ou Google, ou saisissez une clé API OpenAI.";
}

/// Phrase affichée sous « GPT Image 2 » (sans compte OpenAI,
/// le compte Google lié sert, avec Nano Banana 3).
export function libelleImages(route: RouteOpenAi, googleLie = false): string {
  if (route === "cle") return "Utilisé maintenant : clé API OpenAI.";
  if (route === "abonnement") return "Utilisé maintenant : abonnement ChatGPT du compte connecté.";
  if (googleLie) return "Pas de compte OpenAI : Nano Banana 3 par l'abonnement Google lié.";
  return "Aucun compte : " + A_CONNECTER;
}

export const GOOGLE_A_CONNECTER =
  "Connectez Google dans Réglages > Fournisseurs > Google (abonnement Google AI) : aucune clé à saisir.";

/// Phrase affichée sous « Nano Banana 3 (abonnement Google) ».
export function libelleImagesGoogle(compte: { email?: string | null; offre?: string | null } | null): string {
  if (!compte) return "Aucun compte Google lié : " + GOOGLE_A_CONNECTER;
  const qui = [compte.email, compte.offre].filter(Boolean).join(" · ");
  return "Utilisé maintenant : abonnement Google" + (qui ? ` (${qui})` : "") + ", modèle Nano Banana 3 (création et retouche).";
}
