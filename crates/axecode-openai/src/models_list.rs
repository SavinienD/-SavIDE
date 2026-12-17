// models announced by OpenAI for the connected account: ChatGPT
// subscription (`GET {codex}/models`, `models[].slug`) or API key (`GET /v1/models`, `data[].id`).

use axecode_core::{AppError, Result};

use crate::{auth::Credential, client::{OAUTH_ORIGINATOR, USER_AGENT}};

const API_MODELS_URL: &str = "https://api.openai.com/v1/models";
/// The ChatGPT endpoint only lists the models whose `minimal_client_version` is at
/// most `client_version`: with 0.99.0, none of the GPT-6 models came back (they ask 0.153 to 0.166).
/// With this version written once (0.172.0), GPT-6.3 Astra (it asks 0.177.0)
/// never came back: the catalogue now sends the latest Codex CLI release (`CODEX_LATEST_URL`, read
/// once a day); this one is only the floor (Codex CLI of mid-December 2026).
pub const CODEX_CLIENT_VERSION: &str = "0.178.0";
/// Public npm entry of the latest Codex CLI release: `{ "version": "0.178.0", … }`.
pub const CODEX_LATEST_URL: &str = "https://registry.npmjs.org/@openai/codex/latest";
/// Reasoning efforts of the API; anything else in `supported_reasoning_levels` (« ultra » =
/// delegation to sub-agents, « persistent » = a Codex mode) is not an effort.
const EFFORTS: &[&str] = &["none", "minimal", "low", "medium", "high", "xhigh", "max"];

fn codex_models_url(client_version: &str) -> String {
    format!("https://chatgpt.com/backend-api/codex/models?client_version={client_version}")
}

/// `0.178.0` → [0, 178, 0]; a pre-release (`0.179.0-alpha.5`) or anything else → None.
fn release_number(version: &str) -> Option<Vec<u64>> {
    let parts: Vec<u64> = version.trim().split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    (2..=4).contains(&parts.len()).then_some(parts)
}

/// `client_version` sent to the ChatGPT endpoint: the latest Codex release read by the catalogue
/// when it is a plain release number newer than the floor, otherwise the floor.
pub fn client_version(latest: Option<&str>) -> String {
    let floor = release_number(CODEX_CLIENT_VERSION).unwrap_or_default();
    match latest.map(str::trim).filter(|v| release_number(v).is_some_and(|n| n > floor)) {
        Some(v) => v.to_string(),
        None => CODEX_CLIENT_VERSION.to_string(),
    }
}

/// npm `latest` body → its release number (`0.178.0`), nothing for a pre-release or a bad body.
pub fn parse_codex_latest(body: &serde_json::Value) -> Option<String> {
    let version = body.get("version")?.as_str()?.trim();
    release_number(version).map(|_| version.to_string())
}

pub use axecode_core::ListedModel;

/// `{ data: [{ id }] }` or `{ models: [{ slug, display_name, visibility }] }`: ids in the
/// server order, once; models the server hides from its own picker are left out.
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
        .filter(|item| item.get("visibility").and_then(serde_json::Value::as_str) != Some("hide"))
        .filter_map(|item| {
            let text = |key: &str| {
                item.get(key)
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string)
            };
            let id = text("slug").or_else(|| text("id"))?;
            let number = |key: &str| item.get(key).and_then(serde_json::Value::as_u64).and_then(|n| u32::try_from(n).ok());
            // ChatGPT: `supported_reasoning_levels: [{ effort }]`, API efforts only (`EFFORTS`).
            let efforts = item
                .get("supported_reasoning_levels")
                .and_then(serde_json::Value::as_array)
                .map(|levels| {
                    levels
                        .iter()
                        .filter_map(|l| l.get("effort").and_then(serde_json::Value::as_str))
                        .filter(|e| EFFORTS.contains(e))
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            seen.insert(id.clone()).then(|| ListedModel {
                label: text("display_name"),
                context_window: number("context_window"),
                efforts,
                rank: number("priority"),
                created: item.get("created").and_then(axecode_core::listed_date),
                ..ListedModel::new(id)
            })
        })
        .collect()
}

pub async fn list_models(credential: &Credential) -> Result<Vec<ListedModel>> {
    list_models_for(credential, None).await
}

/// Same, with the latest Codex CLI release read by the catalogue (`client_version`).
pub async fn list_models_for(credential: &Credential, latest_client: Option<&str>) -> Result<Vec<ListedModel>> {
    let http = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|err| AppError::Network(err.to_string()))?;
    let bearer = credential.bearer(&http).await?;
    let mut request = http
        .get(if bearer.is_oauth { codex_models_url(&client_version(latest_client)) } else { API_MODELS_URL.to_string() })
        .header("authorization", format!("Bearer {}", bearer.token))
        .header("accept", "application/json");
    if bearer.is_oauth {
        request = request.header("originator", OAUTH_ORIGINATOR);
        if let Some(account_id) = bearer.account_id {
            request = request.header("chatgpt-account-id", account_id);
        }
    }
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
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn added_chatgpt_accounts_are_openai_models() {
        assert!(crate::client::is_openai_provider("openai"));
        assert!(crate::client::is_openai_provider("openai~2"));
        assert!(!crate::client::is_openai_provider("openai~"));
        assert!(!crate::client::is_openai_provider("openrouter"));
    }

    #[test]
    fn chatgpt_and_api_bodies() {
        let chatgpt = json!({"models": [
            {"slug": "gpt-6-nova", "display_name": "GPT-6 Nova", "visibility": "list"},
            {"slug": "codex-auto-review", "visibility": "hide"},
            {"slug": "gpt-6-nova"}
        ]});
        assert_eq!(
            parse_listed_models(&chatgpt),
            vec![ListedModel { label: Some("GPT-6 Nova".into()), ..ListedModel::new("gpt-6-nova") }]
        );
        let api = json!({"object": "list", "data": [{"id": "gpt-6-sol", "object": "model"}, {"id": "text-embedding-4"}]});
        assert_eq!(parse_listed_models(&api).len(), 2);
    }

    #[test]
    fn chatgpt_details_and_a_recent_client_version() {
        let body = json!({"models": [{"slug": "gpt-6.2-sol", "display_name": "GPT-6.2-Sol", "visibility": "list",
            "context_window": 500_000, "priority": 1, "supported_reasoning_levels": [
                {"effort": "low"}, {"effort": "medium"}, {"effort": "max"}, {"effort": "ultra"}]}]});
        let m = &parse_listed_models(&body)[0];
        assert_eq!(m.context_window, Some(500_000));
        assert_eq!(m.rank, Some(1));
        assert_eq!(m.efforts, vec!["low", "medium", "max"]);
        // The GPT-6.2 models ask client_version 0.166.0 or later.
        assert!(codex_models_url(&client_version(None)).ends_with("client_version=0.178.0"));
        let api = json!({"data": [{"id": "gpt-6.2-astra", "created": 1_795_392_000}]});
        assert_eq!(parse_listed_models(&api)[0].created.as_deref(), Some("2026-11-23"));
    }

    #[test]
    fn client_version_follows_the_latest_codex_release() {
        // GPT-6.3 Astra asks 0.177.0: a version written once hides the next models.
        assert_eq!(client_version(Some("0.181.2")), "0.181.2");
        assert_eq!(client_version(Some(" 1.0.0 ")), "1.0.0");
        // Never below the floor, never a pre-release or garbage.
        assert_eq!(client_version(Some("0.150.0")), CODEX_CLIENT_VERSION);
        assert_eq!(client_version(Some("0.190.0-alpha.5")), CODEX_CLIENT_VERSION);
        assert_eq!(client_version(Some("latest")), CODEX_CLIENT_VERSION);
        assert_eq!(client_version(None), CODEX_CLIENT_VERSION);
        assert!(codex_models_url(&client_version(Some("0.181.2"))).ends_with("client_version=0.181.2"));
        assert_eq!(parse_codex_latest(&json!({"name": "@openai/codex", "version": "0.178.0"})).as_deref(), Some("0.178.0"));
        assert_eq!(parse_codex_latest(&json!({"version": "0.179.0-alpha.5"})), None);
        assert_eq!(parse_codex_latest(&json!({"error": "Not found"})), None);
    }

    #[test]
    fn public_codex_catalogue_sol_luna_and_a_new_mode() {
        // Shape of the Codex model catalogue of December 2026 (models.json of the Codex CLI).
        let body = json!({"models": [
            {"slug": "gpt-6.3-astra", "display_name": "GPT-6.3-Astra", "visibility": "list", "priority": 1,
             "minimal_client_version": "0.177.0", "supported_reasoning_levels": [
                {"effort": "low"}, {"effort": "medium"}, {"effort": "high"}, {"effort": "xhigh"}, {"effort": "max"},
                {"effort": "ultra"}, {"effort": "persistent"}]},
            {"slug": "gpt-6.2-sol", "display_name": "GPT-6.2-Sol", "visibility": "list", "priority": 2},
            {"slug": "gpt-6-luna", "display_name": "GPT-6-Luna", "visibility": "list", "priority": 8},
            {"slug": "gpt-daybreak-blue-latest", "visibility": "hide", "priority": 12}
        ]});
        let models = parse_listed_models(&body);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"]);
        assert_eq!(models[0].efforts, ["low", "medium", "high", "xhigh", "max"], "« ultra » and « persistent » are not efforts");
        assert_eq!(models[2].rank, Some(8));
    }
}
