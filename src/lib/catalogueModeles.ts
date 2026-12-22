// Catalogue des fournisseurs intégrés : la liste en dur (MODELS) est complétée
// par les modèles que l'API du fournisseur annonce (GET /v1/models avec le compte connecté ou la
// clé), relue à chaque démarrage, à chaque connexion et par « Actualiser » (commande `catalogue_modeles`).
// Sans doublon : un modèle déjà connu garde ses réglages ; une version datée d'un modèle connu
// (claude-opus-5-5-20261001, gpt-6-sol-2026-10-01) n'est pas ajoutée. Partie pure testée par
// tests/catalogueModeles.test.cjs.
// Les anciens modèles (`masque`) sont de nouveau proposés : le menu les range
// dans une section repliable « Anciens modèles » en bas de chaque fournisseur ; plusieurs versions
// datées d'un même modèle n'en font qu'une (la plus récente).
import type { ModelEntry } from "./models";
import type { ThinkingLevel } from "../types";

export type ModeleDecouvert = { id: string; label?: string | null };
/** Liste finale d'un fournisseur calculée par le moteur (src-tauri/src/catalogue.rs) :
 *  modèles du compte, détails models.dev, anciens masqués, défaut en tête. */
export type ModeleCatalogue = {
  id: string;
  label: string;
  reflexion: readonly string[];
  reflexionDefaut: string;
  fenetre?: number | null;
  date?: string | null;
  masque: boolean;
  defaut: boolean;
};
export type CatalogueDecouvert = {
  fetchedAtMs?: number | null;
  fournisseurs?: Record<string, readonly ModeleDecouvert[]>;
  modeles?: Record<string, readonly ModeleCatalogue[]>;
  /** Fournisseurs dont la dernière lecture a échoué (message du moteur). */
  erreurs?: Record<string, string>;
};

// Liste relue à chaque démarrage, à chaque connexion d'un compte, par
// « Actualiser », et vite après une panne réseau ; un compte refusé est signalé dans le menu.
/** Délai avant un nouvel essai après une panne réseau (PC qui sort de veille). */
export const NOUVEL_ESSAI_RESEAU_MS = 120_000;
/** Essais rapprochés au plus, ensuite la relecture horaire. */
export const ESSAIS_RESEAU_MAX = 5;

/** Panne réseau (rien n'a répondu), même règle que le moteur (`erreur_reseau`). */
export function erreurReseau(erreur: string): boolean {
  return /error sending request|timed out|timeout|dns error|connection refused|connection reset|connect error/i.test(erreur);
}

/** Délai du prochain essai rapproché (ms), ou null : aucune panne réseau, ou trop d'essais déjà. */
export function nouvelEssaiApres(erreurs: Record<string, string> | null | undefined, essais: number): number | null {
  const reseau = Object.values(erreurs ?? {}).some(erreurReseau);
  return reseau && essais < ESSAIS_RESEAU_MAX ? NOUVEL_ESSAI_RESEAU_MS : null;
}

/** Comptes dont la liste n'a pas pu être lue : un avis discret par fournisseur dans le menu des
 *  modèles. Jeton refusé ou expiré : compte à reconnecter. Panne réseau ou autre
 *  erreur : la liste affichée est l'ancienne, le menu le dit (avant : rien, et Opus 5.6 manquait). */
export function avisCatalogue(
  erreurs: Record<string, string> | null | undefined,
  titre: (provider: string) => string,
): { provider: string; texte: string }[] {
  return Object.entries(erreurs ?? {}).map(([provider, e]) => {
    const compte = !erreurReseau(e) && /auth|401|403|unauthori[sz]ed|forbidden|refresh|expired|invalid_grant|token/i.test(e);
    return {
      provider,
      texte: compte
        ? `${titre(provider)} : compte à reconnecter pour lire ses modèles`
        : `${titre(provider)} : liste non relue${erreurReseau(e) ? " (hors ligne)" : ""}, dernière liste gardée`,
    };
  });
}

/** Menu des modèles ouvert : relire la liste des comptes si la dernière lecture a
 *  plus d'une heure (le moteur ne relit seul qu'une fois par jour), ou si elle a échoué il y a plus
 *  de deux minutes. Au démarrage, la lecture est toujours forcée (useCatalogueModeles). */
export const RELECTURE_MENU_MS = 3_600_000;
export function relireALOuverture(
  luLeMs: number | null | undefined,
  erreurs: Record<string, string> | null | undefined,
  maintenantMs: number,
): boolean {
  if (luLeMs == null) return true;
  const age = maintenantMs - luLeMs;
  if (age < 0 || age >= RELECTURE_MENU_MS) return true;
  return Object.keys(erreurs ?? {}).length > 0 && age >= NOUVEL_ESSAI_RESEAU_MS;
}

/** Fournisseurs intégrés dont le catalogue est complété. */
export const FOURNISSEURS_CATALOGUE = ["anthropic", "openai"] as const;

const DATE_FIN = /^(.*?)-(\d{8}|\d{4}-\d{2}-\d{2})$/;

/** Modèle de conversation utilisable par le chat (pas d'embeddings, de voix, d'images…). */
export function modeleDeChat(provider: string, id: string): boolean {
  const v = id.trim().toLowerCase();
  if (provider === "anthropic") return v.startsWith("claude-");
  if (provider === "openai") {
    if (!/^(gpt-|o\d|codex)/.test(v)) return false;
    return !/(embedding|tts|whisper|dall-e|audio|realtime|transcribe|image|search|moderation|instruct|preview-\d)/.test(v);
  }
  return false;
}

function majuscule(mot: string): string {
  return mot ? mot.charAt(0).toUpperCase() + mot.slice(1) : mot;
}

/** Nom affiché : celui de l'API (sans « Claude » devant, comme la liste en dur), sinon tiré de
 *  l'identifiant (« claude-opus-6-1 » → « Opus 6.1 », « gpt-6-nova » → « GPT-6 Nova »). */
export function libelleModele(provider: string, id: string, label?: string | null): string {
  const l = (label ?? "").trim();
  if (l && l !== id) return provider === "anthropic" ? l.replace(/^Claude\s+/i, "") : l;
  if (provider === "anthropic") {
    const mots = id.replace(/^claude-/, "").split("-");
    const nom = mots.filter((m) => !/^\d+$/.test(m)).map(majuscule).join(" ");
    const version = mots.filter((m) => /^\d+$/.test(m)).join(".");
    return [nom, version].filter(Boolean).join(" ") || id;
  }
  if (provider === "openai" && id.startsWith("gpt-")) {
    const [, version, ...reste] = id.split("-");
    return [`GPT-${version ?? ""}`, ...reste.map(majuscule)].join(" ").trim();
  }
  return id;
}

const NIVEAUX: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function entreeCatalogue(provider: string, m: ModeleCatalogue, modele: ModelEntry | undefined): ModelEntry {
  const thinking = NIVEAUX.filter((n) => m.reflexion.includes(n));
  const niveaux: readonly ThinkingLevel[] = thinking.length ? thinking : ["off"];
  const defaut = niveaux.find((n) => n === m.reflexionDefaut) ?? niveaux[0];
  return {
    value: `${provider}:${m.id}`,
    provider,
    label: m.label || m.id,
    thinking: niveaux,
    defaultThinking: defaut,
    ...(provider === "openai" || modele?.supportsFast ? { supportsFast: true } : {}),
    ...(m.masque ? { masque: true } : {}),
  };
}

/** Liste du choix du modèle : pour chaque fournisseur dont le moteur a lu la
 *  liste du compte (`catalogue.modeles`), cette liste REMPLACE le repli (MODELS) — défaut en tête,
 *  anciens masqués à la fin ; sinon (jamais lue, moteur ancien) le repli complété comme avant. */
export function completerCatalogue(base: readonly ModelEntry[], catalogue: CatalogueDecouvert | null | undefined): ModelEntry[] {
  const calcules = catalogue?.modeles ?? {};
  const remplaces = new Set(Object.keys(calcules).filter((p) => (calcules[p] ?? []).length > 0));
  let sortie: ModelEntry[] = [];
  for (const m of base) {
    if (!remplaces.has(m.provider)) {
      sortie.push(m);
      continue;
    }
    if (sortie.some((e) => e.provider === m.provider)) continue;
    const modele = base.find((e) => e.provider === m.provider);
    sortie.push(...regrouperDatees(calcules[m.provider] ?? []).map((c) => entreeCatalogue(m.provider, c, modele)));
  }
  // Fournisseur annoncé par le moteur mais absent du repli (nouveau fournisseur intégré).
  for (const p of remplaces) {
    if (!base.some((m) => m.provider === p)) sortie.push(...regrouperDatees(calcules[p] ?? []).map((c) => entreeCatalogue(p, c, undefined)));
  }
  if (!remplaces.size) sortie = [...base];
  return completerAncien(sortie, catalogue, remplaces);
}

/** Versions datées d'un même modèle (claude-opus-4-5-20251101,
 *  gpt-5-2025-08-07) : une seule entrée, le modèle sans date s'il est annoncé, sinon la version la
 *  plus récente ; elle garde la place de la première annoncée. */
export function regrouperDatees<T extends { id: string }>(liste: readonly T[]): T[] {
  const ids = new Set(liste.map((m) => m.id));
  const garde = new Map<string, T>();
  for (const m of liste) {
    const d = DATE_FIN.exec(m.id);
    if (!d || ids.has(d[1])) continue;
    const actuel = garde.get(d[1]);
    if (!actuel || actuel.id < m.id) garde.set(d[1], m);
  }
  const vus = new Set<string>();
  const sortie: T[] = [];
  for (const m of liste) {
    const d = DATE_FIN.exec(m.id);
    const cle = d ? d[1] : m.id;
    if ((d && ids.has(cle)) || vus.has(cle)) continue;
    vus.add(cle);
    sortie.push(d ? (garde.get(cle) ?? m) : m);
  }
  return sortie;
}

/** Modèles proposés dans la liste : tous ; les anciens gardent `masque` et le
 *  menu les range dans sa section « Anciens modèles » (fermée par défaut). `_choisi` : gardé pour
 *  les appels existants. */
export function modelesProposes(entrees: readonly ModelEntry[], _choisi?: string | null): ModelEntry[] {
  return [...entrees];
}

function famille(id: string): string {
  return id
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "")
    .split("-")
    .filter((s) => !/\d/.test(s))
    .join("-");
}

/** Modèle d'une conversation absent de la liste (retiré, compte changé) : le
 *  premier proposé de la même famille (`claude-opus-4-1` → Opus actuel), sinon le premier du même
 *  fournisseur (son défaut), sinon le premier de la liste. */
export function modeleDeRemplacement(value: string, entrees: readonly ModelEntry[]): ModelEntry | undefined {
  const exact = entrees.find((m) => m.value === value);
  if (exact) return exact;
  const sep = value.indexOf(":");
  const provider = sep < 0 ? "" : value.slice(0, sep);
  const nom = sep < 0 ? value : value.slice(sep + 1);
  const proposes = entrees.filter((m) => !m.masque);
  const memeFournisseur = proposes.filter((m) => m.provider === provider);
  const fam = famille(nom);
  // Compte déconnecté (« anthropic » ou « anthropic~2 ») : le même modèle sur un autre
  // compte du même fournisseur avant tout autre fournisseur.
  const base = provider.split("~")[0];
  const memeBase = proposes.filter((m) => m.provider.split("~")[0] === base);
  const deLaFamille = (liste: readonly ModelEntry[]) =>
    fam ? liste.find((m) => famille(m.value.slice(m.provider.length + 1)) === fam) : undefined;
  return (
    deLaFamille(memeFournisseur) ??
    memeFournisseur[0] ??
    deLaFamille(memeBase) ??
    memeBase[0] ??
    proposes[0] ??
    entrees[0]
  );
}

function completerAncien(
  base: readonly ModelEntry[],
  catalogue: CatalogueDecouvert | null | undefined,
  remplaces: ReadonlySet<string>,
): ModelEntry[] {
  const sortie = [...base];
  for (const provider of FOURNISSEURS_CATALOGUE) {
    if (remplaces.has(provider)) continue;
    const trouves = catalogue?.fournisseurs?.[provider] ?? [];
    const connus = base.filter((m) => m.provider === provider);
    const modele = connus[0];
    if (!trouves.length || !modele) continue;
    const ids = new Set(connus.map((m) => m.value.slice(provider.length + 1)));
    const annonces = new Set(trouves.map((m) => m.id.trim()));
    const ajouts: ModelEntry[] = [];
    for (const t of trouves) {
      const id = t.id.trim();
      if (!id || ids.has(id) || !modeleDeChat(provider, id)) continue;
      const date = DATE_FIN.exec(id);
      if (date && (ids.has(date[1]) || annonces.has(date[1]))) continue;
      ids.add(id);
      ajouts.push({
        value: `${provider}:${id}`,
        provider,
        label: libelleModele(provider, id, t.label),
        thinking: modele.thinking,
        defaultThinking: modele.defaultThinking,
        ...(modele.supportsFast ? { supportsFast: true } : {}),
      });
    }
    if (!ajouts.length) continue;
    const apres = sortie.map((m) => m.provider).lastIndexOf(provider);
    sortie.splice(apres + 1, 0, ...ajouts);
  }
  return sortie;
}
