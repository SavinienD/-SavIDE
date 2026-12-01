use axecode_core::{EffortMode, ModelCapabilities, ModelRef};

// Models of the ChatGPT subscription (Codex catalogue of December 2026,
// `context_window` of each model). The picker lists what the account's model endpoint announces
// (src-tauri/src/catalogue.rs) ; this table gives the window of the known ones, and an unknown
// model takes the smallest window of the current generation.
pub const MODEL_ID: &str = "gpt-6.2-sol";
pub const MODEL_WINDOW: u32 = 272_000;
pub const MODEL_MAX_OUTPUT: u32 = 128_000;

struct OpenAiModelInfo {
    id: &'static str,
    context_window: u32,
    preferred_window: u32,
    max_output_tokens: u32,
    supports_images: bool,
}

const fn info(id: &'static str, context_window: u32) -> OpenAiModelInfo {
    OpenAiModelInfo {
        id,
        context_window,
        preferred_window: context_window / 100 * 88,
        max_output_tokens: MODEL_MAX_OUTPUT,
        supports_images: true,
    }
}

const FALLBACK: OpenAiModelInfo = info("", MODEL_WINDOW);

const MODELS: &[OpenAiModelInfo] = &[
    info("gpt-6.2-sol", 500_000),
    info("gpt-6.2-astra", 272_000),
    info("gpt-6.1-terra", 500_000),
    info("gpt-6.1-sol", 500_000),
    info("gpt-6-astra", 272_000),
    info("gpt-6-sol", 272_000),
    info("gpt-6-luna", 272_000),
    info("gpt-5.6-sol", 272_000),
    info("gpt-5.6-terra", 272_000),
    info("gpt-5.6-luna", 272_000),
];

fn model_info(model_id: &str) -> &'static OpenAiModelInfo {
    MODELS.iter().find(|info| info.id == model_id).unwrap_or(&FALLBACK)
}

pub fn capabilities(model: &ModelRef) -> ModelCapabilities {
    let info = model_info(&model.name);
    ModelCapabilities {
        model: model.clone(),
        context_window: info.context_window,
        preferred_window: info.preferred_window,
        max_output_tokens: info.max_output_tokens,
        supports_thinking: true,
        visible_thinking: true,
        supports_tools: true,
        supports_images: info.supports_images,
        effort_mode: EffortMode::Tier,
    }
}

#[cfg(test)]
mod tests {
    use axecode_core::ModelRef;

    use super::capabilities;

    #[test]
    fn windows_of_the_chatgpt_subscription() {
        for (model_id, window) in [
            ("gpt-6.2-sol", 500_000),
            ("gpt-6.2-astra", 272_000),
            ("gpt-6.1-terra", 500_000),
            ("gpt-6-luna", 272_000),
            ("gpt-6-astra", 272_000),
        ] {
            let capabilities = capabilities(&ModelRef::new("openai", model_id));
            assert_eq!(capabilities.context_window, window, "{model_id}");
            assert!(capabilities.preferred_window < window, "{model_id}");
            assert_eq!(capabilities.max_output_tokens, 128_000, "{model_id}");
            assert!(capabilities.supports_images, "{model_id}");
        }
    }

    #[test]
    fn unknown_model_takes_the_smallest_current_window() {
        let capabilities = capabilities(&ModelRef::new("openai", "gpt-7-nova"));
        assert_eq!(capabilities.context_window, 272_000);
    }
}
