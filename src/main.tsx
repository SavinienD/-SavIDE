import "./migrateStorage"; // migration - must stay the FIRST import (runs before every other module)
import "@fontsource/geist-sans/300.css";
import "@fontsource/geist-sans/400.css";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-sans/700.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-mono/600.css";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./axe/theme.css"; // theme
import { initTheme } from "./axe/theme"; // theme
import { initTextScale } from "./axe/zoom"; // zoom
import { bridgeProviderEvents } from "./axe/providers"; // providers
import "./lib/customIcons";
import { api } from "./lib/ipc";
import { noterLancement, versionAppli } from "./lib/versionAppli"; // apropos
import { ErrorBoundary, verrouillerRacine } from "./components/ErrorBoundary"; // robustesse
import { AvisAffichageRelance } from "./components/AvisAffichageRelance";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { brancherDeplacement } from "./lib/deplacementFenetre"; // 0.1.91 : fenêtre figée pendant les tours
import { estWindows } from "./lib/plateforme";

// Suppress the native WebKit context menu everywhere except inside text
// inputs and while text is selected (where the OS-level copy/paste menu is
// still useful). Components that want a context menu must intercept the
// event themselves and call `event.preventDefault()` *before* the listener
// below — they then render their own custom menu (this is how Monaco and
// our own ImageContextMenu behave). This mirrors what VSCode does: WebKit's
// menu is half-broken inside an embedded WKWebView (no download, no "open in
// new window", no share), so we hide it and serve our own actions.
window.addEventListener(
  "contextmenu",
  (event) => {
    if (event.defaultPrevented) return;
    if (window.getSelection()?.toString()) return;
    const target = event.target as HTMLElement | null;
    if (!target) {
      event.preventDefault();
      return;
    }
    if (target.closest("input, textarea, [contenteditable=\"true\"], [contenteditable=\"\"]")) {
      return;
    }
    event.preventDefault();
  },
  { capture: false },
);

// Route every left or middle click on an `<a href="http(s)://…">` anchor
// through Tauri's `open_external_url` command. Without this, plain anchors
// silently fail inside the WKWebView/wry shell:
//   • `target="_blank"` needs `webView(_:createWebViewWith:…)` to be wired
//     up on the native side, which wry does not do by default.
//   • a same-window navigation to https:// gets blocked by Tauri's default
//     navigation policy.
// So any component that just writes `<a href="https://…">` (Discord and
// GitHub buttons in Settings, markdown links, …) gets a working handler
// for free instead of having to remember to wire `api.openExternalUrl` by
// hand.
const openAnchorExternally = (event: MouseEvent) => {
  if (event.defaultPrevented) return;
  // `click` only fires for the primary (left) button; `auxclick` is used
  // for the middle button. We deliberately ignore right-click here — that
  // path goes through the contextmenu handler above.
  if (event.type === "auxclick" && event.button !== 1) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href");
  if (!href) return;
  const trimmed = href.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  event.preventDefault();
  void api
    .openExternalUrl(trimmed)
    .catch((err) => console.error("[external-link] failed to open", trimmed, err));
};
window.addEventListener("click", openAnchorExternally);
window.addEventListener("auxclick", openAnchorExternally);

initTheme(); // theme
initTextScale(); // zoom
bridgeProviderEvents(); // providers
// 0.1.91 — Windows : la barre du haut se déplace sans les régions WebView2 (-webkit-app-region),
// qui gelaient le fil de l'interface pendant les tours (src-tauri/src/zones_deplacement.rs).
if (estWindows() && "__TAURI_INTERNALS__" in window) brancherDeplacement(document, () => getCurrentWindow());
verrouillerRacine(); // robustesse

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary label="SavIDE">
      <App />
    </ErrorBoundary>
    <AvisAffichageRelance />
  </React.StrictMode>,
);

// apropos — note la version lancée dès le démarrage : la date de mise à jour
// (Réglages > À propos) est celle du premier lancement de la nouvelle version.
void versionAppli().then((v) => {
  if (!v) return;
  try {
    noterLancement(window.localStorage, v);
  } catch {
    /* stockage indisponible */
  }
});
