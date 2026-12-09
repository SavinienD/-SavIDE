//! Essais RÉELS de Gemini par l'abonnement Google (Antigravity), lancés à la main :
//! `AXECODE_GOOGLE_REEL=1 XDG_DATA_HOME=<dossier avec axecode/google-auth.json> cargo test -p axecode-google --test abonnement_reel -- --ignored --nocapture --test-threads=1`.
//! Sans `AXECODE_GOOGLE_REEL`, chaque essai s'arrête tout de suite (jamais en CI).

use std::collections::HashSet;

use axecode_core::{
    ChatMessage, Effort, ModelRef, Part, PartKind, Provider, ProviderRequest, Role, StopReason, StreamEvent, ToolDescriptor,
    ToolResultImage, Usage,
};
use axecode_google::GoogleProvider;
use futures::StreamExt;
use serde_json::{json, Value};

fn actif() -> bool {
    std::env::var("AXECODE_GOOGLE_REEL").is_ok_and(|v| v == "1")
}

fn modele() -> String {
    std::env::var("AXECODE_GOOGLE_REEL_MODELE").unwrap_or_else(|_| "gemini-3-flash".into())
}

fn user(text: &str) -> ChatMessage {
    ChatMessage { role: Role::User, parts: vec![Part::Text { text: text.into(), meta: None }] }
}

fn outil_addition() -> ToolDescriptor {
    ToolDescriptor {
        name: "addition".into(),
        description: "Additionne deux entiers et rend la somme exacte. À utiliser pour TOUT calcul.".into(),
        input_schema: json!({
            "type": "object",
            "properties": {"a": {"type": "integer"}, "b": {"type": "integer"}},
            "required": ["a", "b"],
            "additionalProperties": false
        }),
    }
}

/// Réponse complète du modèle, reconstruite depuis le flux comme le fait l'appli.
async fn tour(provider: &GoogleProvider, mut request: ProviderRequest) -> (ChatMessage, StopReason, Usage) {
    request.effort = Some(Effort::Low);
    let mut stream = provider.stream(request).await.unwrap_or_else(|err| panic!("stream refusé : {err}"));
    let mut parts: Vec<(usize, Part, String)> = Vec::new();
    let mut fin = None;
    while let Some(event) = stream.next().await {
        match event.unwrap_or_else(|err| panic!("erreur du flux : {err}")) {
            StreamEvent::PartStart { index, kind, tool } => {
                let part = match kind {
                    PartKind::Text => Part::Text { text: String::new(), meta: None },
                    PartKind::Thinking => Part::Thinking { text: String::new(), meta: None },
                    PartKind::ToolCall => {
                        let intro = tool.expect("appel sans nom");
                        Part::ToolCall { id: intro.id, name: intro.name, input: Value::Null, meta: None }
                    }
                };
                parts.push((index, part, String::new()));
            }
            StreamEvent::TextDelta { index, delta } | StreamEvent::ThinkingDelta { index, delta } => {
                if let Some((_, Part::Text { text, .. } | Part::Thinking { text, .. }, _)) = parts.iter_mut().find(|p| p.0 == index) {
                    text.push_str(&delta);
                }
            }
            StreamEvent::ToolJsonDelta { index, chunk } => {
                if let Some(p) = parts.iter_mut().find(|p| p.0 == index) {
                    p.2.push_str(&chunk);
                }
            }
            StreamEvent::PartMeta { index, meta } => {
                if let Some(p) = parts.iter_mut().find(|p| p.0 == index) {
                    let slot = match &mut p.1 {
                        Part::Text { meta, .. } | Part::Thinking { meta, .. } | Part::ToolCall { meta, .. } => meta,
                        _ => continue,
                    };
                    let mut merged = slot.take().unwrap_or_else(|| json!({}));
                    if let (Some(m), Some(n)) = (merged.as_object_mut(), meta.as_object()) {
                        for (k, v) in n {
                            m.insert(k.clone(), v.clone());
                        }
                    }
                    *slot = Some(merged);
                }
            }
            StreamEvent::MessageStop { stop_reason, usage } => fin = Some((stop_reason, usage)),
            _ => {}
        }
    }
    let parts = parts
        .into_iter()
        .map(|(_, part, json)| match part {
            Part::ToolCall { id, name, meta, .. } => {
                Part::ToolCall { id, name, input: serde_json::from_str(&json).unwrap_or(Value::Null), meta }
            }
            other => other,
        })
        .collect();
    let (stop, usage) = fin.expect("flux sans MessageStop");
    (ChatMessage { role: Role::Assistant, parts }, stop, usage)
}

fn texte(message: &ChatMessage) -> String {
    message
        .parts
        .iter()
        .filter_map(|p| match p {
            Part::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("")
}

/// Exécute les appels d'outil d'un tour (addition réelle) ; rend les résultats.
fn executer(message: &ChatMessage, ids: &mut HashSet<String>) -> Vec<Part> {
    let mut out = Vec::new();
    for part in &message.parts {
        if let Part::ToolCall { id, name, input, .. } = part {
            assert!(ids.insert(id.clone()), "identifiant d'appel réutilisé : {id}");
            assert!(id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'), "identifiant refusé par Claude : {id}");
            assert_eq!(name, "addition");
            let a = input.get("a").and_then(Value::as_i64).expect("a");
            let b = input.get("b").and_then(Value::as_i64).expect("b");
            out.push(Part::ToolResult {
                tool_call_id: id.clone(),
                content: format!("{}", a + b),
                images: Vec::<ToolResultImage>::new(),
                is_error: false,
                meta: None,
            });
        }
    }
    out
}

fn provider() -> GoogleProvider {
    GoogleProvider::from_default_sources().expect("compte Google (XDG_DATA_HOME/axecode/google-auth.json)")
}

#[tokio::test]
#[ignore]
async fn reel_modeles_et_offre() {
    if !actif() {
        return;
    }
    let p = provider();
    let modeles = p.available_models().await.expect("fetchAvailableModels");
    for m in &modeles {
        println!("modèle {} | {:?} | dispo {:?}", m.id, m.label, m.available);
    }
    assert!(modeles.iter().any(|m| m.id == modele() && m.available != Some(false)), "{} absent de l'offre", modele());
    let compte = p.refresh_account().await.expect("loadCodeAssist");
    println!("offre : {:?} ({:?})", axecode_google::auth::plan_label(compte.user_tier.as_deref(), compte.user_tier_name.as_deref()), compte.user_tier);
    let statut = axecode_google::load_default_auth_status().unwrap();
    println!("carte : {:?}", statut.user_tier);
    assert!(statut.user_tier.is_some());
}

#[tokio::test]
#[ignore]
async fn reel_dix_tours_avec_outil() {
    if !actif() {
        return;
    }
    let p = provider();
    let mut transcript = Vec::new();
    let mut ids = HashSet::new();
    let mut appels = 0;
    for i in 1..=10i64 {
        let (a, b) = (1000 * i + 7, 37 * i + 3);
        transcript.push(user(&format!("Tour {i} : avec l'outil addition, calcule {a} + {b}, puis réponds seulement « Résultat {i} : <somme> ».")));
        let mut fini = false;
        for _ in 0..4 {
            let mut req = ProviderRequest::new(ModelRef::new("google", modele()), transcript.clone());
            req.system_prompt = Some("Tu es un assistant de test. Utilise toujours l'outil addition pour calculer.".into());
            req.tools = vec![outil_addition()];
            let (reponse, stop, _) = tour(&p, req).await;
            let resultats = executer(&reponse, &mut ids);
            transcript.push(reponse.clone());
            if resultats.is_empty() {
                let t = texte(&reponse);
                println!("tour {i} : {t:?} ({stop:?})");
                assert!(t.contains(&format!("{}", a + b)), "tour {i} : mauvaise somme : {t}");
                fini = true;
                break;
            }
            appels += resultats.len();
            transcript.push(ChatMessage { role: Role::User, parts: resultats });
        }
        assert!(fini, "tour {i} sans réponse finale");
    }
    assert!(appels >= 10, "au moins un appel d'outil par tour ({appels})");
}

#[tokio::test]
#[ignore]
async fn reel_claude_puis_gemini() {
    if !actif() {
        return;
    }
    // Début de conversation écrit par Claude : réflexion signée par Anthropic, appel toolu_…, résultat.
    let transcript = vec![
        user("Calcule 1234 + 4321 avec l'outil addition."),
        ChatMessage {
            role: Role::Assistant,
            parts: vec![
                Part::Thinking { text: "Je dois utiliser l'outil addition.".into(), meta: Some(json!({"provider": "anthropic", "signature": "EqQBCkYIBxgCKkDfauxsignatureanthropic"})) },
                Part::Text { text: "J'appelle l'outil.".into(), meta: None },
                Part::ToolCall { id: "toolu_01AbCdEfGh".into(), name: "addition".into(), input: json!({"a": 1234, "b": 4321}), meta: None },
            ],
        },
        ChatMessage {
            role: Role::User,
            parts: vec![Part::ToolResult { tool_call_id: "toolu_01AbCdEfGh".into(), content: "5555".into(), images: Vec::new(), is_error: false, meta: None }],
        },
        ChatMessage { role: Role::Assistant, parts: vec![Part::Text { text: "Résultat : 5555.".into(), meta: None }] },
        user("Maintenant ajoute 45 au résultat précédent avec l'outil, puis donne la somme."),
    ];
    let p = provider();
    let mut transcript = transcript;
    let mut ids = HashSet::new();
    for _ in 0..4 {
        let mut req = ProviderRequest::new(ModelRef::new("google", modele()), transcript.clone());
        req.tools = vec![outil_addition()];
        let (reponse, _, _) = tour(&p, req).await;
        let resultats = executer(&reponse, &mut ids);
        transcript.push(reponse.clone());
        if resultats.is_empty() {
            assert!(texte(&reponse).contains("5600"), "{}", texte(&reponse));
            // Le transcript complet (Claude + Gemini) est gardé pour l'essai côté Claude.
            if let Ok(chemin) = std::env::var("AXECODE_GOOGLE_REEL_TRANSCRIPT") {
                std::fs::write(chemin, serde_json::to_string_pretty(&transcript).unwrap()).unwrap();
            }
            return;
        }
        transcript.push(ChatMessage { role: Role::User, parts: resultats });
    }
    panic!("pas de réponse finale");
}

#[tokio::test]
#[ignore]
async fn reel_long_contexte() {
    if !actif() {
        return;
    }
    let mut corps = String::new();
    let mut n = 0;
    // ≈ 2,3 caractères par jeton avec ce texte : 300 000 caractères ≈ 130 000 jetons.
    while corps.len() < 300_000 {
        n += 1;
        corps.push_str(&format!("Ligne {n} : le registre {n} contient la valeur {}. ", n * 7919 % 100_003));
        if n == 2_500 {
            corps.push_str("NOTE SPÉCIALE : le mot de passe du coffre est TOURNESOL-8812. ");
        }
    }
    let req = ProviderRequest::new(
        ModelRef::new("google", modele()),
        vec![user(&format!(
            "Voici un long registre.\n\n{corps}\n\nQuestion : le registre contient une ligne « NOTE SPÉCIALE » avec le mot de passe du coffre. Recopie ce mot de passe exactement, sans rien d'autre (pas de code, pas d'explication)."
        ))],
    );
    let mut req = req;
    req.system_prompt = Some("Réponds directement à la question posée, en texte.".into());
    let (reponse, _, usage) = tour(&provider(), req).await;
    println!("long contexte : {} jetons d'entrée, réponse {:?}", usage.input_tokens, texte(&reponse));
    assert!(usage.input_tokens >= 100_000, "{} jetons seulement", usage.input_tokens);
    assert!(texte(&reponse).contains("TOURNESOL-8812"), "{}", texte(&reponse));
}


/// Offre, quotas et modèles lus chez Google ; recherche Google (grounding) ;
/// images : soit une image, soit un message clair en français (500 de Google expliqué).
#[tokio::test]
#[ignore]
async fn abonnement_complet_quotas_recherche_et_images() {
    if !actif() {
        return;
    }
    let provider = GoogleProvider::from_default_sources().expect("compte Google");
    let vue = provider.overview().await.expect("abonnement lisible");
    println!("offre : {:?}", vue.plan);
    for q in &vue.quotas {
        println!("quota : {} · {:?} · {:?} · {:?}", q.label, q.detail, q.remaining_fraction, q.reset_time);
    }
    println!("conversation : {:?}", vue.chat_models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>());
    println!("images : {:?}", vue.image_models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>());
    println!("recherche : {:?} ; erreurs : {:?}", vue.search_models, vue.errors);
    assert!(!vue.quotas.is_empty(), "quotas absents");
    assert!(vue.quotas.iter().all(|q| q.remaining_fraction.is_some()));
    assert!(!vue.chat_models.is_empty() && !vue.image_models.is_empty());

    let reponse = provider.web_search("Quelle est la dernière version stable de Rust ?").await.expect("recherche Google");
    println!("recherche Google ({}) :\n{}", reponse.model, reponse.render());
    assert!(!reponse.sources.is_empty(), "aucune source");

    let image = provider
        .generate_image(axecode_google::ImageRequest { prompt: "Une pomme rouge sur une table blanche".into(), ..Default::default() })
        .await;
    match image {
        Ok(r) => println!("IMAGE : {} ({} octets)", r.model, r.images[0].data.len()),
        Err(err) => {
            println!("images refusées : {err}");
            assert!(err.to_string().starts_with("Images (abonnement Google)") || err.to_string().contains("Images (abonnement Google)"), "{err}");
        }
    }
}
