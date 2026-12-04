//! État partagé des navigateurs et événements vers l'interface. Chaque fenêtre de l'appli
//! a une liste d'onglets (ordre, onglet actif) ; chaque onglet a son état de page et, une
//! fois affiché ou piloté, sa vue web (`vue.rs`). Une page est repérée par sa clé
//! `cle(fenetre, onglet)`. Lisible depuis n'importe quel fil.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

pub(crate) const EVENEMENT_ETAT: &str = "navigateur://etat";
pub(crate) const EVENEMENT_ONGLETS: &str = "navigateur://onglets";
pub(crate) const EVENEMENT_CHOIX: &str = "navigateur://choix";
pub(crate) const EVENEMENT_DEMANDE: &str = "navigateur://demande";
pub(crate) const EVENEMENT_TELECHARGEMENT: &str = "navigateur://telechargement";

/// Nombre d'onglets au plus par fenêtre (une vue web chacun).
pub(crate) const MAX_ONGLETS: usize = 30;

/// Séparateur de la clé d'une page (fenêtre, onglet) : absent des libellés et des ids.
const SEP: char = '\u{1f}';

/// Clé d'une page : fenêtre de l'appli + identifiant de l'onglet.
pub(crate) fn cle(fenetre: &str, onglet: &str) -> String {
    format!("{fenetre}{SEP}{onglet}")
}

/// (fenêtre, onglet) d'une clé.
pub(crate) fn separer(cle: &str) -> (&str, &str) {
    cle.split_once(SEP).unwrap_or((cle, ""))
}

/// Ce que l'interface affiche d'un onglet (barre d'adresse, chargement, Design Mode).
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EtatPage {
    pub(crate) fenetre: String,
    pub(crate) onglet: String,
    pub(crate) ouvert: bool,
    pub(crate) url: String,
    pub(crate) titre: String,
    /// Icône du site (`data:image/…`, bornée), vide si aucune.
    pub(crate) icone: String,
    pub(crate) chargement: bool,
    /// Vrai après le premier chargement fini : la page accepte alors les scripts.
    pub(crate) pret: bool,
    pub(crate) design: bool,
    /// Dernière navigation refusée (schéma interdit), pour un message court.
    pub(crate) refus: Option<String>,
}

/// Les onglets d'une fenêtre, dans l'ordre de la barre.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeOnglets {
    pub(crate) fenetre: String,
    pub(crate) actif: Option<String>,
    pub(crate) onglets: Vec<EtatPage>,
}

/// Ordre et onglet actif d'une fenêtre (logique pure, testée sans appli).
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Onglets {
    pub(crate) ordre: Vec<String>,
    pub(crate) actif: Option<String>,
    compteur: u64,
    /// Dossier dont ces onglets viennent (restauration par dossier).
    pub(crate) espace: String,
}

impl Onglets {
    /// Ajoute un onglet (après `apres` s'il existe, sinon à la fin) et rend son id.
    pub(crate) fn ajouter(&mut self, apres: Option<&str>, activer: bool) -> String {
        self.compteur += 1;
        let id = format!("o{}", self.compteur);
        match apres.and_then(|a| self.ordre.iter().position(|o| o == a)) {
            Some(i) => self.ordre.insert(i + 1, id.clone()),
            None => self.ordre.push(id.clone()),
        }
        if activer || self.actif.is_none() {
            self.actif = Some(id.clone());
        }
        id
    }

    pub(crate) fn contient(&self, id: &str) -> bool {
        self.ordre.iter().any(|o| o == id)
    }

    pub(crate) fn activer(&mut self, id: &str) -> bool {
        let ok = self.contient(id);
        if ok {
            self.actif = Some(id.to_string());
        }
        ok
    }

    /// Retire un onglet ; l'actif fermé passe la main à son voisin de droite, sinon de gauche.
    pub(crate) fn retirer(&mut self, id: &str) -> bool {
        let Some(i) = self.ordre.iter().position(|o| o == id) else { return false };
        self.ordre.remove(i);
        if self.actif.as_deref() == Some(id) {
            self.actif = self.ordre.get(i).or_else(|| self.ordre.last()).cloned();
        }
        true
    }

    /// Onglet voisin de l'actif (`sens` 1 : suivant, -1 : précédent), en boucle.
    pub(crate) fn voisin(&self, sens: i32) -> Option<String> {
        let n = self.ordre.len() as i64;
        if n == 0 {
            return None;
        }
        let i = self.actif.as_ref().and_then(|a| self.ordre.iter().position(|o| o == a)).unwrap_or(0) as i64;
        let j = (i + sens as i64).rem_euclid(n) as usize;
        self.ordre.get(j).cloned()
    }
}

#[derive(Default)]
struct Registre {
    /// Clé (fenêtre, onglet) → état de la page.
    pages: HashMap<String, EtatPage>,
    /// Fenêtre → ses onglets.
    onglets: HashMap<String, Onglets>,
    /// Fenêtre de l'appli → dossier ouvert dedans (pour l'agent de ce dossier).
    espaces: HashMap<String, String>,
    /// Téléchargements en cours : URL → fichier choisi.
    telechargements: HashMap<String, PathBuf>,
}

fn registre() -> &'static Mutex<Registre> {
    static R: OnceLock<Mutex<Registre>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(Registre::default()))
}

fn avec<T>(f: impl FnOnce(&mut Registre) -> T) -> T {
    let mut garde = registre().lock().unwrap_or_else(|e| e.into_inner());
    f(&mut garde)
}

fn page_neuve(fenetre: &str, onglet: &str) -> EtatPage {
    EtatPage { fenetre: fenetre.into(), onglet: onglet.into(), ..Default::default() }
}

fn liste_de(r: &Registre, fenetre: &str) -> ListeOnglets {
    let o = r.onglets.get(fenetre).cloned().unwrap_or_default();
    ListeOnglets {
        fenetre: fenetre.into(),
        actif: o.actif.clone(),
        onglets: o.ordre.iter().map(|id| r.pages.get(&cle(fenetre, id)).cloned().unwrap_or_else(|| page_neuve(fenetre, id))).collect(),
    }
}

/// État d'une page (clé `cle(fenetre, onglet)`).
pub(crate) fn lire(cle_page: &str) -> EtatPage {
    let (fenetre, onglet) = separer(cle_page);
    avec(|r| r.pages.get(cle_page).cloned()).unwrap_or_else(|| page_neuve(fenetre, onglet))
}

/// Les onglets d'une fenêtre (ordre de la barre).
pub(crate) fn liste(fenetre: &str) -> ListeOnglets {
    avec(|r| liste_de(r, fenetre))
}

/// Onglet actif d'une fenêtre, s'il y en a un.
pub(crate) fn actif(fenetre: &str) -> Option<String> {
    avec(|r| r.onglets.get(fenetre).and_then(|o| o.actif.clone()))
}

pub(crate) fn existe(fenetre: &str, onglet: &str) -> bool {
    avec(|r| r.onglets.get(fenetre).is_some_and(|o| o.contient(onglet)))
}

/// Diffuse la liste des onglets d'une fenêtre (barre d'onglets de l'interface).
pub(crate) fn diffuser(app: &AppHandle, fenetre: &str) -> ListeOnglets {
    let l = liste(fenetre);
    let _ = app.emit(EVENEMENT_ONGLETS, &l);
    l
}

/// Modifie l'état d'une page puis le diffuse (l'interface filtre sur `fenetre`).
pub(crate) fn changer(app: &AppHandle, cle_page: &str, f: impl FnOnce(&mut EtatPage)) -> EtatPage {
    let (fenetre, onglet) = separer(cle_page);
    let etat = avec(|r| {
        let page = r.pages.entry(cle_page.to_string()).or_insert_with(|| page_neuve(fenetre, onglet));
        f(page);
        page.clone()
    });
    let _ = app.emit(EVENEMENT_ETAT, &etat);
    etat
}

/// Nouvel onglet dans `fenetre` (adresse `url`, vue pas encore créée) ; rend son id, ou
/// une erreur au-delà de `MAX_ONGLETS`.
pub(crate) fn ajouter(fenetre: &str, url: &str, apres: Option<&str>, activer: bool) -> Result<String, String> {
    avec(|r| {
        let espace = r.espaces.get(fenetre).cloned().unwrap_or_default();
        let o = r.onglets.entry(fenetre.to_string()).or_default();
        if o.espace.is_empty() {
            o.espace = espace;
        }
        if o.ordre.len() >= MAX_ONGLETS {
            return Err(format!("{MAX_ONGLETS} onglets au plus : fermez-en un"));
        }
        let id = o.ajouter(apres, activer);
        r.pages.insert(cle(fenetre, &id), EtatPage { url: url.into(), ..page_neuve(fenetre, &id) });
        Ok(id)
    })
}

/// Onglet actif de la fenêtre, créé (vide) s'il n'y en a aucun.
pub(crate) fn actif_ou_cree(fenetre: &str) -> Result<String, String> {
    match actif(fenetre) {
        Some(id) => Ok(id),
        None => ajouter(fenetre, "", None, true),
    }
}

pub(crate) fn activer(fenetre: &str, onglet: &str) -> Result<(), String> {
    avec(|r| r.onglets.get_mut(fenetre).is_some_and(|o| o.activer(onglet)))
        .then_some(())
        .ok_or_else(|| introuvable(onglet))
}

/// Retire un onglet (son état compris) ; rend vrai s'il existait.
pub(crate) fn retirer(fenetre: &str, onglet: &str) -> bool {
    avec(|r| {
        r.pages.remove(&cle(fenetre, onglet));
        r.onglets.get_mut(fenetre).is_some_and(|o| o.retirer(onglet))
    })
}

pub(crate) fn voisin(fenetre: &str, sens: i32) -> Option<String> {
    avec(|r| r.onglets.get(fenetre).and_then(|o| o.voisin(sens)))
}

pub(crate) fn introuvable(onglet: &str) -> String {
    format!("onglet « {onglet} » introuvable : voir navigateur.onglets()")
}

/// Onglets d'un dossier rouverts dans `fenetre` (adresses seulement). Si la fenêtre a
/// déjà les onglets de ce dossier, rien ne change et `None` est rendu ; sinon les
/// anciens onglets sont retirés et leurs clés rendues (leurs vues sont à détruire).
pub(crate) fn restaurer(fenetre: &str, espace: &str, urls: &[String], actif: usize) -> Option<Vec<String>> {
    avec(|r| {
        let deja = r.onglets.get(fenetre).is_some_and(|o| !o.ordre.is_empty() && meme_dossier(&o.espace, espace));
        if deja {
            return None;
        }
        let anciens: Vec<String> = r.onglets.remove(fenetre).map(|o| o.ordre).unwrap_or_default();
        let cles: Vec<String> = anciens.iter().map(|id| cle(fenetre, id)).collect();
        for c in &cles {
            r.pages.remove(c);
        }
        let mut o = Onglets { espace: espace.to_string(), ..Default::default() };
        let mut ids = Vec::new();
        for url in urls.iter().filter(|u| !u.trim().is_empty()).take(MAX_ONGLETS) {
            let id = o.ajouter(None, false);
            r.pages.insert(cle(fenetre, &id), EtatPage { url: url.clone(), ..page_neuve(fenetre, &id) });
            ids.push(id);
        }
        if let Some(id) = ids.get(actif.min(ids.len().saturating_sub(1))) {
            o.actif = Some(id.clone());
        }
        r.onglets.insert(fenetre.to_string(), o);
        Some(cles)
    })
}

/// Vue créée : page neuve (pas encore prête), ouverte.
pub(crate) fn vue_creee(app: &AppHandle, cle_page: &str, url: &str) -> EtatPage {
    let icone = lire(cle_page).icone;
    changer(app, cle_page, |e| {
        let (fenetre, onglet) = (e.fenetre.clone(), e.onglet.clone());
        *e = EtatPage { ouvert: true, url: url.into(), chargement: true, icone, ..page_neuve(&fenetre, &onglet) };
    })
}

/// Vue fermée : on garde l'adresse, le titre et l'icône pour une réouverture.
pub(crate) fn vue_fermee(app: &AppHandle, cle_page: &str) -> EtatPage {
    changer(app, cle_page, |e| {
        e.ouvert = false;
        e.chargement = false;
        e.pret = false;
        e.design = false;
    })
}

pub(crate) fn page_chargee(app: &AppHandle, cle_page: &str, fini: bool, url: String) {
    changer(app, cle_page, |e| {
        e.chargement = !fini;
        if fini {
            e.pret = true;
        } else {
            e.refus = None;
            if !url.is_empty() && !meme_site(&e.url, &url) {
                e.icone.clear();
            }
        }
        if !url.is_empty() {
            e.url = url;
        }
    });
}

/// Même origine (schéma + hôte + port) : l'icône du site reste valable.
pub(crate) fn meme_site(a: &str, b: &str) -> bool {
    let origine = |u: &str| -> Option<String> {
        let (schema, reste) = u.split_once("://")?;
        Some(format!("{}://{}", schema.to_lowercase(), reste.split(['/', '?', '#']).next().unwrap_or("").to_lowercase()))
    };
    matches!((origine(a), origine(b)), (Some(x), Some(y)) if x == y)
}

pub(crate) fn titre(app: &AppHandle, cle_page: &str, titre: String) {
    changer(app, cle_page, |e| e.titre = titre.chars().take(300).collect());
}

/// Icône lue dans la page : gardée seulement si c'est une petite image en `data:`.
pub(crate) fn icone_valide(icone: &str) -> bool {
    const TYPES: [&str; 7] = ["png", "x-icon", "vnd.microsoft.icon", "svg+xml", "gif", "jpeg", "webp"];
    let Some(reste) = icone.strip_prefix("data:image/") else { return false };
    let Some((genre, donnees)) = reste.split_once(";base64,") else { return false };
    icone.len() <= 90_000
        && TYPES.contains(&genre)
        && !donnees.is_empty()
        && donnees.bytes().all(|o| o.is_ascii_alphanumeric() || matches!(o, b'+' | b'/' | b'='))
}

pub(crate) fn icone(app: &AppHandle, cle_page: &str, icone: String) {
    if icone_valide(&icone) && lire(cle_page).icone != icone {
        changer(app, cle_page, |e| e.icone = icone);
    }
}

pub(crate) fn refus(app: &AppHandle, cle_page: &str, url: &str) {
    let court: String = url.chars().take(120).collect();
    changer(app, cle_page, |e| e.refus = Some(court));
}

pub(crate) fn noter_espace(fenetre: &str, espace: &str) {
    let espace = espace.trim();
    if espace.is_empty() {
        return;
    }
    avec(|r| r.espaces.insert(fenetre.to_string(), espace.to_string()));
}

/// Fenêtre fermée : ses onglets et leurs états disparaissent.
pub(crate) fn oublier_fenetre(fenetre: &str) {
    avec(|r| {
        r.espaces.remove(fenetre);
        r.onglets.remove(fenetre);
        r.pages.retain(|c, _| separer(c).0 != fenetre);
    });
}

/// Compare deux chemins de dossier (séparateurs et casse sous Windows ignorés).
pub(crate) fn meme_dossier(a: &str, b: &str) -> bool {
    let propre = |s: &str| {
        let s = s.trim().replace('\\', "/");
        let s = s.trim_start_matches("//?/").trim_end_matches('/').to_string();
        if cfg!(windows) || s.chars().nth(1) == Some(':') { s.to_lowercase() } else { s }
    };
    !a.trim().is_empty() && propre(a) == propre(b)
}

/// Fenêtre de l'appli à utiliser pour l'agent d'un dossier : celle qui a ce dossier,
/// sinon une fenêtre qui a déjà un navigateur ouvert, sinon la première connue.
pub(crate) fn fenetre_pour(espace: &str, connues: &[String]) -> Option<String> {
    avec(|r| {
        let mut parmi: Vec<&String> = connues.iter().collect();
        parmi.sort();
        parmi
            .iter()
            .find(|f| r.espaces.get(f.as_str()).is_some_and(|e| meme_dossier(e, espace)))
            .or_else(|| parmi.iter().find(|f| r.pages.values().any(|p| p.ouvert && &p.fenetre == **f)))
            .or_else(|| parmi.iter().find(|f| f.as_str() == "main"))
            .or_else(|| parmi.first())
            .map(|f| f.to_string())
    })
}

fn charge_telechargement(cle_page: &str, chemin: Option<&Path>, fini: bool, ok: bool) -> serde_json::Value {
    let (fenetre, onglet) = separer(cle_page);
    serde_json::json!({
        "fenetre": fenetre,
        "onglet": onglet,
        "fichier": chemin.map(|c| c.display().to_string()).unwrap_or_default(),
        "fini": fini,
        "ok": ok,
    })
}

pub(crate) fn telechargement_commence(app: &AppHandle, cle_page: &str, url: &str, chemin: &Path) {
    avec(|r| r.telechargements.insert(url.to_string(), chemin.to_path_buf()));
    let _ = app.emit(EVENEMENT_TELECHARGEMENT, charge_telechargement(cle_page, Some(chemin), false, true));
}

pub(crate) fn telechargement_fini(app: &AppHandle, cle_page: &str, url: &str, chemin: Option<PathBuf>, ok: bool) {
    let prevu = avec(|r| r.telechargements.remove(url));
    let chemin = chemin.filter(|c| !c.as_os_str().is_empty()).or(prevu);
    let _ = app.emit(EVENEMENT_TELECHARGEMENT, charge_telechargement(cle_page, chemin.as_deref(), true, ok));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dossiers_compares_sans_casse_ni_separateurs_sous_windows() {
        assert!(meme_dossier("C:\\Users\\Sav\\projet", "c:/users/sav/projet/"));
        assert!(meme_dossier("\\\\?\\C:\\a", "C:/a"));
        assert!(meme_dossier("/home/a/projet/", "/home/a/projet"));
        assert!(!meme_dossier("", ""));
        assert!(!meme_dossier("/home/a/p1", "/home/a/p2"));
    }

    #[test]
    fn choix_de_la_fenetre() {
        noter_espace("axecode-window-test-1", "/srv/projet-a");
        noter_espace("axecode-window-test-2", "/srv/projet-b");
        let connues = vec!["axecode-window-test-1".to_string(), "axecode-window-test-2".to_string()];
        assert_eq!(fenetre_pour("/srv/projet-b/", &connues).as_deref(), Some("axecode-window-test-2"));
        assert_eq!(fenetre_pour("/ailleurs", &connues).as_deref(), Some("axecode-window-test-1"));
        assert_eq!(fenetre_pour("/ailleurs", &[]), None);
        oublier_fenetre("axecode-window-test-1");
        oublier_fenetre("axecode-window-test-2");
    }

    #[test]
    fn cles_des_pages() {
        let c = cle("main", "o3");
        assert_eq!(separer(&c), ("main", "o3"));
        assert_eq!(separer("main"), ("main", ""));
        assert_eq!(lire(&cle("fenetre-inconnue", "o9")).onglet, "o9");
    }

    #[test]
    fn ordre_des_onglets() {
        let mut o = Onglets::default();
        let a = o.ajouter(None, false);
        assert_eq!(o.actif.as_deref(), Some(a.as_str()), "le premier devient actif");
        let b = o.ajouter(None, true);
        let c = o.ajouter(Some(&a), false);
        assert_eq!(o.ordre, vec![a.clone(), c.clone(), b.clone()], "lien ouvert : juste après la page d'origine");
        assert_eq!(o.actif.as_deref(), Some(b.as_str()));
        assert_eq!(o.voisin(1).as_deref(), Some(a.as_str()), "suivant en boucle");
        assert_eq!(o.voisin(-1).as_deref(), Some(c.as_str()));
        assert!(o.activer(&c));
        assert!(!o.activer("o99"));
        assert!(o.retirer(&c));
        assert_eq!(o.actif.as_deref(), Some(b.as_str()), "l'actif fermé passe la main à droite");
        assert!(o.retirer(&b));
        assert_eq!(o.actif.as_deref(), Some(a.as_str()), "puis à gauche");
        assert!(o.retirer(&a));
        assert_eq!(o.actif, None);
        assert_eq!(o.voisin(1), None);
        assert!(!o.retirer(&a));
        assert_ne!(o.ajouter(None, true), a, "un id n'est jamais réutilisé");
    }

    #[test]
    fn registre_des_onglets_et_restauration() {
        let f = "axecode-window-test-onglets";
        oublier_fenetre(f);
        let premier = actif_ou_cree(f).unwrap();
        assert_eq!(actif_ou_cree(f).unwrap(), premier, "pas de doublon");
        let second = ajouter(f, "https://exemple.fr/", None, true).unwrap();
        assert_eq!(liste(f).actif.as_deref(), Some(second.as_str()));
        assert_eq!(lire(&cle(f, &second)).url, "https://exemple.fr/");
        assert_eq!(voisin(f, 1).as_deref(), Some(premier.as_str()));
        activer(f, &premier).unwrap();
        assert!(activer(f, "o404").unwrap_err().contains("introuvable"));
        assert!(retirer(f, &premier));
        assert_eq!(actif(f).as_deref(), Some(second.as_str()));

        // Un autre dossier dans la même fenêtre : ses onglets remplacent les anciens.
        let urls = vec!["http://localhost:5173/".to_string(), String::new(), "https://docs.rs/".to_string()];
        let retires = restaurer(f, "/srv/b", &urls, 1).expect("remplacés");
        assert_eq!(retires, vec![cle(f, &second)]);
        let l = liste(f);
        assert_eq!(l.onglets.iter().map(|p| p.url.as_str()).collect::<Vec<_>>(), ["http://localhost:5173/", "https://docs.rs/"]);
        assert_eq!(l.actif.as_deref(), Some(l.onglets[1].onglet.as_str()));
        assert!(l.onglets.iter().all(|p| !p.ouvert), "vues créées à l'affichage seulement");
        // Même dossier (interface rechargée) : rien ne change.
        assert_eq!(restaurer(f, "/srv/b/", &[], 0), None);
        assert_eq!(liste(f).onglets.len(), 2);
        // Borne.
        for _ in 0..MAX_ONGLETS {
            let _ = ajouter(f, "", None, false);
        }
        assert!(ajouter(f, "", None, false).is_err());
        assert_eq!(liste(f).onglets.len(), MAX_ONGLETS);
        oublier_fenetre(f);
        assert!(liste(f).onglets.is_empty());
    }

    #[test]
    fn icones_et_sites() {
        assert!(icone_valide("data:image/png;base64,iVBORw0KGgo="));
        assert!(icone_valide("data:image/svg+xml;base64,PHN2Zz4="));
        assert!(!icone_valide("https://exemple.fr/favicon.ico"));
        assert!(!icone_valide("data:text/html;base64,PGI+"));
        assert!(!icone_valide("data:image/png;base64,abc\"><script>"));
        assert!(!icone_valide(&format!("data:image/png;base64,{}", "A".repeat(100_000))));
        assert!(meme_site("https://Exemple.fr/a?b", "https://exemple.fr/c"));
        assert!(!meme_site("https://exemple.fr/", "http://exemple.fr/"));
        assert!(!meme_site("about:blank", "about:blank"));
    }
}
