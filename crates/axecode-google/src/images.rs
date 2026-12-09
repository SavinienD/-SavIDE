//! Image generation with the linked Google account (Antigravity
//! `image_gen`, Nano Banana 3), the subscription path, without any API key.
//!
//! Method (captured from the official client, checked against the account
//! catalogue on 2026-12-08):
//! 1. `v1internal:fetchAvailableModels` lists the plan's image models in
//!    `imageGenerationModelIds` (`gemini-nano-banana-3`, `gemini-3.1-flash-image`).
//! 2. `v1internal:writeTrajectoryAcls` `{trajectoryId}` opens the image session.
//! 3. `v1internal:generateContent` (not streamed) with the envelope
//!    `{project, requestId: "image_gen/<ms>/<trajectory>/<step>", request: {contents,
//!    generationConfig: {candidateCount: 1, imageConfig: {aspectRatio, imageSize?}}},
//!    model, userAgent: "antigravity", requestType: "image_gen"}`; no system
//!    instruction, tools or thinking. Edition: instruction text first, then the
//!    reference images as `inlineData`.
//! 4. The answer (`{response: {candidates: [{content: {parts: [{inlineData}]}}]}}`)
//!    carries the image(s) as base64.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use rand::RngCore;
use serde_json::{json, Value};

use axecode_core::{AppError, Result};

use crate::client::GoogleProvider;

/// Nano Banana 3, the preferred image model of the subscription.
pub const NANO_BANANA_3: &str = "gemini-nano-banana-3";
/// Image models tried when the catalogue cannot be read.
pub const DEFAULT_IMAGE_MODELS: &[&str] = &[NANO_BANANA_3, "gemini-3.1-flash-image"];
/// Aspect ratios accepted by `imageConfig.aspectRatio`.
pub const ASPECT_RATIOS: &[&str] = &[
    "1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9",
];
/// Sizes accepted by `imageConfig.imageSize` (Nano Banana 3 adds 8K).
pub const IMAGE_SIZES: &[&str] = &["1K", "2K", "4K", "8K"];

/// An image sent to or received from the model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineImage {
    pub mime_type: String,
    pub data: Vec<u8>,
}

/// What to generate.
#[derive(Debug, Clone, Default)]
pub struct ImageRequest {
    pub prompt: String,
    /// `None`: Nano Banana 3, then the other image models of the plan.
    pub model: Option<String>,
    pub aspect_ratio: Option<String>,
    pub image_size: Option<String>,
    /// Reference images (edition): sent after the instruction text.
    pub references: Vec<InlineImage>,
}

/// Images produced, the model that made them and its text notes, if any.
#[derive(Debug, Clone)]
pub struct ImageResult {
    pub model: String,
    pub images: Vec<InlineImage>,
    pub notes: Vec<String>,
}

/// Normalised aspect ratio (default `1:1`).
pub fn normalize_aspect_ratio(raw: Option<&str>) -> Result<String> {
    let value = raw.map(str::trim).filter(|v| !v.is_empty()).unwrap_or("1:1");
    if ASPECT_RATIOS.contains(&value) {
        Ok(value.to_string())
    } else {
        Err(AppError::Unsupported(format!(
            "aspect_ratio « {value} » non pris en charge : {}",
            ASPECT_RATIOS.join(", ")
        )))
    }
}

/// Normalised image size (`None`: the model's default, 1K).
pub fn normalize_image_size(raw: Option<&str>) -> Result<Option<String>> {
    let Some(value) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let upper = value.to_ascii_uppercase();
    if IMAGE_SIZES.contains(&upper.as_str()) {
        Ok(Some(upper))
    } else {
        Err(AppError::Unsupported(format!(
            "image_size « {value} » non pris en charge : {}",
            IMAGE_SIZES.join(", ")
        )))
    }
}

/// Order in which the image models are tried: the requested one alone, else
/// Nano Banana 3 then the other image models of the plan.
pub fn image_model_order(available: &[String], requested: Option<&str>) -> Vec<String> {
    if let Some(model) = requested.map(str::trim).filter(|m| !m.is_empty()) {
        return vec![model.to_string()];
    }
    let mut order: Vec<String> = Vec::new();
    if available.is_empty() {
        order.extend(DEFAULT_IMAGE_MODELS.iter().map(|m| m.to_string()));
        return order;
    }
    if available.iter().any(|m| m == NANO_BANANA_3) {
        order.push(NANO_BANANA_3.to_string());
    }
    for model in available {
        if !order.contains(model) {
            order.push(model.clone());
        }
    }
    order
}

/// `imageGenerationModelIds` of a `fetchAvailableModels` answer.
pub fn parse_image_model_ids(body: &Value) -> Vec<String> {
    body.get("imageGenerationModelIds")
        .and_then(Value::as_array)
        .map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

/// Random trajectory id (UUID v4 form, as the official client).
pub fn new_trajectory_id() -> String {
    let mut b = [0u8; 16];
    rand::rng().fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

/// The `generateContent` envelope of an image request.
pub fn image_request_body(
    project: &str,
    model: &str,
    trajectory: &str,
    now_ms: u128,
    request: &ImageRequest,
    aspect_ratio: &str,
    image_size: Option<&str>,
) -> Value {
    let mut parts = vec![json!({ "text": request.prompt })];
    for image in &request.references {
        parts.push(json!({
            "inlineData": { "mimeType": image.mime_type, "data": STANDARD.encode(&image.data) }
        }));
    }
    let mut image_config = json!({ "aspectRatio": aspect_ratio });
    if let Some(size) = image_size {
        image_config["imageSize"] = json!(size);
    }
    json!({
        "project": project,
        "requestId": format!("image_gen/{now_ms}/{trajectory}/2"),
        "request": {
            "contents": [{ "role": "user", "parts": parts }],
            "generationConfig": { "candidateCount": 1, "imageConfig": image_config }
        },
        "model": model,
        "userAgent": "antigravity",
        "requestType": "image_gen"
    })
}

/// Images and text notes of a `generateContent` answer (wrapped in `response` or not).
pub fn parse_image_response(body: &Value) -> Result<(Vec<InlineImage>, Vec<String>)> {
    let response = body.get("response").unwrap_or(body);
    let mut images = Vec::new();
    let mut notes = Vec::new();
    let candidates = response.get("candidates").and_then(Value::as_array).cloned().unwrap_or_default();
    for candidate in &candidates {
        let parts = candidate
            .pointer("/content/parts")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for part in parts {
            if part.get("thought").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            if let Some(inline) = part.get("inlineData").or_else(|| part.get("inline_data")) {
                let data = inline.get("data").and_then(Value::as_str).unwrap_or_default();
                let bytes = STANDARD
                    .decode(data.trim())
                    .map_err(|err| AppError::Decode(format!("image base64 invalide : {err}")))?;
                if bytes.is_empty() {
                    continue;
                }
                let mime_type = inline
                    .get("mimeType")
                    .or_else(|| inline.get("mime_type"))
                    .and_then(Value::as_str)
                    .unwrap_or("image/png")
                    .to_string();
                images.push(InlineImage { mime_type, data: bytes });
            } else if let Some(text) = part.get("text").and_then(Value::as_str) {
                let text = text.trim();
                if !text.is_empty() {
                    notes.push(text.to_string());
                }
            }
        }
    }
    if images.is_empty() {
        let reason = candidates
            .first()
            .and_then(|c| c.get("finishReason"))
            .and_then(Value::as_str)
            .or_else(|| response.pointer("/promptFeedback/blockReason").and_then(Value::as_str))
            .unwrap_or("aucune image dans la réponse");
        let mut message = format!("le modèle n'a rendu aucune image ({reason})");
        if !notes.is_empty() {
            message.push_str(&format!(" : {}", notes.join(" ")));
        }
        return Err(AppError::Provider(message));
    }
    Ok((images, notes))
}

/// What the user reads when Google answers 500 to every image request
/// (seen on 09/12/2026 on a Google AI Plus account, with every envelope the official client
/// sends — see the tests of `image_http_error`).
pub const IMAGE_SERVER_ERROR: &str = "Images (abonnement Google) : Google répond « erreur interne » (HTTP 500) à toute demande d'image de ce compte. C'est un défaut de Google, connu pour les offres Google AI Plus que l'abonnement Antigravity ne reconnaît pas encore (« Antigravity Starter Quota ») : le client officiel Antigravity reçoit la même erreur. Les modèles Gemini de conversation marchent ; réessayez les images plus tard.";

/// An HTTP error of the image route, in French.
pub fn image_http_error<Tz: chrono::TimeZone>(status: u16, model: &str, body: &str, now: chrono::DateTime<Tz>) -> AppError
where
    Tz::Offset: std::fmt::Display,
{
    let parsed: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let error = parsed.get("error").unwrap_or(&parsed);
    let message = error.get("message").and_then(Value::as_str).unwrap_or(body).trim().to_string();
    match status {
        401 => AppError::Auth(format!("Images (abonnement Google) : connexion Google expirée, reconnectez Google dans Réglages > Fournisseurs ({message}).")),
        429 => {
            let reset = crate::client::quota_reset_from_error_body(body, now.with_timezone(&chrono::Utc));
            let when = match reset {
                Some(at) => {
                    let local = at.with_timezone(&now.timezone());
                    let hour = local.format("%Hh%M").to_string();
                    if local.date_naive() == now.date_naive() {
                        format!("Reprise vers {hour}.")
                    } else {
                        format!("Reprise le {} vers {hour}.", local.format("%d/%m"))
                    }
                }
                None => "Google ne donne pas l'heure de reprise ; réessayez plus tard.".to_string(),
            };
            AppError::RateLimit(format!("Images (abonnement Google) : quota épuisé pour {model} (HTTP 429). {when}"))
        }
        403 => AppError::Unsupported(format!("Images (abonnement Google) : votre offre Google n'autorise pas {model} (HTTP 403 : {message}).")),
        500..=599 => AppError::Provider(IMAGE_SERVER_ERROR.to_string()),
        _ => AppError::Provider(format!("Images (abonnement Google) : HTTP {status} pour {model} : {message}")),
    }
}

/// One readable error for every model tried (the same message once).
/// Message of an error without the « provider error: » prefix of its kind.
pub fn error_text(err: &AppError) -> String {
    match err {
        AppError::Auth(m)
        | AppError::InvalidRequest(m)
        | AppError::RateLimit(m)
        | AppError::ContextLength(m)
        | AppError::Network(m)
        | AppError::Decode(m)
        | AppError::Stream(m)
        | AppError::Unsupported(m)
        | AppError::Provider(m) => m.clone(),
        AppError::RetryableStream { message, .. } => message.clone(),
    }
}

fn combined_image_error(errors: Vec<(String, AppError)>) -> AppError {
    let Some((_, first)) = errors.first() else {
        return AppError::Provider("Images (abonnement Google) : aucun modèle d'image dans l'offre de ce compte.".into());
    };
    let first_text = error_text(first);
    if errors.iter().all(|(_, err)| error_text(err) == first_text) {
        let models: Vec<&str> = errors.iter().map(|(m, _)| m.as_str()).collect();
        let text = if models.len() > 1 {
            format!("{first_text} (modèles essayés : {})", models.join(", "))
        } else {
            first_text
        };
        return match first {
            AppError::RateLimit(_) => AppError::RateLimit(text),
            AppError::Auth(_) => AppError::Auth(text),
            AppError::Unsupported(_) => AppError::Unsupported(text),
            _ => AppError::Provider(text),
        };
    }
    let all: Vec<String> = errors.iter().map(|(model, err)| format!("{model} : {}", error_text(err))).collect();
    AppError::Provider(format!("Images (abonnement Google) refusées : {}", all.join(" ; ")))
}

/// Whether another image model is worth trying after this error.
fn try_next_model(err: &AppError) -> bool {
    !matches!(err, AppError::Auth(_) | AppError::Unsupported(_))
}

impl GoogleProvider {
    /// Image models of the account's plan (`imageGenerationModelIds`).
    pub async fn image_models(&self) -> Result<Vec<String>> {
        Ok(parse_image_model_ids(&self.fetch_available_models_body().await?))
    }

    /// Generates (or edits, with `references`) an image with the subscription.
    pub async fn generate_image(&self, request: ImageRequest) -> Result<ImageResult> {
        if request.prompt.trim().is_empty() {
            return Err(AppError::Unsupported("prompt requis".into()));
        }
        let aspect_ratio = normalize_aspect_ratio(request.aspect_ratio.as_deref())?;
        let image_size = normalize_image_size(request.image_size.as_deref())?;
        let user_data = self.user_data_for_images().await?;
        let available = if request.model.is_some() {
            Vec::new()
        } else {
            self.image_models().await.unwrap_or_default()
        };
        let mut errors: Vec<(String, AppError)> = Vec::new();
        for model in image_model_order(&available, request.model.as_deref()) {
            match self
                .generate_image_with(&user_data.project_id, &model, &request, &aspect_ratio, image_size.as_deref())
                .await
            {
                Ok((images, notes)) => return Ok(ImageResult { model, images, notes }),
                Err(err) => {
                    let next = try_next_model(&err);
                    errors.push((model, err));
                    if !next {
                        break;
                    }
                }
            }
        }
        Err(combined_image_error(errors))
    }

    async fn generate_image_with(
        &self,
        project: &str,
        model: &str,
        request: &ImageRequest,
        aspect_ratio: &str,
        image_size: Option<&str>,
    ) -> Result<(Vec<InlineImage>, Vec<String>)> {
        let trajectory = new_trajectory_id();
        // The official client opens the session first and waits for the answer;
        // a failure here does not stop the generation.
        if let Ok(acl) = self.post_json("writeTrajectoryAcls", &json!({ "trajectoryId": trajectory })).await {
            if !acl.status().is_success() {
                tracing::debug!(status = %acl.status(), "writeTrajectoryAcls refused");
            }
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let body = image_request_body(project, model, &trajectory, now_ms, request, aspect_ratio, image_size);
        let response = self.post_json("generateContent", &body).await?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(image_http_error(status.as_u16(), model, &text, chrono::Local::now()));
        }
        let value: Value = response
            .json()
            .await
            .map_err(|err| AppError::Decode(format!("réponse image invalide : {err}")))?;
        parse_image_response(&value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_matches_the_official_image_request() {
        let request = ImageRequest {
            prompt: "Logo rouge en forme de C".into(),
            references: vec![InlineImage { mime_type: "image/png".into(), data: vec![1, 2, 3] }],
            ..Default::default()
        };
        let body = image_request_body("aicode-consumers", NANO_BANANA_3, "t-1", 42, &request, "16:9", Some("2K"));
        assert_eq!(body["model"], NANO_BANANA_3);
        assert_eq!(body["project"], "aicode-consumers");
        assert_eq!(body["requestType"], "image_gen");
        assert_eq!(body["userAgent"], "antigravity");
        assert_eq!(body["requestId"], "image_gen/42/t-1/2");
        let parts = &body["request"]["contents"][0]["parts"];
        assert_eq!(parts[0]["text"], "Logo rouge en forme de C");
        assert_eq!(parts[1]["inlineData"]["mimeType"], "image/png");
        assert_eq!(parts[1]["inlineData"]["data"], "AQID");
        let config = &body["request"]["generationConfig"];
        assert_eq!(config["candidateCount"], 1);
        assert_eq!(config["imageConfig"]["aspectRatio"], "16:9");
        assert_eq!(config["imageConfig"]["imageSize"], "2K");
        assert!(body["request"].get("systemInstruction").is_none());
        assert!(config.get("thinkingConfig").is_none());
    }

    #[test]
    fn response_images_and_notes_are_read() {
        let body = json!({"response": {"candidates": [{"content": {"parts": [
            {"text": "réflexion", "thought": true},
            {"text": "Voici le logo."},
            {"inlineData": {"mimeType": "image/jpeg", "data": "AQID"}, "thoughtSignature": "x"}
        ]}, "finishReason": "STOP"}]}});
        let (images, notes) = parse_image_response(&body).unwrap();
        assert_eq!(images, vec![InlineImage { mime_type: "image/jpeg".into(), data: vec![1, 2, 3] }]);
        assert_eq!(notes, vec!["Voici le logo.".to_string()]);
        let refused = json!({"candidates": [{"content": {"parts": [{"text": "Je ne peux pas."}]}, "finishReason": "IMAGE_SAFETY"}]});
        let err = parse_image_response(&refused).unwrap_err().to_string();
        assert!(err.contains("IMAGE_SAFETY") && err.contains("Je ne peux pas."), "{err}");
    }

    #[test]
    fn nano_banana_3_first_then_the_plan_models() {
        let plan = vec!["gemini-3.1-flash-image".to_string(), NANO_BANANA_3.to_string()];
        assert_eq!(image_model_order(&plan, None), vec![NANO_BANANA_3, "gemini-3.1-flash-image"]);
        assert_eq!(image_model_order(&plan, Some("gemini-3.1-flash-image")), vec!["gemini-3.1-flash-image"]);
        assert_eq!(image_model_order(&[], None), DEFAULT_IMAGE_MODELS.to_vec());
        let catalogue = json!({"imageGenerationModelIds": [NANO_BANANA_3, "gemini-3.1-flash-image"], "models": {}});
        assert_eq!(parse_image_model_ids(&catalogue), vec![NANO_BANANA_3, "gemini-3.1-flash-image"]);
    }

    #[test]
    fn image_errors_in_french() {
        use chrono::TimeZone;
        let now = chrono::Utc.with_ymd_and_hms(2026, 12, 9, 14, 0, 0).unwrap();
        // Exact answers of Google on 09/12/2026 (daily : 500, prod : 429 without details).
        let internal = r#"{"error":{"code":500,"message":"Internal error encountered.","status":"INTERNAL"}}"#;
        let err = image_http_error(500, NANO_BANANA_3, internal, now);
        assert!(matches!(err, AppError::Provider(_)));
        assert!(err.to_string().contains("défaut de Google"), "{err}");
        let exhausted = r#"{"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}"#;
        let err = image_http_error(429, NANO_BANANA_3, exhausted, now).to_string();
        assert!(err.contains("quota épuisé") && err.contains("réessayez plus tard"), "{err}");
        let with_reset = r#"{"error":{"code":429,"message":"x","details":[{"metadata":{"quotaResetTimeStamp":"2026-12-09T16:30:00Z"}}]}}"#;
        let err = image_http_error(429, NANO_BANANA_3, with_reset, now).to_string();
        assert!(err.contains("Reprise vers 16h30"), "{err}");
        // Same refusal for both models: said once.
        let both = combined_image_error(vec![
            (NANO_BANANA_3.into(), image_http_error(500, NANO_BANANA_3, internal, now)),
            ("gemini-3.1-flash-image".into(), image_http_error(500, "gemini-3.1-flash-image", internal, now)),
        ])
        .to_string();
        assert_eq!(both.matches("défaut de Google").count(), 1, "{both}");
        assert_eq!(both.matches("provider error").count(), 1, "un seul préfixe : {both}");
        assert!(both.contains("modèles essayés : gemini-nano-banana-3, gemini-3.1-flash-image"), "{both}");
    }

    #[test]
    fn options_are_checked() {
        assert_eq!(normalize_aspect_ratio(None).unwrap(), "1:1");
        assert!(normalize_aspect_ratio(Some("7:3")).is_err());
        assert_eq!(normalize_image_size(Some("2k")).unwrap().as_deref(), Some("2K"));
        assert_eq!(normalize_image_size(None).unwrap(), None);
        assert!(normalize_image_size(Some("16K")).is_err());
        assert_eq!(crate::auth::plan_label(Some("g1-pro-tier"), Some("Antigravity Starter Quota")).as_deref(), Some("Google AI Pro"));
        assert_eq!(crate::auth::plan_label(Some("autre"), Some("Offre X")).as_deref(), Some("Offre X"));
        let id = new_trajectory_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
    }
}
