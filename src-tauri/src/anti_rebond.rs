//! 0.1.90 : anti-rebond du watcher de fichiers de l'espace. Une rafale d'événements (un agent
//! qui écrit 50 fichiers, un `npm install`) n'envoie qu'un lot à la page, au plus une fois par
//! ANTI_REBOND (calme de 500 ms), ou au bout de ATTENTE_MAX si les écritures ne s'arrêtent pas.
//! Les dossiers lourds (.git, node_modules, target…) sont déjà écartés avant (platform.rs).

use std::collections::BTreeSet;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant};

pub(crate) const ANTI_REBOND: Duration = Duration::from_millis(500);
pub(crate) const ATTENTE_MAX: Duration = Duration::from_secs(3);
/// Au-delà, un seul événement « tout l'arbre » (chemin vide) au lieu d'un par fichier.
pub(crate) const LOT_MAX: usize = 300;

#[derive(Debug, Default)]
pub(crate) struct AntiRebond {
    chemins: BTreeSet<String>,
    premier: Option<Instant>,
    dernier: Option<Instant>,
}

impl AntiRebond {
    /// Note un chemin relatif modifié (vide = « quelque chose a changé »).
    pub(crate) fn noter(&mut self, chemin: String, maintenant: Instant) {
        self.chemins.insert(chemin);
        self.premier.get_or_insert(maintenant);
        self.dernier = Some(maintenant);
    }

    /// Instant où le lot en attente partira (None : rien en attente).
    pub(crate) fn echeance(&self) -> Option<Instant> {
        let (premier, dernier) = (self.premier?, self.dernier?);
        Some((dernier + ANTI_REBOND).min(premier + ATTENTE_MAX))
    }

    /// Le lot à envoyer s'il est mûr (calme de ANTI_REBOND ou ATTENTE_MAX dépassée).
    pub(crate) fn vider_si_pret(&mut self, maintenant: Instant) -> Option<Vec<String>> {
        if self.echeance()? > maintenant {
            return None;
        }
        self.premier = None;
        self.dernier = None;
        let lot = std::mem::take(&mut self.chemins);
        if lot.len() > LOT_MAX {
            return Some(vec![String::new()]);
        }
        Some(lot.into_iter().collect())
    }
}

/// 0.1.90 : « ~/… » (chemin cité dans le chat) -> dossier personnel (HOME, sinon USERPROFILE).
pub(crate) fn developper_tilde(chemin: &str) -> std::path::PathBuf {
    if let Some(reste) = chemin.strip_prefix("~/").or_else(|| chemin.strip_prefix("~\\")) {
        let maison = std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var_os("USERPROFILE"));
        if let Some(maison) = maison {
            return std::path::PathBuf::from(maison).join(reste);
        }
    }
    std::path::PathBuf::from(chemin)
}

pub(crate) type Partage = Arc<(Mutex<AntiRebond>, Condvar)>;

pub(crate) fn nouveau() -> Partage {
    Arc::new((Mutex::new(AntiRebond::default()), Condvar::new()))
}

/// Appelé par le watcher : note le chemin et réveille le fil d'envoi.
pub(crate) fn noter(partage: &Partage, chemin: String) {
    let (verrou, signal) = &**partage;
    if let Ok(mut etat) = verrou.lock() {
        etat.noter(chemin, Instant::now());
    }
    signal.notify_one();
}

/// Fil d'envoi : il vit tant que le watcher (seul détenteur fort du partage) existe.
pub(crate) fn lancer<F>(partage: &Partage, mut envoyer: F)
where
    F: FnMut(Vec<String>) + Send + 'static,
{
    let faible: Weak<(Mutex<AntiRebond>, Condvar)> = Arc::downgrade(partage);
    let _ = std::thread::Builder::new()
        .name("axe-arbre-anti-rebond".into())
        .spawn(move || loop {
            let lot = {
                let Some(fort) = faible.upgrade() else { break };
                let (verrou, signal) = &*fort;
                let Ok(mut etat) = verrou.lock() else { break };
                let maintenant = Instant::now();
                match etat.vider_si_pret(maintenant) {
                    Some(lot) => Some(lot),
                    None => {
                        // Rien de mûr : on dort jusqu'à l'échéance (ou 1 s, pour voir si le
                        // watcher existe encore), réveillé plus tôt par un nouvel événement.
                        let attente = etat
                            .echeance()
                            .map(|t| t.saturating_duration_since(maintenant))
                            .unwrap_or(Duration::from_secs(1))
                            .max(Duration::from_millis(10));
                        let _ = signal.wait_timeout(etat, attente);
                        None
                    }
                }
            };
            if let Some(lot) = lot {
                envoyer(lot);
            }
        });
}

#[cfg(test)]
mod tests_anti_rebond {
    use super::*;

    #[test]
    fn tilde_developpe_vers_le_dossier_personnel() {
        let p = developper_tilde("~/a/b.md");
        assert!(p.ends_with("a/b.md"));
        assert!(!p.to_string_lossy().starts_with('~'));
        assert_eq!(developper_tilde("/x/y.md"), std::path::PathBuf::from("/x/y.md"));
    }

    #[test]
    fn une_rafale_donne_un_seul_lot_apres_500_ms_de_calme() {
        let t0 = Instant::now();
        let mut a = AntiRebond::default();
        for i in 0..50u64 {
            a.noter(format!("src/f{}.ts", i % 10), t0 + Duration::from_millis(i * 10));
        }
        let fin = t0 + Duration::from_millis(490);
        assert_eq!(a.vider_si_pret(fin + Duration::from_millis(499)), None);
        let lot = a.vider_si_pret(fin + ANTI_REBOND).expect("lot mûr");
        assert_eq!(lot.len(), 10, "doublons fusionnés");
        assert_eq!(a.vider_si_pret(fin + Duration::from_secs(10)), None, "plus rien en attente");
    }

    #[test]
    fn ecritures_sans_fin_envoyees_au_plus_tard_apres_attente_max() {
        let t0 = Instant::now();
        let mut a = AntiRebond::default();
        let mut t = t0;
        while t < t0 + ATTENTE_MAX {
            a.noter("journal.log".into(), t);
            assert!(t == t0 || a.vider_si_pret(t).is_none());
            t += Duration::from_millis(100);
        }
        a.noter("journal.log".into(), t);
        assert_eq!(a.vider_si_pret(t), Some(vec!["journal.log".to_string()]));
    }

    #[test]
    fn gros_lot_devient_un_seul_evenement_tout_l_arbre() {
        let t0 = Instant::now();
        let mut a = AntiRebond::default();
        for i in 0..(LOT_MAX + 1) {
            a.noter(format!("f{i}"), t0);
        }
        assert_eq!(a.vider_si_pret(t0 + ANTI_REBOND), Some(vec![String::new()]));
    }

    #[test]
    fn le_fil_envoie_puis_s_arrete_quand_le_watcher_disparait() {
        let partage = nouveau();
        let (tx, rx) = std::sync::mpsc::channel();
        lancer(&partage, move |lot| {
            let _ = tx.send(lot);
        });
        noter(&partage, "a.txt".into());
        noter(&partage, "a.txt".into());
        let lot = rx.recv_timeout(Duration::from_secs(3)).expect("lot envoyé");
        assert_eq!(lot, vec!["a.txt".to_string()]);
        assert!(rx.recv_timeout(Duration::from_millis(700)).is_err(), "un seul lot");
        drop(partage);
        // Le fil se termine (l'émetteur est libéré) en ~1 s.
        assert!(matches!(
            rx.recv_timeout(Duration::from_secs(3)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        ));
    }
}
