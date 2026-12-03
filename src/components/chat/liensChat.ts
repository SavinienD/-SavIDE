// liens — découpe d'un texte de chat en liens cliquables : URL http(s), chemins de
// fichiers (relatifs, absolus POSIX, Windows « C:\… » ou « dossier\fichier.ext »), le reste en texte.
// 0.1.90 : lettres accentuées, plus d'extensions, fichiers sans extension connus (Makefile…),
// chemins absolus avec espaces entre guillemets (« C:\…\prime agent\a.md »).
// Module pur (sans React) : testé par tests/liensChat.test.cjs.

export type GenreLien = "texte" | "url" | "fichier";
export type SegmentLien = { genre: GenreLien; texte: string };

const EXT =
  "(?:tsx?|jsx?|rs|toml|json|jsonc|md|mdx|css|scss|less|html?|ya?ml|lock|sh|zsh|bash|ps1|psm1|bat|cmd|py|ipynb|go|java|kt|kts|swift|sql|env|mjs|cjs|config|txt|csv|tsv|log|xml|ini|conf|cfg|c|h|cc|cpp|hpp|cs|vue|svelte|php|rb|lua|dart|gradle|properties|proto|graphql|tex|rst|svg|png|jpe?g|gif|webp|ico|pdf|docx?|xlsx?|pptx?|odt|ods|odp|epub|zip|gz|tgz|7z|exe|msi|dll|wasm|nsi|nsh|plist|service|timer|ovpn|kdbx)";
// Fichiers courants sans extension (cités seuls ou en fin de chemin).
const SANS_EXT = "(?:Makefile|Dockerfile|Containerfile|Procfile|Justfile|Jenkinsfile|LICENSE|README|CHANGELOG|\\.gitignore|\\.gitattributes|\\.dockerignore|\\.editorconfig|\\.npmrc|\\.env(?:\\.[\\p{L}\\p{N}_-]+)?)";
const SEG = "[\\p{L}\\p{N}_.+@-]+";
const LIGNE = "(?::\\d+(?::\\d+)?)?";
const URL = "https?:\\/\\/[^\\s<>\"'`]+";
const FIN = `(?:${SEG}\\.[\\p{L}\\p{N}]+|${SANS_EXT})(?![\\p{L}\\p{N}_])`;
// Chemin absolu avec espaces : seulement entre guillemets (" ", « », “ ”, ' ').
const GUILLEMETS = `(?<=["«“'][ \\u00A0]?)(?:[A-Za-z]:[\\\\/]|~[\\\\/]|\\/)[^"»”'\\n<>|*?]*?\\.[\\p{L}\\p{N}]{1,8}${LIGNE}(?=[ \\u00A0]?["»”'])`;
const WIN_ABS = `[A-Za-z]:[\\\\/](?:${SEG}[\\\\/])*${FIN}${LIGNE}`;
const WIN_REL = `(?:\\.{1,2}\\\\)?(?:${SEG}\\\\)+${FIN}${LIGNE}`;
const POSIX = `(?:~\\/|\\.{1,2}\\/|\\/)?(?:${SEG}\\/)+${FIN}${LIGNE}`;
const NU = `(?:${SEG}\\.${EXT}|${SANS_EXT})(?![\\p{L}\\p{N}_])${LIGNE}`;

// L'URL passe en premier : « https://exemple.fr/a/b.html » ne devient pas un chemin.
const MOTIF = new RegExp(`(${URL})|(${GUILLEMETS}|${WIN_ABS}|${WIN_REL}|${POSIX}|${NU})`, "gu");

/** Retire la ponctuation finale d'une URL (« voir https://x.fr/a. ») ; garde « ) » s'il est apparié. */
export function nettoyerUrl(url: string): string {
  let u = url;
  for (;;) {
    const fin = u.slice(-1);
    if (/[.,;:!?'"»]/.test(fin)) u = u.slice(0, -1);
    else if (fin === ")" && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
    else return u;
  }
}

export function decouperLiens(texte: string): SegmentLien[] {
  const out: SegmentLien[] = [];
  let dernier = 0;
  const pousserTexte = (t: string) => {
    if (!t) return;
    const prec = out[out.length - 1];
    if (prec?.genre === "texte") prec.texte += t;
    else out.push({ genre: "texte", texte: t });
  };
  MOTIF.lastIndex = 0;
  for (const m of texte.matchAll(MOTIF)) {
    const i = m.index ?? 0;
    const avant = i > 0 ? texte[i - 1] : "";
    // Pas de lien au milieu d'un mot (« abc/def.ts » collé à une lettre est déjà inclus ; « x@a.md » non).
    if (avant && /[\p{L}\p{N}_@]/u.test(avant)) continue;
    let valeur = m[0];
    const genre: GenreLien = m[1] ? "url" : "fichier";
    if (genre === "url") valeur = nettoyerUrl(valeur);
    if (genre === "fichier" && valeur.includes("@") && !/[\\/]/.test(valeur)) continue;
    if (genre === "url" && valeur.length <= "https://".length) continue;
    pousserTexte(texte.slice(dernier, i));
    out.push({ genre, texte: valeur });
    dernier = i + valeur.length;
  }
  pousserTexte(texte.slice(dernier));
  return out;
}

export function estFichier(valeur: string): boolean {
  const s = decouperLiens(valeur.trim());
  return s.length === 1 && s[0].genre === "fichier";
}

/** 0.1.90 — valeur entière (code inline, cible d'un lien Markdown) qui désigne un fichier :
 * comme estFichier, plus les chemins absolus ou relatifs avec espaces (« C:\\a b\\c.md »),
 * les URI file:// et les numéros de ligne (« :12 », « #L12 »). */
export function estCheminFichier(valeur: string): boolean {
  const v = valeur.trim();
  if (!v || v.includes("\n") || estUrl(v)) return false;
  if (estFichier(v)) return true;
  const sansUri = /^file:\/\//i.test(v) ? cheminDeUriFichier(v) : v;
  const sansLigne = sansUri.replace(/#L\d+(?:C\d+)?$/i, "").replace(/:\d+(?::\d+)?$/, "");
  if (/[<>"|*?]/.test(sansLigne)) return false;
  const absolu = /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/)/.test(sansLigne);
  // Relatif : sans espace (sinon « git add src/a.ts » deviendrait un lien). Absolu avec espaces :
  // refusé s'il contient un autre argument (« /usr/bin/python3 /tmp/a.py », « x -f »).
  const relatif = !/\s/.test(sansLigne) && /^(?:\.{1,2}[\\/])?[^\\/]+[\\/]/.test(sansLigne);
  if (absolu && /\s(?:[-/~]|[A-Za-z]:[\\/])/.test(sansLigne)) return false;
  if (!absolu && !relatif) return estFichier(sansLigne);
  const nom = sansLigne.split(/[\\/]/).pop() ?? "";
  return /^[^\s].*\.[\p{L}\p{N}]{1,8}$/u.test(nom) || new RegExp(`^${SANS_EXT}$`, "u").test(nom);
}

/** « file:///C:/a%20b/c.md » -> « C:/a b/c.md » ; « file:///home/a.md » -> « /home/a.md ». */
export function cheminDeUriFichier(uri: string): string {
  let p = uri.replace(/^file:\/\//i, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    /* garde tel quel */
  }
  if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  if (p.startsWith("localhost/")) p = p.slice("localhost".length);
  return p;
}

export function estUrl(valeur: string): boolean {
  return /^https?:\/\//i.test(valeur.trim());
}

/** Libellé raccourci d'une URL nue : sans « https:// » ni « www. », coupé au milieu si long. */
export function raccourcirUrl(url: string, max = 60): string {
  let t = url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  if (t.length > max) {
    const tete = Math.ceil((max - 1) * 0.6);
    t = `${t.slice(0, tete)}…${t.slice(t.length - (max - 1 - tete))}`;
  }
  return t;
}
