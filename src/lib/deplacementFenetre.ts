// 0.1.91 — déplacement de la fenêtre par la barre du haut, sans les régions WebView2.
// La zone CSS « app-region » (valeur « drag ») faisait créer à WebView2 une fenêtre Win32 par
// rectangle de la barre (≈ 45), réordonnées sur le fil de l'interface à chaque image : fenêtre
// « Ne répond pas » pendant les tours (mesure et explication : src-tauri/src/zones_deplacement.rs).
// Tauri déplace déjà la fenêtre quand on appuie SUR un élément `data-tauri-drag-region` ; ici,
// la même chose quand on appuie sur un élément SANS attribut placé dans une telle zone (texte,
// séparateur, titre…), sauf sur un élément interactif ou une zone `data-tauri-drag-region="false"`.

const ATTRIBUT = "data-tauri-drag-region";
/** Élément interactif (bouton, lien, champ…) : un appui dessus ne déplace jamais la fenêtre. */
const interactif = (n: Noeud): boolean =>
  typeof n.matches === "function" &&
  n.matches("button, a, input, textarea, select, label, summary, [contenteditable=''], [contenteditable='true'], [role='button'], [role='tab'], [role='menuitem'], [role='switch'], [role='checkbox'], [tabindex]:not([tabindex='-1'])");

type Noeud = {
  parentElement: Noeud | null;
  getAttribute: (nom: string) => string | null;
  matches?: (selecteur: string) => boolean;
};

/** `"glisser"` si un appui sur `cible` doit déplacer la fenêtre et que Tauri ne le fait pas déjà. */
export function zoneDe(cible: Noeud | null): "glisser" | "tauri" | null {
  if (!cible) return null;
  // Appui directement sur un élément marqué : le script de Tauri s'en charge.
  if (cible.getAttribute(ATTRIBUT) !== null) return cible.getAttribute(ATTRIBUT) === "false" ? null : "tauri";
  for (let n: Noeud | null = cible; n; n = n.parentElement) {
    const attr = n.getAttribute(ATTRIBUT);
    if (attr === "false") return null;
    if (interactif(n)) return null;
    if (attr !== null) return "glisser";
  }
  return null;
}

export type Fenetre = { startDragging: () => Promise<void>; toggleMaximize: () => Promise<void> };

/** Branche le déplacement sur le document (Windows seulement) ; rend la fonction de retrait. */
export function brancherDeplacement(doc: Pick<Document, "addEventListener" | "removeEventListener">, fenetre: () => Fenetre): () => void {
  const surAppui = (e: MouseEvent) => {
    if (e.button !== 0 || (e.detail !== 1 && e.detail !== 2) || e.defaultPrevented) return;
    if (zoneDe(e.target as unknown as Noeud) !== "glisser") return;
    e.preventDefault();
    const f = fenetre();
    void (e.detail === 2 ? f.toggleMaximize() : f.startDragging()).catch(() => undefined);
  };
  doc.addEventListener("mousedown", surAppui as EventListener);
  return () => doc.removeEventListener("mousedown", surAppui as EventListener);
}
