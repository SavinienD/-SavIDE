//! indic-travail — `activite.etat` : ce qui travaille dans les dossiers du
//! service sans être un tour en cours. Les tours (conversations et sous-agents)
//! sont déjà connus de la fenêtre par `sessions.list` et les événements
//! « status » ; il manquait :
//! - les attentes d'une session : guets en cours, mode sans fin qui relance,
//!   relance /goal programmée (lues dans `<données>/session_state/<id>.json`) ;
//! - les agents en ligne de commande confiés depuis le REPL (`agents_cli.*`,
//!   `agents_*`) et ceux du service (`agents.*`) : fichiers `etat.json` des files
//!   `<données du projet>/agents-cli`, `…/agents`.
//!
//! Lecture seule et légère (quelques petits fichiers, aucun processus lancé :
//! la fenêtre interroge au plus toutes les 5 s, seulement quand elle est visible).
//! Le heartbeat ne compte pas : il réveille à intervalle fixe et ne « travaille » pas.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use axecode_core::SessionMeta;
use serde_json::{json, Value};

/// Une tâche d'agent CLI plus ancienne que ça n'est plus comptée (file laissée
/// « en cours » par un service arrêté net) : on ne vérifie pas le processus, ce qui
/// lancerait `tasklist` sous Windows à chaque interrogation.
pub const AGENT_CLI_MAX_MS: i64 = 12 * 3_600_000;

/// Statuts d'un guet terminé (`guet::libelle_statut`).
const GUET_FINI: [&str; 5] = ["termine", "reussi", "delai_depasse", "interrompu", "erreur"];

/// Attentes d'une session d'après son état (`session_state/<id>.json`) :
/// (guets en cours, mode sans fin en marche, relance /goal programmée).
pub fn attentes_de(etat: &Value) -> (usize, bool, bool) {
    let actif = |g: &Value| {
        g.get("statut")
            .and_then(Value::as_str)
            .map_or(true, |s| !GUET_FINI.contains(&s))
    };
    let guets = match etat.get("guets") {
        Some(Value::Array(a)) => a.iter().filter(|g| actif(g)).count(),
        Some(Value::Object(o)) => o.values().filter(|g| actif(g)).count(),
        _ => 0,
    };
    let sans_fin = etat
        .get("sans_fin")
        .and_then(|f| f.get("status"))
        .and_then(Value::as_str)
        == Some("running");
    let goal = etat.get("goal").is_some_and(|g| {
        g.get("status").and_then(Value::as_str) == Some("active")
            && g.get("next_relaunch_ms").is_some_and(|n| !n.is_null())
    });
    (guets, sans_fin, goal)
}

/// Tâches actives d'une file d'agents (`<file>/<id>/etat.json`).
pub fn taches_actives(file: &Path, maintenant_ms: i64) -> usize {
    let Ok(entrees) = std::fs::read_dir(file) else { return 0 };
    let mut n = 0;
    for entree in entrees.flatten() {
        let Ok(octets) = std::fs::read(entree.path().join("etat.json")) else { continue };
        let Ok(etat) = serde_json::from_slice::<Value>(&octets) else { continue };
        let statut = etat.get("statut").and_then(Value::as_str).unwrap_or("");
        if statut != "en_cours" && statut != "en_attente" {
            continue;
        }
        let debut = etat.get("debutMs").and_then(Value::as_i64);
        if debut.is_some_and(|d| maintenant_ms - d > AGENT_CLI_MAX_MS) {
            continue;
        }
        n += 1;
    }
    n
}

/// Files d'agents d'un dossier (sans doublon).
fn files_du_dossier(data_dir: &Path, dossier: &Path) -> Vec<PathBuf> {
    let projet = axecode_harness::project_data_dir(dossier);
    let projet_service = axecode_harness::datadir::project_data_dir_in(data_dir, dossier);
    let mut files = vec![
        projet.join("agents-cli"),
        projet.join("agents"),
        projet_service.join("agents-cli"),
        projet_service.join("agents"),
    ];
    files.sort();
    files.dedup();
    files
}

/// Réponse de `activite.etat` pour les sessions visibles `metas`.
pub fn etat(data_dir: &Path, metas: &[SessionMeta], maintenant_ms: i64) -> Value {
    let mut attentes = Vec::new();
    let mut dossiers: BTreeMap<String, ()> = BTreeMap::new();
    for m in metas {
        if m.archived {
            continue;
        }
        if !m.scratch {
            dossiers.insert(m.workspace_id.clone(), ());
        }
        let chemin = data_dir.join("session_state").join(format!("{}.json", m.id));
        let Ok(octets) = std::fs::read(&chemin) else { continue };
        let Ok(v) = serde_json::from_slice::<Value>(&octets) else { continue };
        let (guets, sans_fin, goal) = attentes_de(&v);
        if guets > 0 || sans_fin || goal {
            attentes.push(json!({
                "id": m.id, "workspaceId": m.workspace_id,
                "guets": guets, "sansFin": sans_fin, "goal": goal,
            }));
        }
    }
    let mut agents_cli = Vec::new();
    for dossier in dossiers.keys() {
        let n: usize = files_du_dossier(data_dir, Path::new(dossier))
            .iter()
            .map(|f| taches_actives(f, maintenant_ms))
            .sum();
        if n > 0 {
            agents_cli.push(json!({"workspaceId": dossier, "enCours": n}));
        }
    }
    json!({"attentes": attentes, "agentsCli": agents_cli})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attentes_guets_sans_fin_goal() {
        let v = json!({"guets": [{"id": "a", "statut": "attente"}, {"id": "b", "statut": "termine"}],
            "sans_fin": {"status": "running"}, "heartbeat": {"every": 5}});
        assert_eq!(attentes_de(&v), (1, true, false));
        let v = json!({"goal": {"status": "active", "next_relaunch_ms": 12}});
        assert_eq!(attentes_de(&v), (0, false, true));
        let v = json!({"goal": {"status": "active", "next_relaunch_ms": null}, "heartbeat": {"every": 5}});
        assert_eq!(attentes_de(&v), (0, false, false));
    }

    #[test]
    fn taches_actives_compte_les_tours_recents_en_cours() {
        let dir = std::env::temp_dir().join(format!("axe-activite-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ecrire = |id: &str, v: Value| {
            std::fs::create_dir_all(dir.join(id)).unwrap();
            std::fs::write(dir.join(id).join("etat.json"), v.to_string()).unwrap();
        };
        let now = 100 * 3_600_000;
        ecrire("t1", json!({"statut": "en_cours", "debutMs": now - 1_000}));
        ecrire("t2", json!({"statut": "termine", "debutMs": now - 1_000}));
        ecrire("t3", json!({"statut": "en_attente"}));
        ecrire("t4", json!({"statut": "en_cours", "debutMs": now - AGENT_CLI_MAX_MS - 1}));
        assert_eq!(taches_actives(&dir, now), 2);
        assert_eq!(taches_actives(&dir.join("absent"), now), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
