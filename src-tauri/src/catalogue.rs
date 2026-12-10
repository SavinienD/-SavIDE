// Catalogue des fournisseurs intégrés complété par leur API : le choix du modèle ne propose plus une liste écrite en dur :
// - la liste vient du point « modèles » du fournisseur, lu AVEC le compte ou la clé de
//   l'utilisateur (Claude `GET /v1/models`, ChatGPT `GET {codex}/models`, Google Antigravity
//   `fetchAvailableModels`, Kimi Code `GET /models`) : ce qu'il renvoie est ce que ce compte peut
//   utiliser (un modèle marqué « non inclus dans l'offre » est écarté) ;
// - les détails (nom lisible, date de sortie, famille, fenêtre, niveaux de réflexion, obsolète)
//   viennent du catalogue public models.dev, gardé en cache (repli sur le dernier lu) ;
// - les anciens modèles sont repérés par règle, pas par nom : obsolète d'après models.dev, pas le
//   plus récent de sa famille, ou sorti plus de six mois avant le plus récent du fournisseur.
//   Ils restent dans la liste, marqués `masque` : le menu les propose dans sa
//   section repliable « Anciens modèles » (versions datées regroupées, la plus récente gardée) ;
// - le modèle par défaut est calculé : le plus récent, puis le mieux classé par le fournisseur.
// Relu au démarrage, une fois par jour, à la connexion d'un fournisseur et par « Actualiser ».
// Hors ligne : dernière liste gardée ; jamais lue : petite liste de repli de l'interface (MODELS).

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::PathBuf;

use axecode_core::ListedModel;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const FICHIER: &str = "catalogue-modeles.json";
const JOUR_MS: i64 = 86_400_000;
/// Après une erreur (hors ligne, jeton expiré), nouvel essai au plus tôt une heure après.
const HEURE_MS: i64 = 3_600_000;
const MODELS_DEV: &str = "https://models.dev/api.json";
/// Un modèle sorti plus de six mois avant le plus récent du même fournisseur est caché.
const AGE_MAX_JOURS: i64 = 183;

/// Fournisseurs intégrés dont la liste vient de l'API, et leurs entrées dans models.dev.
pub(crate) const FOURNISSEURS: &[(&str, &[&str])] = &[
    ("anthropic", &["anthropic"]),
    ("openai", &["openai"]),
    ("google", &["google"]),
    ("kimi", &["kimi-code-plan-global", "moonshotai"]),
];

/// Modèle tel que l'API du fournisseur l'annonce (ancien nom gardé pour le fichier).
pub(crate) type ModeleListe = ListedModel;

/// Détails d'un modèle d'après models.dev (seulement ce qui sert au choix du modèle).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Meta {
    pub id: String,
    #[serde(default)]
    pub nom: Option<String>,
    #[serde(default)]
    pub famille: Option<String>,
    #[serde(default)]
    pub date: Option<String>,
    #[serde(default)]
    pub obsolete: bool,
    #[serde(default)]
    pub fenetre: Option<u32>,
    #[serde(default)]
    pub sortie: Option<u32>,
    /// Niveaux d'effort (`none`, `low`…) ; `None` : modèle sans réflexion.
    #[serde(default)]
    pub efforts: Option<Vec<String>>,
}

/// Modèle proposé par l'interface (src/lib/catalogueModeles.ts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModeleCatalogue {
    pub id: String,
    pub label: String,
    /// Niveaux de l'interface : off, minimal, low, medium, high, xhigh, max.
    pub reflexion: Vec<String>,
    pub reflexion_defaut: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fenetre: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// Ancien : hors du choix, gardé pour les conversations qui le portent.
    pub masque: bool,
    pub defaut: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Catalogue {
    #[serde(default)]
    pub fetched_at_ms: Option<i64>,
    #[serde(default)]
    pub fournisseurs: BTreeMap<String, Vec<ModeleListe>>,
    #[serde(default)]
    pub erreurs: BTreeMap<String, String>,
    /// models.dev : lu au plus une fois par jour ; une erreur garde la lecture précédente.
    #[serde(default)]
    pub meta_at_ms: Option<i64>,
    #[serde(default)]
    pub metadonnees: BTreeMap<String, Vec<Meta>>,
    /// Calculé à chaque réponse (jamais écrit) : liste finale par fournisseur.
    #[serde(default, skip_deserializing, skip_serializing_if = "BTreeMap::is_empty")]
    pub modeles: BTreeMap<String, Vec<ModeleCatalogue>>,
}

/// Faut-il relire l'API ? Jamais lu, plus d'un jour, horloge revenue en arrière, un fournisseur
/// connecté absent du catalogue, ou une erreur de plus d'une heure.
pub(crate) fn a_relire(catalogue: &Catalogue, connectes: &[&str], maintenant: i64, forcer: bool) -> bool {
    let Some(lu) = catalogue.fetched_at_ms else { return true };
    let age = maintenant - lu;
    forcer
        || age >= JOUR_MS
        || age < 0
        || connectes.iter().any(|f| !catalogue.fournisseurs.contains_key(*f) && !catalogue.erreurs.contains_key(*f))
        || (!catalogue.erreurs.is_empty() && age >= HEURE_MS)
}

fn meta_a_relire(catalogue: &Catalogue, maintenant: i64, forcer: bool) -> bool {
    match catalogue.meta_at_ms {
        None => true,
        Some(lu) => forcer || maintenant - lu >= JOUR_MS || maintenant < lu || catalogue.metadonnees.is_empty(),
    }
}

/// Nouvelle lecture : la liste rendue remplace l'ancienne ; une erreur garde l'ancienne ;
/// un fournisseur déconnecté sort du catalogue.
pub(crate) fn fusionner(
    ancien: &Catalogue,
    resultats: Vec<(&str, Result<Vec<ModeleListe>, String>)>,
    maintenant: i64,
) -> Catalogue {
    let mut nouveau = Catalogue {
        fetched_at_ms: Some(maintenant),
        meta_at_ms: ancien.meta_at_ms,
        metadonnees: ancien.metadonnees.clone(),
        ..Catalogue::default()
    };
    for (fournisseur, resultat) in resultats {
        match resultat {
            Ok(liste) => {
                nouveau.fournisseurs.insert(fournisseur.to_string(), liste);
            }
            Err(erreur) => {
                if let Some(liste) = ancien.fournisseurs.get(fournisseur) {
                    nouveau.fournisseurs.insert(fournisseur.to_string(), liste.clone());
                }
                nouveau.erreurs.insert(fournisseur.to_string(), erreur);
            }
        }
    }
    nouveau
}

/// models.dev/api.json → détails des fournisseurs intégrés seulement (le fichier complet fait
/// plusieurs Mo ; le cache garde quelques centaines de modèles).
pub(crate) fn extraire_metadonnees(api: &Value) -> BTreeMap<String, Vec<Meta>> {
    let mut sortie = BTreeMap::new();
    for (fournisseur, entrees) in FOURNISSEURS {
        let mut liste = Vec::new();
        for entree in *entrees {
            let Some(modeles) = api.get(*entree).and_then(|p| p.get("models")).and_then(Value::as_object) else {
                continue;
            };
            for (cle, m) in modeles {
                let texte = |k: &str| m.get(k).and_then(Value::as_str).map(str::to_string);
                let limite = |k: &str| {
                    m.get("limit").and_then(|l| l.get(k)).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())
                };
                let options = m.get("reasoning_options").and_then(Value::as_array);
                let efforts = if m.get("reasoning").and_then(Value::as_bool) == Some(false) {
                    None
                } else {
                    let mut e: Vec<String> = Vec::new();
                    for o in options.into_iter().flatten() {
                        if o.get("type").and_then(Value::as_str) == Some("toggle") {
                            e.push("none".into());
                        }
                        for v in o.get("values").and_then(Value::as_array).into_iter().flatten() {
                            if let Some(v) = v.as_str() {
                                if !e.iter().any(|x| x == v) {
                                    e.push(v.to_string());
                                }
                            }
                        }
                    }
                    Some(e)
                };
                liste.push(Meta {
                    id: texte("id").unwrap_or_else(|| cle.clone()),
                    nom: texte("name"),
                    famille: texte("family"),
                    date: texte("release_date"),
                    obsolete: texte("status").as_deref() == Some("deprecated"),
                    fenetre: limite("context"),
                    sortie: limite("output"),
                    efforts,
                });
            }
        }
        if !liste.is_empty() {
            sortie.insert((*fournisseur).to_string(), liste);
        }
    }
    sortie
}

/// Modèle de conversation (pas d'embeddings, de voix, d'images, ni de modèle spécialisé).
fn modele_de_chat(fournisseur: &str, id: &str) -> bool {
    let v = id.trim().to_ascii_lowercase();
    let special = ["embedding", "tts", "whisper", "dall-e", "audio", "realtime", "transcribe", "image", "search",
        "moderation", "instruct", "healthcare", "cyber", "daybreak", "rosalind", "live", "auto-review", "lyria", "veo"];
    if special.iter().any(|s| v.contains(s)) {
        return false;
    }
    match fournisseur {
        "anthropic" => v.starts_with("claude-"),
        "openai" => v.starts_with("gpt-") || v.starts_with("codex") || (v.starts_with('o') && v[1..].starts_with(|c: char| c.is_ascii_digit())),
        "google" => v.starts_with("gemini-") || v.starts_with("claude-") || v.starts_with("gpt-"),
        _ => true,
    }
}

/// `claude-haiku-4-5-20251001` → `claude-haiku-4-5`.
fn sans_date(id: &str) -> Option<&str> {
    let (base, fin) = id.rsplit_once('-')?;
    let date = fin.len() == 8 && fin.bytes().all(|b| b.is_ascii_digit());
    date.then_some(base)
}

/// Détails models.dev du modèle : identifiant exact, sans date, puis sans les derniers segments
/// (`gemini-4-hydrogen-sonar` → `gemini-4-hydrogen`, `gemini-3.8-flash-tiered` → `gemini-3.8-flash`).
fn trouver_meta<'a>(metas: &'a [Meta], id: &str) -> Option<&'a Meta> {
    let exact = |cle: &str| metas.iter().find(|m| m.id == cle);
    if let Some(m) = exact(id) {
        return Some(m);
    }
    let mut cle = sans_date(id).unwrap_or(id).to_string();
    loop {
        if let Some(m) = exact(&cle) {
            return Some(m);
        }
        match cle.rsplit_once('-') {
            Some((debut, _)) if debut.contains('-') => cle = debut.to_string(),
            _ => return None,
        }
    }
}

/// Famille déduite de l'identifiant : segments sans chiffre (`gpt-6.2-astra` → `gpt-astra`).
fn famille_deduite(id: &str) -> String {
    sans_date(id)
        .unwrap_or(id)
        .split('-')
        .filter(|s| !s.bytes().any(|b| b.is_ascii_digit()))
        .collect::<Vec<_>>()
        .join("-")
}

/// Numéros de version de l'identifiant (`claude-opus-4-5` → [4, 5], `gpt-6.2-sol` → [6, 2]).
fn version(id: &str) -> Vec<u32> {
    sans_date(id)
        .unwrap_or(id)
        .split(['-', '.'])
        .filter_map(|s| {
            let chiffres: String = s.chars().skip_while(|c| !c.is_ascii_digit()).take_while(char::is_ascii_digit).collect();
            chiffres.parse().ok()
        })
        .collect()
}

/// Jours depuis une date de référence (`YYYY-MM-DD`), pour comparer des âges.
fn jours(date: &str) -> Option<i64> {
    let mut p = date.get(..10)?.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, d) = (p.next()??, p.next()??, p.next()??);
    Some(y * 372 + m * 31 + d)
}

struct Candidat<'a> {
    liste: &'a ModeleListe,
    meta: Option<&'a Meta>,
    famille: String,
    date: Option<String>,
    version: Vec<u32>,
    rang: u32,
}

/// Plus récent d'abord : date si les deux en ont une, sinon numéro de version.
fn plus_recent(a: &Candidat, b: &Candidat) -> Ordering {
    match (a.date.as_deref().and_then(jours), b.date.as_deref().and_then(jours)) {
        (Some(x), Some(y)) if x != y => y.cmp(&x),
        (Some(_), Some(_)) => Ordering::Equal,
        _ => b.version.cmp(&a.version),
    }
}

const NIVEAUX: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];

fn niveaux_permis(fournisseur: &str) -> &'static [&'static str] {
    match fournisseur {
        // Antigravity refuse xhigh (400) ; minimal seulement si le modèle l'annonce.
        "google" => &["minimal", "low", "medium", "high"],
        // Kimi Code : reasoning_effort low / high / max, réflexion coupée sur les modèles qui le permettent.
        "kimi" => &["off", "low", "high", "max"],
        _ => NIVEAUX,
    }
}

fn niveaux_par_defaut(fournisseur: &str) -> &'static [&'static str] {
    match fournisseur {
        "anthropic" => &["off", "low", "medium", "high", "xhigh", "max"],
        "openai" => &["low", "medium", "high", "xhigh", "max"],
        "google" => &["low", "medium", "high"],
        "kimi" => &["off", "low", "high"],
        _ => &["off", "low", "medium", "high"],
    }
}

fn reflexion(fournisseur: &str, c: &Candidat) -> Vec<String> {
    let permis = niveaux_permis(fournisseur);
    let defaut = || niveaux_par_defaut(fournisseur).iter().map(|n| (*n).to_string()).collect::<Vec<_>>();
    let annonces: Vec<String> = if !c.liste.efforts.is_empty() {
        c.liste.efforts.clone()
    } else {
        match c.meta.map(|m| m.efforts.as_ref()) {
            // models.dev : modèle sans réflexion.
            Some(None) => return vec!["off".into()],
            Some(Some(e)) if !e.is_empty() => e.clone(),
            _ => return defaut(),
        }
    };
    let ui: Vec<&str> = annonces.iter().map(|x| if x == "none" { "off" } else { x.as_str() }).collect();
    let niveaux: Vec<String> = NIVEAUX
        .iter()
        .filter(|n| ui.contains(n) && permis.contains(n))
        // models.dev may announce `minimal` for a model that Antigravity refuses
        // with it (400) : the picker only offers what the model accepts.
        .filter(|n| fournisseur != "google" || **n != "minimal" || axecode_google::model_info::accepts_minimal(&c.liste.id))
        .map(|n| (*n).to_string())
        .collect();
    if niveaux.is_empty() {
        defaut()
    } else {
        niveaux
    }
}

fn libelle(fournisseur: &str, c: &Candidat) -> String {
    let nom = c.meta.and_then(|m| m.nom.clone()).or_else(|| c.liste.label.clone()).filter(|n| !n.trim().is_empty());
    if let Some(nom) = nom {
        return match fournisseur {
            "anthropic" => nom.trim_start_matches("Claude ").to_string(),
            _ => nom,
        };
    }
    let id = c.liste.id.as_str();
    let mot = |s: &str| {
        let mut ch = s.chars();
        ch.next().map(|p| p.to_uppercase().collect::<String>() + ch.as_str()).unwrap_or_default()
    };
    if let Some(reste) = id.strip_prefix("claude-") {
        let mots: Vec<&str> = sans_date(reste).unwrap_or(reste).split('-').collect();
        let nom: Vec<String> = mots.iter().filter(|m| m.parse::<u32>().is_err()).map(|m| mot(m)).collect();
        let num: Vec<&str> = mots.iter().copied().filter(|m| m.parse::<u32>().is_ok()).collect();
        return format!("{} {}", nom.join(" "), num.join(".")).trim().to_string();
    }
    if let Some(reste) = id.strip_prefix("gpt-") {
        let mut p = reste.split('-');
        let v = p.next().unwrap_or_default();
        let suite: Vec<String> = p.map(mot).collect();
        return format!("GPT-{v} {}", suite.join(" ")).trim().to_string();
    }
    id.to_string()
}

/// Liste finale d'un fournisseur : modèles de chat disponibles pour le compte, anciens masqués,
/// le modèle par défaut en tête, puis l'ordre du fournisseur, les masqués à la fin.
pub(crate) fn construire(fournisseur: &str, liste: &[ModeleListe], metas: &[Meta]) -> Vec<ModeleCatalogue> {
    let ids: Vec<&str> = liste.iter().map(|m| m.id.as_str()).collect();
    let mut candidats: Vec<Candidat> = Vec::new();
    for (i, m) in liste.iter().enumerate() {
        let id = m.id.trim();
        if id.is_empty() || m.available == Some(false) || !modele_de_chat(fournisseur, id) {
            continue;
        }
        // Version datée d'un modèle aussi annoncé sans date : une seule entrée.
        if sans_date(id).is_some_and(|base| ids.contains(&base)) || candidats.iter().any(|c| c.liste.id == id) {
            continue;
        }
        // Plusieurs versions datées du même modèle (sans nom court annoncé) :
        // seule la plus récente reste.
        if sans_date(id).is_some_and(|base| ids.iter().any(|autre| sans_date(autre) == Some(base) && *autre > id)) {
            continue;
        }
        let meta = trouver_meta(metas, id);
        candidats.push(Candidat {
            liste: m,
            meta,
            famille: meta.and_then(|x| x.famille.clone()).unwrap_or_else(|| famille_deduite(id)),
            date: meta.and_then(|x| x.date.clone()).or_else(|| m.created.clone()),
            version: version(id),
            rang: m.rank.unwrap_or(u32::try_from(i).unwrap_or(u32::MAX).saturating_add(1000)),
        });
    }
    let recent = candidats
        .iter()
        .filter(|c| !c.meta.is_some_and(|m| m.obsolete))
        .filter_map(|c| c.date.as_deref().and_then(jours))
        .max();
    let masque: Vec<bool> = candidats
        .iter()
        .map(|c| {
            let obsolete = c.meta.is_some_and(|m| m.obsolete);
            let depasse = candidats.iter().any(|autre| {
                autre.famille == c.famille
                    && !autre.meta.is_some_and(|m| m.obsolete)
                    && plus_recent(autre, c) == Ordering::Less
            });
            let vieux = match (recent, c.date.as_deref().and_then(jours)) {
                (Some(r), Some(d)) => r - d > AGE_MAX_JOURS,
                _ => false,
            };
            obsolete || depasse || vieux
        })
        .collect();
    let mut visibles: Vec<usize> = (0..candidats.len()).filter(|i| !masque[*i]).collect();
    if visibles.is_empty() && !candidats.is_empty() {
        // Tout serait caché : le plus récent reste proposé.
        let mut tous: Vec<usize> = (0..candidats.len()).collect();
        tous.sort_by(|a, b| plus_recent(&candidats[*a], &candidats[*b]));
        visibles.push(tous[0]);
    }
    // Défaut : le plus récent, puis le mieux classé par le fournisseur, puis l'identifiant le plus court.
    let defaut = visibles.iter().copied().min_by(|a, b| {
        let (x, y) = (&candidats[*a], &candidats[*b]);
        plus_recent(x, y).then(x.rang.cmp(&y.rang)).then(x.liste.id.len().cmp(&y.liste.id.len()))
    });
    visibles.sort_by_key(|i| (Some(*i) != defaut, candidats[*i].rang));
    let caches = (0..candidats.len()).filter(|i| !visibles.contains(i));
    visibles
        .iter()
        .copied()
        .chain(caches)
        .map(|i| {
            let c = &candidats[i];
            let reflexion = reflexion(fournisseur, c);
            let reflexion_defaut = ["medium", "high"]
                .iter()
                .find(|n| reflexion.iter().any(|r| r == *n))
                .map(|n| (*n).to_string())
                .unwrap_or_else(|| reflexion[0].clone());
            ModeleCatalogue {
                id: c.liste.id.clone(),
                label: libelle(fournisseur, c),
                reflexion,
                reflexion_defaut,
                fenetre: c.liste.context_window.or_else(|| c.meta.and_then(|m| m.fenetre)),
                date: c.date.clone(),
                masque: !visibles.contains(&i),
                defaut: Some(i) == defaut,
            }
        })
        .collect()
}

/// Listes finales de tous les fournisseurs lus.
pub(crate) fn calculer(catalogue: &mut Catalogue) {
    let vide = Vec::new();
    catalogue.modeles = catalogue
        .fournisseurs
        .iter()
        .map(|(f, liste)| (f.clone(), construire(f, liste, catalogue.metadonnees.get(f).unwrap_or(&vide))))
        .filter(|(_, l)| !l.is_empty())
        .collect();
}

/// Modèle par défaut d'un fournisseur d'après le dernier catalogue gardé (au démarrage).
pub(crate) fn defaut_en_cache(fournisseur: &str) -> Option<String> {
    let catalogue = lire();
    let liste = catalogue.fournisseurs.get(fournisseur)?;
    let vide = Vec::new();
    construire(fournisseur, liste, catalogue.metadonnees.get(fournisseur).unwrap_or(&vide))
        .into_iter()
        .find(|m| m.defaut)
        .map(|m| m.id)
}

fn chemin() -> Result<PathBuf, String> {
    directories::ProjectDirs::from("fr", "savide", "savide")
        .map(|dirs| dirs.data_local_dir().join(FICHIER))
        .ok_or_else(|| "dossier de données local introuvable".to_string())
}

fn lire() -> Catalogue {
    chemin()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn ecrire(catalogue: &Catalogue) {
    let Ok(p) = chemin() else { return };
    if let Some(dossier) = p.parent() {
        let _ = std::fs::create_dir_all(dossier);
    }
    if let Ok(octets) = serde_json::to_vec_pretty(catalogue) {
        let tmp = p.with_extension("json.tmp");
        if std::fs::write(&tmp, octets).is_ok() {
            let _ = std::fs::rename(&tmp, &p);
        }
    }
}

fn maintenant_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Compte Claude utilisé pour lire le catalogue (le premier connecté).
fn credential_anthropic() -> Option<axecode_anthropic::Credential> {
    premier_compte("anthropic", |p| axecode_anthropic::Credential::from_axecode_auth_file(p).ok().flatten())
}

fn credential_openai() -> Option<axecode_openai::Credential> {
    premier_compte("openai", |p| axecode_openai::Credential::from_axecode_auth_file(p).ok().flatten())
}

/// Compte principal, sinon le premier compte ajouté (plusieurs abonnements).
fn premier_compte<T>(base: &str, lire: impl Fn(&std::path::Path) -> Option<T>) -> Option<T> {
    let dossier = crate::comptes::dossier()?;
    std::iter::once(String::new())
        .chain(crate::comptes::rangs_dans(&dossier, base))
        .find_map(|rang| lire(&crate::comptes::fichier_dans(&dossier, base, &rang)))
}

async fn lire_models_dev() -> Result<BTreeMap<String, Vec<Meta>>, String> {
    let http = reqwest::Client::builder()
        .user_agent("axecode")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let reponse = http.get(MODELS_DEV).send().await.map_err(|e| e.to_string())?;
    if !reponse.status().is_success() {
        return Err(format!("models.dev HTTP {}", reponse.status()));
    }
    let api: Value = reponse.json().await.map_err(|e| e.to_string())?;
    let metas = extraire_metadonnees(&api);
    if metas.is_empty() {
        return Err("aucun fournisseur connu dans models.dev".into());
    }
    Ok(metas)
}

static EN_COURS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn liste_google() -> Option<Result<Vec<ModeleListe>, String>> {
    let provider = axecode_google::GoogleProvider::from_default_sources().ok()?;
    Some(provider.available_models().await.map_err(|e| e.to_string()))
}

async fn liste_kimi() -> Option<Result<Vec<ModeleListe>, String>> {
    let provider = axecode_kimi::KimiProvider::from_default_sources().ok()?;
    Some(provider.available_models().await.map_err(|e| e.to_string()))
}

/// Catalogue des fournisseurs intégrés connectés ; relu sur l'API au plus une fois par jour
/// (ou `forcer` : bouton « Actualiser »). Jamais d'erreur : au pire, le catalogue gardé.
#[tauri::command]
pub(crate) async fn catalogue_modeles(forcer: Option<bool>) -> Result<Catalogue, String> {
    let _verrou = EN_COURS.lock().await;
    let forcer = forcer.unwrap_or(false);
    let mut catalogue = lire();
    let anthropic = credential_anthropic();
    let openai = credential_openai();
    let google = axecode_google::GoogleProvider::from_default_sources().is_ok();
    let kimi = axecode_kimi::KimiProvider::from_default_sources().is_ok();
    let connectes: Vec<&str> = [("anthropic", anthropic.is_some()), ("openai", openai.is_some()), ("google", google), ("kimi", kimi)]
        .into_iter()
        .filter_map(|(f, oui)| oui.then_some(f))
        .collect();
    let maintenant = maintenant_ms();
    let mut change = false;
    if a_relire(&catalogue, &connectes, maintenant, forcer) {
        let mut resultats = Vec::new();
        if let Some(credential) = anthropic {
            let r = axecode_anthropic::list_models(&credential).await.map_err(|e| e.to_string());
            resultats.push(("anthropic", r));
        }
        if let Some(credential) = openai {
            let r = axecode_openai::models_list::list_models(&credential).await.map_err(|e| e.to_string());
            resultats.push(("openai", r));
        }
        if let Some(r) = liste_google().await {
            resultats.push(("google", r));
        }
        if let Some(r) = liste_kimi().await {
            resultats.push(("kimi", r));
        }
        for (f, r) in &resultats {
            if let Err(e) = r {
                tracing::warn!(fournisseur = %f, erreur = %e, "catalogue des modèles illisible");
            }
        }
        catalogue = fusionner(&catalogue, resultats, maintenant);
        change = true;
    }
    if meta_a_relire(&catalogue, maintenant, forcer) {
        match lire_models_dev().await {
            Ok(metas) => {
                catalogue.metadonnees = metas;
                catalogue.meta_at_ms = Some(maintenant);
            }
            Err(e) => {
                tracing::warn!(erreur = %e, "models.dev illisible : détails gardés");
                // Nouvel essai dans une heure, pas à chaque appel.
                catalogue.meta_at_ms = Some(maintenant - JOUR_MS + HEURE_MS);
            }
        }
        change = true;
    }
    if change {
        ecrire(&catalogue);
    }
    calculer(&mut catalogue);
    Ok(catalogue)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m(id: &str) -> ModeleListe {
        ModeleListe::new(id)
    }

    fn meta(id: &str, famille: &str, date: &str) -> Meta {
        Meta { id: id.into(), famille: Some(famille.into()), date: Some(date.into()), efforts: Some(Vec::new()), ..Meta::default() }
    }

    fn ids(liste: &[ModeleCatalogue], masque: bool) -> Vec<&str> {
        liste.iter().filter(|m| m.masque == masque).map(|m| m.id.as_str()).collect()
    }

    #[test]
    fn versions_datees_regroupees_la_plus_recente_gardee() {
        // Anciens modèles Claude : un seul « Haiku 4.5 », la version la plus récente.
        let liste: Vec<ModeleListe> = ["claude-opus-5-5", "claude-haiku-4-5-20250101", "claude-haiku-4-5-20251001",
            "claude-opus-4-5-20251101", "claude-sonnet-4-6-20260217", "claude-sonnet-4-6"]
            .into_iter().map(m).collect();
        let l = construire("anthropic", &liste, &[]);
        let tous: Vec<&str> = l.iter().map(|x| x.id.as_str()).collect();
        assert!(tous.contains(&"claude-haiku-4-5-20251001"));
        assert!(!tous.contains(&"claude-haiku-4-5-20250101"));
        assert!(tous.contains(&"claude-opus-4-5-20251101"));
        assert!(tous.contains(&"claude-sonnet-4-6") && !tous.contains(&"claude-sonnet-4-6-20260217"));
        assert_eq!(l.len(), 4);
        assert_eq!(l.iter().find(|x| x.id == "claude-haiku-4-5-20251001").map(|x| x.label.as_str()), Some("Haiku 4.5"));
    }

    #[test]
    fn relu_au_demarrage_puis_une_fois_par_jour() {
        let vide = Catalogue::default();
        assert!(a_relire(&vide, &[], 1_000, false), "jamais lu");
        let mut lu = Catalogue { fetched_at_ms: Some(1_000), ..Catalogue::default() };
        lu.fournisseurs.insert("anthropic".into(), vec![m("claude-opus-6")]);
        assert!(!a_relire(&lu, &["anthropic"], 1_000 + JOUR_MS - 1, false), "moins d'un jour");
        assert!(a_relire(&lu, &["anthropic"], 1_000 + JOUR_MS, false), "un jour");
        assert!(a_relire(&lu, &["anthropic"], 1_000, true), "forcé");
        assert!(a_relire(&lu, &["anthropic", "google"], 2_000, false), "Google connecté depuis");
        assert!(a_relire(&lu, &["anthropic"], 500, false), "horloge en arrière");
    }

    #[test]
    fn panne_reseau_garde_la_liste_et_les_details() {
        let mut ancien = Catalogue { fetched_at_ms: Some(0), meta_at_ms: Some(0), ..Catalogue::default() };
        ancien.fournisseurs.insert("anthropic".into(), vec![m("claude-opus-6")]);
        ancien.fournisseurs.insert("openai".into(), vec![m("gpt-6-sol")]);
        ancien.metadonnees.insert("openai".into(), vec![meta("gpt-6-sol", "gpt-sol", "2026-09-22")]);
        let nouveau = fusionner(
            &ancien,
            vec![("anthropic", Err("hors ligne".into())), ("openai", Ok(vec![m("gpt-6-nova")]))],
            10,
        );
        assert_eq!(nouveau.fournisseurs["anthropic"], vec![m("claude-opus-6")]);
        assert_eq!(nouveau.fournisseurs["openai"], vec![m("gpt-6-nova")]);
        assert_eq!(nouveau.erreurs["anthropic"], "hors ligne");
        assert_eq!(nouveau.metadonnees["openai"].len(), 1, "détails models.dev gardés");
        assert!(!a_relire(&nouveau, &["anthropic", "openai"], 10 + HEURE_MS - 1, false));
        assert!(a_relire(&nouveau, &["anthropic", "openai"], 10 + HEURE_MS, false));
        let sans = fusionner(&nouveau, vec![("openai", Ok(vec![m("gpt-6-nova")]))], 20);
        assert!(!sans.fournisseurs.contains_key("anthropic"));
        // Ancien fichier (0.1.90, { id, label } seulement) toujours lisible.
        let vieux: Catalogue = serde_json::from_value(json!({"fetchedAtMs": 1, "fournisseurs": {"anthropic": [{"id": "claude-opus-5-5", "label": "Claude Opus 5.5"}]}})).unwrap();
        assert_eq!(vieux.fournisseurs["anthropic"][0].label.as_deref(), Some("Claude Opus 5.5"));
    }

    fn efforts(meta: Meta, e: &[&str]) -> Meta {
        Meta { efforts: Some(e.iter().map(|x| (*x).to_string()).collect()), ..meta }
    }

    #[test]
    fn claude_seule_la_generation_actuelle_et_defaut_calcule() {
        let liste: Vec<ModeleListe> = ["claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5",
            "claude-fable-5-1", "claude-opus-4-8", "claude-sonnet-4-6", "claude-opus-4-5-20251101", "claude-haiku-4-5-20251001"]
            .into_iter().map(m).collect();
        let metas = vec![
            meta("claude-fable-5-2", "claude-fable", "2026-11-09"),
            meta("claude-fable-5-1", "claude-fable", "2026-09-01"),
            meta("claude-haiku-5-5", "claude-haiku", "2026-10-07"),
            meta("claude-haiku-4-5", "claude-haiku", "2025-10-15"),
            meta("claude-sonnet-5-5", "claude-sonnet", "2026-09-28"),
            meta("claude-sonnet-4-6", "claude-sonnet", "2026-02-17"),
            meta("claude-opus-5-5", "claude-opus", "2026-09-22"),
            meta("claude-opus-4-8", "claude-opus", "2026-05-28"),
            Meta { obsolete: true, ..meta("claude-opus-4-5-20251101", "claude-opus", "2025-11-24") },
        ];
        let l = construire("anthropic", &liste, &metas);
        assert_eq!(ids(&l, false), ["claude-fable-5-2", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]);
        assert!(l[0].defaut, "le plus récent");
        assert_eq!(l.iter().filter(|m| m.defaut).count(), 1);
        // Anciens gardés (masqués) : une conversation sur Opus 4.8 s'ouvre toujours.
        assert!(ids(&l, true).contains(&"claude-opus-4-8"));
        assert!(ids(&l, true).contains(&"claude-opus-4-5-20251101"), "obsolète");
        assert_eq!(l[0].label, "claude-fable-5-2".replace("claude-fable-5-2", "Fable 5.2"));
    }

    fn codex(id: &str, rang: u32) -> ModeleListe {
        ModeleListe {
            rank: Some(rang),
            efforts: ["low", "medium", "high", "xhigh", "max"].iter().map(|x| (*x).to_string()).collect(),
            ..ModeleListe::new(id)
        }
    }

    fn metas_openai() -> Vec<Meta> {
        vec![
            meta("gpt-6.2-sol", "gpt-sol", "2026-11-17"),
            meta("gpt-6.2-astra", "gpt-astra", "2026-11-17"),
            meta("gpt-6.1-terra", "gpt-terra", "2026-10-26"),
            meta("gpt-6-astra", "gpt-astra", "2026-09-04"),
            meta("gpt-6-sol", "gpt-sol", "2026-09-22"),
            meta("gpt-6-luna", "gpt-luna", "2026-09-22"),
            meta("gpt-5.5", "gpt", "2026-04-23"),
        ]
    }

    #[test]
    fn chatgpt_compte_gratuit_ou_payant() {
        // Offre gratuite : l'API du compte n'annonce pas Astra ; il n'est donc pas proposé.
        let gratuit = vec![codex("gpt-6.2-sol", 1), codex("gpt-6-luna", 7)];
        let l = construire("openai", &gratuit, &metas_openai());
        assert_eq!(ids(&l, false), ["gpt-6.2-sol", "gpt-6-luna"]);
        assert!(!l.iter().any(|m| m.id.contains("astra")));
        let payant = vec![codex("gpt-6.2-sol", 1), codex("gpt-6.2-astra", 2), codex("gpt-6.1-terra", 3),
            codex("gpt-6-astra", 5), codex("gpt-6-sol", 6), codex("gpt-6-luna", 7), codex("gpt-5.5", 13)];
        let l = construire("openai", &payant, &metas_openai());
        assert_eq!(ids(&l, false), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"]);
        assert_eq!(ids(&l, true), ["gpt-6-astra", "gpt-6-sol", "gpt-5.5"]);
        assert!(l[0].defaut, "même date qu'Astra, mieux classé par le fournisseur");
        assert_eq!(l[0].reflexion, ["low", "medium", "high", "xhigh", "max"], "niveaux annoncés par le compte");
        assert_eq!(l[0].reflexion_defaut, "medium");
    }

    #[test]
    fn google_modeles_de_l_offre_et_niveaux_acceptes() {
        let liste = vec![
            ModeleListe { available: Some(false), ..m("claude-opus-5-5-disabled") },
            m("gemini-2.5-flash"),
            m("gemini-3-flash"),
            m("gemini-3.5-flash-lite"),
            m("gemini-3.8-flash-tiered"),
            m("gemini-4-hydrogen-sonar"),
        ];
        let metas = vec![
            efforts(Meta { nom: Some("Gemini 4 Hydrogen".into()), ..meta("gemini-4-hydrogen", "gemini", "2026-11-12") }, &["low", "medium", "high", "xhigh"]),
            efforts(Meta { nom: Some("Gemini 3.8 Flash".into()), ..meta("gemini-3.8-flash", "gemini-flash", "2026-09-02") }, &["low", "medium", "high"]),
            efforts(meta("gemini-3.5-flash-lite", "gemini-flash-lite", "2026-07-21"), &["minimal", "low", "medium", "high"]),
            meta("gemini-2.5-flash", "gemini-flash", "2025-06-17"),
        ];
        let l = construire("google", &liste, &metas);
        assert_eq!(ids(&l, false), ["gemini-4-hydrogen-sonar", "gemini-3.5-flash-lite", "gemini-3.8-flash-tiered"]);
        assert_eq!(ids(&l, true), ["gemini-2.5-flash", "gemini-3-flash"]);
        assert!(!l.iter().any(|m| m.id.contains("claude")), "non inclus dans l'offre");
        assert_eq!(l[0].label, "Gemini 4 Hydrogen");
        assert!(l[0].defaut);
        assert_eq!(l[0].reflexion, ["low", "medium", "high"], "xhigh refusé par Antigravity");
        assert_eq!(l[1].reflexion, ["minimal", "low", "medium", "high"]);
    }

    #[test]
    fn google_minimal_retire_si_le_modele_le_refuse() {
        // Matrice réelle du 01/12/2026 : Gemini 4 Hydrogen et 3.8 Flash refusent
        // `minimal` (400), Flash-Lite l'accepte ; xhigh refusé par tous.
        let liste = vec![m("gemini-4-hydrogen-sonar"), m("gemini-3.8-flash-tiered"), m("gemini-3.5-flash-lite")];
        let tous = ["minimal", "low", "medium", "high", "xhigh"];
        let metas = vec![
            efforts(Meta { nom: Some("Gemini 4 Hydrogen".into()), ..meta("gemini-4-hydrogen", "gemini", "2026-11-12") }, &tous),
            efforts(Meta { nom: Some("Gemini 3.8 Flash".into()), ..meta("gemini-3.8-flash", "gemini-flash", "2026-09-02") }, &tous),
            efforts(meta("gemini-3.5-flash-lite", "gemini-flash-lite", "2026-07-21"), &tous),
        ];
        let l = construire("google", &liste, &metas);
        let niveaux = |id: &str| l.iter().find(|x| x.id == id).unwrap().reflexion.clone();
        assert_eq!(niveaux("gemini-4-hydrogen-sonar"), ["low", "medium", "high"]);
        assert_eq!(niveaux("gemini-3.8-flash-tiered"), ["low", "medium", "high"]);
        assert_eq!(niveaux("gemini-3.5-flash-lite"), ["minimal", "low", "medium", "high"]);
    }

    #[test]
    fn kimi_niveaux_et_modele_deprecie_cache() {
        let liste = vec![m("k3.1-pro"), m("k3.1-pro-highspeed"), m("kimi-for-coding"), m("k3"), m("kimi-k2.7-code")];
        let metas = vec![
            efforts(meta("k3.1-pro", "kimi-pro", "2026-10-23"), &["low", "high", "max"]),
            efforts(meta("k3.1-pro-highspeed", "kimi-pro", "2026-10-23"), &["low", "high", "max"]),
            efforts(meta("kimi-for-coding", "kimi", "2026-09-11"), &["none", "low", "high", "max"]),
            efforts(meta("k3", "kimi", "2026-07-16"), &["none", "low", "high", "max"]),
            Meta { obsolete: true, ..meta("kimi-k2.7-code", "kimi-code", "2026-06-12") },
        ];
        let l = construire("kimi", &liste, &metas);
        assert_eq!(ids(&l, false), ["k3.1-pro", "k3.1-pro-highspeed", "kimi-for-coding"]);
        assert_eq!(ids(&l, true), ["k3", "kimi-k2.7-code"]);
        assert!(l[0].defaut, "même date : l'identifiant le plus court");
        assert_eq!(l[0].reflexion, ["low", "high", "max"]);
        assert_eq!(l[0].reflexion_defaut, "high");
        assert_eq!(l[2].reflexion, ["off", "low", "high", "max"]);
    }

    #[test]
    fn sans_details_models_dev_regles_sur_l_identifiant() {
        // models.dev jamais lu (hors ligne) : famille et version tirées de l'identifiant.
        let liste = vec![m("claude-opus-5-5"), m("claude-opus-4-8"), m("claude-mythos-5-2")];
        let l = construire("anthropic", &liste, &[]);
        assert_eq!(ids(&l, false), ["claude-opus-5-5", "claude-mythos-5-2"]);
        assert_eq!(ids(&l, true), ["claude-opus-4-8"]);
        assert_eq!(l[1].label, "Mythos 5.2");
        assert_eq!(l[0].reflexion, ["off", "low", "medium", "high", "xhigh", "max"]);
        let v = vec![m("gpt-6.2-astra")];
        assert_eq!(construire("openai", &v, &[])[0].label, "GPT-6.2 Astra");
    }

    #[test]
    fn details_models_dev_reduits_aux_fournisseurs_integres() {
        let api = json!({
            "anthropic": {"models": {"claude-haiku-5-5": {"id": "claude-haiku-5-5", "name": "Claude Haiku 5.5", "family": "claude-haiku",
                "release_date": "2026-10-07", "reasoning": true, "reasoning_options": [{"type": "toggle"}, {"type": "effort", "values": ["low", "max"]}],
                "limit": {"context": 1_000_000, "output": 128_000}}}},
            "openai": {"models": {"gpt-5.3-codex": {"id": "gpt-5.3-codex", "status": "deprecated", "reasoning": true}}},
            "google": {"models": {"gemma-x": {"id": "gemma-x", "reasoning": false}}},
            "tenstorrent": {"models": {"x": {"id": "x"}}}
        });
        let metas = extraire_metadonnees(&api);
        assert_eq!(metas.keys().collect::<Vec<_>>(), ["anthropic", "google", "openai"]);
        let haiku = &metas["anthropic"][0];
        assert_eq!(haiku.efforts.as_deref(), Some(&["none".to_string(), "low".into(), "max".into()][..]));
        assert_eq!(haiku.fenetre, Some(1_000_000));
        assert!(metas["openai"][0].obsolete);
        assert_eq!(metas["google"][0].efforts, None);
    }
}
