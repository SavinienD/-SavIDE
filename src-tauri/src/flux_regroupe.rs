//! 0.1.91 — flux du service regroupé avant la page (« fenêtre qui ne répond plus pendant
//! que l'agent travaille »).
//!
//! Chaque morceau de texte en flux (`text_delta`, `thinking_delta`, sortie `repl_stream`) de
//! CHAQUE session (sous-agents compris) partait vers la WebView un par un : une évaluation de
//! script sur le fil de l'interface par morceau (des centaines par seconde avec trois
//! sous-agents), autant de rendus de la page, et les écouteurs relançaient des appels IPC.
//! Ici : les morceaux d'une même session sont fusionnés et envoyés au plus toutes les
//! `INTERVALLE` ; tout autre événement (statut, entrée du journal, début/fin d'outil…) part
//! tout de suite, précédé des morceaux en attente de sa session (l'ordre est gardé).
//! Les morceaux ne vont à la page (`axe://daemon`) que pour les sessions affichées
//! (`daemon_flux_abonner`) ; le pont du chat (`bridge_event`) les reçoit tous, regroupés.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use axecode_daemon::protocol::Event as DaemonEvent;
use serde_json::Value;

/// Au plus un envoi de morceaux par session toutes les 80 ms (12 par seconde).
pub(crate) const INTERVALLE: Duration = Duration::from_millis(80);

/// Types d'événements `stream` qui ne sont que des morceaux de texte (fusionnables).
fn champ_morceau(kind: &str) -> Option<&'static str> {
    match kind {
        "text_delta" | "thinking_delta" => Some("delta"),
        "repl_stream" => Some("text"),
        _ => None,
    }
}

/// `(type, callId)` d'un morceau de texte en flux, `None` pour tout autre événement.
pub(crate) fn cle_morceau(event: &DaemonEvent) -> Option<(String, String)> {
    if event.event != "stream" {
        return None;
    }
    let data = event.data.get("event")?;
    let kind = data.get("type")?.as_str()?;
    champ_morceau(kind)?;
    let call = data.get("callId").and_then(Value::as_str).unwrap_or("").to_string();
    Some((kind.to_string(), call))
}

/// Ajoute le texte de `suite` au morceau `dans` (même session, même type, même appel).
fn fusionner(dans: &mut DaemonEvent, suite: &DaemonEvent) -> bool {
    let (Some(a), Some(b)) = (cle_morceau(dans), cle_morceau(suite)) else { return false };
    if a != b || dans.session_id != suite.session_id {
        return false;
    }
    let Some(champ) = champ_morceau(&a.0) else { return false };
    let ajout = suite.data.get("event").and_then(|e| e.get(champ)).and_then(Value::as_str).unwrap_or("");
    let Some(evt) = dans.data.get_mut("event").and_then(Value::as_object_mut) else { return false };
    let mut texte = evt.get(champ).and_then(Value::as_str).unwrap_or("").to_string();
    texte.push_str(ajout);
    evt.insert(champ.to_string(), Value::String(texte));
    true
}

/// Morceaux en attente, dans l'ordre d'arrivée (toutes sessions confondues).
#[derive(Default)]
pub(crate) struct Regroupeur {
    attente: Vec<DaemonEvent>,
    pub(crate) recus: u64,
    pub(crate) envoyes: u64,
}

impl Regroupeur {
    /// Un événement arrive : rend ce qu'il faut envoyer tout de suite (dans l'ordre).
    pub(crate) fn pousser(&mut self, event: DaemonEvent) -> Vec<DaemonEvent> {
        self.recus += 1;
        if cle_morceau(&event).is_some() {
            // Fusion avec le DERNIER morceau en attente de la même session, s'il est du même
            // type et du même appel (sinon nouveau morceau : l'ordre de la session est gardé).
            let dernier = self.attente.iter_mut().rev().find(|e| e.session_id == event.session_id);
            if let Some(dernier) = dernier {
                if fusionner(dernier, &event) {
                    return Vec::new();
                }
            }
            self.attente.push(event);
            return Vec::new();
        }
        // Événement immédiat : d'abord les morceaux en attente de sa session.
        let mut sortie = Vec::new();
        if event.session_id.is_some() {
            let (avant, reste): (Vec<_>, Vec<_>) =
                std::mem::take(&mut self.attente).into_iter().partition(|e| e.session_id == event.session_id);
            self.attente = reste;
            sortie.extend(avant);
        } else {
            sortie.append(&mut self.attente);
        }
        sortie.push(event);
        self.envoyes += sortie.len() as u64;
        sortie
    }

    /// Fin de l'intervalle : tous les morceaux en attente partent.
    pub(crate) fn vider(&mut self) -> Vec<DaemonEvent> {
        let sortie = std::mem::take(&mut self.attente);
        self.envoyes += sortie.len() as u64;
        sortie
    }

    pub(crate) fn en_attente(&self) -> bool {
        !self.attente.is_empty()
    }
}

/// Relaie les événements d'un client démon : `envoyer` est appelé pour chaque événement
/// (regroupé), jamais plus d'une fois par `INTERVALLE` et par session pour les morceaux.
pub(crate) async fn relayer(
    mut rx: tokio::sync::mpsc::UnboundedReceiver<DaemonEvent>,
    mut envoyer: impl FnMut(&DaemonEvent),
) {
    let mut regroupeur = Regroupeur::default();
    let mut echeance: Option<tokio::time::Instant> = None;
    loop {
        let recu = match echeance {
            Some(quand) => tokio::select! {
                recu = rx.recv() => recu.map(Some),
                _ = tokio::time::sleep_until(quand) => Some(None),
            },
            None => rx.recv().await.map(Some),
        };
        match recu {
            None => {
                for e in regroupeur.vider() {
                    envoyer(&e);
                }
                return;
            }
            Some(Some(event)) => {
                for e in regroupeur.pousser(event) {
                    envoyer(&e);
                }
                if regroupeur.en_attente() && echeance.is_none() {
                    echeance = Some(tokio::time::Instant::now() + INTERVALLE);
                }
                if !regroupeur.en_attente() {
                    echeance = None;
                }
            }
            Some(None) => {
                for e in regroupeur.vider() {
                    envoyer(&e);
                }
                echeance = None;
            }
        }
    }
}

// ----- abonnements de la page aux morceaux en flux ----------------------------------------

fn abonnes() -> &'static Mutex<HashMap<String, usize>> {
    static A: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    A.get_or_init(Default::default)
}

/// Faut-il envoyer cet événement à la page (`axe://daemon`) ? Tout, sauf les morceaux de
/// texte des sessions que la page n'affiche pas.
pub(crate) fn pour_la_page(event: &DaemonEvent) -> bool {
    if cle_morceau(event).is_none() {
        return true;
    }
    let Some(id) = event.session_id.as_deref() else { return true };
    abonnes().lock().map(|a| a.contains_key(id)).unwrap_or(true)
}

pub(crate) fn abonner(session_id: &str, actif: bool) {
    let Ok(mut a) = abonnes().lock() else { return };
    if actif {
        *a.entry(session_id.to_string()).or_insert(0) += 1;
    } else if let Some(n) = a.get_mut(session_id) {
        *n = n.saturating_sub(1);
        if *n == 0 {
            a.remove(session_id);
        }
    }
}

/// La page affiche (ou n'affiche plus) le flux en direct d'une session.
#[tauri::command]
pub(crate) async fn daemon_flux_abonner(session_id: String, actif: bool) -> Result<(), String> {
    abonner(&session_id, actif);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn morceau(session: &str, kind: &str, texte: &str) -> DaemonEvent {
        let champ = if kind == "repl_stream" { "text" } else { "delta" };
        DaemonEvent {
            event: "stream".into(),
            session_id: Some(session.into()),
            data: json!({"event": {"type": kind, champ: texte, "callId": "c1"}}),
        }
    }
    fn statut(session: &str, s: &str) -> DaemonEvent {
        DaemonEvent { event: "status".into(), session_id: Some(session.into()), data: json!({"status": s}) }
    }
    fn texte(e: &DaemonEvent) -> String {
        let ev = &e.data["event"];
        ev["delta"].as_str().or(ev["text"].as_str()).unwrap_or("").to_string()
    }

    #[test]
    fn morceaux_fusionnes_par_session_et_ordre_garde() {
        let mut r = Regroupeur::default();
        for t in ["Bon", "jour", " à", " tous"] {
            assert!(r.pousser(morceau("a", "text_delta", t)).is_empty());
        }
        assert!(r.pousser(morceau("b", "text_delta", "x")).is_empty());
        assert!(r.pousser(morceau("a", "thinking_delta", "réflexion")).is_empty());
        assert!(r.pousser(morceau("a", "thinking_delta", " suite")).is_empty());
        let sortie = r.vider();
        assert_eq!(sortie.len(), 3);
        assert_eq!(texte(&sortie[0]), "Bonjour à tous");
        assert_eq!(texte(&sortie[1]), "x");
        assert_eq!(texte(&sortie[2]), "réflexion suite");
    }

    #[test]
    fn statut_immediat_precede_des_morceaux_de_sa_session() {
        let mut r = Regroupeur::default();
        r.pousser(morceau("a", "text_delta", "fin du texte"));
        r.pousser(morceau("b", "text_delta", "autre"));
        let sortie = r.pousser(statut("a", "idle"));
        assert_eq!(sortie.len(), 2);
        assert_eq!(texte(&sortie[0]), "fin du texte");
        assert_eq!(sortie[1].event, "status");
        // Le morceau de « b » reste en attente.
        assert!(r.en_attente());
        assert_eq!(r.vider().len(), 1);
    }

    #[test]
    fn evenements_non_fusionnables_partent_tels_quels() {
        let mut r = Regroupeur::default();
        let debut = DaemonEvent {
            event: "stream".into(),
            session_id: Some("a".into()),
            data: json!({"event": {"type": "repl_start", "callId": "c1", "code": "print(1)"}}),
        };
        assert_eq!(r.pousser(debut).len(), 1);
        r.pousser(morceau("a", "repl_stream", "1\n"));
        r.pousser(morceau("a", "repl_stream", "2\n"));
        let fin = DaemonEvent {
            event: "stream".into(),
            session_id: Some("a".into()),
            data: json!({"event": {"type": "repl_done", "callId": "c1"}}),
        };
        let sortie = r.pousser(fin);
        assert_eq!(sortie.len(), 2);
        assert_eq!(texte(&sortie[0]), "1\n2\n");
    }

    #[test]
    fn page_ne_recoit_les_morceaux_que_des_sessions_affichees() {
        let m = morceau("session-affichee-test", "text_delta", "x");
        assert!(!pour_la_page(&m));
        assert!(pour_la_page(&statut("session-affichee-test", "running")));
        abonner("session-affichee-test", true);
        abonner("session-affichee-test", true);
        assert!(pour_la_page(&m));
        abonner("session-affichee-test", false);
        assert!(pour_la_page(&m));
        abonner("session-affichee-test", false);
        assert!(!pour_la_page(&m));
    }

    /// Banc : un tour avec trois sous-agents et le parent en flux pendant 10 s (60 morceaux
    /// par seconde et par session, comme mesuré sur le poste, 3 s), relayé par `relayer`.
    /// Avant : un envoi à la page par morceau ; après : au plus 1 / 80 ms / session.
    #[tokio::test]
    async fn banc_trois_sous_agents_en_flux() {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let envois = std::sync::Arc::new(Mutex::new(Vec::<(tokio::time::Instant, DaemonEvent)>::new()));
        let e2 = envois.clone();
        let relais = tokio::spawn(relayer(rx, move |e| e2.lock().unwrap().push((tokio::time::Instant::now(), e.clone()))));
        let sessions = ["parent", "enfant1", "enfant2", "enfant3"];
        let mut recus = 0u64;
        let debut = tokio::time::Instant::now();
        for pas in 0..180u64 {
            for s in sessions {
                tx.send(morceau(s, "text_delta", "mot ")).unwrap();
                recus += 1;
            }
            if pas % 60 == 0 {
                tx.send(statut("enfant1", "running")).unwrap();
                recus += 1;
            }
            tokio::time::sleep(Duration::from_micros(16_667)).await;
        }
        drop(tx);
        relais.await.unwrap();
        let envois = envois.lock().unwrap();
        let duree = tokio::time::Instant::now().duration_since(debut).as_secs_f64();
        let par_seconde = envois.len() as f64 / duree;
        println!("BANC_FLUX recus={recus} envoyes={} duree={duree:.1}s envois_par_s={par_seconde:.1} (avant : {:.1}/s)", envois.len(), recus as f64 / duree);
        // Texte intact.
        let total: usize = envois.iter().filter(|(_, e)| e.session_id.as_deref() == Some("enfant2")).map(|(_, e)| texte(e).len()).sum();
        assert_eq!(total, 180 * "mot ".len());
        // Au plus ~12,5 envois de morceaux par seconde et par session (+ les statuts).
        assert!(par_seconde <= 4.0 * 13.0 + 1.0, "{par_seconde}");
        assert!(par_seconde * 4.0 < recus as f64 / duree, "réduction insuffisante");
    }
}
