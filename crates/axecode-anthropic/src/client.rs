use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use axecode_core::{
    AppError, ChatMessage, Effort, ModelCapabilities, ModelRef, Part, Provider, ProviderRequest,
    ProviderStream, Result, Role, TokenEstimate, ToolDescriptor,
};

use crate::{
    auth::{Credential, ANTHROPIC_RECONNECT_MESSAGE},
    cli_version, model_info,
    stream::map_stream,
    wire,
};

const BASE_URL: &str = "https://api.anthropic.com";
const API_VERSION: &str = "2023-06-01";
// The advertised Claude Code version lives in `cli_version`, which refreshes
// itself from the npm registry instead of going stale here.
const CODE_SYSTEM_PREFIX: &str = "You are Claude Code, Anthropic's official CLI for Claude.";
// Note: we intentionally do NOT advertise `context-1m-2025-08-07` here.
// Every model we ship (Opus 5.5, Sonnet 5, Fable 5/5.1) already exposes a 1M
// context window natively. Sending the beta inconditionally broke the models
// we shipped back then:
//   * Sonnet 4.6 → server-side tier gating → `rate_limit_error: Extra usage
//     is required for long context requests` even for trivial prompts.
//   * Haiku 4.5 → `invalid_request_error: The long context beta is not yet
//     available for this subscription` which we then mis-classified as a
//     context-length overflow and triggered auto-compaction on tiny inputs.
const COMMON_BETA: &str = "fine-grained-tool-streaming-2025-05-14";
const OAUTH_BETA: &str = "claude-code-20250219,oauth-2025-04-20";
/// Lets a request say what to do with a replayed thinking block whose
/// signature belongs to another prefix (`thinking.block_binding`). Only sent
/// when the history holds thinking blocks, so other requests stay unchanged.
const THINKING_BINDING_BETA: &str = "thinking-binding-controls-2026-08-01";
const CACHE_BREAKPOINTS: usize = 4;
/// cache — set once an endpoint refused `cache_control.ttl`: later
/// requests of this process use the default 5-minute cache.
static CACHE_TTL_REFUSED: AtomicBool = AtomicBool::new(false);
const ANTHROPIC_MAX_IMAGE_BASE64_BYTES: usize = 5 * 1024 * 1024;
const ANTHROPIC_SKIPPED_IMAGE_TOO_LARGE: &str =
    "[Skipped: image is too large for Anthropic and exceeds the 5 MiB limit. Try compressing it first.]";

#[derive(Clone)]
pub struct AnthropicConfig {
    pub credential: Credential,
    pub base_url: String,
    pub api_version: String,
    pub extra_beta: Option<String>,
    // providers — identity + catalog for Anthropic-compatible instances.
    /// Provider id models are addressed with (`anthropic` for the native OAuth provider).
    pub provider_id: String,
    /// Explicit model catalog; empty means "use the built-in Claude catalog".
    pub models: Vec<ModelCapabilities>,
}

impl AnthropicConfig {
    pub fn new(credential: Credential) -> Self {
        Self {
            credential,
            base_url: BASE_URL.into(),
            api_version: API_VERSION.into(),
            extra_beta: None,
            provider_id: "anthropic".into(),
            models: Vec::new(),
        }
    }

    // providers
    pub fn compatible(
        provider_id: impl Into<String>,
        base_url: impl Into<String>,
        api_key: impl Into<String>,
        models: Vec<ModelCapabilities>,
    ) -> Self {
        let base_url: String = base_url.into();
        Self {
            credential: Credential::from_api_key(api_key),
            base_url: if base_url.trim().is_empty() {
                BASE_URL.into()
            } else {
                base_url
            },
            api_version: API_VERSION.into(),
            extra_beta: None,
            provider_id: provider_id.into(),
            models,
        }
    }

    pub fn from_default_sources() -> Result<Self> {
        if let Some(credential) = Credential::load_default()? {
            return Ok(Self::new(credential));
        }

        Err(AppError::Auth(
            "no anthropic credential found. Connect Anthropic in Settings > Providers.".into(),
        ))
    }
}

pub struct AnthropicProvider {
    config: AnthropicConfig,
    http: reqwest::Client,
}

impl AnthropicProvider {
    pub fn new(config: AnthropicConfig) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(cli_version::user_agent_for(config.credential.is_oauth()))
            .build()
            .map_err(|err| AppError::Network(err.to_string()))?;
        Ok(Self { config, http })
    }

    pub fn from_default_sources() -> Result<Self> {
        Self::new(AnthropicConfig::from_default_sources()?)
    }

    // providers
    fn model_capabilities(&self, model: &ModelRef) -> ModelCapabilities {
        if self.config.models.is_empty() {
            return model_info::capabilities(model);
        }
        self.config
            .models
            .iter()
            .find(|caps| caps.model.name == model.name)
            .cloned()
            .unwrap_or_else(|| {
                let mut caps = model_info::capabilities(model);
                caps.model = model.clone();
                caps
            })
    }

    async fn post(
        &self,
        route: &str,
        extra_beta: Option<&str>,
    ) -> Result<(reqwest::RequestBuilder, String)> {
        // Cheap no-op unless the cached Claude Code version lookup expired.
        cli_version::ensure_fresh(&self.http);
        let token = self.config.credential.bearer_or_key(&self.http).await?;
        let is_oauth = self.config.credential.is_oauth();
        let mut request = self
            .http
            .post(endpoint(&self.config.base_url, route))
            .header("anthropic-version", &self.config.api_version)
            .header("content-type", "application/json")
            .header("anthropic-dangerous-direct-browser-access", "true")
            .header("anthropic-beta", self.beta_header(is_oauth, extra_beta))
            .header("user-agent", cli_version::user_agent_for(is_oauth));

        if is_oauth {
            request = request
                .header("authorization", format!("Bearer {token}"))
                .header("x-app", "cli");
        } else {
            request = request.header("x-api-key", token.clone());
        }

        Ok((request, token))
    }

    async fn send_json_accept<T: Serialize + ?Sized>(
        &self,
        route: &str,
        body: &T,
        accept: &'static str,
        extra_beta: Option<&str>,
    ) -> Result<reqwest::Response> {
        let (request, token) = self.post(route, extra_beta).await?;
        let response = request
            .header("accept", accept)
            .json(body)
            .send()
            .await
            .map_err(|err| AppError::Network(err.to_string()))?;

        if response.status() != reqwest::StatusCode::UNAUTHORIZED
            || !self.config.credential.is_oauth()
        {
            return Ok(response);
        }

        self.config
            .credential
            .force_refresh(&self.http, &token)
            .await
            .map_err(map_refresh_failure)?;

        let (request, _) = self.post(route, extra_beta).await?;
        request
            .header("accept", accept)
            .json(body)
            .send()
            .await
            .map_err(|err| AppError::Network(err.to_string()))
    }

    /// Send a JSON body, retrying once when Anthropic rejects the Claude Code
    /// version we advertise ("version X or newer is required").
    ///
    /// Without this, any model gated behind a newer CLI than the one we ship
    /// stays broken until the app is rebuilt. With it, the first rejected
    /// request teaches us the required version and the retry goes through.
    async fn send_json_version_aware<T: Serialize + ?Sized>(
        &self,
        route: &str,
        body: &T,
        accept: &'static str,
        retry_transient: bool,
        extra_beta: Option<&str>,
    ) -> Result<reqwest::Response> {
        let response = self.send_json_accept(route, body, accept, extra_beta).await?;
        if response.status().is_success() || !response.status().is_client_error() {
            return Ok(response);
        }

        let status = response.status();
        let delay_ms = retry_after_ms(&response);
        let message = error_message(&response.text().await.unwrap_or_default());

        let Some(required) = cli_version::adopt_required_version(&message) else {
            return Err(classify_http_error(
                status,
                message,
                retry_transient,
                delay_ms,
                self.config.credential.is_oauth(),
            ));
        };

        tracing::info!(
            %required,
            "anthropic requires a newer claude-cli version; retrying the request"
        );

        let retry = self.send_json_accept(route, body, accept, extra_beta).await?;
        if retry.status().is_success() || !retry.status().is_client_error() {
            return Ok(retry);
        }

        let status = retry.status();
        let delay_ms = retry_after_ms(&retry);
        let message = error_message(&retry.text().await.unwrap_or_default());
        Err(classify_http_error(
            status,
            message,
            retry_transient,
            delay_ms,
            self.config.credential.is_oauth(),
        ))
    }

    fn beta_header(&self, is_oauth: bool, extra_beta: Option<&str>) -> String {
        let mut values = Vec::new();
        if is_oauth {
            values.push(OAUTH_BETA.to_string());
        }
        values.push(COMMON_BETA.to_string());
        if let Some(extra) = extra_beta {
            values.push(extra.to_string());
        }
        if let Some(extra) = &self.config.extra_beta {
            if !extra.is_empty() {
                values.push(extra.clone());
            }
        }
        values.join(",")
    }
}

#[async_trait]
impl Provider for AnthropicProvider {
    fn name(&self) -> &str {
        &self.config.provider_id
    }

    /// Cache posé à chaque requête : 1 h quand `cache_ttl` le demande (et n'a pas été refusé
    /// depuis), sinon 5 min.
    fn prompt_cache_ttl_secs(&self, _model: &ModelRef) -> Option<u32> {
        Some(if self.cache_ttl().is_some() { 3_600 } else { 300 })
    }

    fn capabilities(&self, model: &ModelRef) -> Option<ModelCapabilities> {
        if model.provider != self.config.provider_id {
            return None;
        }
        if !self.config.models.is_empty()
            && !self.config.models.iter().any(|caps| caps.model.name == model.name)
        {
            return None;
        }
        Some(self.model_capabilities(model))
    }

    async fn estimate_tokens(&self, request: ProviderRequest) -> Result<TokenEstimate> {
        if request.model.provider != self.config.provider_id {
            return Err(AppError::Unsupported(format!(
                "anthropic provider cannot count model provider {}",
                request.model.provider
            )));
        }

        let is_oauth = self.config.credential.is_oauth();
        // providers — compatible endpoints rarely implement count_tokens.
        if !is_oauth {
            return Ok(TokenEstimate {
                input_tokens: rough_token_estimate(&request),
                exact: false,
            });
        }
        let fitted_transcript = axecode_core::image_fit::fit_transcript_images(
            &request.transcript,
            axecode_core::image_fit::MAX_IMAGE_SIDE,
        );
        let body = wire::CountTokensRequest {
            model: &request.model.name,
            system: build_system_blocks(is_oauth, request.system_prompt.as_deref(), false),
            messages: fitted_transcript
                .iter()
                .filter_map(|message| to_wire_message(message, false).transpose())
                .collect::<Result<Vec<_>>>()?,
            tools: request
                .tools
                .iter()
                .map(|tool| to_wire_tool(tool, false))
                .collect(),
        };

        let response = self
            .send_json_version_aware(
                "/v1/messages/count_tokens",
                &body,
                "application/json",
                false,
                None,
            )
            .await?;

        if !response.status().is_success() {
            return Err(read_http_error(response, false, self.config.credential.is_oauth()).await);
        }

        let counted: wire::CountTokensResponse = response
            .json()
            .await
            .map_err(|err| AppError::Decode(err.to_string()))?;
        Ok(TokenEstimate {
            input_tokens: counted.input_tokens,
            exact: true,
        })
    }

    async fn stream(&self, mut request: ProviderRequest) -> Result<ProviderStream> {
        // images — shrink images > 2000 px (also those already stored in
        // the transcript): Anthropic refuses the whole request otherwise, and
        // since the image stays in the history the session would be dead.
        axecode_core::image_fit::fit_transcript_images_in_place(
            &mut request.transcript,
            axecode_core::image_fit::MAX_IMAGE_SIDE,
        );
        let mut body = self.messages_request(&request)?;
        let ttl = self.cache_ttl();
        apply_cache_ttl(&mut body, ttl);
        let mut stripped = false;
        let mut ttl = ttl;
        let response = loop {
            let beta = binding_beta(&body);
            let attempt = self
                .send_json_version_aware("/v1/messages", &body, "text/event-stream", true, beta)
                .await;
            match attempt {
                // cache — endpoint without the 1-hour cache: retry once with
                // the default one, and never ask again in this process.
                Err(AppError::InvalidRequest(message))
                    if ttl.is_some() && is_cache_ttl_rejection(&message) =>
                {
                    tracing::warn!(error = %message, "1-hour prompt cache refused; using the 5-minute cache");
                    CACHE_TTL_REFUSED.store(true, Ordering::Relaxed);
                    ttl = None;
                    apply_cache_ttl(&mut body, None);
                }
                // A replayed thinking block was refused (signature bound to
                // another conversation, or an endpoint that does not know
                // `block_binding`): resend once without the earlier thinking.
                Err(AppError::InvalidRequest(message))
                    if !stripped && is_thinking_replay_rejection(&message) =>
                {
                    tracing::warn!(error = %message, "replayed thinking refused; resending without earlier thinking blocks");
                    stripped = true;
                    strip_replayed_thinking(&mut body);
                }
                other => break other?,
            }
        };

        if !response.status().is_success() {
            return Err(read_http_error(response, true, self.config.credential.is_oauth()).await);
        }

        Ok(map_stream(response.bytes_stream()))
    }
}

// cache — request body and cache lifetime.
impl AnthropicProvider {
    fn messages_request<'a>(&self, request: &'a ProviderRequest) -> Result<wire::MessagesRequest<'a>> {
        let caps = self.model_capabilities(&request.model);
        let is_oauth = self.config.credential.is_oauth();
        let (thinking, output_config) = if caps.supports_thinking {
            effort_to_output(request.effective_effort())
        } else {
            (None, None)
        };
        // Per-request state (todo, goal budget, peer messages...) goes after
        // the cached prefix: the system block stays the same for the whole
        // session, so a state change never rewrites the cached conversation.
        let (stable_system, volatile_system) = request.system_parts();
        let mut cache_budget = CACHE_BREAKPOINTS;
        let cache_tools = take_cache_breakpoint(&mut cache_budget, !request.tools.is_empty());
        let cache_system = take_cache_breakpoint(
            &mut cache_budget,
            has_system_blocks(is_oauth, stable_system),
        );
        let stable_message_count = request
            .cache_stable_message_count
            .unwrap_or(request.transcript.len())
            .min(request.transcript.len());
        let cached_messages =
            cache_message_indices(&request.transcript[..stable_message_count], cache_budget);
        let mut messages = request
            .transcript
            .iter()
            .enumerate()
            .filter_map(|(index, message)| {
                to_wire_message(message, cached_messages.contains(&index)).transpose()
            })
            .collect::<Result<Vec<_>>>()?;
        if let Some(text) = volatile_system {
            append_volatile_state(&mut messages, text);
        }
        let mut thinking = thinking;
        if let Some(config) = thinking.as_mut() {
            if config.kind == "adaptive" && has_replayed_thinking(&messages) {
                config.block_binding = Some(wire::BlockBinding {
                    prefix_mismatch_behavior: "drop_block",
                });
            }
        }
        Ok(wire::MessagesRequest {
            model: &request.model.name,
            max_tokens: request.output_token_budget(&caps),
            system: build_system_blocks(is_oauth, stable_system, cache_system),
            messages,
            tools: request
                .tools
                .iter()
                .enumerate()
                .map(|(index, tool)| {
                    to_wire_tool(tool, cache_tools && index + 1 == request.tools.len())
                })
                .collect(),
            thinking,
            output_config,
            temperature: request.temperature,
            stream: true,
        })
    }

    /// `Some("1h")` when the 1-hour prompt cache is used: API key (never a
    /// subscription login) on api.anthropic.com or on the cloud meter.
    /// `AXECODE_CACHE_TTL=1h` forces it, `5m` turns it off.
    fn cache_ttl(&self) -> Option<&'static str> {
        if CACHE_TTL_REFUSED.load(Ordering::Relaxed) {
            return None;
        }
        match axecode_core::env::var("AXECODE_CACHE_TTL").ok().as_deref().map(str::trim) {
            Some("1h") => return Some("1h"),
            Some("5m" | "off" | "none") => return None,
            _ => {}
        }
        let base = self.config.base_url.trim().trim_end_matches('/');
        let official = base == BASE_URL || base == format!("{BASE_URL}/v1");
        let metered = self.config.provider_id == "axe-cloud";
        (!self.config.credential.is_oauth() && (official || metered)).then_some("1h")
    }
}

/// cache — the volatile part of the system prompt rides as the last block
/// of the last user message (after its tool results), never cached.
fn append_volatile_state<'a>(messages: &mut Vec<wire::WireMessage<'a>>, text: &'a str) {
    let part = wire::WirePart::Text {
        text,
        cache_control: None,
    };
    if messages.last().is_some_and(|last| last.role == "user") {
        if let Some(last) = messages.last_mut() {
            last.content.push(part);
        }
    } else {
        messages.push(wire::WireMessage {
            role: "user",
            content: vec![part],
        });
    }
}

fn apply_cache_ttl(body: &mut wire::MessagesRequest<'_>, ttl: Option<&'static str>) {
    for block in &mut body.system {
        set_cache_ttl(&mut block.cache_control, ttl);
    }
    for tool in &mut body.tools {
        set_cache_ttl(&mut tool.cache_control, ttl);
    }
    for message in &mut body.messages {
        for part in &mut message.content {
            match part {
                wire::WirePart::Text { cache_control, .. }
                | wire::WirePart::Image { cache_control, .. }
                | wire::WirePart::ToolUse { cache_control, .. }
                | wire::WirePart::ToolResult { cache_control, .. } => {
                    set_cache_ttl(cache_control, ttl)
                }
                wire::WirePart::Thinking { .. } => {}
            }
        }
    }
}

fn set_cache_ttl(cache_control: &mut Option<wire::CacheControl>, ttl: Option<&'static str>) {
    if let Some(cache_control) = cache_control.as_mut() {
        cache_control.ttl = ttl;
    }
}

fn is_cache_ttl_rejection(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("ttl") && lower.contains("cache")
}

fn build_system_blocks<'a>(
    is_oauth: bool,
    user_system: Option<&'a str>,
    cache_last: bool,
) -> Vec<wire::SystemText<'a>> {
    let mut blocks = Vec::new();
    if is_oauth {
        blocks.push(wire::SystemText {
            kind: "text",
            text: CODE_SYSTEM_PREFIX,
            cache_control: None,
        });
    }
    if let Some(text) = user_system {
        if !text.trim().is_empty() {
            blocks.push(wire::SystemText {
                kind: "text",
                text,
                cache_control: None,
            });
        }
    }
    if cache_last {
        if let Some(block) = blocks.last_mut() {
            block.cache_control = Some(cache_control());
        }
    }
    blocks
}

fn has_system_blocks(is_oauth: bool, user_system: Option<&str>) -> bool {
    is_oauth || user_system.is_some_and(|text| !text.trim().is_empty())
}

fn cache_control() -> wire::CacheControl {
    wire::CacheControl {
        kind: "ephemeral",
        ttl: None,
    }
}

fn take_cache_breakpoint(budget: &mut usize, condition: bool) -> bool {
    if !condition || *budget == 0 {
        return false;
    }
    *budget -= 1;
    true
}

fn cache_message_indices(history: &[ChatMessage], limit: usize) -> Vec<usize> {
    if limit == 0 {
        return Vec::new();
    }

    let mut indices = history
        .iter()
        .enumerate()
        .rev()
        .filter_map(|(index, message)| message.parts.iter().any(cacheable_part).then_some(index))
        .take(limit)
        .collect::<Vec<_>>();
    indices.reverse();
    indices
}

fn cacheable_part(part: &Part) -> bool {
    if part_is_ui_only(part) {
        return false;
    }
    match part {
        Part::Text { text, .. } => !text.is_empty(),
        Part::Image { data, .. } => !data.trim().is_empty(),
        Part::Thinking { .. } => false,
        Part::ToolCall { .. } | Part::ToolResult { .. } => true,
    }
}

fn effort_to_output(
    effort: Option<Effort>,
) -> (Option<wire::ThinkingConfig>, Option<wire::OutputConfig>) {
    let Some(effort) = effort else {
        return (None, None);
    };
    if matches!(effort, Effort::None) {
        return (None, None);
    }

    (
        Some(wire::ThinkingConfig {
            kind: "adaptive",
            budget_tokens: None,
            display: Some("summarized"),
            block_binding: None,
        }),
        Some(wire::OutputConfig {
            effort: match effort {
                Effort::Low => "low",
                Effort::Medium => "medium",
                Effort::High => "high",
                Effort::Max => "max",
                Effort::Xhigh => "xhigh",
                Effort::None => unreachable!(),
            },
        }),
    )
}

fn to_wire_tool(tool: &ToolDescriptor, cache: bool) -> wire::WireTool<'_> {
    wire::WireTool {
        name: &tool.name,
        description: &tool.description,
        input_schema: &tool.input_schema,
        cache_control: cache.then(cache_control),
    }
}

fn to_wire_message(message: &ChatMessage, cache: bool) -> Result<Option<wire::WireMessage<'_>>> {
    let role = match message.role {
        Role::User => "user",
        Role::Assistant => "assistant",
    };

    let cache_part_index = cache.then(|| {
        message
            .parts
            .iter()
            .rposition(cacheable_part)
            .unwrap_or(usize::MAX)
    });
    let mut content = Vec::new();
    for (index, part) in message.parts.iter().enumerate() {
        if part_is_ui_only(part) {
            continue;
        }
        let cache_control = (cache_part_index == Some(index)).then(cache_control);
        match part {
            Part::Text { text, .. } => {
                if !text.is_empty() {
                    content.push(wire::WirePart::Text {
                        text,
                        cache_control,
                    });
                }
            }
            Part::Image {
                media_type, data, ..
            } => {
                if image_base64_fits_anthropic(data) {
                    content.push(wire::WirePart::Image {
                        source: image_source(media_type, data),
                        cache_control,
                    });
                } else {
                    content.push(wire::WirePart::Text {
                        text: ANTHROPIC_SKIPPED_IMAGE_TOO_LARGE,
                        cache_control,
                    });
                }
            }
            Part::Thinking { text, meta } => {
                // Only Claude's own signatures are replayed: the reasoning of
                // Gemini (`provider: google`) after a Claude → Gemini → Claude switch carries a
                // Google signature that Anthropic refuses (400 « Invalid signature »).
                let foreign = meta
                    .as_ref()
                    .and_then(|meta| meta.get("provider"))
                    .and_then(|value| value.as_str())
                    .is_some_and(|provider| !provider.is_empty() && provider != "anthropic");
                let signature = meta
                    .as_ref()
                    .filter(|_| !foreign)
                    .and_then(|meta| meta.get("signature"))
                    .and_then(|value| value.as_str());
                if let Some(signature) = signature {
                    content.push(wire::WirePart::Thinking {
                        thinking: text,
                        signature,
                    });
                }
            }
            Part::ToolCall {
                id, name, input, ..
            } => {
                content.push(wire::WirePart::ToolUse {
                    id,
                    name,
                    input,
                    cache_control,
                });
            }
            Part::ToolResult {
                tool_call_id,
                content: text,
                images,
                is_error,
                ..
            } => {
                let mut skipped_oversized_image = false;
                let inline_images = images
                    .iter()
                    .filter(|image| !image.data.trim().is_empty())
                    .filter(|image| {
                        let keep = image_base64_fits_anthropic(&image.data);
                        skipped_oversized_image |= !keep;
                        keep
                    })
                    .collect::<Vec<_>>();
                let result_content = if inline_images.is_empty() && !skipped_oversized_image {
                    wire::ToolResultContent::Text(text)
                } else {
                    let mut blocks = Vec::new();
                    if !text.trim().is_empty() {
                        blocks.push(wire::ToolResultBlock::Text { text });
                    }
                    blocks.extend(inline_images.into_iter().map(|image| {
                        wire::ToolResultBlock::Image {
                            source: image_source(&image.media_type, &image.data),
                        }
                    }));
                    if skipped_oversized_image {
                        blocks.push(wire::ToolResultBlock::Text {
                            text: ANTHROPIC_SKIPPED_IMAGE_TOO_LARGE,
                        });
                    }
                    wire::ToolResultContent::Blocks(blocks)
                };
                content.push(wire::WirePart::ToolResult {
                    tool_use_id: tool_call_id,
                    content: result_content,
                    is_error: *is_error,
                    cache_control,
                });
            }
        }
    }

    Ok((!content.is_empty()).then_some(wire::WireMessage { role, content }))
}

fn data_media_type(data: &str) -> Option<&'static str> {
    let bytes = BASE64_STANDARD.decode(data).ok()?;
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn image_source<'a>(media_type: &'a str, data: &'a str) -> wire::ImageSource<'a> {
    wire::ImageSource::Base64 {
        media_type: data_media_type(data).unwrap_or(media_type),
        data,
    }
}

fn image_base64_fits_anthropic(data: &str) -> bool {
    data.len() <= ANTHROPIC_MAX_IMAGE_BASE64_BYTES
        && axecode_core::image_fit::base64_image_within(data, axecode_core::image_fit::MAX_IMAGE_SIDE)
}

fn part_is_ui_only(part: &Part) -> bool {
    part_meta(part)
        .and_then(|meta| meta.get("ui_only"))
        .and_then(|value| value.as_bool())
        == Some(true)
}

// providers
fn rough_token_estimate(request: &ProviderRequest) -> u32 {
    let mut chars: usize = 0;
    if let Some(system) = &request.system_prompt {
        chars += system.chars().count();
    }
    for message in &request.transcript {
        for part in &message.parts {
            if part_is_ui_only(part) {
                continue;
            }
            match part {
                Part::Text { text, .. } | Part::Thinking { text, .. } => {
                    chars += text.chars().count()
                }
                Part::Image { .. } => chars += 4_000,
                Part::ToolCall { name, input, .. } => {
                    chars += name.chars().count();
                    chars += input.to_string().chars().count();
                }
                Part::ToolResult {
                    content, images, ..
                } => {
                    chars += content.chars().count();
                    chars += images.len() * 4_000;
                }
            }
        }
    }
    for tool in &request.tools {
        chars += tool.name.chars().count();
        chars += tool.description.chars().count();
        chars += tool.input_schema.to_string().chars().count();
    }
    ((chars / 4).max(1)).min(u32::MAX as usize) as u32
}

fn part_meta(part: &Part) -> Option<&serde_json::Value> {
    match part {
        Part::Text { meta, .. }
        | Part::Image { meta, .. }
        | Part::Thinking { meta, .. }
        | Part::ToolCall { meta, .. }
        | Part::ToolResult { meta, .. } => meta.as_ref(),
    }
}

/// Full URL of `route` (which starts with `/v1`). The base URL is accepted
/// with or without a trailing `/v1`, as Anthropic-compatible settings and
/// model discovery (`compat.rs`) do.
fn endpoint(base_url: &str, route: &str) -> String {
    let base = base_url.trim().trim_end_matches('/');
    let base = base.strip_suffix("/v1").unwrap_or(base);
    format!("{base}{route}")
}

fn map_refresh_failure(err: AppError) -> AppError {
    tracing::warn!(error = %err, "failed to refresh anthropic oauth token after auth failure");
    match err {
        AppError::Network(_) => AppError::Network(
            "Could not refresh Anthropic login. Check your connection and try again.".into(),
        ),
        _ => AppError::Auth(ANTHROPIC_RECONNECT_MESSAGE.into()),
    }
}

async fn read_http_error(
    response: reqwest::Response,
    retry_transient: bool,
    oauth: bool,
) -> AppError {
    let status = response.status();
    let delay_ms = retry_after_ms(&response);
    let body = response.text().await.unwrap_or_default();
    classify_http_error(status, error_message(&body), retry_transient, delay_ms, oauth)
}

/// Turn a raw API error body into `kind: message`, falling back to the raw text.
fn error_message(body: &str) -> String {
    let parsed: std::result::Result<wire::ApiErrorEnvelope, _> = serde_json::from_str(body);
    parsed
        .map(|payload| format!("{}: {}", payload.error.kind, payload.error.message))
        .unwrap_or_else(|_| body.to_string())
}

fn classify_http_error(
    status: reqwest::StatusCode,
    message: String,
    retry_transient: bool,
    delay_ms: Option<u64>,
    oauth: bool,
) -> AppError {
    if status == reqwest::StatusCode::UNAUTHORIZED && !oauth {
        AppError::Auth(format!(
            "Anthropic rejected the API key ({message}). Check the key in Settings > Providers."
        ))
    } else if status == reqwest::StatusCode::UNAUTHORIZED {
        tracing::warn!(error = %message, "anthropic oauth request was rejected after refresh");
        AppError::Auth(ANTHROPIC_RECONNECT_MESSAGE.into())
    } else if retry_transient && is_transient_http_status(status) {
        AppError::RetryableStream {
            message: format!("HTTP {status}: {message}"),
            delay_ms,
        }
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        AppError::RateLimit(message)
    } else if status.is_client_error() {
        if is_context_length_message(&message) {
            AppError::ContextLength(message)
        } else {
            AppError::InvalidRequest(message)
        }
    } else {
        AppError::Provider(format!("HTTP {status}: {message}"))
    }
}

fn has_replayed_thinking(messages: &[wire::WireMessage<'_>]) -> bool {
    messages.iter().any(|message| {
        message
            .content
            .iter()
            .any(|part| matches!(part, wire::WirePart::Thinking { .. }))
    })
}

/// The beta value to send with this body: only when it asks for
/// `thinking.block_binding`.
fn binding_beta(body: &wire::MessagesRequest<'_>) -> Option<&'static str> {
    body.thinking
        .as_ref()
        .and_then(|config| config.block_binding)
        .map(|_| THINKING_BINDING_BETA)
}

/// Removes every replayed thinking block (and `block_binding`, which some
/// compatible endpoints refuse), keeping the other blocks of each turn.
fn strip_replayed_thinking(body: &mut wire::MessagesRequest<'_>) {
    for message in &mut body.messages {
        message
            .content
            .retain(|part| !matches!(part, wire::WirePart::Thinking { .. }));
    }
    body.messages.retain(|message| !message.content.is_empty());
    if let Some(config) = body.thinking.as_mut() {
        config.block_binding = None;
    }
}

/// A 400 about a replayed thinking block: bad or foreign signature, or an
/// endpoint that refuses `block_binding` / its beta value.
fn is_thinking_replay_rejection(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    (lower.contains("thinking") && lower.contains("signature"))
        || lower.contains("block_binding")
        || lower.contains(THINKING_BINDING_BETA)
}

fn is_transient_http_status(status: reqwest::StatusCode) -> bool {
    matches!(
        status.as_u16(),
        408 | 409 | 429 | 500 | 502 | 503 | 504 | 529
    )
}

fn retry_after_ms(response: &reqwest::Response) -> Option<u64> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map(|seconds| seconds.saturating_mul(1_000).min(60_000))
}

/// Recognise the real "prompt is too long" family of errors and avoid
/// false positives on every 4xx that happens to mention the word "context"
/// (e.g. `The long context beta is not yet available for this subscription`),
/// which would otherwise trick the agent into triggering auto-compaction on
/// a perfectly small history.
fn is_context_length_message(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("beta") || lower.contains("not yet available") {
        return false;
    }
    lower.contains("prompt is too long")
        || lower.contains("input is too long")
        || lower.contains("too many tokens")
        || lower.contains("context window")
        || lower.contains("context length")
        || lower.contains("maximum context")
        || lower.contains("exceed") && lower.contains("context")
}

#[cfg(test)]
mod tests {
    use axecode_core::{ChatMessage, Part, Role, ToolResultImage};

    use super::*;

    /// Conversation RÉELLE (09/12/2026) : début écrit par Claude, suite par
    /// Gemini 3 Flash (abonnement Google, appel d'outil + résultat) ; ce que Claude recevrait.
    #[test]
    fn real_claude_then_gemini_transcript_is_valid_for_claude() {
        let transcript: Vec<ChatMessage> =
            serde_json::from_str(include_str!("../tests/fixtures/claude_gemini_claude.json")).unwrap();
        let mut uses = Vec::new();
        let mut results = Vec::new();
        let mut signatures = Vec::new();
        for message in &transcript {
            let Some(wire) = to_wire_message(message, false).unwrap() else { continue };
            for part in &wire.content {
                match part {
                    wire::WirePart::ToolUse { id, .. } => uses.push(id.to_string()),
                    wire::WirePart::ToolResult { tool_use_id, .. } => results.push(tool_use_id.to_string()),
                    wire::WirePart::Thinking { signature, .. } => signatures.push(signature.to_string()),
                    _ => {}
                }
            }
        }
        assert_eq!(uses.len(), 2, "{uses:?}");
        let unique: std::collections::HashSet<_> = uses.iter().collect();
        assert_eq!(unique.len(), uses.len(), "ids uniques");
        assert!(uses.iter().all(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')), "{uses:?}");
        assert_eq!(results, uses, "chaque résultat suit son appel");
        assert_eq!(signatures.len(), 1, "seule la réflexion de Claude est rejouée");
    }

    /// Claude → Gemini → Claude : la réflexion de Gemini (signature Google)
    /// n'est pas rejouée à Claude ; celle de Claude l'est ; les appels de Gemini gardent leur id.
    #[test]
    fn gemini_reasoning_is_not_replayed_to_claude() {
        let message = ChatMessage {
            role: Role::Assistant,
            parts: vec![
                Part::Thinking { text: "Claude pense".into(), meta: Some(serde_json::json!({"provider": "anthropic", "signature": "sig-claude"})) },
                Part::Thinking { text: "Gemini pense".into(), meta: Some(serde_json::json!({"provider": "google", "signature": "sig-gemini"})) },
                Part::Text { text: "Je calcule.".into(), meta: Some(serde_json::json!({"provider": "google", "signature": "sig-gemini-texte"})) },
                Part::ToolCall {
                    id: "addition__call_google_1_0a1b2c3d".into(),
                    name: "addition".into(),
                    input: serde_json::json!({"a": 1, "b": 2}),
                    meta: Some(serde_json::json!({"provider": "google", "raw_id": "call_google_1_0a1b2c3d", "signature": "sig-appel"})),
                },
            ],
        };
        let wire = to_wire_message(&message, false).unwrap().unwrap();
        let signatures: Vec<&str> = wire
            .content
            .iter()
            .filter_map(|part| match part {
                wire::WirePart::Thinking { signature, .. } => Some(*signature),
                _ => None,
            })
            .collect();
        assert_eq!(signatures, ["sig-claude"]);
        assert!(wire.content.iter().any(|part| matches!(part, wire::WirePart::ToolUse { id, .. } if *id == "addition__call_google_1_0a1b2c3d")));
    }

    /// Fake Anthropic endpoint: an API-key request must not pose as Claude
    /// Code (claude-cli user-agent), or the API refuses it for lack of credit.
    #[tokio::test]
    async fn api_key_request_does_not_send_claude_cli_user_agent() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let mut seen = Vec::new();
            loop {
                let n = socket.read(&mut buf).await.unwrap();
                seen.extend_from_slice(&buf[..n]);
                if n == 0 || seen.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let body = "{}";
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&seen).to_lowercase()
        });
        let config = AnthropicConfig::compatible(
            "custom-anthropic-compatible-1",
            format!("http://{addr}"),
            "sk-ant-test",
            Vec::new(),
        );
        let provider = AnthropicProvider::new(config).unwrap();
        provider
            .send_json_accept("/v1/messages", &serde_json::json!({"model": "m"}), "application/json", None)
            .await
            .unwrap();
        let request = server.await.unwrap();
        assert!(request.starts_with("post /v1/messages "), "{request}");
        assert!(request.contains("x-api-key: sk-ant-test"));
        assert!(!request.contains("authorization:"));
        assert!(!request.contains("claude-cli"), "{request}");
        assert!(!request.contains("oauth-2025"));
        assert!(request.contains("user-agent: savide/"));
    }

    #[test]
    fn endpoint_accepts_base_url_with_or_without_v1() {
        for base in [
            "https://api.anthropic.com",
            "https://api.anthropic.com/",
            "https://api.anthropic.com/v1",
            "https://api.anthropic.com/v1/",
        ] {
            assert_eq!(
                endpoint(base, "/v1/messages"),
                "https://api.anthropic.com/v1/messages"
            );
        }
    }

    #[test]
    fn unauthorized_api_key_is_not_reported_as_expired_login() {
        let api_key = classify_http_error(
            reqwest::StatusCode::UNAUTHORIZED,
            "authentication_error: invalid x-api-key".into(),
            false,
            None,
            false,
        );
        assert!(api_key.to_string().contains("API key"));
        let oauth = classify_http_error(
            reqwest::StatusCode::UNAUTHORIZED,
            "authentication_error: expired".into(),
            false,
            None,
            true,
        );
        assert!(oauth.to_string().contains(ANTHROPIC_RECONNECT_MESSAGE));
    }

    #[test]
    fn oversized_tool_result_images_are_replaced_with_text_note() {
        let message = ChatMessage {
            role: Role::User,
            parts: vec![Part::ToolResult {
                tool_call_id: "call_1".into(),
                content: "path: hero.png".into(),
                images: vec![ToolResultImage {
                    media_type: "image/png".into(),
                    data: "a".repeat(ANTHROPIC_MAX_IMAGE_BASE64_BYTES + 1),
                    path: None,
                }],
                is_error: false,
                meta: None,
            }],
        };

        let wire_message = to_wire_message(&message, false)
            .expect("tool result should convert")
            .expect("message should not be empty");

        let [wire::WirePart::ToolResult { content, .. }] = wire_message.content.as_slice() else {
            panic!("expected a single tool result part");
        };
        let wire::ToolResultContent::Blocks(blocks) = content else {
            panic!("expected block tool result content");
        };

        assert_eq!(blocks.len(), 2);
        assert!(matches!(
            &blocks[0],
            wire::ToolResultBlock::Text { text } if *text == "path: hero.png"
        ));
        assert!(matches!(
            &blocks[1],
            wire::ToolResultBlock::Text { text } if *text == ANTHROPIC_SKIPPED_IMAGE_TOO_LARGE
        ));
        assert!(blocks
            .iter()
            .all(|block| !matches!(block, wire::ToolResultBlock::Image { .. })));
    }

    fn wire_image_dims(message: &wire::WireMessage<'_>) -> Vec<(u32, u32)> {
        let mut dims = Vec::new();
        for part in &message.content {
            if let wire::WirePart::ToolResult {
                content: wire::ToolResultContent::Blocks(blocks),
                ..
            } = part
            {
                for block in blocks {
                    if let wire::ToolResultBlock::Image {
                        source: wire::ImageSource::Base64 { data, .. },
                    } = block
                    {
                        dims.push(axecode_core::image_fit::base64_image_dimensions(data).unwrap());
                    }
                }
            }
        }
        dims
    }

    fn image_tool_result(id: &str, data: String) -> ChatMessage {
        ChatMessage {
            role: Role::User,
            parts: vec![Part::ToolResult {
                tool_call_id: id.into(),
                content: "path: shot.png".into(),
                images: vec![ToolResultImage {
                    media_type: "image/png".into(),
                    data,
                    path: None,
                }],
                is_error: false,
                meta: None,
            }],
        }
    }

    #[test]
    fn image_over_2000_px_is_shrunk_or_replaced_with_note() {
        // Unfitted (as stored in an old transcript): never sent as an image.
        let big = BASE64_STANDARD.encode(axecode_core::image_fit::test_png(3000, 1200));
        let raw = image_tool_result("call_1", big.clone());
        let wire_message = to_wire_message(&raw, false).unwrap().unwrap();
        assert!(wire_image_dims(&wire_message).is_empty());

        // After fitting (what stream() does): shrunk to 2000 px.
        let fitted = axecode_core::image_fit::fit_transcript_images(
            std::slice::from_ref(&raw),
            axecode_core::image_fit::MAX_IMAGE_SIDE,
        );
        let wire_message = to_wire_message(&fitted[0], false).unwrap().unwrap();
        assert_eq!(wire_image_dims(&wire_message), vec![(2000, 800)]);
    }

    #[test]
    fn session_with_25_images_and_one_of_3000_px_sends_only_small_images() {
        let small = BASE64_STANDARD.encode(axecode_core::image_fit::test_png(40, 30));
        let big = BASE64_STANDARD.encode(axecode_core::image_fit::test_png(3000, 3000));
        let mut transcript: Vec<ChatMessage> = (0..25)
            .map(|i| image_tool_result(&format!("call_{i}"), small.clone()))
            .collect();
        transcript[7] = image_tool_result("call_7", big);
        axecode_core::image_fit::fit_transcript_images_in_place(
            &mut transcript,
            axecode_core::image_fit::MAX_IMAGE_SIDE,
        );
        let mut all = Vec::new();
        for message in &transcript {
            let wire_message = to_wire_message(message, false).unwrap().unwrap();
            all.extend(wire_image_dims(&wire_message));
        }
        assert_eq!(all.len(), 25);
        assert!(all.iter().all(|(w, h)| *w <= 2000 && *h <= 2000));
        assert_eq!(all[7], (2000, 2000));
    }

    #[test]
    fn tool_result_image_media_type_is_corrected_from_base64_bytes() {
        let data = BASE64_STANDARD.encode(b"\x89PNG\r\n\x1a\nrest");
        let message = ChatMessage {
            role: Role::User,
            parts: vec![Part::ToolResult {
                tool_call_id: "call_1".into(),
                content: "path: image.webp".into(),
                images: vec![ToolResultImage {
                    media_type: "image/webp".into(),
                    data,
                    path: None,
                }],
                is_error: false,
                meta: None,
            }],
        };

        let wire_message = to_wire_message(&message, false)
            .expect("tool result should convert")
            .expect("message should not be empty");

        let [wire::WirePart::ToolResult { content, .. }] = wire_message.content.as_slice() else {
            panic!("expected a single tool result part");
        };
        let wire::ToolResultContent::Blocks(blocks) = content else {
            panic!("expected block tool result content");
        };
        let wire::ToolResultBlock::Image {
            source: wire::ImageSource::Base64 { media_type, .. },
        } = &blocks[1]
        else {
            panic!("expected image block");
        };

        assert_eq!(*media_type, "image/png");
    }

    #[test]
    fn beta_unavailable_error_is_not_classified_as_context_length() {
        // Real Anthropic 400 (Haiku 4.5, no longer shipped) when we still sent
        // the `context-1m-2025-08-07` beta header.
        let message = "invalid_request_error: The long context beta is not yet available for this subscription.";
        assert!(!is_context_length_message(message));
    }

    #[test]
    fn real_context_overflow_is_classified_as_context_length() {
        let cases = [
            "invalid_request_error: prompt is too long: 250000 tokens > 200000 maximum",
            "invalid_request_error: input length and `max_tokens` exceed context window: 12345",
            "invalid_request_error: too many tokens in the request",
        ];
        for message in cases {
            assert!(
                is_context_length_message(message),
                "expected `{message}` to be classified as a context-length error"
            );
        }
    }

    #[test]
    fn common_beta_header_no_longer_advertises_long_context() {
        assert!(
            !COMMON_BETA.contains("context-1m"),
            "context-1m beta must not be advertised globally; it triggered tier-gating on Sonnet 4.6 and 400s on Haiku 4.5"
        );
    }

    /// Regression test for the "Claude Code X does not support this model;
    /// version Y or newer is required" gate: the provider must adopt the
    /// demanded version and replay the request instead of surfacing a 400.
    #[tokio::test]
    async fn retries_once_with_the_version_the_server_demands() {
        use std::sync::{Arc, Mutex};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let recorded = Arc::new(Mutex::new(Vec::<String>::new()));
        let recorder = recorded.clone();

        tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let head = read_request(&mut socket).await;
                let user_agent = head
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.trim()
                            .eq_ignore_ascii_case("user-agent")
                            .then(|| value.trim().to_string())
                    })
                    .unwrap_or_default();
                recorder.lock().unwrap().push(user_agent);

                let body = if attempt == 0 {
                    r#"{"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.251 does not support this model; version 9.9.9 or newer is required. Run 'claude update', or update the Claude desktop app, then try again."}}"#
                } else {
                    "event: message_stop\ndata: {}\n\n"
                };
                let status = if attempt == 0 {
                    "400 Bad Request"
                } else {
                    "200 OK"
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                socket.write_all(response.as_bytes()).await.unwrap();
                socket.flush().await.unwrap();
            }
        });

        let provider = AnthropicProvider::new(AnthropicConfig {
            base_url: format!("http://{addr}"),
            api_version: "2023-06-01".into(),
            ..AnthropicConfig::new(Credential::from_oauth_parts(
                "test-access",
                "test-refresh",
                i64::MAX,
                None,
            ))
        })
        .unwrap();

        let request = ProviderRequest::new(
            ModelRef::new("anthropic", "claude-opus-5-5"),
            vec![ChatMessage::user_text("ping")],
        );
        let _stream = provider
            .stream(request)
            .await
            .expect("the version-gated request should be retried and succeed");

        let recorded = recorded.lock().unwrap().clone();
        assert_eq!(
            recorded.len(),
            2,
            "expected exactly one retry: {recorded:?}"
        );
        assert!(
            recorded[0].starts_with("claude-cli/"),
            "unexpected first user-agent: {}",
            recorded[0]
        );
        assert_eq!(recorded[1], "claude-cli/9.9.9");
    }

    // cache
    fn body_json(provider: &AnthropicProvider, request: &ProviderRequest) -> serde_json::Value {
        let mut body = provider.messages_request(request).unwrap();
        apply_cache_ttl(&mut body, provider.cache_ttl());
        serde_json::to_value(&body).unwrap()
    }

    fn tool_round(state: &str) -> ProviderRequest {
        let transcript = vec![
            ChatMessage::user_text("TOUR 1"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![Part::ToolCall {
                    id: "call_1".into(),
                    name: "python".into(),
                    input: serde_json::json!({"code": "todo.set(['a'])"}),
                    meta: None,
                }],
            },
            ChatMessage {
                role: Role::User,
                parts: vec![Part::ToolResult {
                    tool_call_id: "call_1".into(),
                    content: "ok".into(),
                    images: vec![],
                    is_error: false,
                    meta: None,
                }],
            },
        ];
        ProviderRequest::new(ModelRef::new("axe-cloud", "claude-opus-5-5"), transcript)
            .with_system(format!("BASE PROMPT\n{state}"))
            .with_volatile_system_from("BASE PROMPT\n".len())
    }

    fn metered() -> AnthropicProvider {
        AnthropicProvider::new(AnthropicConfig::compatible(
            "axe-cloud",
            "http://127.0.0.1:9",
            "sk-test",
            vec![],
        ))
        .unwrap()
    }

    #[test]
    fn volatile_state_never_changes_the_cached_prefix() {
        let provider = metered();
        let a = body_json(&provider, &tool_round("# State\n- 1 [pending] read"));
        let b = body_json(&provider, &tool_round("# State\n- 1 [in_progress] read"));
        // The cached system block is the stable part only.
        assert_eq!(a["system"], b["system"]);
        assert_eq!(a["system"][0]["text"], "BASE PROMPT\n");
        assert!(a["system"][0]["cache_control"].is_object());
        // The state rides last, after the tool result that keeps the breakpoint.
        let last = a["messages"].as_array().unwrap().last().unwrap()["content"]
            .as_array()
            .unwrap()
            .clone();
        assert_eq!(last[0]["type"], "tool_result");
        assert!(last[0]["cache_control"].is_object());
        let state = last.last().unwrap();
        assert_eq!(state["type"], "text");
        assert!(state["text"].as_str().unwrap().contains("[pending]"));
        assert!(state.get("cache_control").is_none());
        // Apart from that block, both requests are byte-identical.
        let strip = |value: &serde_json::Value| {
            let mut value = value.clone();
            value["messages"].as_array_mut().unwrap().last_mut().unwrap()["content"]
                .as_array_mut()
                .unwrap()
                .pop();
            value.to_string()
        };
        assert_eq!(strip(&a), strip(&b));
        // No state: no extra block.
        let none = body_json(&provider, &tool_round(""));
        assert_eq!(none["messages"][2]["content"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn one_hour_cache_only_with_an_api_key_on_anthropic_or_the_meter() {
        if axecode_core::env::var_os("AXECODE_CACHE_TTL").is_some() {
            return;
        }
        let other = AnthropicProvider::new(AnthropicConfig::compatible(
            "lmstudio",
            "http://127.0.0.1:9",
            "sk-test",
            vec![],
        ))
        .unwrap();
        let oauth = AnthropicProvider::new(AnthropicConfig::new(Credential::from_oauth_parts(
            "test-access",
            "test-refresh",
            i64::MAX,
            None,
        )))
        .unwrap();
        let request = tool_round("# State");
        let body = body_json(&metered(), &request);
        assert_eq!(body["system"][0]["cache_control"]["ttl"], "1h");
        assert_eq!(body["messages"][2]["content"][0]["cache_control"]["ttl"], "1h");
        let body = body_json(&other, &request);
        assert!(body["system"][0]["cache_control"].get("ttl").is_none());
        let body = body_json(&oauth, &request);
        assert!(body["system"]
            .as_array()
            .unwrap()
            .iter()
            .all(|block| block["cache_control"].get("ttl").is_none()));
        // Minuteur du cache de l'en-tête du chat : même durée que le cache posé.
        let model = ModelRef::new("anthropic", "claude-test");
        assert_eq!(metered().prompt_cache_ttl_secs(&model), Some(3_600));
        assert_eq!(other.prompt_cache_ttl_secs(&model), Some(300));
        assert_eq!(oauth.prompt_cache_ttl_secs(&model), Some(300));
        assert!(is_cache_ttl_rejection(
            "invalid_request_error: system.0.cache_control.ttl: Extra inputs are not permitted"
        ));
        assert!(!is_cache_ttl_rejection(
            "invalid_request_error: Your credit balance is too low to access the Anthropic API."
        ));
    }

    async fn read_full_request(socket: &mut tokio::net::TcpStream) -> (String, String) {
        use tokio::io::AsyncReadExt;
        let mut buffer = [0u8; 4096];
        let mut received = Vec::new();
        let head_end = loop {
            let read = socket.read(&mut buffer).await.unwrap();
            if read == 0 {
                break received.len();
            }
            received.extend_from_slice(&buffer[..read]);
            if let Some(index) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let head = String::from_utf8_lossy(&received[..head_end]).to_string();
        let length: usize = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse().ok())?
            })
            .unwrap_or(0);
        while received.len() < head_end + length {
            let read = socket.read(&mut buffer).await.unwrap();
            if read == 0 {
                break;
            }
            received.extend_from_slice(&buffer[..read]);
        }
        let body = String::from_utf8_lossy(&received[head_end..]).to_string();
        (head, body)
    }

    fn header_value(head: &str, wanted: &str) -> String {
        head.lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case(wanted)
                    .then(|| value.trim().to_string())
            })
            .unwrap_or_default()
    }

    /// Fake endpoint that refuses the first request with `first_error`, then
    /// streams; returns the (anthropic-beta, body) of each request.
    async fn replay_after_thinking_error(
        first_error: &'static str,
        credential: Credential,
    ) -> Vec<(String, serde_json::Value)> {
        use std::sync::{Arc, Mutex};
        use tokio::io::AsyncWriteExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let recorder = recorded.clone();
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let (head, body) = read_full_request(&mut socket).await;
                recorder.lock().unwrap().push((
                    header_value(&head, "anthropic-beta"),
                    serde_json::from_str::<serde_json::Value>(&body).unwrap(),
                ));
                let (status, body) = if attempt == 0 {
                    ("400 Bad Request", first_error)
                } else {
                    ("200 OK", "event: message_stop\ndata: {}\n\n")
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                socket.write_all(response.as_bytes()).await.unwrap();
                socket.flush().await.unwrap();
            }
        });

        let provider = AnthropicProvider::new(AnthropicConfig {
            base_url: format!("http://{addr}"),
            api_version: "2023-06-01".into(),
            ..AnthropicConfig::new(credential)
        })
        .unwrap();
        let mut request = ProviderRequest::new(
            ModelRef::new("anthropic", "claude-opus-5-5"),
            vec![
                ChatMessage::user_text("first"),
                ChatMessage {
                    role: Role::Assistant,
                    parts: vec![
                        Part::Thinking {
                            text: "earlier reasoning".into(),
                            meta: Some(serde_json::json!({"signature": "sig-from-elsewhere"})),
                        },
                        Part::Text {
                            text: "earlier answer".into(),
                            meta: None,
                        },
                    ],
                },
                ChatMessage::user_text("second"),
            ],
        );
        request.effort = Some(Effort::High);
        let _stream = provider
            .stream(request)
            .await
            .expect("the request should be resent without the refused thinking");
        server.await.unwrap();
        let recorded = recorded.lock().unwrap().clone();
        recorded
    }

    fn thinking_blocks(body: &serde_json::Value) -> usize {
        body["messages"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|message| message["content"].as_array().unwrap().iter())
            .filter(|part| part["type"] == "thinking")
            .count()
    }

    const BOUND_ELSEWHERE: &str = r#"{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \"drop_block\". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header."}}"#;

    #[tokio::test]
    async fn thinking_bound_elsewhere_is_dropped_then_stripped_once() {
        for credential in [
            Credential::from_api_key("test-key"),
            Credential::from_oauth_parts("test-access", "test-refresh", i64::MAX, None),
        ] {
            let recorded = replay_after_thinking_error(BOUND_ELSEWHERE, credential).await;
            assert_eq!(recorded.len(), 2, "exactly one resend");
            let (beta, body) = &recorded[0];
            assert!(beta.contains("thinking-binding-controls-2026-08-01"), "{beta}");
            assert_eq!(
                body["thinking"]["block_binding"]["prefix_mismatch_behavior"],
                "drop_block"
            );
            assert_eq!(thinking_blocks(body), 1);
            let (beta, body) = &recorded[1];
            assert!(!beta.contains("thinking-binding"), "{beta}");
            assert!(body["thinking"].get("block_binding").is_none());
            assert_eq!(body["thinking"]["type"], "adaptive");
            assert_eq!(thinking_blocks(body), 0);
            assert_eq!(body["messages"].as_array().unwrap().len(), 3);
            assert_eq!(body["messages"][1]["content"][0]["text"], "earlier answer");
        }
    }

    #[tokio::test]
    async fn endpoint_refusing_the_binding_beta_gets_a_plain_request() {
        let refused = r#"{"type":"error","error":{"type":"invalid_request_error","message":"Unexpected value(s) `thinking-binding-controls-2026-08-01` for the `anthropic-beta` header."}}"#;
        let recorded =
            replay_after_thinking_error(refused, Credential::from_api_key("test-key")).await;
        assert_eq!(recorded.len(), 2);
        assert!(!recorded[1].0.contains("thinking-binding"));
        assert_eq!(thinking_blocks(&recorded[1].1), 0);
    }

    #[test]
    fn no_binding_without_replayed_thinking() {
        let provider =
            AnthropicProvider::new(AnthropicConfig::new(Credential::from_api_key("k"))).unwrap();
        let mut request = ProviderRequest::new(
            ModelRef::new("anthropic", "claude-opus-5-5"),
            vec![ChatMessage::user_text("hi")],
        );
        request.effort = Some(Effort::High);
        let body = provider.messages_request(&request).unwrap();
        assert!(binding_beta(&body).is_none());
        assert!(serde_json::to_value(&body).unwrap()["thinking"].get("block_binding").is_none());
    }

    async fn read_request(socket: &mut tokio::net::TcpStream) -> String {
        use tokio::io::AsyncReadExt;

        let mut buffer = [0u8; 1024];
        let mut received = Vec::new();
        let head_end = loop {
            let read = socket.read(&mut buffer).await.unwrap();
            if read == 0 {
                break received.len();
            }
            received.extend_from_slice(&buffer[..read]);
            if let Some(index) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let head = String::from_utf8_lossy(&received[..head_end]).to_string();
        let content_length: usize = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse().ok())?
            })
            .unwrap_or(0);
        let mut pending = content_length.saturating_sub(received.len() - head_end);
        while pending > 0 {
            let read = socket.read(&mut buffer).await.unwrap();
            if read == 0 {
                break;
            }
            pending = pending.saturating_sub(read);
        }
        head
    }
}
