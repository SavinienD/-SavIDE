// Banc d'affichage de SavIDE : point d'entree.
// 1. lit la scene demandee par le lanceur (window.__BANC_SCENE__) ;
// 2. prepare le stockage local (dossiers recents, colonnes, file d'attente…) ;
// 3. installe la simulation Tauri (IPC, fenetres, evenements) AVANT tout module de l'appli ;
// 4. charge la vraie interface (src/main.tsx), sans aucune modification.
import "@fontsource/geist/300.css";
import "@fontsource/geist/400.css";
import "@fontsource/geist/500.css";
import "@fontsource/geist/600.css";
import "@fontsource/geist/700.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-mono/600.css";
import { installerSimulation, lireScene } from "./simulation";
import { WS, NOM_WS, T0 } from "./donnees";

const scene = lireScene();
try {
  // « garderStockage » : un rechargement de la page garde le stockage local (redémarrage simulé).
  if (scene.garderStockage && window.localStorage.getItem("banc:initialise") === "1") throw new Error("garder");
  window.localStorage.clear();
  window.localStorage.setItem(
    "axecode.recentWorkspaces",
    JSON.stringify([
      { path: WS, name: NOM_WS, lastOpenedMs: T0 },
      { path: "C:\\Users\\utilisateur\\Documents\\Clients\\cabinet-martin", name: "cabinet-martin", lastOpenedMs: T0 - 86_400_000 },
    ]),
  );
  const stockage = (scene.stockage ?? {}) as Record<string, unknown>;
  for (const [cle, valeur] of Object.entries(stockage)) {
    window.localStorage.setItem(cle, typeof valeur === "string" ? valeur : JSON.stringify(valeur));
  }
  window.localStorage.setItem("banc:initialise", "1");
} catch {
  /* stockage indisponible : la scene reste utilisable */
}
installerSimulation(scene);
// 0.1.90 — capture sans pilote (firefox --headless --screenshot) : « attenteChargementMs » retarde
// l'événement load par une image servie lentement (/__attente?ms=…, serveur de la capture).
if (typeof scene.attenteChargementMs === "number") {
  const img = document.createElement("img");
  img.src = `/__attente?ms=${scene.attenteChargementMs}`;
  img.style.display = "none";
  document.body.appendChild(img);
}
// src/ du dépôt, ou d'une autre version (lanceur --source) : alias de vite.config.mjs.
await import("@axecode-src/main.tsx");
// 0.1.90 — « clicLienFichier » : clic sur ce lien de fichier du chat dès qu'il est affiché
// (fichier ouvert puis révélé dans l'arbre), sans pilote de navigateur.
if (typeof scene.clicLienFichier === "string") {
  const cible = scene.clicLienFichier;
  const debut = Date.now();
  let accueilQuitte = false;
  const essai = () => {
    // Sans pilote : l'accueil ouvre l'espace du banc (dossier récent « axecode »), comme lancer.mjs.
    if (!accueilQuitte && document.querySelector(".welcome") && !document.querySelector(".workspace")) {
      const b = [...document.querySelectorAll<HTMLElement>("button.welcome__recent")].find((x) => (x.textContent ?? "").includes("axecode"));
      if (b) {
        accueilQuitte = true;
        b.click();
      }
    }
    const liens = [...document.querySelectorAll<HTMLElement>(".md .chat-file-link")];
    const el = liens.find((x) => (x.textContent ?? "").trim() === cible) ?? (Date.now() - debut > 8000 ? liens[liens.length - 1] : undefined);
    if (el) {
      el.scrollIntoView({ block: "center" });
      el.click();
      return;
    }
    if (Date.now() - debut < 15000) window.setTimeout(essai, 200);
  };
  essai();
}
// 0.1.92 — « ouvrirEspace » : sans pilote, l'accueil ouvre l'espace du banc (dossier récent « axecode »).
if (scene.ouvrirEspace === true) {
  const debut = Date.now();
  const essai = () => {
    const b = [...document.querySelectorAll<HTMLElement>("button.welcome__recent")].find((x) => (x.textContent ?? "").includes("axecode"));
    if (b) b.click();
    else if (Date.now() - debut < 15000) window.setTimeout(essai, 200);
  };
  essai();
}
