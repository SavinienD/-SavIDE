// plusieurs abonnements au même fournisseur (Claude, ChatGPT).
//
// Le compte principal garde son fichier (`anthropic-auth.json`) et son identifiant de fournisseur
// (`anthropic`) : l'ancienne connexion unique sert telle quelle, sans reconnexion. Chaque compte
// ajouté a son fichier (`anthropic-auth-2.json`) et son identifiant (`anthropic~2`) ; ses jetons
// se renouvellent dans son propre fichier (le jeton OAuth garde son chemin d'origine). Déconnecter
// un compte supprime son seul fichier. Le choix du modèle range chaque compte dans son groupe.
//
// SEULE source de vérité des comptes : la pastille des quotas, Réglages >
// Fournisseurs et le choix du modèle lisent `comptes_dans` (les fichiers de connexion) et le
// registre des fournisseurs en est déduit (`synchroniser`). Un compte = un e-mail par
// fournisseur : se reconnecter avec un compte déjà présent le remplace (jamais « Claude 3 » pour
// le même e-mail) et les doublons déjà enregistrés sont fusionnés au démarrage (`migrer`). Un
// compte refusé par le fournisseur (renouvellement révoqué ou expiré, marqué dans son fichier)
// reste listé « Déconnecté – Reconnecter » et ses modèles sont retirés. Sans compte principal, le
// premier compte ajouté le devient : la carte du fournisseur dit la même chose que la liste.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};

use axecode_core::Provider;
use serde::Serialize;

pub(crate) const SEPARATEUR: char = '~';
/// Fournisseurs à abonnement (OAuth) qui acceptent plusieurs comptes.
pub(crate) const MULTI_COMPTES: [&str; 2] = ["anthropic", "openai"];

pub(crate) fn base(provider_id: &str) -> &str {
    provider_id.split(SEPARATEUR).next().unwrap_or(provider_id)
}

/// Rang du compte (`""` = compte principal).
pub(crate) fn rang(provider_id: &str) -> &str {
    provider_id.split_once(SEPARATEUR).map(|(_, r)| r).unwrap_or("")
}

pub(crate) fn identifiant(base: &str, rang: &str) -> String {
    if rang.is_empty() { base.to_string() } else { format!("{base}{SEPARATEUR}{rang}") }
}

/// Identifiant d'un compte d'abonnement (principal ou ajouté) : le registre
/// le garde quand les fournisseurs configurables sont réinstallés.
pub(crate) fn est_compte(provider_id: &str) -> bool {
    MULTI_COMPTES.contains(&base(provider_id)) && rang(provider_id).chars().all(|c| c.is_ascii_digit())
}

pub(crate) fn dossier() -> Option<PathBuf> {
    directories::ProjectDirs::from("fr", "savide", "savide").map(|d| d.data_local_dir().to_path_buf())
}

pub(crate) fn fichier_dans(dossier: &Path, base: &str, rang: &str) -> PathBuf {
    if rang.is_empty() {
        dossier.join(format!("{base}-auth.json"))
    } else {
        dossier.join(format!("{base}-auth-{rang}.json"))
    }
}

pub(crate) fn fichier(provider_id: &str) -> Option<PathBuf> {
    let b = base(provider_id);
    if !MULTI_COMPTES.contains(&b) {
        return None;
    }
    let r = rang(provider_id);
    if !r.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    dossier().map(|d| fichier_dans(&d, b, r))
}

/// Rangs des comptes ajoutés (`anthropic-auth-2.json` → "2"), dans l'ordre.
pub(crate) fn rangs_dans(dossier: &Path, base: &str) -> Vec<String> {
    let prefixe = format!("{base}-auth-");
    let mut rangs: Vec<String> = std::fs::read_dir(dossier)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter_map(|nom| nom.strip_prefix(&prefixe)?.strip_suffix(".json").map(str::to_string))
        .filter(|r| !r.is_empty() && r.chars().all(|c| c.is_ascii_digit()))
        .collect();
    rangs.sort_by_key(|r| r.parse::<u64>().unwrap_or(u64::MAX));
    rangs
}

/// Premier rang libre à partir de 2.
pub(crate) fn rang_libre_dans(dossier: &Path, base: &str) -> String {
    let pris = rangs_dans(dossier, base);
    (2u64..).map(|n| n.to_string()).find(|n| !pris.contains(n)).unwrap_or_else(|| "2".into())
}

/// Le fournisseur d'un compte utilisable, construit depuis son fichier (aucun pour un compte
/// refusé : le fichier marqué ne donne pas de jeton).
pub(crate) fn construire(provider_id: &str) -> Option<Arc<dyn Provider>> {
    let chemin = fichier(provider_id)?;
    match base(provider_id) {
        "anthropic" => {
            let credential = axecode_anthropic::Credential::from_axecode_auth_file(&chemin).ok()??;
            let mut config = axecode_anthropic::AnthropicConfig::new(credential);
            config.provider_id = provider_id.to_string();
            axecode_anthropic::AnthropicProvider::new(config).ok().map(|p| Arc::new(p) as Arc<dyn Provider>)
        }
        "openai" => {
            let credential = axecode_openai::Credential::from_axecode_auth_file(&chemin).ok()??;
            axecode_openai::OpenAiProvider::new(axecode_openai::OpenAiConfig::new(credential))
                .ok()
                .map(|p| Arc::new(p) as Arc<dyn Provider>)
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Compte {
    pub provider_id: String,
    pub base: String,
    pub email: Option<String>,
    pub plan: Option<String>,
    /// Compte utilisable : ses modèles sont proposés, son quota est lu.
    pub connected: bool,
    /// Refusé par le fournisseur : « Déconnecté – Reconnecter ».
    pub needs_reconnect: bool,
    /// Dernière connexion ou dernier renouvellement (ms) : le plus récent gagne une fusion.
    #[serde(skip)]
    pub renouvele_ms: i64,
}

/// Ancien nom (quota.rs).
pub(crate) type CompteConnecte = Compte;

fn etat(provider_id: &str, chemin: &Path) -> Option<Compte> {
    let (email, plan, connected, needs_reconnect, renouvele) = match base(provider_id) {
        "anthropic" => {
            let s = axecode_anthropic::load_auth_status(chemin).ok()?;
            (s.email, s.plan, s.connected, s.needs_reconnect, s.last_refresh_ms)
        }
        "openai" => {
            let s = axecode_openai::load_auth_status(chemin).ok()?;
            (s.email, s.plan_type, s.connected, s.needs_reconnect, s.last_refresh_ms)
        }
        _ => return None,
    };
    (connected || needs_reconnect).then(|| Compte {
        provider_id: provider_id.to_string(),
        base: base(provider_id).to_string(),
        email,
        plan,
        connected,
        needs_reconnect,
        renouvele_ms: renouvele.unwrap_or(0),
    })
}

/// Comptes des fournisseurs à abonnement, utilisables ou à reconnecter : principal d'abord,
/// puis les ajoutés dans l'ordre de leur rang.
pub(crate) fn comptes_dans(dossier: &Path) -> Vec<Compte> {
    let mut comptes = Vec::new();
    for b in MULTI_COMPTES {
        let rangs = std::iter::once(String::new()).chain(rangs_dans(dossier, b));
        for r in rangs {
            if let Some(c) = etat(&identifiant(b, &r), &fichier_dans(dossier, b, &r)) {
                comptes.push(c);
            }
        }
    }
    comptes
}

/// Un compte précis (après une lecture refusée, par exemple).
pub(crate) fn compte_dans(dossier: &Path, provider_id: &str) -> Option<Compte> {
    est_compte(provider_id)
        .then(|| etat(provider_id, &fichier_dans(dossier, base(provider_id), rang(provider_id))))
        .flatten()
}

fn cle_email(c: &Compte) -> Option<String> {
    c.email.as_deref().map(str::trim).filter(|e| !e.is_empty()).map(str::to_lowercase)
}

fn fichier_du(dossier: &Path, c: &Compte) -> PathBuf {
    fichier_dans(dossier, &c.base, rang(&c.provider_id))
}

/// Un compte par e-mail et par fournisseur, et un compte principal dès qu'il
/// y a un compte. Pour un même e-mail, les jetons gagnants sont ceux de `prefere` (le compte qui
/// vient de se connecter), sinon les plus récents des comptes utilisables ; ils prennent la place
/// du premier compte du groupe (le principal d'abord), les autres fichiers sont supprimés. Rend
/// les comptes déplacés ou fusionnés : (ancien identifiant, identifiant qui le remplace).
pub(crate) fn normaliser(dossier: &Path, prefere: Option<&str>) -> Vec<(String, String)> {
    let mut changes = Vec::new();
    for b in MULTI_COMPTES {
        let comptes: Vec<Compte> = comptes_dans(dossier).into_iter().filter(|c| c.base == b).collect();
        let mut vus = HashSet::new();
        for c in &comptes {
            let Some(cle) = cle_email(c) else { continue };
            if !vus.insert(cle.clone()) {
                continue;
            }
            let groupe: Vec<&Compte> = comptes.iter().filter(|x| cle_email(x).as_deref() == Some(cle.as_str())).collect();
            if groupe.len() < 2 {
                continue;
            }
            let place = groupe[0];
            let gagnant = groupe
                .iter()
                .copied()
                .find(|x| Some(x.provider_id.as_str()) == prefere)
                .or_else(|| groupe.iter().copied().filter(|x| x.connected).max_by_key(|x| x.renouvele_ms))
                .unwrap_or(place);
            for x in &groupe {
                if x.provider_id == gagnant.provider_id || x.provider_id == place.provider_id {
                    continue;
                }
                if std::fs::remove_file(fichier_du(dossier, x)).is_ok() {
                    changes.push((x.provider_id.clone(), place.provider_id.clone()));
                }
            }
            if gagnant.provider_id != place.provider_id
                && std::fs::rename(fichier_du(dossier, gagnant), fichier_du(dossier, place)).is_ok()
            {
                changes.push((gagnant.provider_id.clone(), place.provider_id.clone()));
            }
        }
        let principal = fichier_dans(dossier, b, "");
        if !principal.exists() {
            let restants: Vec<Compte> = comptes_dans(dossier).into_iter().filter(|c| c.base == b).collect();
            if let Some(promu) = restants.iter().find(|c| c.connected).or(restants.first()) {
                if std::fs::rename(fichier_du(dossier, promu), &principal).is_ok() {
                    changes.push((promu.provider_id.clone(), b.to_string()));
                }
            }
        }
    }
    if !changes.is_empty() {
        tracing::info!(?changes, "comptes : doublons fusionnés / compte principal rétabli");
    }
    changes
}

/// Au démarrage, avant la création des fournisseurs : fusion des doublons
/// déjà enregistrés (« Claude 3 » du même e-mail) et compte principal rétabli.
pub(crate) fn migrer() {
    if let Some(d) = dossier() {
        normaliser(&d, None);
    }
}

/// Après la connexion d'un compte (`rang`, `""` = principal) : s'il s'agit d'un compte déjà
/// présent (même e-mail), ses nouveaux jetons remplacent ceux du compte existant (même
/// identifiant, pas de doublon). Rend l'identifiant de fournisseur du compte.
pub(crate) fn ranger_nouveau_compte(dossier: &Path, base: &str, rang: &str) -> String {
    let id = identifiant(base, rang);
    let changes = normaliser(dossier, Some(&id));
    changes.into_iter().find(|(ancien, _)| *ancien == id).map(|(_, nouveau)| nouveau).unwrap_or(id)
}

type Registre = HashMap<String, Arc<dyn Provider>>;

fn synchroniser_dans(
    dossier: &Path,
    registre: &mut Registre,
    a_reconstruire: &[String],
    construire: &dyn Fn(&str) -> Option<Arc<dyn Provider>>,
) {
    let utilisables: HashSet<String> =
        comptes_dans(dossier).into_iter().filter(|c| c.connected).map(|c| c.provider_id).collect();
    registre.retain(|id, _| !est_compte(id) || utilisables.contains(id));
    for id in &utilisables {
        if registre.contains_key(id) && !a_reconstruire.contains(id) {
            continue;
        }
        match construire(id) {
            Some(p) => {
                registre.insert(id.clone(), p);
            }
            None => {
                registre.remove(id);
            }
        }
    }
}

/// Registre aligné sur les comptes : un fournisseur par compte utilisable,
/// aucun pour un compte refusé ou disparu. `a_reconstruire` : comptes dont le fichier vient de
/// changer (connexion, fusion) ; les autres gardent leur fournisseur (et ses jetons en mémoire).
pub(crate) fn synchroniser(registre: &mut Registre, a_reconstruire: &[String]) {
    if let Some(d) = dossier() {
        synchroniser_dans(&d, registre, a_reconstruire, &construire);
    }
}

/// Même chose sur le registre partagé de l'appli.
pub(crate) fn synchroniser_partage(registre: &Arc<StdMutex<Registre>>, a_reconstruire: &[String]) {
    if let Ok(mut r) = registre.lock() {
        synchroniser(&mut r, a_reconstruire);
    }
}

/// Ancien nom : comptes ajoutés installés dans le registre (et comptes refusés retirés).
pub(crate) fn installer_comptes_ajoutes(registre: &mut Registre) {
    synchroniser(registre, &[]);
}

/// Après une connexion (`prefere`) ou une déconnexion : fusion, compte
/// principal rétabli, registre aligné. Rend les comptes déplacés ou fusionnés.
pub(crate) fn apres_changement(registre: &Arc<StdMutex<Registre>>, prefere: Option<&str>) -> Vec<(String, String)> {
    let Some(d) = dossier() else { return Vec::new() };
    let changes = normaliser(&d, prefere);
    let mut a_reconstruire: Vec<String> = changes.iter().map(|(_, nouveau)| nouveau.clone()).collect();
    a_reconstruire.extend(prefere.map(str::to_string));
    synchroniser_partage(registre, &a_reconstruire);
    changes
}

#[tauri::command]
pub(crate) async fn list_provider_accounts(state: tauri::State<'_, crate::DesktopState>) -> Result<Vec<Compte>, String> {
    let comptes = dossier().map(|d| comptes_dans(&d)).unwrap_or_default();
    // Le choix du modèle lit aussi le registre : il suit la même liste (compte refusé retiré,
    // compte redevenu utilisable ajouté), sans redémarrage.
    synchroniser_partage(&state.providers, &[]);
    Ok(comptes)
}

/// Déconnecte UN compte (principal ou ajouté) : son fichier seul est supprimé ; sans compte
/// principal, le premier compte ajouté le devient.
#[tauri::command]
pub(crate) async fn disconnect_provider_account(
    state: tauri::State<'_, crate::DesktopState>,
    provider_id: String,
) -> Result<Vec<Compte>, String> {
    let chemin = fichier(&provider_id).ok_or_else(|| format!("compte inconnu : {provider_id}"))?;
    match std::fs::remove_file(&chemin) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("déconnexion impossible : {e}")),
    }
    crate::providers::cancel_active_turns_for_provider(&state, &provider_id).await;
    if let Ok(mut r) = state.providers.lock() {
        r.remove(&provider_id);
    }
    for (ancien, _) in apres_changement(&state.providers, None) {
        crate::providers::cancel_active_turns_for_provider(&state, &ancien).await;
    }
    list_provider_accounts(state).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dossier_test(nom: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("axecode-comptes-{nom}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn claude_le(d: &Path, rang: &str, email: &str, renouvele: i64) {
        let json = serde_json::json!({
            "provider": "anthropic", "authMode": "oauth",
            "tokens": {"accessToken": format!("a-{rang}"), "refreshToken": "r", "expiresAtMs": 4_000_000_000_000i64},
            "lastRefreshMs": renouvele,
            "account": {"email": email, "plan": "Max"}
        });
        std::fs::write(fichier_dans(d, "anthropic", rang), serde_json::to_vec(&json).unwrap()).unwrap();
    }

    fn claude(d: &Path, rang: &str, email: &str) {
        claude_le(d, rang, email, 1);
    }

    fn refuse(d: &Path, rang: &str) {
        axecode_anthropic::mark_disconnected(&fichier_dans(d, "anthropic", rang), "renewal refused (400)").unwrap();
    }

    fn ids(comptes: &[Compte]) -> Vec<(&str, &str, bool)> {
        comptes.iter().map(|c| (c.provider_id.as_str(), c.email.as_deref().unwrap_or(""), c.connected)).collect()
    }

    fn jeton(d: &Path, rang: &str) -> String {
        std::fs::read_to_string(fichier_dans(d, "anthropic", rang)).unwrap()
    }

    #[test]
    fn identifiants_et_fichiers() {
        assert_eq!(base("anthropic~2"), "anthropic");
        assert_eq!(rang("anthropic~2"), "2");
        assert_eq!(rang("anthropic"), "");
        assert_eq!(identifiant("openai", "3"), "openai~3");
        let d = Path::new("/x");
        assert_eq!(fichier_dans(d, "anthropic", ""), d.join("anthropic-auth.json"));
        assert_eq!(fichier_dans(d, "anthropic", "2"), d.join("anthropic-auth-2.json"));
        assert!(fichier("ollama~2").is_none());
        assert!(fichier("anthropic~../x").is_none());
        assert!(est_compte("anthropic") && est_compte("openai~3"));
        assert!(!est_compte("custom-mistral-1") && !est_compte("google") && !est_compte("anthropic~x"));
    }

    #[test]
    fn ancienne_connexion_gardee_et_comptes_ajoutes_listes() {
        let d = dossier_test("liste");
        claude(&d, "", "a@exemple.fr");
        assert_eq!(rang_libre_dans(&d, "anthropic"), "2");
        claude(&d, "2", "b@gmail.com");
        claude(&d, "10", "c@gmail.com");
        std::fs::write(d.join("anthropic-auth-2.json.tmp"), b"{}").unwrap();
        assert_eq!(rangs_dans(&d, "anthropic"), vec!["2", "10"]);
        assert_eq!(rang_libre_dans(&d, "anthropic"), "3");
        assert_eq!(
            ids(&comptes_dans(&d)),
            vec![("anthropic", "a@exemple.fr", true), ("anthropic~2", "b@gmail.com", true), ("anthropic~10", "c@gmail.com", true)]
        );
    }

    #[test]
    fn meme_compte_reconnecte_remplace_l_existant() {
        let d = dossier_test("doublon");
        claude(&d, "", "a@exemple.fr");
        claude(&d, "2", "b@gmail.com");
        claude(&d, "3", "B@Gmail.com ");
        assert_eq!(ranger_nouveau_compte(&d, "anthropic", "3"), "anthropic~2");
        assert_eq!(rangs_dans(&d, "anthropic"), vec!["2"]);
        assert!(jeton(&d, "2").contains("a-3"), "jetons du nouveau login");
        claude(&d, "3", "c@gmail.com");
        assert_eq!(ranger_nouveau_compte(&d, "anthropic", "3"), "anthropic~3");
    }

    #[test]
    fn reconnexion_par_la_carte_fusionne_le_doublon() {
        // Le cas vu : principal absent (« Connecter »), pro@ en ~3 ; reconnexion par la carte.
        let d = dossier_test("carte");
        claude(&d, "2", "contact@exemple.fr");
        claude(&d, "3", "pro@exemple.fr");
        claude(&d, "", "pro@exemple.fr");
        assert_eq!(ranger_nouveau_compte(&d, "anthropic", ""), "anthropic");
        assert_eq!(
            ids(&comptes_dans(&d)),
            vec![("anthropic", "pro@exemple.fr", true), ("anthropic~2", "contact@exemple.fr", true)],
            "jamais « Claude 3 » pour le même e-mail"
        );
        assert!(jeton(&d, "").contains("a-\""), "jetons de la carte gardés");
    }

    #[test]
    fn compte_ajoute_sans_principal_devient_principal() {
        let d = dossier_test("promotion");
        claude(&d, "2", "b@gmail.com");
        assert_eq!(ranger_nouveau_compte(&d, "anthropic", "2"), "anthropic");
        assert_eq!(ids(&comptes_dans(&d)), vec![("anthropic", "b@gmail.com", true)]);
        // Principal déconnecté : le premier compte utilisable le remplace.
        claude(&d, "2", "c@gmail.com");
        claude(&d, "3", "e@gmail.com");
        refuse(&d, "2");
        std::fs::remove_file(fichier_dans(&d, "anthropic", "")).unwrap();
        assert_eq!(normaliser(&d, None), vec![("anthropic~3".to_string(), "anthropic".to_string())]);
        assert_eq!(
            ids(&comptes_dans(&d)),
            vec![("anthropic", "e@gmail.com", true), ("anthropic~2", "c@gmail.com", false)]
        );
    }

    #[test]
    fn migration_fusionne_les_doublons_enregistres() {
        let d = dossier_test("migration");
        claude_le(&d, "", "a@exemple.fr", 100);
        claude_le(&d, "2", "b@gmail.com", 100);
        claude_le(&d, "3", "a@exemple.fr", 300); // plus récent : ses jetons gagnent, à la place du principal
        claude_le(&d, "4", "b@gmail.com", 500);
        refuse(&d, "4"); // refusé : ne gagne pas malgré sa date
        claude(&d, "5", "c@gmail.com");
        let mut changes = normaliser(&d, None);
        changes.sort();
        assert_eq!(
            changes,
            vec![("anthropic~3".to_string(), "anthropic".to_string()), ("anthropic~4".to_string(), "anthropic~2".to_string())]
        );
        assert_eq!(
            ids(&comptes_dans(&d)),
            vec![("anthropic", "a@exemple.fr", true), ("anthropic~2", "b@gmail.com", true), ("anthropic~5", "c@gmail.com", true)]
        );
        assert!(jeton(&d, "").contains("a-3"));
        assert!(jeton(&d, "2").contains("a-2"));
        assert!(normaliser(&d, None).is_empty(), "rien à refaire au démarrage suivant");
    }

    #[test]
    fn compte_refuse_liste_a_reconnecter_et_retire_du_registre() {
        let d = dossier_test("refuse");
        claude(&d, "", "a@exemple.fr");
        claude(&d, "2", "b@gmail.com");
        refuse(&d, "");
        let comptes = comptes_dans(&d);
        assert_eq!(ids(&comptes), vec![("anthropic", "a@exemple.fr", false), ("anthropic~2", "b@gmail.com", true)]);
        assert!(comptes[0].needs_reconnect && !comptes[1].needs_reconnect);
        assert!(axecode_anthropic::Credential::from_axecode_auth_file(&fichier_dans(&d, "anthropic", "")).unwrap().is_none());
        // Reconnexion du même compte : le refus disparaît.
        claude(&d, "3", "a@exemple.fr");
        assert_eq!(ranger_nouveau_compte(&d, "anthropic", "3"), "anthropic");
        assert_eq!(ids(&comptes_dans(&d)), vec![("anthropic", "a@exemple.fr", true), ("anthropic~2", "b@gmail.com", true)]);
    }

    #[test]
    fn registre_suit_les_comptes() {
        let d = dossier_test("registre");
        claude(&d, "", "a@exemple.fr");
        claude(&d, "2", "b@gmail.com");
        let faux = |_: &str| -> Option<Arc<dyn Provider>> {
            let script = axecode_app::fournisseur_faux::lire_script("{}").unwrap();
            Some(Arc::new(axecode_app::fournisseur_faux::FauxProvider::new(script)) as Arc<dyn Provider>)
        };
        let cles = |r: &Registre| {
            let mut c: Vec<String> = r.keys().cloned().collect();
            c.sort();
            c
        };
        let mut registre: Registre = HashMap::new();
        registre.insert("custom-mistral-1".into(), faux("x").unwrap());
        registre.insert("anthropic~7".into(), faux("x").unwrap()); // compte disparu
        synchroniser_dans(&d, &mut registre, &[], &faux);
        assert_eq!(cles(&registre), ["anthropic", "anthropic~2", "custom-mistral-1"]);
        // Principal refusé : ses modèles sont retirés ; le seul compte valide garde les siens.
        refuse(&d, "");
        let avant = registre.get("anthropic~2").cloned().unwrap();
        synchroniser_dans(&d, &mut registre, &[], &faux);
        assert_eq!(cles(&registre), ["anthropic~2", "custom-mistral-1"]);
        assert!(Arc::ptr_eq(&avant, registre.get("anthropic~2").unwrap()), "fournisseur gardé (jetons en mémoire)");
        // Reconnecté : ses modèles reviennent sans redémarrage.
        claude(&d, "", "a@exemple.fr");
        synchroniser_dans(&d, &mut registre, &[], &faux);
        assert_eq!(cles(&registre), ["anthropic", "anthropic~2", "custom-mistral-1"]);
    }

    #[test]
    fn chaque_compte_lit_son_fichier() {
        let d = dossier_test("credential");
        claude(&d, "", "a@exemple.fr");
        claude(&d, "2", "b@gmail.com");
        let a = axecode_anthropic::Credential::from_axecode_auth_file(&fichier_dans(&d, "anthropic", "")).unwrap().unwrap();
        let b = axecode_anthropic::Credential::from_axecode_auth_file(&fichier_dans(&d, "anthropic", "2")).unwrap().unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let http = reqwest::Client::new();
        assert_eq!(rt.block_on(a.bearer_or_key(&http)).unwrap(), "a-");
        assert_eq!(rt.block_on(b.bearer_or_key(&http)).unwrap(), "a-2");
    }
}
