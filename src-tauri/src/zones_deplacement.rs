//! 0.1.91 — zones de déplacement de la fenêtre sous Windows (« la fenêtre ne répond plus
//! pendant que l'agent travaille, impossible de la déplacer »).
//!
//! wry active la prise en charge des régions « non client » de WebView2
//! (`IsNonClientRegionSupportEnabled`) : la propriété CSS `-webkit-app-region: drag` de la
//! barre du haut devient alors une vraie zone de titre. WebView2 la découpe en rectangles et
//! crée UNE fenêtre Win32 enfant par rectangle (≈ 45 mesurées sous la barre du haut), qu'il
//! repositionne et réordonne (SetWindowPos) sur le fil de l'interface à chaque image rendue
//! par la page. Mesure du 03/12/2026 sur un poste Windows (version 0.1.89) : 700 réordonnancements par
//! seconde au repos, jusqu'à 1 960 pendant un tour avec trois sous-agents en flux, fil de
//! l'interface occupé jusqu'à 70 % (piles : NtUserSetWindowPos appelé par WebView2).
//! La barre se déplace désormais par `data-tauri-drag-region` (Tauri) et
//! `src/lib/deplacementFenetre.ts` : la prise en charge WebView2 est coupée sur chaque vue.

use tauri::{Runtime, Webview};

/// Coupe les régions « non client » de WebView2 sur la vue (sans effet ailleurs que sous Windows).
pub(crate) fn couper<R: Runtime>(webview: &Webview<R>) {
    #[cfg(windows)]
    {
        let _ = webview.with_webview(|plateforme| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
            use windows_core::Interface;
            let Ok(core) = plateforme.controller().CoreWebView2() else { return };
            let Ok(reglages) = core.Settings() else { return };
            if let Ok(r9) = reglages.cast::<ICoreWebView2Settings9>() {
                let _ = r9.SetIsNonClientRegionSupportEnabled(false);
            }
        });
    }
    #[cfg(not(windows))]
    let _ = webview;
}
