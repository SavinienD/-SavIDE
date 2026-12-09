//! Everything the Google subscription (Antigravity) offers to the account,
//! read from Google: plan, shared quotas (`retrieveUserQuotaSummary`), models by use
//! (`fetchAvailableModels` : conversation, images, web search) and Google Search grounding.

use serde::Serialize;
use serde_json::{json, Value};

use axecode_core::{AppError, Result};

use crate::client::GoogleProvider;

/// Model used for Google Search when the plan announces none (`webSearchModelIds`).
pub const DEFAULT_SEARCH_MODEL: &str = "gemini-3.5-flash-lite";

/// One quota of the account (a shared bucket, or the quota of one model).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    /// « Gemini Models », or the model's name.
    pub label: String,
    /// « Weekly Limit Remaining »…
    pub detail: Option<String>,
    /// 0.0 – 1.0 (`remainingFraction`).
    pub remaining_fraction: Option<f64>,
    /// RFC 3339 (`resetTime`).
    pub reset_time: Option<String>,
    /// `weekly`, `daily`… when Google says it.
    pub window: Option<String>,
}

/// One model of the plan.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanModel {
    pub id: String,
    pub label: String,
    pub thinking: bool,
    /// Accepts images as input.
    pub vision: bool,
    pub remaining_fraction: Option<f64>,
    pub reset_time: Option<String>,
}

/// What the Google card of Settings shows.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub plan: Option<String>,
    pub quotas: Vec<Quota>,
    pub chat_models: Vec<PlanModel>,
    pub image_models: Vec<PlanModel>,
    pub search_models: Vec<String>,
    /// Errors met while reading (the rest is still shown).
    pub errors: Vec<String>,
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Buckets of `retrieveUserQuotaSummary` (`groups[].buckets[]`).
pub fn parse_quota_summary(body: &Value) -> Vec<Quota> {
    let mut out = Vec::new();
    for group in body.get("groups").and_then(Value::as_array).into_iter().flatten() {
        let group_label = text(group, "displayName").unwrap_or_else(|| "Quota".into());
        let models = text(group, "description").map(|d| d.trim_start_matches("Models within this group:").trim().to_string());
        for bucket in group.get("buckets").and_then(Value::as_array).into_iter().flatten() {
            let detail = match (&models, text(bucket, "displayName")) {
                (Some(m), Some(d)) if !m.is_empty() => Some(format!("{d} · {m}")),
                (_, d) => d,
            };
            out.push(Quota {
                label: group_label.clone(),
                detail,
                remaining_fraction: bucket.get("remainingFraction").and_then(Value::as_f64),
                reset_time: text(bucket, "resetTime"),
                window: text(bucket, "window"),
            });
        }
    }
    out
}

fn ids(body: &Value, key: &str) -> Vec<String> {
    body.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

/// Models of `fetchAvailableModels` sorted by use; disabled and internal (tab) models are left out.
pub fn parse_plan_models(body: &Value) -> (Vec<PlanModel>, Vec<PlanModel>, Vec<String>) {
    let image_ids = ids(body, "imageGenerationModelIds");
    let mut search = ids(body, "webSearchModelIds");
    if search.is_empty() {
        search.push(DEFAULT_SEARCH_MODEL.into());
    }
    let mut chat = Vec::new();
    let mut images = Vec::new();
    if let Some(models) = body.get("models").and_then(Value::as_object) {
        for (id, info) in models {
            if info.get("disabled").and_then(Value::as_bool).unwrap_or(false) || id.starts_with("tab_") {
                continue;
            }
            let quota = info.get("quotaInfo");
            let model = PlanModel {
                id: id.clone(),
                label: text(info, "displayName").unwrap_or_else(|| id.clone()),
                thinking: info.get("supportsThinking").and_then(Value::as_bool).unwrap_or(false),
                vision: info.get("supportsImages").and_then(Value::as_bool).unwrap_or(false),
                remaining_fraction: quota.and_then(|q| q.get("remainingFraction")).and_then(Value::as_f64),
                reset_time: quota.and_then(|q| text(q, "resetTime")),
            };
            if image_ids.iter().any(|i| i == id) {
                images.push(model);
            } else if model.thinking && id.starts_with("gemini-") {
                chat.push(model);
            }
        }
    }
    images.sort_by_key(|m| image_ids.iter().position(|i| *i == m.id).unwrap_or(usize::MAX));
    chat.sort_by(|a, b| a.id.cmp(&b.id));
    (chat, images, search)
}

/// Answer of a Google Search (grounding) request.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchAnswer {
    pub model: String,
    pub text: String,
    pub queries: Vec<String>,
    /// (title, url)
    pub sources: Vec<(String, String)>,
}

impl SearchAnswer {
    /// Text given to the agent: the answer, then the searches and the sources.
    pub fn render(&self) -> String {
        let mut out = self.text.trim().to_string();
        if !self.queries.is_empty() {
            out.push_str(&format!("\n\nRecherches Google : {}", self.queries.join(" ; ")));
        }
        if !self.sources.is_empty() {
            out.push_str("\n\nSources :");
            for (title, url) in &self.sources {
                out.push_str(&format!("\n- {title} — {url}"));
            }
        }
        out
    }
}

/// Request body of a Google Search (grounding) question. No function declarations: Antigravity
/// refuses `googleSearch` next to them (400 « include_server_side_tool_invocations »).
pub fn search_request_body(project: &str, model: &str, query: &str, request_id: &str) -> Value {
    json!({
        "model": model,
        "project": project,
        "requestType": "agent",
        "userAgent": "antigravity",
        "requestId": request_id,
        "request": {
            "contents": [{"role": "user", "parts": [{"text": format!(
                "Search the web with Google, then answer briefly in the language of the question and list the sources you used.\n\nQuestion : {query}"
            )}]}],
            "tools": [{"googleSearch": {}}],
            "generationConfig": {"maxOutputTokens": 4096}
        }
    })
}

/// Text, searches and sources of a grounded answer.
pub fn parse_search_response(model: &str, body: &Value) -> Result<SearchAnswer> {
    let response = body.get("response").unwrap_or(body);
    let candidate = response
        .get("candidates")
        .and_then(Value::as_array)
        .and_then(|c| c.first())
        .ok_or_else(|| AppError::Provider("Recherche Google : réponse vide.".into()))?;
    let answer: String = candidate
        .pointer("/content/parts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|p| !p.get("thought").and_then(Value::as_bool).unwrap_or(false))
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect();
    let grounding = candidate.get("groundingMetadata");
    let queries = grounding.map(|g| ids(g, "webSearchQueries")).unwrap_or_default();
    let sources = grounding
        .and_then(|g| g.get("groundingChunks"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|chunk| {
            let web = chunk.get("web")?;
            Some((text(web, "title").unwrap_or_default(), text(web, "uri")?))
        })
        .collect();
    if answer.trim().is_empty() {
        return Err(AppError::Provider("Recherche Google : aucune réponse texte.".into()));
    }
    Ok(SearchAnswer { model: model.to_string(), text: answer, queries, sources })
}

impl GoogleProvider {
    /// Plan, quotas and models of the account, read from Google.
    pub async fn overview(&self) -> Result<Overview> {
        let user = self.user_data_for_images().await?;
        let mut overview = Overview {
            plan: crate::auth::plan_label(user.user_tier.as_deref(), user.user_tier_name.as_deref()),
            ..Default::default()
        };
        match self.post_json("retrieveUserQuotaSummary", &json!({ "project": user.project_id })).await {
            Ok(response) if response.status().is_success() => match response.json::<Value>().await {
                Ok(body) => overview.quotas = parse_quota_summary(&body),
                Err(err) => overview.errors.push(format!("quotas illisibles : {err}")),
            },
            Ok(response) => overview.errors.push(format!("quotas : HTTP {}", response.status().as_u16())),
            Err(err) => overview.errors.push(format!("quotas : {err}")),
        }
        match self.fetch_available_models_body().await {
            Ok(body) => {
                let (chat, images, search) = parse_plan_models(&body);
                overview.chat_models = chat;
                overview.image_models = images;
                overview.search_models = search;
            }
            Err(err) => overview.errors.push(format!("modèles : {err}")),
        }
        Ok(overview)
    }

    /// Google Search (grounding) with the subscription.
    pub async fn web_search(&self, query: &str) -> Result<SearchAnswer> {
        let query = query.trim();
        if query.is_empty() {
            return Err(AppError::Unsupported("question requise".into()));
        }
        let user = self.user_data_for_images().await?;
        let model = match self.fetch_available_models_body().await {
            Ok(body) => parse_plan_models(&body).2.into_iter().next().unwrap_or_else(|| DEFAULT_SEARCH_MODEL.into()),
            Err(_) => DEFAULT_SEARCH_MODEL.into(),
        };
        let request_id = format!("agent-{}", crate::images::new_trajectory_id());
        let body = search_request_body(&user.project_id, &model, query, &request_id);
        let response = self.post_json("generateContent", &body).await?;
        let status = response.status();
        if !status.is_success() {
            let text = response.text().await.unwrap_or_default();
            return Err(match status.as_u16() {
                429 => AppError::RateLimit(crate::client::rate_limit_message(
                    &model,
                    crate::client::quota_reset_from_error_body(&text, chrono::Utc::now()),
                    chrono::Local::now(),
                )),
                s if s >= 500 => AppError::Provider(crate::client::server_error_message(&model, s, &text)),
                s => AppError::Provider(format!("Recherche Google : HTTP {s} : {}", text.chars().take(300).collect::<String>())),
            });
        }
        let value: Value = response
            .json()
            .await
            .map_err(|err| AppError::Decode(format!("réponse de recherche invalide : {err}")))?;
        parse_search_response(&model, &value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotas_of_the_account() {
        // Exact answer of Google (daily, 09/12/2026, Google AI Plus account).
        let body = json!({"groups": [{"buckets": [{"bucketId": "gemini-weekly", "displayName": "Weekly Limit Remaining",
            "window": "weekly", "resetTime": "2026-12-15T20:51:03Z", "remainingFraction": 0.9642264}],
            "displayName": "Gemini Models", "description": "Models within this group: Gemini 4 Hydrogen"}]});
        let q = parse_quota_summary(&body);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].label, "Gemini Models");
        assert_eq!(q[0].detail.as_deref(), Some("Weekly Limit Remaining · Gemini 4 Hydrogen"));
        assert_eq!(q[0].remaining_fraction, Some(0.9642264));
        assert_eq!(q[0].reset_time.as_deref(), Some("2026-12-15T20:51:03Z"));
        assert_eq!(q[0].window.as_deref(), Some("weekly"));
    }

    #[test]
    fn models_by_use() {
        let quota = json!({"remainingFraction": 0.5, "resetTime": "2026-12-15T20:51:03Z"});
        let body = json!({
            "imageGenerationModelIds": ["gemini-nano-banana-3", "gemini-3.1-flash-image"],
            "webSearchModelIds": ["gemini-3.5-flash-lite"],
            "models": {
                "gemini-3.1-flash-image": {"displayName": "Gemini 3.1 Flash Image", "supportsImages": true, "maxTokens": 65536, "maxOutputTokens": 65536, "quotaInfo": quota},
                "gemini-nano-banana-3": {"displayName": "Nano Banana 3", "supportsImages": true, "maxTokens": 131072, "maxOutputTokens": 65536, "quotaInfo": quota},
                "gemini-3-flash": {"displayName": "Gemini 3 Flash", "supportsImages": true, "supportsThinking": true, "maxTokens": 1048576, "maxOutputTokens": 65536, "quotaInfo": quota},
                "claude-opus-5-5-disabled": {"displayName": "Claude Opus 5.5", "disabled": true, "maxTokens": 1000000, "maxOutputTokens": 128000},
                "tab_flash_lite_preview": {"maxTokens": 16384, "maxOutputTokens": 4096}
            }
        });
        let (chat, images, search) = parse_plan_models(&body);
        assert_eq!(chat.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gemini-3-flash"]);
        assert!(chat[0].thinking && chat[0].vision);
        assert_eq!(chat[0].remaining_fraction, Some(0.5));
        assert_eq!(images.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gemini-nano-banana-3", "gemini-3.1-flash-image"]);
        assert_eq!(search, ["gemini-3.5-flash-lite"]);
        assert_eq!(parse_plan_models(&json!({})).2, [DEFAULT_SEARCH_MODEL]);
    }

    #[test]
    fn google_search_request_and_answer() {
        let body = search_request_body("p-1", DEFAULT_SEARCH_MODEL, "dernière version de Rust", "agent-1");
        assert_eq!(body["request"]["tools"][0], json!({"googleSearch": {}}));
        assert!(body["request"].get("systemInstruction").is_none());
        assert!(body["request"]["tools"].as_array().unwrap().iter().all(|t| t.get("functionDeclarations").is_none()));
        // Shape of the real answer (daily, 09/12/2026).
        let answer = json!({"response": {"candidates": [{"content": {"role": "model", "parts": [
            {"thought": true, "text": ""},
            {"text": "La dernière version stable de Rust est la 1.100.1."}
        ]}, "groundingMetadata": {"webSearchQueries": ["latest Rust version release"], "groundingChunks": [
            {"web": {"uri": "https://vertexaisearch.cloud.google.com/grounding-api-redirect/a", "title": "rust-lang.org"}}
        ]}}]}});
        let a = parse_search_response(DEFAULT_SEARCH_MODEL, &answer).unwrap();
        let text = a.render();
        assert!(text.starts_with("La dernière version stable de Rust"), "{text}");
        assert!(text.contains("Recherches Google : latest Rust version release"), "{text}");
        assert!(text.contains("- rust-lang.org — https://vertexaisearch.cloud.google.com/grounding-api-redirect/a"), "{text}");
        assert!(parse_search_response("m", &json!({"candidates": []})).is_err());
    }
}
