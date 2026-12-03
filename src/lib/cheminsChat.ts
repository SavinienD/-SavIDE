// Chemins cités dans le chat : nettoyage, chemin relatif à l'espace et
// chemins à copier (menu du clic droit). Sortis de Workspace pour servir aussi au chat.

/** Windows verbatim prefix (`\\?\C:\…`, `\\?\UNC\srv\share\…`), as built by
 * Rust `canonicalize` on the backend: strip it so chat/tool paths look normal
 * and match the workspace path when resolving a click. */
export function stripVerbatimPath(path: string): string {
  const unc = /^(?:\\\\\?\\|\/\/\?\/)UNC[\\/](.*)$/i.exec(path);
  if (unc) return `\\\\${unc[1]}`;
  return path.replace(/^(?:\\\\\?\\|\/\/\?\/)/i, "");
}

/** Shared cleanup for chat-referenced paths (quotes, line suffixes, verbatim prefix). */
export function cleanChatFilePath(rawPath: string): string {
  return stripVerbatimPath(
    rawPath
      .trim()
      .replace(/^['"`<]+|['"`>,.;:]+$/g, "")
      .replace(/#L\d+(?:C\d+)?$/i, "")
      .replace(/:\d+(?::\d+)?$/, ""),
  );
}

export function chatPathToRelative(rawPath: string, workspacePath: string): string | null {
  let path = cleanChatFilePath(rawPath).replace(/\\/g, "/");

  if (!path || path.includes("://")) return null;

  const root = stripVerbatimPath(workspacePath.replace(/\\/g, "/")).replace(/\/+$/, "");
  const pathKey = path.toLowerCase();
  const rootKey = root.toLowerCase();
  if (pathKey === rootKey) return null;
  if (root && pathKey.startsWith(`${rootKey}/`)) {
    path = path.slice(root.length + 1);
  } else if (/^[a-zA-Z]:\//.test(path) || path.startsWith("//")) {
    // Absolute path outside the workspace: not an editor-relative file.
    return null;
  } else if (path.startsWith("/")) {
    return null;
  }

  path = path.replace(/^\.\//, "");
  if (!path || path.startsWith("../") || path.includes("/../")) return null;

  return path;
}

/** Chemins à copier pour un chemin du chat : complet (racine de l'espace + relatif, ou chemin
 * absolu tel quel) et relatif (null hors de l'espace), avec le séparateur du système. */
export function cheminsACopier(
  rawPath: string,
  workspacePath: string,
  windows: boolean,
): { complet: string; relatif: string | null } {
  const sep = (p: string) => (windows ? p.replace(/\//g, "\\") : p);
  const relatif = workspacePath ? chatPathToRelative(rawPath, workspacePath) : null;
  if (relatif) {
    const racine = stripVerbatimPath(workspacePath).replace(/[\\/]+$/, "");
    return { complet: sep(`${racine}/${relatif}`), relatif: sep(relatif) };
  }
  return { complet: sep(cleanChatFilePath(rawPath)), relatif: null };
}

/** 0.1.90 — numéro de ligne (et colonne) cité avec un chemin : « a.ts:12 », « a.ts:12:4 », « a.ts#L12 ». */
export function ligneDuChemin(rawPath: string): { ligne: number; colonne: number } | null {
  const t = rawPath.trim().replace(/['"`>,.;]+$/g, "");
  const m = /:(\d+)(?::(\d+))?$/.exec(t) ?? /#L(\d+)(?:C(\d+))?$/i.exec(t);
  if (!m) return null;
  const ligne = Number(m[1]);
  if (!Number.isFinite(ligne) || ligne < 1) return null;
  return { ligne, colonne: m[2] ? Math.max(1, Number(m[2])) : 1 };
}

/** Normalise « a/./b/../c » ; null si l'on remonte au-dessus de la racine. */
function normaliser(segments: string[]): string[] | null {
  const out: string[] = [];
  for (const s of segments) {
    if (!s || s === ".") continue;
    if (s === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(s);
  }
  return out;
}

export type CibleCheminChat =
  | { genre: "espace"; relatif: string; ligne: number | null; colonne: number }
  | { genre: "externe"; absolu: string; ligne: number | null; colonne: number };

/** 0.1.90 — où ouvrir un chemin cité dans le chat : fichier de l'espace (relatif, « ./ », « ../ »
 * qui reste dedans, absolu sous la racine, casse ignorée) ou fichier hors de l'espace (absolu
 * Windows/Unix, « ~/ », « ../ » qui en sort). null : pas un chemin (URL, vide). */
export function resoudreCheminChat(rawPath: string, workspacePath: string): CibleCheminChat | null {
  const pos = ligneDuChemin(rawPath);
  const ligne = pos?.ligne ?? null;
  const colonne = pos?.colonne ?? 1;
  let brut = rawPath.trim();
  if (/^file:\/\//i.test(brut.replace(/^['"`<]+/, ""))) {
    brut = brut.replace(/^['"`<]+/, "").replace(/^file:\/\//i, "");
    try {
      brut = decodeURIComponent(brut);
    } catch {
      /* tel quel */
    }
    if (/^\/[A-Za-z]:[\\/]/.test(brut)) brut = brut.slice(1);
  }
  const path = cleanChatFilePath(brut).replace(/#L\d+(?:C\d+)?$/i, "").replace(/\\/g, "/");
  if (!path || path.includes("://")) return null;
  const relatif = path.startsWith("~/") ? null : chatPathToRelative(path, workspacePath);
  if (relatif) {
    const n = normaliser(relatif.split("/"));
    if (n && n.length) return { genre: "espace", relatif: n.join("/"), ligne, colonne };
  }
  const racine = stripVerbatimPath(workspacePath.replace(/\\/g, "/")).replace(/\/+$/, "");
  const absolu = /^[A-Za-z]:\//.test(path) || path.startsWith("/") || path.startsWith("~/");
  if (absolu) return { genre: "externe", absolu: path, ligne, colonne };
  // Relatif qui sort de l'espace (« ../voisin/a.md ») : chemin absolu depuis la racine.
  if (!racine) return null;
  const debut = racine.match(/^([A-Za-z]:|)\//)?.[0] ?? "/";
  const n = normaliser([...racine.slice(debut.length).split("/"), ...path.split("/")]);
  if (!n) return null;
  const complet = `${debut}${n.join("/")}`;
  const dedans = chatPathToRelative(complet, workspacePath);
  if (dedans) return { genre: "espace", relatif: dedans, ligne, colonne };
  return { genre: "externe", absolu: complet, ligne, colonne };
}
