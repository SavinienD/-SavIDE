//! État partagé des navigateurs et événements vers l'interface. Un navigateur par dossier
//! (17/12/2026) : dans chaque fenêtre de l'appli, chaque dossier a SA liste d'onglets (ordre,
//! onglet actif) ; chaque onglet a son état de page et, une fois affiché ou piloté, sa vue web
//! (`vue.rs`). Changer de dossier cache les vues de l'ancien (elles gardent leur page) et
//! montre celles du nouveau ; un dossier fermé (ou sorti des `MAX_DOSSIERS_VIVANTS` derniers
//! affichés) perd ses vues mais garde ses adresses.
//!
//! Identifiant d'une vue (stable, documenté pour le pilotage) : `cle(fenetre, onglet)`. Les ids
//! d'onglet (« o1 », « o2 »…) ne sont jamais réutilisés dans une fenêtre, tous dossiers
//! confondus : un onglet appartient à UN dossier toute sa vie (`EtatPage::espace`), sa clé ne
//! change pas quand on change de dossier. Une « cible » (`cible(fenetre, dossier)`) désigne le
//! navigateur d'un dossier précis (l'agent de ce dossier, même si la fenêtre en montre un
//! autre) ; un simple nom de fenêtre désigne le navigateur du dossier affiché dedans. Toutes
//! les fonctions qui prennent `fenetre` acceptent l'un ou l'autre. Lisible depuis n'importe
//! quel fil.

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

/// Nombre d'onglets au plus par navigateur (dossier) ; une vue web chacun.
pub(crate) const MAX_ONGLETS: usize = 30;

/// Dossiers d'une fenêtre dont les vues restent vivantes (cachées) : au-delà, celles du
/// dossier affiché le moins récemment sont détruites (ses adresses restent, rechargées au retour).
pub(crate) const MAX_DOSSIERS_VIVANTS: usize = 6;

/// Séparateur de la clé d'une page (fenêtre, onglet) : absent des libellés et des ids.
const SEP: char = '\u{1f}';

/// Séparateur d'une cible (fenêtre, dossier) : absent des libellés de fenêtre.
const SEP_DOSSIER: char = '\u{1e}';

/// Clé d'une page (identifiant de sa vue) : fenêtre de l'appli + identifiant de l'onglet.
/// `fenetre` peut être une cible : seule la fenêtre compte.
pub(crate) fn cle(fenetre: &str, onglet: &str) -> String {
    format!("{}{SEP}{onglet}", decouper(fenetre).0)
}

/// Cible : le navigateur du dossier `espace` dans la fenêtre `fenetre`.
pub(crate) fn cible(fenetre: &str, espace: &str) -> String {
    format!("{}{SEP_DOSSIER}{espace}", decouper(fenetre).0)
}

/// (fenêtre, dossier visé s'il est donné) d'une cible ou d'un nom de fenêtre.
pub(crate) fn decouper(cible: &str) -> (&str, Option<&str>) {
    match cible.split_once(SEP_DOSSIER) {
        Some((f, e)) => (f, Some(e)),
        None => (cible, None),
    }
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
    /// Dossier dont l'onglet fait partie (vide : inconnu).
    pub(crate) espace: String,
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
    /// Dossier de ce navigateur : l'interface ignore la liste d'un autre dossier.
    pub(crate) espace: String,
    pub(crate) actif: Option<String>,
    pub(crate) onglets: Vec<EtatPage>,
}

/// Ordre et onglet actif du navigateur d'un dossier (logique pure, testée sans appli).
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Onglets {
    pub(crate) ordre: Vec<String>,
    pub(crate) actif: Option<String>,
    compteur: u64,
    /// Dossier de ces onglets (tel que donné la première fois).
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
    /// Navigateur (`cle_nav(fenêtre, dossier)`) → ses onglets.
    onglets: HashMap<String, Onglets>,
    /// Fenêtre de l'appli → dossier affiché dedans.
    espaces: HashMap<String, String>,
    /// Fenêtre → dernier numéro d'onglet donné (ids jamais réutilisés dans la fenêtre).
    compteurs: HashMap<String, u64>,
    /// Fenêtre → navigateurs, du moins au plus récemment affiché.
    recents: HashMap<String, Vec<String>>,
    /// Téléchargements en cours : URL → fichier choisi.
    telechargements: HashMap<String, PathBuf>,
}

/// Chemin de dossier comparable (séparateurs, préfixe \\?\, casse sous Windows).
fn norme(espace: &str) -> String {
    let s = espace.trim().replace('\\', "/");
    let s = s.trim_start_matches("//?/").trim_end_matches('/').to_string();
    if cfg!(windows) || s.chars().nth(1) == Some(':') { s.to_lowercase() } else { s }
}

/// Clé interne du navigateur d'un dossier dans une fenêtre.
fn cle_nav(fenetre: &str, espace: &str) -> String {
    format!("{fenetre}{SEP_DOSSIER}{}", norme(espace))
}

/// (fenêtre, dossier, clé du navigateur) d'une cible ; sans dossier : celui affiché.
fn resoudre(r: &Registre, cible: &str) -> (String, String, String) {
    let (fenetre, espace) = decouper(cible);
    let espace = espace.map(str::to_string).or_else(|| r.espaces.get(fenetre).cloned()).unwrap_or_default();
    let nav = cle_nav(fenetre, &espace);
    (fenetre.to_string(), espace, nav)
}

/// Ajoute un onglet au navigateur `nav` de `fenetre` avec un id neuf pour la fenêtre.
fn ajouter_dans(r: &mut Registre, fenetre: &str, nav: &str, apres: Option<&str>, activer: bool) -> String {
    let dernier = r.compteurs.entry(fenetre.to_string()).or_insert(0);
    let o = r.onglets.entry(nav.to_string()).or_default();
    o.compteur = o.compteur.max(*dernier);
    let id = o.ajouter(apres, activer);
    *dernier = o.compteur;
    id
}

/// Le navigateur `nav` de `fenetre` vient d'être affiché : il passe en tête des récents ;
/// rend les navigateurs de trop (les plus anciens), dont les vues sont à détruire.
fn noter_recent(r: &mut Registre, fenetre: &str, nav: &str) -> Vec<String> {
    let liste = r.recents.entry(fenetre.to_string()).or_default();
    liste.retain(|n| n != nav);
    liste.push(nav.to_string());
    let trop = liste.len().saturating_sub(MAX_DOSSIERS_VIVANTS);
    liste.drain(..trop).collect()
}

/// Clés des pages d'un navigateur (dans l'ordre de sa barre).
fn cles_de_nav(r: &Registre, fenetre: &str, nav: &str) -> Vec<String> {
    r.onglets.get(nav).map(|o| o.ordre.iter().map(|id| cle(fenetre, id)).collect()).unwrap_or_default()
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

fn liste_de(r: &Registre, cible: &str) -> ListeOnglets {
    let (fenetre, espace, nav) = resoudre(r, cible);
    let o = r.onglets.get(&nav).cloned().unwrap_or_default();
    ListeOnglets {
        espace: if o.espace.is_empty() { espace } else { o.espace.clone() },
        actif: o.actif.clone(),
        onglets: o.ordre.iter().map(|id| r.pages.get(&cle(&fenetre, id)).cloned().unwrap_or_else(|| page_neuve(&fenetre, id))).collect(),
        fenetre,
    }
}

/// État d'une page (clé `cle(fenetre, onglet)`).
pub(crate) fn lire(cle_page: &str) -> EtatPage {
    let (fenetre, onglet) = separer(cle_page);
    avec(|r| r.pages.get(cle_page).cloned()).unwrap_or_else(|| page_neuve(fenetre, onglet))
}

/// Les onglets d'un navigateur (ordre de la barre).
pub(crate) fn liste(fenetre: &str) -> ListeOnglets {
    avec(|r| liste_de(r, fenetre))
}

/// Onglet actif d'un navigateur, s'il y en a un.
pub(crate) fn actif(fenetre: &str) -> Option<String> {
    avec(|r| {
        let nav = resoudre(r, fenetre).2;
        r.onglets.get(&nav).and_then(|o| o.actif.clone())
    })
}

/// L'onglet existe dans ce navigateur (pas dans celui d'un autre dossier).
pub(crate) fn existe(fenetre: &str, onglet: &str) -> bool {
    avec(|r| {
        let nav = resoudre(r, fenetre).2;
        r.onglets.get(&nav).is_some_and(|o| o.contient(onglet))
    })
}

/// Clés des pages d'un navigateur (identifiants de leurs vues).
pub(crate) fn cles_du_navigateur(fenetre: &str) -> Vec<String> {
    avec(|r| {
        let (f, _, nav) = resoudre(r, fenetre);
        cles_de_nav(r, &f, &nav)
    })
}

/// Cible du navigateur dont fait partie la page `cle_page` (son dossier, s'il est connu).
pub(crate) fn cible_de_page(cle_page: &str) -> String {
    let (fenetre, _) = separer(cle_page);
    let espace = avec(|r| r.pages.get(cle_page).map(|p| p.espace.clone())).unwrap_or_default();
    if espace.is_empty() { fenetre.to_string() } else { cible(fenetre, &espace) }
}

/// Le navigateur visé est celui du dossier affiché dans sa fenêtre (dossier inconnu : oui).
pub(crate) fn est_affiche(fenetre: &str) -> bool {
    avec(|r| {
        let (f, espace) = decouper(fenetre);
        match (espace, r.espaces.get(f)) {
            (Some(e), Some(courant)) => norme(e) == norme(courant),
            _ => true,
        }
    })
}

/// Diffuse la liste des onglets d'un navigateur (barre d'onglets de l'interface, qui
/// ignore celle d'un autre dossier que le sien).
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

/// Nouvel onglet dans le navigateur `fenetre` (adresse `url`, vue pas encore créée) ; rend
/// son id, ou une erreur au-delà de `MAX_ONGLETS`.
pub(crate) fn ajouter(fenetre: &str, url: &str, apres: Option<&str>, activer: bool) -> Result<String, String> {
    avec(|r| {
        let (f, espace, nav) = resoudre(r, fenetre);
        let o = r.onglets.entry(nav.clone()).or_default();
        if o.espace.is_empty() {
            o.espace = espace;
        }
        let espace = o.espace.clone();
        if o.ordre.len() >= MAX_ONGLETS {
            return Err(format!("{MAX_ONGLETS} onglets au plus : fermez-en un"));
        }
        let id = ajouter_dans(r, &f, &nav, apres, activer);
        r.pages.insert(cle(&f, &id), EtatPage { url: url.into(), espace, ..page_neuve(&f, &id) });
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
    avec(|r| {
        let nav = resoudre(r, fenetre).2;
        r.onglets.get_mut(&nav).is_some_and(|o| o.activer(onglet))
    })
    .then_some(())
    .ok_or_else(|| introuvable(onglet))
}

/// Retire un onglet de ce navigateur (son état compris) ; rend vrai s'il existait.
pub(crate) fn retirer(fenetre: &str, onglet: &str) -> bool {
    avec(|r| {
        let (f, _, nav) = resoudre(r, fenetre);
        let ok = r.onglets.get_mut(&nav).is_some_and(|o| o.retirer(onglet));
        if ok {
            r.pages.remove(&cle(&f, onglet));
        }
        ok
    })
}

pub(crate) fn voisin(fenetre: &str, sens: i32) -> Option<String> {
    avec(|r| {
        let nav = resoudre(r, fenetre).2;
        r.onglets.get(&nav).and_then(|o| o.voisin(sens))
    })
}

pub(crate) fn introuvable(onglet: &str) -> String {
    format!("onglet « {onglet} » introuvable : voir navigateur.onglets()")
}

/// Ce que l'affichage d'un dossier demande aux vues (`restaurer`).
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Bascule {
    /// Vues du dossier quitté : à cacher (elles gardent leur page).
    pub(crate) cacher: Vec<String>,
    /// Vues des dossiers sortis des `MAX_DOSSIERS_VIVANTS` derniers affichés : à détruire.
    pub(crate) detruire: Vec<String>,
}

/// Le dossier `espace` est affiché dans `fenetre`. Son navigateur reprend tel quel s'il
/// existe déjà (vues vivantes, pages intactes) ; sinon ses onglets gardés sont rouverts
/// (adresses seulement, vues créées à l'affichage). Le navigateur du dossier quitté reste,
/// caché.
pub(crate) fn restaurer(fenetre: &str, espace: &str, urls: &[String], actif: usize) -> Bascule {
    let fenetre = decouper(fenetre).0;
    avec(|r| {
        let quitte = r.espaces.get(fenetre).filter(|e| norme(e) != norme(espace)).map(|e| cle_nav(fenetre, e));
        if !espace.trim().is_empty() {
            r.espaces.insert(fenetre.to_string(), espace.trim().to_string());
        }
        let nav = cle_nav(fenetre, espace);
        let vide = r.onglets.get(&nav).is_none_or(|o| o.ordre.is_empty());
        if vide {
            let o = r.onglets.entry(nav.clone()).or_default();
            o.espace = espace.trim().to_string();
            let mut ids = Vec::new();
            for url in urls.iter().filter(|u| !u.trim().is_empty()).take(MAX_ONGLETS) {
                let id = ajouter_dans(r, fenetre, &nav, None, false);
                r.pages.insert(cle(fenetre, &id), EtatPage { url: url.clone(), espace: espace.trim().to_string(), ..page_neuve(fenetre, &id) });
                ids.push(id);
            }
            if let Some(id) = ids.get(actif.min(ids.len().saturating_sub(1))) {
                if let Some(o) = r.onglets.get_mut(&nav) {
                    o.actif = Some(id.clone());
                }
            }
        }
        let cacher = quitte.map(|q| cles_de_nav(r, fenetre, &q)).unwrap_or_default();
        let detruire = noter_recent(r, fenetre, &nav).iter().flat_map(|n| cles_de_nav(r, fenetre, n)).collect();
        Bascule { cacher, detruire }
    })
}

/// Dossier fermé : son navigateur disparaît (onglets et états) ; rend les clés de ses vues.
pub(crate) fn fermer_dossier(fenetre: &str, espace: &str) -> Vec<String> {
    let fenetre = decouper(fenetre).0;
    avec(|r| {
        let nav = cle_nav(fenetre, espace);
        let cles = cles_de_nav(r, fenetre, &nav);
        for c in &cles {
            r.pages.remove(c);
        }
        r.onglets.remove(&nav);
        if let Some(l) = r.recents.get_mut(fenetre) {
            l.retain(|n| n != &nav);
        }
        cles
    })
}

/// Vue créée : page neuve (pas encore prête), ouverte (son dossier ne change pas).
pub(crate) fn vue_creee(app: &AppHandle, cle_page: &str, url: &str) -> EtatPage {
    let icone = lire(cle_page).icone;
    changer(app, cle_page, |e| {
        let (fenetre, onglet, espace) = (e.fenetre.clone(), e.onglet.clone(), e.espace.clone());
        *e = EtatPage { ouvert: true, url: url.into(), chargement: true, icone, espace, ..page_neuve(&fenetre, &onglet) };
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

/// Note le dossier affiché dans la fenêtre s'il n'est pas encore connu (le changement de
/// dossier passe par `restaurer`).
pub(crate) fn noter_espace(fenetre: &str, espace: &str) {
    let espace = espace.trim();
    if espace.is_empty() {
        return;
    }
    avec(|r| {
        r.espaces.entry(fenetre.to_string()).or_insert_with(|| espace.to_string());
    });
}

/// Fenêtre fermée : ses navigateurs, onglets et leurs états disparaissent.
pub(crate) fn oublier_fenetre(fenetre: &str) {
    let prefixe = format!("{fenetre}{SEP_DOSSIER}");
    avec(|r| {
        r.espaces.remove(fenetre);
        r.compteurs.remove(fenetre);
        r.recents.remove(fenetre);
        r.onglets.retain(|n, _| !n.starts_with(&prefixe));
        r.pages.retain(|c, _| separer(c).0 != fenetre);
    });
}

/// Compare deux chemins de dossier (séparateurs et casse sous Windows ignorés).
pub(crate) fn meme_dossier(a: &str, b: &str) -> bool {
    !a.trim().is_empty() && norme(a) == norme(b)
}

/// Navigateur de l'agent d'un dossier : la cible `cible(fenêtre, dossier)` dans la fenêtre
/// qui affiche ce dossier, sinon dans celle qui a déjà son navigateur, sinon dans une
/// fenêtre qui a un navigateur ouvert, sinon la première connue (le navigateur du dossier y
/// est créé, caché tant que le dossier n'est pas affiché). Agent sans dossier : le
/// navigateur du dossier affiché.
pub(crate) fn fenetre_pour(espace: &str, connues: &[String]) -> Option<String> {
    avec(|r| {
        let mut parmi: Vec<&String> = connues.iter().collect();
        parmi.sort();
        let fenetre = parmi
            .iter()
            .find(|f| r.espaces.get(f.as_str()).is_some_and(|e| meme_dossier(e, espace)))
            .or_else(|| parmi.iter().find(|f| !espace.trim().is_empty() && r.onglets.contains_key(&cle_nav(f.as_str(), espace))))
            .or_else(|| parmi.iter().find(|f| r.pages.values().any(|p| p.ouvert && &p.fenetre == **f)))
            .or_else(|| parmi.iter().find(|f| f.as_str() == "main"))
            .or_else(|| parmi.first())
            .map(|f| f.to_string())?;
        Some(if espace.trim().is_empty() { fenetre } else { cible(&fenetre, espace.trim()) })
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
        restaurer("axecode-window-test-1", "/srv/projet-a", &[], 0);
        restaurer("axecode-window-test-2", "/srv/projet-b", &[], 0);
        let connues = vec!["axecode-window-test-1".to_string(), "axecode-window-test-2".to_string()];
        let b = fenetre_pour("/srv/projet-b/", &connues).unwrap();
        assert_eq!(decouper(&b), ("axecode-window-test-2", Some("/srv/projet-b/")), "le navigateur DU dossier de l'agent");
        let ailleurs = fenetre_pour("/ailleurs", &connues).unwrap();
        assert_eq!(decouper(&ailleurs), ("axecode-window-test-1", Some("/ailleurs")), "dossier non affiché : son navigateur, caché");
        assert_eq!(fenetre_pour("", &connues).as_deref(), Some("axecode-window-test-1"), "sans dossier : celui affiché");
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
        assert_eq!(cle(&cible("main", "C:\\projet"), "o3"), c, "la clé d'une vue ne dépend pas du dossier");
        assert_eq!(decouper(&cible("main", "/srv/a")), ("main", Some("/srv/a")));
        assert_eq!(decouper("main"), ("main", None));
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
        assert_eq!(restaurer(f, "/srv/a", &[], 0), Bascule::default());
        let premier = actif_ou_cree(f).unwrap();
        assert_eq!(actif_ou_cree(f).unwrap(), premier, "pas de doublon");
        let second = ajouter(f, "https://exemple.fr/", None, true).unwrap();
        assert_eq!(liste(f).actif.as_deref(), Some(second.as_str()));
        assert_eq!(lire(&cle(f, &second)).url, "https://exemple.fr/");
        assert_eq!(lire(&cle(f, &second)).espace, "/srv/a");
        assert_eq!(voisin(f, 1).as_deref(), Some(premier.as_str()));
        activer(f, &premier).unwrap();
        assert!(activer(f, "o404").unwrap_err().contains("introuvable"));
        assert!(retirer(f, &premier));
        assert_eq!(actif(f).as_deref(), Some(second.as_str()));
        assert_eq!(liste(f).espace, "/srv/a");
    }

    #[test]
    fn un_navigateur_par_dossier() {
        let f = "axecode-window-test-dossiers";
        oublier_fenetre(f);
        restaurer(f, "/srv/a", &[], 0);
        let a1 = ajouter(f, "https://exemple.fr/a", None, true).unwrap();

        // Un autre dossier dans la même fenêtre : SON navigateur ; celui du premier reste, caché.
        let urls = vec!["http://localhost:5173/".to_string(), String::new(), "https://docs.rs/".to_string()];
        let b = restaurer(f, "/srv/b", &urls, 1);
        assert_eq!(b, Bascule { cacher: vec![cle(f, &a1)], detruire: vec![] }, "vue de /srv/a cachée, pas détruite");
        let l = liste(f);
        assert_eq!(l.espace, "/srv/b");
        assert_eq!(l.onglets.iter().map(|p| p.url.as_str()).collect::<Vec<_>>(), ["http://localhost:5173/", "https://docs.rs/"]);
        assert_eq!(l.actif.as_deref(), Some(l.onglets[1].onglet.as_str()));
        assert!(l.onglets.iter().all(|p| !p.ouvert && p.espace == "/srv/b"), "vues créées à l'affichage seulement");
        assert!(l.onglets.iter().all(|p| p.onglet != a1), "ids jamais réutilisés dans la fenêtre");
        assert!(!existe(f, &a1), "l'onglet de /srv/a n'est pas dans le navigateur affiché (/srv/b)");

        // L'agent de /srv/a vise toujours son navigateur, même caché.
        let ca = cible(f, "/srv/a/");
        assert!(existe(&ca, &a1));
        assert_eq!(actif(&ca).as_deref(), Some(a1.as_str()));
        assert!(!est_affiche(&ca));
        assert!(est_affiche(&cible(f, "/srv/b")));
        assert!(est_affiche(f));
        let agent = ajouter(&ca, "https://exemple.fr/agent", None, false).unwrap();
        assert_eq!(cible_de_page(&cle(f, &agent)), cible(f, "/srv/a"));
        assert_eq!(liste(f).onglets.len(), 2, "le navigateur affiché ne voit pas l'onglet de l'agent de /srv/a");
        assert_eq!(cles_du_navigateur(&ca), vec![cle(f, &a1), cle(f, &agent)]);

        // Retour au premier dossier : son navigateur tel quel (onglets, actif), rien de rouvert.
        let retour = restaurer(f, "/srv/a", &["https://ignore.example/".to_string()], 0);
        assert_eq!(retour.cacher.len(), 2, "les vues de /srv/b se cachent");
        assert!(retour.detruire.is_empty());
        let l = liste(f);
        assert_eq!(l.onglets.iter().map(|p| p.onglet.clone()).collect::<Vec<_>>(), vec![a1.clone(), agent.clone()]);
        assert_eq!(l.actif.as_deref(), Some(a1.as_str()));
        // Même dossier (interface rechargée) : rien ne change.
        assert_eq!(restaurer(f, "/srv/a/", &[], 0), Bascule::default());

        // Dossier fermé : son navigateur disparaît, ses vues sont à détruire.
        assert_eq!(fermer_dossier(f, "/srv/b/").len(), 2);
        assert!(liste(&cible(f, "/srv/b")).onglets.is_empty());

        // Borne des dossiers vivants : le plus ancien perd ses vues, garde ses adresses.
        for i in 0..MAX_DOSSIERS_VIVANTS - 1 {
            assert!(restaurer(f, &format!("/srv/d{i}"), &["https://exemple.fr/".to_string()], 0).detruire.is_empty());
        }
        let trop = restaurer(f, "/srv/dernier", &["https://exemple.fr/".to_string()], 0);
        assert_eq!(trop.detruire, vec![cle(f, &a1), cle(f, &agent)]);
        assert_eq!(liste(&ca).onglets.len(), 2, "adresses gardées");

        // Borne d'onglets par dossier.
        for _ in 0..MAX_ONGLETS {
            let _ = ajouter(f, "", None, false);
        }
        assert!(ajouter(f, "", None, false).is_err());
        assert_eq!(liste(f).onglets.len(), MAX_ONGLETS);
        assert_eq!(liste(&ca).onglets.len(), 2, "la borne est par dossier");
        oublier_fenetre(f);
        assert!(liste(f).onglets.is_empty());
        assert!(liste(&ca).onglets.is_empty());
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
