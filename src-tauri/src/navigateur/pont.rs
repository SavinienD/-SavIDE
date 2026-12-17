//! Pont local entre l'agent et le navigateur intégré.
//!
//! Le noyau Python de l'agent tourne dans le service d'arrière-plan (`--daemon`), le
//! navigateur dans l'appli (fenêtre de l'IDE). Le module `navigateur` du noyau appelle
//! l'hôte (`bridge.call("navigateur.lire", …)`) ; le service passe l'appel à l'appli
//! par ce pont :
//! - l'appli écoute sur 127.0.0.1 (port libre) et écrit `navigateur-pont.json` (port,
//!   jeton aléatoire de 256 bits) dans son dossier de données, lisible par l'utilisateur
//!   seul ;
//! - le service lit ce fichier et envoie UNE ligne JSON par appel :
//!   `{"jeton", "methode", "espace", "params"}` → `{"ok": true, "resultat"}` ou
//!   `{"ok": false, "erreur"}`. Ce n'est pas du HTTP : une page web ne peut pas y parler.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use axecode_core::SessionMeta;

use super::{adresse, capture, etat, page};

const FICHIER: &str = "navigateur-pont.json";
/// Taille maximale d'une requête ou d'une réponse (une page lue tient largement dedans).
const MAX_LIGNE: u64 = 4 * 1024 * 1024;

pub(crate) const INDISPONIBLE: &str = "le navigateur intégré ne répond pas\u{a0}: il faut l'appli ouverte sur ce poste \
(une session dans un espace distant n'y a pas accès)";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct FichierPont {
    pub(crate) port: u16,
    pub(crate) jeton: String,
    pub(crate) pid: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Requete {
    pub(crate) jeton: String,
    pub(crate) methode: String,
    #[serde(default)]
    pub(crate) espace: String,
    #[serde(default)]
    pub(crate) params: Value,
}

fn texte(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn chemin_fichier() -> Option<PathBuf> {
    axecode_daemon::util::default_data_dir().ok().map(|d| d.join(FICHIER))
}

fn jeton_aleatoire() -> Result<String, String> {
    use ring::rand::SecureRandom;
    let mut octets = [0u8; 32];
    ring::rand::SystemRandom::new().fill(&mut octets).map_err(|_| "aléa indisponible".to_string())?;
    Ok(octets.iter().map(|o| format!("{o:02x}")).collect())
}

/// Comparaison en temps constant (le jeton ne fuit pas par la durée de la réponse).
fn meme_jeton(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() || a.is_empty() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub(crate) fn ecrire_fichier(chemin: &Path, fichier: &FichierPont) -> Result<(), String> {
    if let Some(parent) = chemin.parent() {
        std::fs::create_dir_all(parent).map_err(texte)?;
    }
    let provisoire = chemin.with_extension("json.tmp");
    std::fs::write(&provisoire, serde_json::to_vec(fichier).map_err(texte)?).map_err(texte)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&provisoire, std::fs::Permissions::from_mode(0o600)).map_err(texte)?;
    }
    std::fs::rename(&provisoire, chemin).map_err(texte)
}

pub(crate) fn lire_fichier(chemin: &Path) -> Option<FichierPont> {
    serde_json::from_slice(&std::fs::read(chemin).ok()?).ok()
}

/// Lit une ligne (bornée) avec un délai.
async fn lire_ligne<R: tokio::io::AsyncRead + Unpin>(lecteur: R, delai: Duration) -> Result<String, String> {
    let mut lecteur = BufReader::new(lecteur.take(MAX_LIGNE));
    let mut ligne = String::new();
    tokio::time::timeout(delai, lecteur.read_line(&mut ligne))
        .await
        .map_err(|_| "délai dépassé".to_string())?
        .map_err(texte)?;
    if ligne.trim().is_empty() {
        return Err("réponse vide".into());
    }
    Ok(ligne)
}

/// Sert le pont sur `ecoute` : chaque connexion = une requête, une réponse.
pub(crate) async fn servir<F, Fut>(ecoute: TcpListener, jeton: Arc<String>, gestion: F)
where
    F: Fn(Requete) -> Fut + Clone + Send + Sync + 'static,
    Fut: std::future::Future<Output = Result<Value, String>> + Send + 'static,
{
    loop {
        let Ok((flux, _)) = ecoute.accept().await else {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        let (jeton, gestion) = (jeton.clone(), gestion.clone());
        tokio::spawn(async move {
            let (lecture, mut ecriture) = flux.into_split();
            let reponse = match lire_ligne(lecture, Duration::from_secs(10)).await {
                Err(e) => json!({"ok": false, "erreur": e}),
                Ok(ligne) => match serde_json::from_str::<Requete>(&ligne) {
                    Err(_) => json!({"ok": false, "erreur": "requête illisible"}),
                    Ok(r) if !meme_jeton(&r.jeton, &jeton) => json!({"ok": false, "erreur": "jeton refusé"}),
                    Ok(r) => match gestion(r).await {
                        Ok(resultat) => json!({"ok": true, "resultat": resultat}),
                        Err(erreur) => json!({"ok": false, "erreur": erreur}),
                    },
                },
            };
            let _ = ecriture.write_all(format!("{reponse}\n").as_bytes()).await;
            let _ = ecriture.shutdown().await;
        });
    }
}

/// Délai d'attente du service pour une méthode (ouvrir attend le chargement de la page,
/// attendre son délai, etapes toute la suite).
fn delai_pour(methode: &str, params: &Value) -> Duration {
    match methode {
        "ouvrir" | "nouvel_onglet" => Duration::from_secs(45),
        "capture" => Duration::from_secs(35),
        "attendre" => duree_attente(params) + Duration::from_secs(20),
        "etapes" => DUREE_MAX_ETAPES + Duration::from_secs(40),
        _ => Duration::from_secs(25),
    }
}

/// Côté service : appelle le navigateur de l'appli décrit par le fichier `chemin`.
pub(crate) async fn appeler_avec(chemin: &Path, methode: &str, espace: &str, params: Value) -> Result<Value, String> {
    let fichier = lire_fichier(chemin).ok_or_else(|| INDISPONIBLE.to_string())?;
    let flux = tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(("127.0.0.1", fichier.port)))
        .await
        .map_err(|_| INDISPONIBLE.to_string())?
        .map_err(|_| INDISPONIBLE.to_string())?;
    let (lecture, mut ecriture) = flux.into_split();
    let delai = delai_pour(methode, &params);
    let requete = Requete { jeton: fichier.jeton, methode: methode.into(), espace: espace.into(), params };
    let ligne = format!("{}\n", serde_json::to_string(&requete).map_err(texte)?);
    ecriture.write_all(ligne.as_bytes()).await.map_err(|_| INDISPONIBLE.to_string())?;
    let reponse = lire_ligne(lecture, delai)
        .await
        .map_err(|e| format!("le navigateur intégré n'a pas répondu ({e})"))?;
    let valeur: Value = serde_json::from_str(&reponse).map_err(|_| "réponse illisible du navigateur intégré".to_string())?;
    if valeur.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(valeur.get("resultat").cloned().unwrap_or(Value::Null))
    } else {
        Err(valeur.get("erreur").and_then(Value::as_str).unwrap_or("erreur du navigateur intégré").to_string())
    }
}

/// Côté service : crochet du REPL qui sert les appels `navigateur.*` du noyau.
pub(crate) struct HookNavigateur;

#[async_trait]
impl axecode_app::repl::TurnHook for HookNavigateur {
    fn handles(&self, method: &str) -> bool {
        method.starts_with("navigateur.")
    }

    async fn host_call(&self, session: &SessionMeta, method: &str, params: Value) -> Result<Value, String> {
        let methode = method.trim_start_matches("navigateur.");
        let chemin = chemin_fichier().ok_or_else(|| INDISPONIBLE.to_string())?;
        appeler_avec(&chemin, methode, &session.workspace_id, params).await
    }
}

/// Côté appli : ouvre le pont (au démarrage) et écrit le fichier qui le décrit.
pub(crate) fn demarrer_pont(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(chemin) = chemin_fichier() else { return };
        let ecoute = match TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(e) => e,
            Err(err) => {
                tracing::warn!(error = %err, "pont du navigateur intégré indisponible");
                return;
            }
        };
        let (Ok(adresse), Ok(jeton)) = (ecoute.local_addr(), jeton_aleatoire()) else { return };
        let fichier = FichierPont { port: adresse.port(), jeton: jeton.clone(), pid: std::process::id() };
        if let Err(err) = ecrire_fichier(&chemin, &fichier) {
            tracing::warn!(error = %err, "fichier du pont du navigateur non écrit");
            return;
        }
        servir(ecoute, Arc::new(jeton), move |requete: Requete| {
            let app = app.clone();
            async move { traiter(&app, &requete.methode, &requete.espace, requete.params).await }
        })
        .await;
    });
}

fn chaine<'a>(params: &'a Value, cle: &str) -> Result<&'a str, String> {
    params.get(cle).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).ok_or_else(|| format!("paramètre « {cle} » manquant"))
}

/// Appelle une fonction de la bibliothèque de la page et rend sa valeur décodée.
async fn dans_la_page(app: &AppHandle, cle: &str, fonction: &str, arguments: Vec<Value>) -> Result<Value, String> {
    if !etat::lire(cle).ouvert {
        return Err(PAS_OUVERT.into());
    }
    let script = page::appel(fonction, &arguments)?;
    page::decoder(&super::evaluer(app, cle, script, Duration::from_secs(15)).await?)
}

const PAS_OUVERT: &str = "le navigateur intégré n'est pas ouvert : appelez d'abord navigateur.ouvrir(url)";

/// Ajoute l'onglet, l'adresse et le titre courants à une réponse d'action (la page a pu changer).
fn avec_page(mut valeur: Value, cle: &str) -> Value {
    let e = etat::lire(cle);
    if let Some(objet) = valeur.as_object_mut() {
        objet.insert("onglet".into(), json!(e.onglet));
        objet.insert("url".into(), json!(e.url));
        objet.insert("titre".into(), json!(e.titre));
        objet.insert("chargement".into(), json!(e.chargement));
    }
    valeur
}

/// Liste des onglets pour l'agent : id, titre, adresse, actif.
fn onglets_pour_agent(fenetre: &str) -> Value {
    let l = etat::liste(fenetre);
    let onglets: Vec<Value> = l
        .onglets
        .iter()
        .map(|p| json!({"id": p.onglet, "titre": p.titre, "url": p.url, "actif": l.actif.as_deref() == Some(p.onglet.as_str())}))
        .collect();
    json!({"onglets": onglets, "actif": l.actif})
}

/// Paramètre facultatif `onglet` (texte non vide).
fn onglet_vise(params: &Value) -> Option<&str> {
    params.get("onglet").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Côté appli : une requête de l'agent du dossier `espace`. Les actions sur la page visent
/// l'onglet actif, ou `params.onglet` (sans le montrer à l'écran).
async fn traiter(app: &AppHandle, methode: &str, espace: &str, params: Value) -> Result<Value, String> {
    let connues: Vec<String> = app.webview_windows().keys().cloned().collect();
    let fenetre = etat::fenetre_pour(espace, &connues).ok_or_else(|| "aucune fenêtre de l'appli n'est ouverte".to_string())?;
    if methode == "etapes" {
        return executer_etapes(app, &fenetre, &params).await;
    }
    traiter_action(app, &fenetre, methode, params).await
}

/// Actions permises dans `etapes` (suite d'actions en un seul appel, comme `run_steps`).
pub(crate) const ACTIONS_ETAPES: [&str; 7] = ["ouvrir", "lire", "cliquer", "remplir", "touche", "attendre", "trouver"];
/// Nombre maximal d'étapes par appel.
pub(crate) const MAX_ETAPES: usize = 50;
/// Durée maximale d'une suite d'étapes (le service attend un peu plus : `delai_pour`).
const DUREE_MAX_ETAPES: Duration = Duration::from_secs(200);

/// Vérifie la suite d'étapes et rend, pour chacune, son action et ses paramètres
/// (l'onglet commun `params.onglet` s'ajoute aux étapes qui n'en donnent pas).
pub(crate) fn preparer_etapes(params: &Value) -> Result<Vec<(String, Value)>, String> {
    let liste = params
        .get("etapes")
        .and_then(Value::as_array)
        .ok_or_else(|| "paramètre « etapes » manquant (liste d'actions)".to_string())?;
    if liste.is_empty() {
        return Err("aucune étape à faire".into());
    }
    if liste.len() > MAX_ETAPES {
        return Err(format!("trop d'étapes ({}, {MAX_ETAPES} au plus par appel)", liste.len()));
    }
    let onglet = onglet_vise(params).map(str::to_string);
    liste
        .iter()
        .enumerate()
        .map(|(i, etape)| {
            let action = etape.get("action").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if !ACTIONS_ETAPES.contains(&action) {
                return Err(format!(
                    "étape {} : action inconnue « {action} » (permises : {})",
                    i + 1,
                    ACTIONS_ETAPES.join(", ")
                ));
            }
            let mut p = etape.clone();
            if let Some(objet) = p.as_object_mut() {
                objet.remove("action");
                if let Some(o) = &onglet {
                    objet.entry("onglet").or_insert_with(|| json!(o));
                }
            }
            Ok((action.to_string(), p))
        })
        .collect()
}

/// Fait les étapes dans l'ordre, dans l'appli (un seul aller-retour avec le service) ;
/// s'arrête à la première erreur sauf `params.continuer`. `params.lire` (options de
/// lecture) : la page est lue à la fin, même après une erreur.
async fn executer_etapes(app: &AppHandle, fenetre: &str, params: &Value) -> Result<Value, String> {
    let etapes = preparer_etapes(params)?;
    let continuer = params.get("continuer").and_then(Value::as_bool).unwrap_or(false);
    let debut = std::time::Instant::now();
    let mut resultats = Vec::with_capacity(etapes.len());
    for (i, (action, p)) in etapes.iter().enumerate() {
        if debut.elapsed() >= DUREE_MAX_ETAPES {
            resultats.push(json!({"action": action, "ok": false, "erreur": "durée maximale des étapes dépassée", "ms": 0}));
            break;
        }
        // Un chargement lancé par l'étape d'avant se termine avant d'agir sur la page.
        if i > 0 && action != "ouvrir" {
            if let Ok(cle) = super::cle_existante(fenetre, onglet_vise(p)) {
                super::attendre_chargement_apres(&cle, Duration::from_secs(10), Duration::ZERO).await;
            }
        }
        let t = std::time::Instant::now();
        let reponse = traiter_action(app, fenetre, action, p.clone()).await;
        let ms = t.elapsed().as_millis() as u64;
        match reponse {
            Ok(resultat) => resultats.push(json!({"action": action, "ok": true, "resultat": resultat, "ms": ms})),
            Err(erreur) => {
                resultats.push(json!({"action": action, "ok": false, "erreur": erreur, "ms": ms}));
                if !continuer {
                    break;
                }
            }
        }
    }
    let mut sortie = json!({"etapes": resultats, "total": etapes.len()});
    if let Some(options) = params.get("lire").filter(|o| o.is_object()) {
        let mut lecture = json!({"options": options});
        if let Some(o) = onglet_vise(params) {
            lecture["onglet"] = json!(o);
        }
        if let Ok(cle) = super::cle_existante(fenetre, onglet_vise(params)) {
            super::attendre_chargement_apres(&cle, Duration::from_secs(10), Duration::ZERO).await;
        }
        match traiter_action(app, fenetre, "lire", lecture).await {
            Ok(page) => sortie["page"] = page,
            Err(erreur) => sortie["erreur_lecture"] = json!(erreur),
        }
    }
    sortie["ms"] = json!(debut.elapsed().as_millis() as u64);
    Ok(sortie)
}

/// Délai d'attente d'`attendre` (secondes, 0 à 120 ; 10 par défaut).
pub(crate) fn duree_attente(params: &Value) -> Duration {
    let secondes = params.get("timeout").and_then(Value::as_f64).filter(|s| s.is_finite()).unwrap_or(10.0);
    Duration::from_secs_f64(secondes.clamp(0.0, 120.0))
}

/// Une action sur le navigateur de la fenêtre `fenetre`.
async fn traiter_action(app: &AppHandle, fenetre: &str, methode: &str, params: Value) -> Result<Value, String> {
    let fenetre = fenetre.to_string();
    match methode {
        "onglets" => Ok(onglets_pour_agent(&fenetre)),
        "nouvel_onglet" => {
            let url = params.get("url").and_then(Value::as_str);
            super::demander_onglet(app, &fenetre);
            let id = super::nouvel_onglet(app, &fenetre, url, true).await?;
            let cle = etat::cle(&fenetre, &id);
            if url.is_some_and(|u| !u.trim().is_empty()) {
                super::attendre_chargement_apres(&cle, Duration::from_secs(25), super::GRACE_ADRESSE).await;
            }
            Ok(avec_page(json!({"ok": true}), &cle))
        }
        "changer_onglet" => {
            let id = chaine(&params, "id")?;
            super::changer_onglet(app, &fenetre, id).await?;
            super::demander_onglet(app, &fenetre);
            Ok(avec_page(json!({"ok": true}), &etat::cle(&fenetre, id)))
        }
        "fermer_onglet" => {
            super::fermer_onglet(app, &fenetre, chaine(&params, "id")?).await?;
            Ok(onglets_pour_agent(&fenetre))
        }
        "ouvrir" => {
            let url = adresse::normaliser(chaine(&params, "url")?)?;
            let cle = super::cle_onglet(&fenetre, onglet_vise(&params))?;
            if !etat::lire(&cle).ouvert {
                super::assurer_vue(app, &cle, "about:blank").await?;
            }
            etat::diffuser(app, &fenetre);
            super::demander_onglet(app, &fenetre);
            super::aller(app, &cle, &url).await?;
            super::attendre_chargement_apres(&cle, Duration::from_secs(25), super::GRACE_ADRESSE).await;
            Ok(avec_page(json!({"ok": true}), &cle))
        }
        "etat" => serde_json::to_value(etat::lire(&super::cle_existante(&fenetre, onglet_vise(&params))?)).map_err(texte),
        "lire" => {
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            let options = params.get("options").cloned().unwrap_or_else(|| json!({}));
            let mut page = dans_la_page(app, &cle, "lire", vec![options]).await?;
            if let Some(objet) = page.as_object_mut() {
                objet.insert("onglet".into(), json!(etat::separer(&cle).1));
            }
            Ok(page)
        }
        "cliquer" => {
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            let reponse = dans_la_page(app, &cle, "cliquer", vec![json!(chaine(&params, "ref")?)]).await?;
            super::attendre_chargement(&cle, Duration::from_secs(5)).await;
            Ok(avec_page(reponse, &cle))
        }
        "remplir" => {
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            let texte_saisi = params.get("texte").and_then(Value::as_str).unwrap_or("");
            let reponse = dans_la_page(app, &cle, "remplir", vec![json!(chaine(&params, "ref")?), json!(texte_saisi)]).await?;
            Ok(avec_page(reponse, &cle))
        }
        "touche" => {
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            let nom = chaine(&params, "nom")?;
            #[cfg(windows)]
            if let Some([appui, relache]) = capture::evenements_touche(nom) {
                // Vraie touche (évènements « de confiance ») par le protocole de WebView2.
                if capture::cdp(app, &cle, "Input.dispatchKeyEvent", appui).await.is_ok()
                    && capture::cdp(app, &cle, "Input.dispatchKeyEvent", relache).await.is_ok()
                {
                    super::attendre_chargement(&cle, Duration::from_secs(5)).await;
                    return Ok(avec_page(json!({"ok": true}), &cle));
                }
            }
            let reponse = dans_la_page(app, &cle, "touche", vec![json!(nom)]).await?;
            super::attendre_chargement(&cle, Duration::from_secs(5)).await;
            Ok(avec_page(reponse, &cle))
        }
        "trouver" => {
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            dans_la_page(app, &cle, "trouver", vec![json!(chaine(&params, "cible")?)]).await
        }
        "attendre" => {
            // Attente dans l'appli (un seul appel) : la cible est cherchée toutes les 100 ms.
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            let cible = chaine(&params, "cible")?.to_string();
            let (delai, debut) = (duree_attente(&params), std::time::Instant::now());
            loop {
                if !etat::lire(&cle).ouvert {
                    return Err(PAS_OUVERT.into());
                }
                // Page en cours de chargement : on réessaie au tour suivant.
                if let Ok(v) = dans_la_page(app, &cle, "trouver", vec![json!(cible)]).await {
                    if v.get("trouve").and_then(Value::as_bool) == Some(true) {
                        return Ok(avec_page(json!({"trouve": true, "par": v.get("par")}), &cle));
                    }
                }
                if debut.elapsed() >= delai {
                    return Ok(avec_page(json!({"trouve": false}), &cle));
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        "capture" => {
            let chemin = PathBuf::from(chaine(&params, "chemin")?);
            if !chemin.is_absolute() {
                return Err("chemin de capture absolu attendu".into());
            }
            let cle = super::cle_existante(&fenetre, onglet_vise(&params))?;
            if !etat::lire(&cle).ouvert {
                return Err(PAS_OUVERT.into());
            }
            let png = capture::png(app, &cle).await?;
            if let Some(parent) = chemin.parent() {
                std::fs::create_dir_all(parent).map_err(texte)?;
            }
            std::fs::write(&chemin, &png).map_err(|e| format!("{} : {e}", chemin.display()))?;
            Ok(json!({"chemin": chemin.display().to_string(), "octets": png.len(), "onglet": etat::separer(&cle).1}))
        }
        autre => Err(format!("méthode inconnue du navigateur intégré : {autre}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dossier_test(nom: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("axecode-pont-{nom}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn jetons() {
        let (a, b) = (jeton_aleatoire().unwrap(), jeton_aleatoire().unwrap());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(meme_jeton(&a, &a.clone()));
        assert!(!meme_jeton(&a, &b));
        assert!(!meme_jeton("", ""));
        assert!(!meme_jeton(&a, &a[..63]));
    }

    #[cfg(unix)]
    #[test]
    fn fichier_lisible_par_l_utilisateur_seul() {
        use std::os::unix::fs::PermissionsExt;
        let d = dossier_test("droits");
        let chemin = d.join(FICHIER);
        let f = FichierPont { port: 4321, jeton: "x".repeat(64), pid: 7 };
        ecrire_fichier(&chemin, &f).unwrap();
        assert_eq!(lire_fichier(&chemin), Some(f));
        assert_eq!(std::fs::metadata(&chemin).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn aller_retour_et_refus() {
        let d = dossier_test("aller-retour");
        let chemin = d.join(FICHIER);
        // Pas de fichier : message clair.
        assert_eq!(appeler_avec(&chemin, "lire", "/p", json!({})).await.unwrap_err(), INDISPONIBLE);

        let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = ecoute.local_addr().unwrap().port();
        let jeton = jeton_aleatoire().unwrap();
        tokio::spawn(servir(ecoute, Arc::new(jeton.clone()), |r: Requete| async move {
            if r.methode == "echec" {
                return Err("élément e9 introuvable".to_string());
            }
            Ok(json!({"methode": r.methode, "espace": r.espace, "params": r.params}))
        }));
        ecrire_fichier(&chemin, &FichierPont { port, jeton: jeton.clone(), pid: 1 }).unwrap();
        let v = appeler_avec(&chemin, "cliquer", "/p", json!({"ref": "e3"})).await.unwrap();
        assert_eq!(v, json!({"methode": "cliquer", "espace": "/p", "params": {"ref": "e3"}}));
        assert_eq!(appeler_avec(&chemin, "echec", "/p", json!({})).await.unwrap_err(), "élément e9 introuvable");

        // Mauvais jeton : refusé.
        ecrire_fichier(&chemin, &FichierPont { port, jeton: "0".repeat(64), pid: 1 }).unwrap();
        assert_eq!(appeler_avec(&chemin, "lire", "/p", json!({})).await.unwrap_err(), "jeton refusé");

        // Une requête HTTP (page web) n'obtient rien d'utile.
        let mut flux = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        flux.write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await.unwrap();
        let mut reponse = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), flux.read_to_string(&mut reponse)).await;
        assert!(reponse.contains("requête illisible"), "{reponse}");
        assert!(!reponse.contains("HTTP/1.1 200"));

        // Pont fermé (port sans écoute) : message clair.
        let libre = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port_libre = libre.local_addr().unwrap().port();
        drop(libre);
        ecrire_fichier(&chemin, &FichierPont { port: port_libre, jeton, pid: 1 }).unwrap();
        assert_eq!(appeler_avec(&chemin, "lire", "/p", json!({})).await.unwrap_err(), INDISPONIBLE);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn onglet_vise_facultatif() {
        assert_eq!(onglet_vise(&json!({"onglet": " o2 "})), Some("o2"));
        assert_eq!(onglet_vise(&json!({"onglet": ""})), None);
        assert_eq!(onglet_vise(&json!({})), None);
        assert_eq!(delai_pour("nouvel_onglet", &json!({})), Duration::from_secs(45));
    }

    #[test]
    fn onglets_vus_par_l_agent() {
        let f = "axecode-window-test-pont";
        etat::oublier_fenetre(f);
        let a = etat::ajouter(f, "https://exemple.fr/", None, true).unwrap();
        let b = etat::ajouter(f, "", None, false).unwrap();
        assert_eq!(
            onglets_pour_agent(f),
            json!({"onglets": [
                {"id": a, "titre": "", "url": "https://exemple.fr/", "actif": true},
                {"id": b, "titre": "", "url": "", "actif": false},
            ], "actif": a})
        );
        assert_eq!(super::super::cle_onglet(f, None).unwrap(), etat::cle(f, &a));
        assert_eq!(super::super::cle_onglet(f, Some(&b)).unwrap(), etat::cle(f, &b));
        assert!(super::super::cle_onglet(f, Some("o404")).unwrap_err().contains("navigateur.onglets()"));
        etat::oublier_fenetre(f);
    }

    #[test]
    fn etapes_preparees() {
        let p = json!({"onglet": "o2", "etapes": [
            {"action": "ouvrir", "url": "https://exemple.fr"},
            {"action": " remplir ", "ref": "#nom", "texte": "Dupont"},
            {"action": "cliquer", "ref": "Envoyer", "onglet": "o3"},
        ]});
        let e = preparer_etapes(&p).unwrap();
        assert_eq!(e[0], ("ouvrir".to_string(), json!({"url": "https://exemple.fr", "onglet": "o2"})));
        assert_eq!(e[1], ("remplir".to_string(), json!({"ref": "#nom", "texte": "Dupont", "onglet": "o2"})));
        assert_eq!(e[2].1, json!({"ref": "Envoyer", "onglet": "o3"}), "l'onglet d'une étape passe avant le commun");
        assert_eq!(preparer_etapes(&json!({"etapes": [{"action": "lire"}]})).unwrap()[0].1, json!({}));
        assert!(preparer_etapes(&json!({})).unwrap_err().contains("etapes"));
        assert!(preparer_etapes(&json!({"etapes": []})).unwrap_err().contains("aucune"));
        let inconnue = preparer_etapes(&json!({"etapes": [{"action": "lire"}, {"action": "capture"}]})).unwrap_err();
        assert!(inconnue.starts_with("étape 2 : action inconnue « capture »"), "{inconnue}");
        let trop: Vec<Value> = (0..=MAX_ETAPES).map(|_| json!({"action": "lire"})).collect();
        assert!(preparer_etapes(&json!({"etapes": trop})).unwrap_err().contains("trop d'étapes"));
    }

    #[test]
    fn delais_d_attente() {
        assert_eq!(duree_attente(&json!({})), Duration::from_secs(10));
        assert_eq!(duree_attente(&json!({"timeout": 2.5})), Duration::from_millis(2500));
        assert_eq!(duree_attente(&json!({"timeout": -3})), Duration::ZERO);
        assert_eq!(duree_attente(&json!({"timeout": 9999})), Duration::from_secs(120));
        assert_eq!(delai_pour("attendre", &json!({"timeout": 30})), Duration::from_secs(50));
        assert!(delai_pour("etapes", &json!({})) > DUREE_MAX_ETAPES);
        assert_eq!(delai_pour("lire", &json!({})), Duration::from_secs(25));
    }

    #[test]
    fn crochet_du_service() {
        use axecode_app::repl::TurnHook;
        assert!(HookNavigateur.handles("navigateur.lire"));
        assert!(!HookNavigateur.handles("cua.run"));
    }
}
