// e4 — empreintes des skills du répertoire partagé du serveur.
// Renvoie nom -> "taille:mtime" du SKILL.md de chaque sous-dossier. Dossier
// absent (poste Windows sans montage) : erreur, l'UI retentera au tick suivant.
use std::collections::BTreeMap;
use std::time::UNIX_EPOCH;

#[tauri::command]
pub(crate) async fn shared_skills_fingerprints(dir: String) -> Result<BTreeMap<String, String>, String> {
    // 0.1.91 : hors du fil de l'interface (disque), voir zones_deplacement.rs / flux_regroupe.rs.
    tauri::async_runtime::spawn_blocking(move || shared_skills_fingerprints_bloquant(dir)).await.map_err(|e| e.to_string())?
}

fn shared_skills_fingerprints_bloquant(dir: String) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("{dir}: {e}"))?;
    for entry in entries.flatten() {
        let skill = entry.path().join("SKILL.md");
        let Ok(meta) = std::fs::metadata(&skill) else { continue };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        out.insert(entry.file_name().to_string_lossy().into_owned(), format!("{}:{}", meta.len(), mtime));
    }
    Ok(out)
}
