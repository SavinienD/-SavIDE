use axecode_core::{Effort, EffortMode, ModelCapabilities, ModelRef};

// Antigravity (Google AI subscription). The picker lists the models that
// `v1internal:fetchAvailableModels` announces for the account (src-tauri/src/catalogue.rs) and
// sends their ids as they are (`gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`…). Checked
// against the API on 2026-12-01: the ids of 0.1.90 had all gone (`gemini-3.8-flash-low`,
// `claude-*-thinking`, `gpt-oss-120b-medium` : 404 ; `gemini-3-flash-agent` : « no longer
// available »). They stay readable as aliases so an old conversation still opens.
pub const MODEL_ID: &str = "gemini-4-hydrogen-sonar";
pub const GEMINI_WINDOW: u32 = 1_048_576;
pub const GEMINI_MAX_OUTPUT: u32 = 65_535;

struct GoogleModelInfo {
    id: &'static str,
    max_output_tokens: u32,
    /// Accepts `thinkingLevel: minimal` (refused by Gemini 4 and 3.8 Flash: 400).
    minimal: bool,
}

const MODELS: &[GoogleModelInfo] = &[
    GoogleModelInfo { id: "gemini-4-hydrogen-sonar", max_output_tokens: 65_536, minimal: false },
    GoogleModelInfo { id: "gemini-3.8-flash-tiered", max_output_tokens: 65_536, minimal: false },
    GoogleModelInfo { id: "gemini-3.5-flash-lite", max_output_tokens: GEMINI_MAX_OUTPUT, minimal: true },
    GoogleModelInfo { id: "gemini-3-flash", max_output_tokens: 65_536, minimal: true },
];

/// Ids of earlier versions → model sent today.
const ALIASES: &[(&str, &str)] = &[
    ("gemini-3.8-flash", "gemini-3.8-flash-tiered"),
    ("gemini-3.8-flash-preview", "gemini-3.8-flash-tiered"),
    ("gemini-3.8-flash-low", "gemini-3.8-flash-tiered"),
    ("gemini-3.8-flash-medium", "gemini-3.8-flash-tiered"),
    ("gemini-3.8-flash-high", "gemini-3.8-flash-tiered"),
    ("gemini-3-flash-agent", "gemini-3.8-flash-tiered"),
    ("claude-opus-4-6-thinking", MODEL_ID),
    ("claude-sonnet-4-6", MODEL_ID),
    ("gpt-oss-120b-medium", MODEL_ID),
    // Models of the retired « Gemini (app web) » provider.
    ("gemini-argon", MODEL_ID),
    ("gemini-pro", MODEL_ID),
    ("gemini-flash", "gemini-3.8-flash-tiered"),
];

/// Retired provider whose conversations the Google subscription serves.
pub const RETIRED_PROVIDER_ID: &str = "gemini-web";

/// Non-Gemini models routed through Antigravity: no Gemini thinkingLevel.
fn is_foreign_model(model_id: &str) -> bool {
    let lower = model_id.to_ascii_lowercase();
    lower.starts_with("claude-") || lower.starts_with("gpt-")
}

fn model_info(model_id: &str) -> Option<&'static GoogleModelInfo> {
    MODELS.iter().find(|info| info.id == model_id)
}

/// Model sent to Antigravity: an alias of an earlier version is replaced, any other id
/// (announced by the account's model list) is kept as it is.
pub fn canonical_model(model: &ModelRef) -> ModelRef {
    let mut canonical = model.clone();
    if canonical.provider == RETIRED_PROVIDER_ID {
        canonical.provider = "google".into();
    }
    let name = canonical.name.trim();
    if name.is_empty() {
        canonical.name = MODEL_ID.into();
    } else if let Some((_, to)) = ALIASES.iter().find(|(from, _)| *from == name) {
        canonical.name = (*to).into();
    }
    canonical
}

/// Checked 2026-12-01: Gemini 4 Hydrogen and 3.8 Flash answer 400 « Thinking level
/// MINIMAL is not supported for this model » ; 3.5 / 3.1 Flash-Lite and 3 Flash accept it.
pub fn accepts_minimal(model_id: &str) -> bool {
    match model_info(model_id) {
        Some(info) => info.minimal,
        // Unknown: Gemini 4 and later refuse `minimal`; Flash-Lite accepts it.
        None => model_id.contains("lite") && !model_id.starts_with("gemini-4"),
    }
}

pub fn antigravity_model_and_thinking(
    model: &ModelRef,
    effort: Option<Effort>,
) -> (String, Option<&'static str>) {
    let base = canonical_model(model).name;
    if is_foreign_model(&base) {
        return (base, None);
    }
    let requested = effort.or(model.effort).unwrap_or(Effort::High);
    let thinking_level = match requested {
        Effort::None if accepts_minimal(&base) => "minimal",
        Effort::None | Effort::Low => "low",
        Effort::Medium => "medium",
        // Antigravity refuses `xhigh` (400 « Thinking level is unsupported »).
        Effort::High | Effort::Xhigh | Effort::Max => "high",
    };
    (base, Some(thinking_level))
}

pub fn capabilities(model: &ModelRef) -> ModelCapabilities {
    let model = canonical_model(model);
    let max_output_tokens = model_info(&model.name).map_or(GEMINI_MAX_OUTPUT, |info| info.max_output_tokens);
    ModelCapabilities {
        model,
        context_window: GEMINI_WINDOW,
        preferred_window: 950_000,
        max_output_tokens,
        supports_thinking: true,
        visible_thinking: true,
        supports_tools: true,
        supports_images: true,
        effort_mode: EffortMode::Tier,
    }
}

/// Gemini 3 and later (ids `gemini-3…`, `gemini-4…`): a function call needs a thought signature
/// and a function response may carry images. Checked 2026-12-01: without a signature, Gemini 4
/// Hydrogen, 3.8 Flash and 3.5 Flash-Lite answer 400 « Function call is missing a thought_signature ».
pub fn is_gemini3_model(model_id: &str) -> bool {
    let lower = model_id.to_ascii_lowercase();
    if lower == "gemini-pro-agent" || lower.starts_with("gemini-pro-agent") {
        return true;
    }
    lower
        .strip_prefix("gemini-")
        .and_then(|rest| rest.split(['.', '-']).next())
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= 3)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wire(name: &str, effort: Effort) -> (String, Option<&'static str>) {
        antigravity_model_and_thinking(&ModelRef::new("google", name), Some(effort))
    }

    #[test]
    fn ids_are_sent_as_announced_and_old_ids_are_aliased() {
        assert_eq!(wire("gemini-4-hydrogen-sonar", Effort::High), ("gemini-4-hydrogen-sonar".into(), Some("high")));
        assert_eq!(wire("gemini-4-neon", Effort::Medium), ("gemini-4-neon".into(), Some("medium")));
        // 0.1.90 sent gemini-3.8-flash-low: 404 on the daily endpoint, then 429 on prod.
        assert_eq!(wire("gemini-3.8-flash", Effort::Low).0, "gemini-3.8-flash-tiered");
        assert_eq!(wire("gemini-3-flash-agent", Effort::Low).0, "gemini-3.8-flash-tiered");
        assert_eq!(wire("claude-opus-4-6-thinking", Effort::High), (MODEL_ID.into(), Some("high")));
        assert_eq!(wire("", Effort::High).0, MODEL_ID);
        // A conversation of the retired « Gemini (app web) » goes on Google.
        let old = canonical_model(&ModelRef::new("gemini-web", "gemini-flash"));
        assert_eq!((old.provider.as_str(), old.name.as_str()), ("google", "gemini-3.8-flash-tiered"));
        assert_eq!(canonical_model(&ModelRef::new("gemini-web", "gemini-argon")).name, MODEL_ID);
        assert_eq!(wire("gemini-pro", Effort::High), (MODEL_ID.into(), Some("high")));
    }

    #[test]
    fn thinking_levels_accepted_by_antigravity() {
        assert_eq!(wire("gemini-4-hydrogen-sonar", Effort::None).1, Some("low"));
        assert_eq!(wire("gemini-3.8-flash-tiered", Effort::None).1, Some("low"));
        assert_eq!(wire("gemini-3.5-flash-lite", Effort::None).1, Some("minimal"));
        assert_eq!(wire("gemini-4-hydrogen-sonar", Effort::Xhigh).1, Some("high"));
        assert_eq!(wire("gemini-4-hydrogen-sonar", Effort::Max).1, Some("high"));
    }

    #[test]
    fn gemini_4_needs_thought_signatures_like_gemini_3() {
        for id in ["gemini-4-hydrogen-sonar", "gemini-3.8-flash-tiered", "gemini-3-flash", "gemini-3.5-flash-lite", "gemini-10-x"] {
            assert!(is_gemini3_model(id), "{id}");
        }
        for id in ["gemini-2.5-flash", "claude-opus-5-5", "gemini-flash-latest"] {
            assert!(!is_gemini3_model(id), "{id}");
        }
    }
}
