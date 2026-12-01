use axecode_core::{EffortMode, ModelCapabilities, ModelRef};

// Kimi Code plan (models page of December 2026). The picker lists what the plan's
// `GET /models` announces (src-tauri/src/catalogue.rs) ; this table gives the window of the known
// ones. 262 144 tokens = window of every plan (1 048 576 « for higher-tier members » only).
pub const MODEL_ID: &str = "k3.1-pro";
pub const MODEL_WINDOW: u32 = 262_144;
pub const MODEL_MAX_OUTPUT: u32 = 32_000;

struct KimiModelInfo {
    id: &'static str,
    context_window: u32,
    thinking_only: bool,
}

const MODELS: &[KimiModelInfo] = &[
    KimiModelInfo { id: "k3.1-pro", context_window: MODEL_WINDOW, thinking_only: true },
    KimiModelInfo { id: "k3.1-pro-highspeed", context_window: MODEL_WINDOW, thinking_only: true },
    KimiModelInfo { id: "kimi-for-coding", context_window: 1_048_576, thinking_only: false },
    KimiModelInfo { id: "kimi-for-coding-highspeed", context_window: MODEL_WINDOW, thinking_only: true },
    KimiModelInfo { id: "k3", context_window: MODEL_WINDOW, thinking_only: false },
    KimiModelInfo { id: "k3-256k", context_window: MODEL_WINDOW, thinking_only: false },
];

/// Ids of earlier versions → model sent today (`kimi-k2.7-code` is no longer a Kimi Code id).
const ALIASES: &[(&str, &str)] = &[("kimi-k2.7-code", MODEL_ID)];

pub fn canonical_name(model_id: &str) -> String {
    let id = model_id.trim();
    if id.is_empty() {
        return MODEL_ID.into();
    }
    ALIASES
        .iter()
        .find(|(from, _)| *from == id)
        .map_or_else(|| id.to_string(), |(_, to)| (*to).to_string())
}

fn model_info(model_id: &str) -> Option<&'static KimiModelInfo> {
    let id = canonical_name(model_id);
    MODELS.iter().find(|info| info.id == id)
}

pub fn is_thinking_only(model_id: &str) -> bool {
    model_info(model_id).is_some_and(|info| info.thinking_only)
}

pub fn capabilities(model: &ModelRef) -> ModelCapabilities {
    let context_window = model_info(&model.name).map_or(MODEL_WINDOW, |info| info.context_window);
    ModelCapabilities {
        model: model.clone(),
        context_window,
        preferred_window: context_window / 10 * 9,
        max_output_tokens: MODEL_MAX_OUTPUT,
        supports_thinking: true,
        visible_thinking: true,
        supports_tools: true,
        supports_images: true,
        effort_mode: EffortMode::Flag,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_models_and_old_alias() {
        assert_eq!(canonical_name("kimi-k2.7-code"), "k3.1-pro");
        assert_eq!(canonical_name("k4-pro"), "k4-pro");
        assert!(is_thinking_only("k3.1-pro"));
        assert!(is_thinking_only("kimi-k2.7-code"));
        assert!(!is_thinking_only("kimi-for-coding"));
        assert_eq!(capabilities(&ModelRef::new("kimi", "kimi-for-coding")).context_window, 1_048_576);
        assert_eq!(capabilities(&ModelRef::new("kimi", "k9")).context_window, MODEL_WINDOW);
    }
}
