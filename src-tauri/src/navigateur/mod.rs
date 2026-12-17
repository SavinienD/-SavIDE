//! Navigateur intégré : onglet « Navigateur » de l'IDE, à
//! plusieurs onglets de pages (barre d'onglets, une vue web par onglet), barre d'adresse,
//! précédent / suivant / recharger, zoom, outils de développement, tailles d'écran,
//! téléchargements), Design Mode (choisir un élément de la page pour la conversation),
//! liste des ports ouverts par le dossier, et pilotage de la page par l'agent
//! (module `navigateur` du REPL, par le pont local de `pont.rs`).
//!
//! Sécurité : la page est une vue wry à part (`vue.rs`), sans IPC Tauri. Seuls
//! `http`, `https` (et `about:`, `blob:`, `data:` pour les cadres) y sont chargés.
//! L'appli lit la page en y évaluant des scripts (`page.rs`) : la page ne peut rien
//! appeler en retour, et ce qu'elle renvoie est borné avant d'être montré.

mod adresse;
mod capture;
mod etat;
mod page;
mod ports;
mod pont;
mod telechargements;
mod vue;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, Window};

pub(crate) use etat::{EtatPage, ListeOnglets};
pub(crate) use pont::{demarrer_pont, HookNavigateur};
pub(crate) use ports::PortOuvert;

/// Rectangle de l'onglet dans la fenêtre, en pixels logiques (CSS × zoom de l'interface).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub(crate) struct Zone {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) largeur: f64,
    pub(crate) hauteur: f64,
}

impl Zone {
    /// Zone utilisable (nombres finis, taille d'au moins 8 px), sinon `None` (vue cachée).
    pub(crate) fn valide(self) -> Option<Zone> {
        let finis = [self.x, self.y, self.largeur, self.hauteur].iter().all(|n| n.is_finite() && n.abs() < 100_000.0);
        (finis && self.largeur >= 8.0 && self.hauteur >= 8.0).then_some(self)
    }
}

fn texte(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Exécute `f` sur le fil principal (seul fil où une vue wry se manipule) et rend son résultat.
pub(crate) async fn sur_le_fil_principal<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(texte)?;
    rx.await.map_err(|_| "fil principal de l'appli indisponible".to_string())
}

/// Fenêtre de l'appli d'une clé de page.
fn fenetre_de(app: &AppHandle, cle: &str) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window(etat::separer(cle).0).ok_or_else(|| "fenêtre de l'appli introuvable".to_string())
}

/// Clé de l'onglet `onglet` de `fenetre` (il doit exister), sinon de l'onglet actif (créé
/// vide s'il n'y en a aucun).
pub(crate) fn cle_onglet(fenetre: &str, onglet: Option<&str>) -> Result<String, String> {
    match onglet.map(str::trim).filter(|o| !o.is_empty()) {
        Some(o) if etat::existe(fenetre, o) => Ok(etat::cle(fenetre, o)),
        Some(o) => Err(etat::introuvable(o)),
        None => Ok(etat::cle(fenetre, &etat::actif_ou_cree(fenetre)?)),
    }
}

/// Clé de l'onglet `onglet` (il doit exister), sinon de l'onglet actif ; sans onglet du
/// tout : erreur « pas ouvert » (rien n'est créé).
pub(crate) fn cle_existante(fenetre: &str, onglet: Option<&str>) -> Result<String, String> {
    match onglet.map(str::trim).filter(|o| !o.is_empty()) {
        Some(o) if etat::existe(fenetre, o) => Ok(etat::cle(fenetre, o)),
        Some(o) => Err(etat::introuvable(o)),
        None => etat::actif(fenetre)
            .map(|o| etat::cle(fenetre, &o))
            .ok_or_else(|| "le navigateur intégré n'est pas ouvert : appelez d'abord navigateur.ouvrir(url)".to_string()),
    }
}

/// Attend que la page ait fini un premier chargement (avant, la vue ignore les scripts).
pub(crate) async fn attendre_pret(cle: &str, delai: Duration) -> Result<(), String> {
    let debut = Instant::now();
    loop {
        let e = etat::lire(cle);
        if !e.ouvert {
            return Err("le navigateur intégré n'est pas ouvert".into());
        }
        if e.pret {
            return Ok(());
        }
        if debut.elapsed() >= delai {
            return Err("la page n'a pas fini de se charger (délai dépassé)".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Temps laissé à une navigation pour commencer après un clic ou une touche.
pub(crate) const GRACE_ACTION: Duration = Duration::from_millis(80);
/// Après `aller` (l'adresse est déjà marquée en chargement) : court, pour l'ancienne page.
pub(crate) const GRACE_ADRESSE: Duration = Duration::from_millis(40);

/// Attend la fin du chargement en cours (après une navigation), au plus `delai`.
pub(crate) async fn attendre_chargement(cle: &str, delai: Duration) {
    attendre_chargement_apres(cle, delai, GRACE_ACTION).await
}

/// Attend la fin du chargement : la page est prête, rien ne charge, et `grace` est passé
/// (une navigation lancée par la page a le temps de commencer). Relevé toutes les 25 ms.
pub(crate) async fn attendre_chargement_apres(cle: &str, delai: Duration, grace: Duration) {
    let debut = Instant::now();
    loop {
        let e = etat::lire(cle);
        let fini = !e.ouvert || (e.pret && !e.chargement);
        if (fini && debut.elapsed() >= grace) || debut.elapsed() >= delai {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Évalue `script` dans la page `cle` et rend la valeur brute (JSON).
pub(crate) async fn evaluer(app: &AppHandle, cle: &str, script: String, delai: Duration) -> Result<String, String> {
    attendre_pret(cle, delai).await?;
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let envoi = Arc::new(Mutex::new(Some(tx)));
    let label = cle.to_string();
    sur_le_fil_principal(app, move || -> Result<(), String> {
        vue::avec(&label, |v| {
            v.webview
                .evaluate_script_with_callback(&script, move |reponse| {
                    if let Some(tx) = envoi.lock().ok().and_then(|mut g| g.take()) {
                        let _ = tx.send(reponse);
                    }
                })
                .map_err(texte)
        })
        .unwrap_or_else(|| Err("le navigateur intégré n'est pas ouvert".into()))
    })
    .await??;
    tokio::time::timeout(delai, rx)
        .await
        .map_err(|_| "la page ne répond pas (délai dépassé)".to_string())?
        .map_err(|_| "la page a changé pendant la lecture : réessayez".to_string())
}

/// Crée la vue de l'onglet si besoin (cachée tant que l'interface ne l'a pas placée).
pub(crate) async fn assurer_vue(app: &AppHandle, cle: &str, url: &str) -> Result<(), String> {
    let window = fenetre_de(app, cle)?;
    let (app2, cle2, url) = (app.clone(), cle.to_string(), url.to_string());
    sur_le_fil_principal(app, move || vue::creer(&app2, &window, &cle2, &url, None)).await?
}

/// Charge `url` (déjà normalisée) dans l'onglet `cle`, en créant sa vue si besoin.
pub(crate) async fn aller(app: &AppHandle, cle: &str, url: &str) -> Result<(), String> {
    let window = fenetre_de(app, cle)?;
    let (app2, label, cible) = (app.clone(), cle.to_string(), url.to_string());
    sur_le_fil_principal(app, move || {
        if vue::existe(&label) {
            vue::avec(&label, |v| v.webview.load_url(&cible).map_err(texte)).unwrap_or(Ok(()))
        } else {
            vue::creer(&app2, &window, &label, &cible, None)
        }
    })
    .await??;
    etat::changer(app, cle, |e| {
        e.url = url.to_string();
        e.chargement = true;
        e.refus = None;
    });
    Ok(())
}

/// Demande à l'interface d'ouvrir l'onglet Navigateur (l'agent l'a ouvert). `fenetre` peut
/// être une cible (navigateur d'un dossier) : l'interface d'un autre dossier note seulement
/// que ce navigateur est ouvert, sans le montrer.
pub(crate) fn demander_onglet(app: &AppHandle, fenetre: &str) {
    let (f, espace) = etat::decouper(fenetre);
    let _ = app.emit(etat::EVENEMENT_DEMANDE, serde_json::json!({"fenetre": f, "espace": espace.unwrap_or("")}));
}

/// Nouvel onglet dans `fenetre` (actif si `activer`), chargé sur `url` si donnée.
pub(crate) async fn nouvel_onglet(app: &AppHandle, fenetre: &str, url: Option<&str>, activer: bool) -> Result<String, String> {
    let url = url.map(str::trim).filter(|u| !u.is_empty()).map(adresse::normaliser).transpose()?;
    let id = etat::ajouter(fenetre, "", None, activer)?;
    let cle = etat::cle(fenetre, &id);
    // Navigateur d'un dossier non affiché (agent) : rien ne se montre ni ne se cache.
    if activer && etat::est_affiche(fenetre) {
        cacher_les_autres(app, &cle).await;
    }
    etat::diffuser(app, fenetre);
    if let Some(url) = url {
        aller(app, &cle, &url).await?;
    }
    Ok(id)
}

/// Cache les vues de la fenêtre de `cle`, sauf la sienne (l'interface placera l'onglet actif).
async fn cacher_les_autres(app: &AppHandle, cle: &str) {
    let (fenetre, garder) = (etat::separer(cle).0.to_string(), cle.to_string());
    let _ = sur_le_fil_principal(app, move || vue::cacher_autres(&fenetre, Some(&garder))).await;
}

/// Rend l'onglet actif ; les autres vues se cachent.
pub(crate) async fn changer_onglet(app: &AppHandle, fenetre: &str, onglet: &str) -> Result<ListeOnglets, String> {
    etat::activer(fenetre, onglet)?;
    if etat::est_affiche(fenetre) {
        cacher_les_autres(app, &etat::cle(fenetre, onglet)).await;
    }
    Ok(etat::diffuser(app, fenetre))
}

/// Ferme un onglet (sa vue est détruite) ; l'onglet voisin devient actif.
pub(crate) async fn fermer_onglet(app: &AppHandle, fenetre: &str, onglet: &str) -> Result<ListeOnglets, String> {
    if !etat::existe(fenetre, onglet) {
        return Err(etat::introuvable(onglet));
    }
    let cle = etat::cle(fenetre, onglet);
    sur_le_fil_principal(app, move || vue::detruire(&cle)).await?;
    etat::retirer(fenetre, onglet);
    if let Some(actif) = etat::actif(fenetre).filter(|_| etat::est_affiche(fenetre)) {
        cacher_les_autres(app, &etat::cle(fenetre, &actif)).await;
    }
    Ok(etat::diffuser(app, fenetre))
}

/// Fil principal : la page `cle` a demandé un nouvel onglet (lien `_blank`, clic du
/// milieu, `window.open`) : il s'ouvre juste après elle et devient actif.
pub(crate) fn onglet_depuis_page(app: &AppHandle, cle: &str, url: &str) {
    let (fenetre, origine) = etat::separer(cle);
    let Some(window) = app.get_webview_window(fenetre) else { return };
    // Le navigateur du dossier de la page d'origine (pas forcément celui affiché).
    let nav = etat::cible_de_page(cle);
    let Ok(id) = etat::ajouter(&nav, url, Some(origine), true) else {
        etat::refus(app, cle, "trop d'onglets ouverts");
        return;
    };
    let nouvelle = etat::cle(fenetre, &id);
    if etat::est_affiche(&nav) {
        vue::cacher_autres(fenetre, Some(&nouvelle));
    }
    if vue::creer(app, &window, &nouvelle, url, None).is_err() {
        etat::retirer(&nav, &id);
    }
    etat::diffuser(app, &nav);
    demander_onglet(app, &nav);
}

/// Fil principal : raccourci d'onglet tapé dans la page `cle` (Ctrl+T, Ctrl+W, Ctrl+Tab).
pub(crate) fn raccourci_page(app: &AppHandle, cle: &str, action: &str) {
    let onglet = etat::separer(cle).1.to_string();
    // Navigateur du dossier de la page (cible) : ses onglets seulement.
    let fenetre = etat::cible_de_page(cle);
    match action {
        "nouveau" => {
            if etat::ajouter(&fenetre, "", None, true).is_ok() {
                vue::cacher_autres(&fenetre, None);
                avec_vue_principale(app, &fenetre);
            }
        }
        "fermer" => {
            vue::detruire(cle);
            etat::retirer(&fenetre, &onglet);
            match etat::actif(&fenetre) {
                Some(actif) => donner_le_clavier(&fenetre, &actif),
                None => avec_vue_principale(app, &fenetre),
            }
        }
        "suivant" | "precedent" => {
            let Some(id) = etat::voisin(&fenetre, if action == "suivant" { 1 } else { -1 }) else { return };
            let _ = etat::activer(&fenetre, &id);
            donner_le_clavier(&fenetre, &id);
        }
        _ => return,
    }
    etat::diffuser(app, &fenetre);
}

/// Le clavier passe à l'onglet `onglet` (sa vue, si elle existe) ; les autres se cachent.
fn donner_le_clavier(fenetre: &str, onglet: &str) {
    let cle = etat::cle(fenetre, onglet);
    vue::cacher_autres(fenetre, Some(&cle));
    let _ = vue::avec(&cle, |v| v.webview.focus());
}

/// Le clavier revient à l'interface (onglet vide : la barre d'adresse le prendra).
fn avec_vue_principale(app: &AppHandle, fenetre: &str) {
    if let Some(w) = app.get_webview_window(etat::decouper(fenetre).0) {
        let _ = w.set_focus();
    }
}

/// Après un chargement : demande l'icône du site à la page (`page::ICONE_DEBUT`), puis la
/// relève quelques fois (elle arrive de façon asynchrone).
pub(crate) fn chercher_icone(app: &AppHandle, cle: &str) {
    let (app, cle) = (app.clone(), cle.to_string());
    tauri::async_runtime::spawn(async move {
        if evaluer(&app, &cle, page::ICONE_DEBUT.into(), Duration::from_secs(3)).await.is_err() {
            return;
        }
        for _ in 0..4 {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let Ok(brut) = evaluer(&app, &cle, page::ICONE_RELEVE.into(), Duration::from_secs(3)).await else { return };
            if let Some(icone) = page::lire_icone(&brut) {
                etat::icone(&app, &cle, icone);
                return;
            }
        }
    });
}

/// Fenêtre fermée : ses vues et son état disparaissent (fil principal).
pub(crate) fn fenetre_detruite(fenetre: &str) {
    vue::detruire_fenetre(fenetre);
    etat::oublier_fenetre(fenetre);
}

// ----- commandes de l'interface ------------------------------------------------
// `onglet` absent = onglet actif de la fenêtre.

/// L'interface du dossier `espace` est montée dans cette fenêtre (l'agent de ce dossier
/// pilotera ce navigateur-là).
#[tauri::command]
pub(crate) async fn navigateur_enregistrer(window: Window, espace: String) -> ListeOnglets {
    etat::noter_espace(window.label(), &espace);
    etat::liste(window.label())
}

/// Onglets du dossier `espace` rouverts (adresses seulement, vues créées à l'affichage) si
/// la fenêtre n'a pas déjà ceux de ce dossier ; rend la liste.
#[tauri::command]
pub(crate) async fn navigateur_restaurer(app: AppHandle, window: Window, espace: String, urls: Vec<String>, actif: usize) -> Result<ListeOnglets, String> {
    let label = window.label().to_string();
    let urls: Vec<String> = urls.iter().filter_map(|u| adresse::normaliser(u).ok()).collect();
    // Un navigateur par dossier : celui du dossier quitté se cache (pages gardées), celui de
    // ce dossier reprend tel quel ou rouvre ses onglets gardés.
    let bascule = etat::restaurer(&label, &espace, &urls, actif);
    let detruites = bascule.detruire.clone();
    sur_le_fil_principal(&app, move || {
        for c in &bascule.cacher {
            let _ = vue::avec(c, |v| v.webview.set_visible(false));
        }
        for c in &bascule.detruire {
            vue::detruire(c);
        }
    })
    .await?;
    for c in detruites {
        etat::vue_fermee(&app, &c);
    }
    let nav = if espace.trim().is_empty() { label } else { etat::cible(&label, &espace) };
    Ok(etat::diffuser(&app, &nav))
}

#[tauri::command]
pub(crate) async fn navigateur_onglets(window: Window) -> ListeOnglets {
    etat::liste(window.label())
}

/// Nouvel onglet (actif), vide ou chargé sur `adresse`.
#[tauri::command]
pub(crate) async fn navigateur_nouvel_onglet(app: AppHandle, window: Window, adresse: Option<String>) -> Result<ListeOnglets, String> {
    let label = window.label().to_string();
    nouvel_onglet(&app, &label, adresse.as_deref(), true).await?;
    Ok(etat::liste(&label))
}

#[tauri::command]
pub(crate) async fn navigateur_changer_onglet(app: AppHandle, window: Window, onglet: String) -> Result<ListeOnglets, String> {
    changer_onglet(&app, window.label(), &onglet).await
}

#[tauri::command]
pub(crate) async fn navigateur_fermer_onglet(app: AppHandle, window: Window, onglet: String) -> Result<ListeOnglets, String> {
    fermer_onglet(&app, window.label(), &onglet).await
}

/// Pose la vue de l'onglet sur la zone (la crée au premier affichage), ou la cache ; les
/// vues des autres onglets se cachent.
#[tauri::command]
pub(crate) async fn navigateur_placer(app: AppHandle, window: Window, espace: String, zone: Option<Zone>, onglet: Option<String>) -> Result<EtatPage, String> {
    let label = window.label().to_string();
    etat::noter_espace(&label, &espace);
    // Le navigateur du dossier de l'interface qui place : jamais une vue d'un autre dossier, et
    // rien ne se montre tant que ce dossier n'est pas celui affiché.
    let nav = if espace.trim().is_empty() { label.clone() } else { etat::cible(&label, &espace) };
    let zone = zone.and_then(Zone::valide).filter(|_| etat::est_affiche(&nav));
    let cle = cle_onglet(&nav, onglet.as_deref())?;
    let window = app.get_webview_window(&label).ok_or_else(|| "fenêtre de l'appli introuvable".to_string())?;
    let precedente = etat::lire(&cle).url;
    let url = if precedente.is_empty() { "about:blank".to_string() } else { precedente };
    let (app2, label2, cle2) = (app.clone(), label.clone(), cle.clone());
    sur_le_fil_principal(&app, move || {
        vue::cacher_autres(&label2, zone.is_some().then_some(cle2.as_str()));
        if vue::existe(&cle2) {
            vue::placer(&cle2, zone)
        } else if zone.is_some() {
            vue::creer(&app2, &window, &cle2, &url, zone)
        } else {
            Ok(())
        }
    })
    .await??;
    Ok(etat::lire(&cle))
}

/// Ouvre ce qui est tapé dans la barre d'adresse ; rend l'URL chargée.
#[tauri::command]
pub(crate) async fn navigateur_aller(app: AppHandle, window: Window, adresse: String, onglet: Option<String>) -> Result<String, String> {
    let url = adresse::normaliser(&adresse)?;
    let cle = cle_onglet(window.label(), onglet.as_deref())?;
    aller(&app, &cle, &url).await?;
    etat::diffuser(&app, window.label());
    Ok(url)
}

/// Boutons de la barre : précédent, suivant, recharger, arrêter, outils de développement.
#[tauri::command]
pub(crate) async fn navigateur_action(app: AppHandle, window: Window, action: String, onglet: Option<String>) -> Result<(), String> {
    let cle = cle_existante(window.label(), onglet.as_deref())?;
    sur_le_fil_principal(&app, move || {
        vue::avec(&cle, |v| match action.as_str() {
            "precedent" => v.webview.evaluate_script("history.back()").map_err(texte),
            "suivant" => v.webview.evaluate_script("history.forward()").map_err(texte),
            "arreter" => v.webview.evaluate_script("window.stop()").map_err(texte),
            "recharger" => v.webview.reload().map_err(texte),
            "devtools" => {
                if v.webview.is_devtools_open() {
                    v.webview.close_devtools();
                } else {
                    v.webview.open_devtools();
                }
                Ok(())
            }
            autre => Err(format!("action inconnue : {autre}")),
        })
        .unwrap_or_else(|| Err("le navigateur intégré n'est pas ouvert".into()))
    })
    .await?
}

/// Zoom de la page (1 = 100 %), entre 25 % et 300 %.
#[tauri::command]
pub(crate) async fn navigateur_zoom(app: AppHandle, window: Window, facteur: f64, onglet: Option<String>) -> Result<f64, String> {
    let facteur = if facteur.is_finite() { facteur.clamp(0.25, 3.0) } else { 1.0 };
    let Ok(cle) = cle_existante(window.label(), onglet.as_deref()) else { return Ok(facteur) };
    sur_le_fil_principal(&app, move || {
        vue::avec(&cle, |v| v.webview.zoom(facteur).map_err(texte)).unwrap_or(Ok(()))
    })
    .await??;
    Ok(facteur)
}

/// Onglet Navigateur de l'IDE fermé : les vues sont détruites, les onglets (adresses,
/// titres) gardés pour une réouverture.
#[tauri::command]
pub(crate) async fn navigateur_fermer(app: AppHandle, window: Window) -> Result<ListeOnglets, String> {
    let label = window.label().to_string();
    // Seulement le navigateur du dossier affiché : ceux des autres dossiers gardent leurs pages.
    let cles = etat::cles_du_navigateur(&label);
    let cles2 = cles.clone();
    sur_le_fil_principal(&app, move || {
        for c in &cles2 {
            vue::detruire(c);
        }
    })
    .await?;
    for c in cles {
        etat::vue_fermee(&app, &c);
    }
    Ok(etat::diffuser(&app, &label))
}

/// Dossier fermé (retiré de la liste des dossiers) : son navigateur disparaît (vues détruites,
/// onglets oubliés) ; ses adresses gardées par l'interface restent.
#[tauri::command]
pub(crate) async fn navigateur_fermer_dossier(app: AppHandle, window: Window, espace: String) -> Result<(), String> {
    let cles = etat::fermer_dossier(window.label(), &espace);
    sur_le_fil_principal(&app, move || {
        for c in &cles {
            vue::detruire(c);
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn navigateur_etat(window: Window, onglet: Option<String>) -> EtatPage {
    match cle_existante(window.label(), onglet.as_deref()) {
        Ok(cle) => etat::lire(&cle),
        Err(_) => EtatPage { fenetre: window.label().to_string(), ..Default::default() },
    }
}

/// Design Mode : `actif` installe le survol dans la page et relève le choix toutes les
/// 250 ms (événement `navigateur://choix`) ; sinon le retire.
#[tauri::command]
pub(crate) async fn navigateur_design(app: AppHandle, window: Window, actif: bool, onglet: Option<String>) -> Result<EtatPage, String> {
    let label = cle_existante(window.label(), onglet.as_deref())?;
    let fenetre = window.label().to_string();
    if !actif {
        let _ = evaluer(&app, &label, page::ARRET_DESIGN.into(), Duration::from_secs(3)).await;
        return Ok(etat::changer(&app, &label, |e| e.design = false));
    }
    page::decoder(&evaluer(&app, &label, page::activation_design(), Duration::from_secs(10)).await?)?;
    let etat = etat::changer(&app, &label, |e| e.design = true);
    tauri::async_runtime::spawn(async move {
        let mut echecs = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let courant = etat::lire(&label);
            if !courant.design || !courant.ouvert {
                break;
            }
            let releve = evaluer(&app, &label, page::RELEVE_DESIGN.into(), Duration::from_secs(3))
                .await
                .and_then(|brut| page::lire_releve(&brut));
            match releve {
                Ok(releve) => {
                    echecs = 0;
                    if let Some(choix) = releve.choix {
                        let _ = app.emit(etat::EVENEMENT_CHOIX, serde_json::json!({"fenetre": fenetre, "onglet": courant.onglet, "element": choix}));
                    }
                    if !releve.actif {
                        etat::changer(&app, &label, |e| e.design = false);
                        break;
                    }
                }
                Err(_) => {
                    echecs += 1;
                    if echecs >= 12 {
                        etat::changer(&app, &label, |e| e.design = false);
                        break;
                    }
                }
            }
        }
    });
    Ok(etat)
}

/// Ports ouverts par les serveurs du dossier (lancés dessous ou depuis ses terminaux).
#[tauri::command]
pub(crate) async fn navigateur_ports(espace: String) -> Result<Vec<PortOuvert>, String> {
    tauri::async_runtime::spawn_blocking(move || ports::lister(&espace)).await.map_err(texte)
}
