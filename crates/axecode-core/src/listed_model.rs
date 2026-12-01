// A model announced by a provider for the connected account or key (model list
// endpoint), with the details the endpoint gives. Every field but `id` is optional: each provider
// fills what it knows (Codex: window, efforts, priority; Antigravity: availability for the plan…).
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedModel {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Input window in tokens, when the endpoint gives it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output: Option<u32>,
    /// Reasoning efforts accepted by the model (`none`, `minimal`, `low` … `max`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// Rank given by the provider (lower first), when it ranks its models.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rank: Option<u32>,
    /// Release or creation date `YYYY-MM-DD`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    /// `Some(false)`: listed but not included in the account's plan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
}

impl ListedModel {
    pub fn new(id: impl Into<String>) -> Self {
        Self { id: id.into(), ..Self::default() }
    }
}

/// `YYYY-MM-DD` from an RFC 3339 date (`2026-11-17T00:00:00Z`) or a Unix time in seconds.
pub fn listed_date(value: &serde_json::Value) -> Option<String> {
    if let Some(text) = value.as_str() {
        let day = text.get(..10)?;
        let ok = day.len() == 10 && day.as_bytes()[4] == b'-' && day.as_bytes()[7] == b'-';
        return ok.then(|| day.to_string());
    }
    let secs = value.as_i64().filter(|s| *s > 0)?;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dates_from_text_or_unix_seconds() {
        assert_eq!(listed_date(&json!("2026-11-17T08:00:00Z")).as_deref(), Some("2026-11-17"));
        assert_eq!(listed_date(&json!(1_795_392_000)).as_deref(), Some("2026-11-23"));
        assert_eq!(listed_date(&json!(0)), None);
        assert_eq!(listed_date(&json!("hier")), None);
    }
}
