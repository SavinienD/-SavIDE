// providers — helpers for Anthropic-compatible endpoints: model discovery
// and key validation. The native OAuth provider never calls these.

use serde::Deserialize;
use axecode_core::{AppError, ModelDefinition, Result};

use crate::cli_version;

#[derive(Debug, Deserialize)]
struct ModelsResponse {
    #[serde(default)]
    data: Vec<ModelBody>,
}

#[derive(Debug, Deserialize)]
struct ModelBody {
    id: String,
    #[serde(default)]
    display_name: Option<String>,
}

fn http() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(cli_version::api_key_user_agent())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|err| AppError::Network(err.to_string()))
}

/// `GET {base_url}/v1/models` with an `x-api-key` header. Returns model
/// definitions with conservative default capabilities; the user can refine
/// them in Settings.
pub async fn discover_models(base_url: &str, api_key: &str) -> Result<Vec<ModelDefinition>> {
    let base_url = base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err(AppError::InvalidRequest("base URL cannot be empty".into()));
    }
    let route = if base_url.ends_with("/v1") {
        format!("{base_url}/models")
    } else {
        format!("{base_url}/v1/models")
    };
    let mut request = http()?
        .get(route)
        .header("anthropic-version", "2023-06-01")
        .header("accept", "application/json");
    if !api_key.trim().is_empty() {
        request = request.header("x-api-key", api_key.trim());
    }
    let response = request
        .send()
        .await
        .map_err(|err| AppError::Network(format!("model discovery failed: {err}")))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(if status == reqwest::StatusCode::UNAUTHORIZED
            || status == reqwest::StatusCode::FORBIDDEN
        {
            AppError::Auth(format!("API key rejected ({status}): {body}"))
        } else {
            AppError::Provider(format!("HTTP {status}: {body}"))
        });
    }
    let body: ModelsResponse = response
        .json()
        .await
        .map_err(|err| AppError::Decode(format!("invalid models body: {err}")))?;
    Ok(body
        .data
        .into_iter()
        .filter(|model| !model.id.trim().is_empty())
        .map(|model| {
            let mut def = ModelDefinition::new(model.id.trim());
            def.label = model.display_name.unwrap_or_default();
            def.context_window = 200_000;
            def.max_output_tokens = 32_000;
            def.supports_tools = true;
            def.supports_vision = true;
            def.supports_reasoning = def.id.contains("claude");
            def
        })
        .collect())
}

/// providers — Claude subscription usage windows
/// (`GET https://api.anthropic.com/api/oauth/usage`). Returned raw: every
/// top-level object carrying a `utilization` field is a quota window
/// (`five_hour`, `seven_day`, `seven_day_opus`, …).
pub async fn fetch_oauth_usage() -> Result<Option<serde_json::Value>> {
    let http = http()?;
    let Some(token) = crate::auth::load_default_oauth_access_token(&http).await? else {
        return Ok(None);
    };
    let response = http
        .get("https://api.anthropic.com/api/oauth/usage")
        .bearer_auth(token)
        .header("anthropic-beta", "oauth-2025-04-20")
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|err| AppError::Network(format!("usage request failed: {err}")))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::Provider(format!("usage HTTP {status}: {body}")));
    }
    response
        .json()
        .await
        .map(Some)
        .map_err(|err| AppError::Decode(format!("invalid usage body: {err}")))
}

/// A model announced by the provider (`GET /v1/models`), with the window, output and date the
/// endpoint gives.
pub use axecode_core::ListedModel;

/// `{ data: [{ id, display_name }] }` (Anthropic, OpenAI API) or
/// `{ models: [{ slug | id, display_name }] }` (ChatGPT): ids in the server order, once.
pub fn parse_listed_models(body: &serde_json::Value) -> Vec<ListedModel> {
    let items = body
        .get("data")
        .or_else(|| body.get("models"))
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    items
        .iter()
        .filter_map(|item| {
            let text = |key: &str| {
                item.get(key)
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
            };
            let id = text("id").or_else(|| text("slug"))?;
            let number = |key: &str| item.get(key).and_then(serde_json::Value::as_u64).and_then(|n| u32::try_from(n).ok());
            seen.insert(id.clone()).then(|| ListedModel {
                label: text("display_name"),
                context_window: number("max_input_tokens"),
                max_output: number("max_tokens"),
                created: item.get("created_at").and_then(axecode_core::listed_date),
                efforts: claude_efforts(item),
                ..ListedModel::new(id)
            })
        })
        .collect()
}

/// Reasoning levels the Claude API announces for the account
/// (`capabilities.effort.<level>`, `capabilities.thinking.types.disabled` → `none`): a model
/// released after the app shows its real levels. Empty when the API does not give efforts.
fn claude_efforts(item: &serde_json::Value) -> Vec<String> {
    let caps = &item["capabilities"];
    let supported = |v: &serde_json::Value| v.get("supported").and_then(serde_json::Value::as_bool) == Some(true);
    if !supported(&caps["effort"]) {
        return Vec::new();
    }
    let mut efforts = Vec::new();
    if supported(&caps["thinking"]["types"]["disabled"]) {
        efforts.push("none".to_string());
    }
    for level in ["minimal", "low", "medium", "high", "xhigh", "max"] {
        if supported(&caps["effort"][level]) {
            efforts.push(level.to_string());
        }
    }
    if efforts.iter().all(|e| e == "none") {
        Vec::new()
    } else {
        efforts
    }
}

/// models of the native provider with the connected account (OAuth)
/// or the key: `GET https://api.anthropic.com/v1/models?limit=1000`.
pub async fn list_models(credential: &crate::Credential) -> Result<Vec<ListedModel>> {
    let is_oauth = credential.is_oauth();
    let http = reqwest::Client::builder()
        .user_agent(cli_version::user_agent_for(is_oauth))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|err| AppError::Network(err.to_string()))?;
    let token = credential.bearer_or_key(&http).await?;
    let mut request = http
        .get("https://api.anthropic.com/v1/models?limit=1000")
        .header("anthropic-version", "2023-06-01")
        .header("accept", "application/json");
    request = if is_oauth {
        request.bearer_auth(token).header("anthropic-beta", "oauth-2025-04-20")
    } else {
        request.header("x-api-key", token)
    };
    let response = request
        .send()
        .await
        .map_err(|err| AppError::Network(format!("model list failed: {err}")))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(AppError::Provider(format!("models HTTP {status}: {}", body.chars().take(300).collect::<String>())));
    }
    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|err| AppError::Decode(format!("invalid models body: {err}")))?;
    Ok(parse_listed_models(&body))
}

#[cfg(test)]
mod listed_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn anthropic_and_chatgpt_bodies_give_ids_in_order_once() {
        let anthropic = json!({"data": [
            {"type": "model", "id": "claude-opus-6", "display_name": "Claude Opus 6"},
            {"type": "model", "id": "claude-opus-5-5", "display_name": ""},
            {"type": "model", "id": "claude-opus-6"},
            {"type": "model", "id": "  "}
        ], "has_more": false});
        assert_eq!(
            parse_listed_models(&anthropic),
            vec![
                ListedModel { label: Some("Claude Opus 6".into()), ..ListedModel::new("claude-opus-6") },
                ListedModel::new("claude-opus-5-5"),
            ]
        );
        let chatgpt = json!({"models": [{"slug": "gpt-6-nova", "display_name": "GPT-6 Nova"}]});
        assert_eq!(parse_listed_models(&chatgpt)[0].id, "gpt-6-nova");
        assert!(parse_listed_models(&json!({"error": "x"})).is_empty());
    }

    #[test]
    fn anthropic_window_output_and_date_are_kept() {
        let body = json!({"data": [{"id": "claude-fable-5-2", "display_name": "Claude Fable 5.2",
            "created_at": "2026-11-09T00:00:00Z", "max_input_tokens": 1_000_000, "max_tokens": 128_000}]});
        let m = &parse_listed_models(&body)[0];
        assert_eq!(m.context_window, Some(1_000_000));
        assert_eq!(m.max_output, Some(128_000));
        assert_eq!(m.created.as_deref(), Some("2026-11-09"));
    }

    #[test]
    fn claude_efforts_come_from_the_account_capabilities() {
        // Shape of GET /v1/models on 22/12/2026 (Opus 5.6, Sonnet 4.6, Haiku 4.5).
        let level = |ok: bool| json!({"supported": ok});
        let caps = |effort: bool, levels: [bool; 5], disabled: bool| json!({
            "effort": {"supported": effort, "low": level(levels[0]), "medium": level(levels[1]), "high": level(levels[2]),
                "xhigh": level(levels[3]), "max": level(levels[4])},
            "thinking": {"supported": true, "types": {"adaptive": level(true), "disabled": level(disabled)}}
        });
        let body = json!({"data": [
            {"id": "claude-opus-5-6", "display_name": "Claude Opus 5.6", "created_at": "2026-12-21T00:00:00Z",
                "capabilities": caps(true, [true; 5], false)},
            {"id": "claude-sonnet-4-6", "capabilities": caps(true, [true, true, true, false, true], true)},
            {"id": "claude-haiku-4-5-20251001", "capabilities": caps(false, [false; 5], true)},
            {"id": "claude-old"}
        ]});
        let l = parse_listed_models(&body);
        assert_eq!(l[0].efforts, ["low", "medium", "high", "xhigh", "max"]);
        assert_eq!(l[0].created.as_deref(), Some("2026-12-21"));
        assert_eq!(l[1].efforts, ["none", "low", "medium", "high", "max"]);
        assert!(l[2].efforts.is_empty(), "no effort: the app's defaults");
        assert!(l[3].efforts.is_empty());
    }
}
