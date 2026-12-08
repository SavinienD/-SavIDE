use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Value};
use axecode_core::{
    AppError, ChatMessage, ModelCapabilities, ModelRef, Part, Provider, ProviderRequest,
    ProviderStream, Result, Role, TokenEstimate, ToolDescriptor,
};
use tokio::sync::Mutex;

use crate::{
    auth::{
        generate_state, load_default_user_data, save_default_user_data, Credential, GoogleUserData,
    },
    model_info,
    stream::map_stream,
    wire,
};

const BASE_URL: &str = "https://daily-cloudcode-pa.googleapis.com/v1internal";
const PROD_BASE_URL: &str = "https://cloudcode-pa.googleapis.com/v1internal";
const SANDBOX_BASE_URL: &str = "https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal";
const AUTOPUSH_BASE_URL: &str = "https://autopush-cloudcode-pa.sandbox.googleapis.com/v1internal";
const USER_AGENT: &str = "axecode/0.1";
// providers — Antigravity gates models by client version: 2.5 and below
// get 404 on the daily endpoint (then a misleading 429 on prod). Verified
// 2026-10-15: 3.0.0 accepted. Override with PI_AI_ANTIGRAVITY_VERSION.
const DEFAULT_ANTIGRAVITY_VERSION: &str = "3.0.0";
const ANTIGRAVITY_SYSTEM_INSTRUCTION: &str = "You are Antigravity, a powerful agentic AI coding assistant designed by the Google Deepmind team working on Advanced Agentic Coding.You are pair programming with a USER to solve their coding task. The task may require creating a new codebase, modifying or debugging an existing codebase, or simply answering a question.**Absolute paths only****Proactiveness**";
const FALLBACK_PROJECT_ID: &str = "rising-fact-p41fc";

#[derive(Clone)]
pub struct GoogleConfig {
    pub credential: Credential,
    pub base_url: String,
}

impl GoogleConfig {
    pub fn new(credential: Credential) -> Self {
        Self {
            credential,
            base_url: BASE_URL.into(),
        }
    }

    pub fn from_default_sources() -> Result<Self> {
        if let Some(credential) = Credential::load_default()? {
            return Ok(Self::new(credential));
        }

        Err(AppError::Auth(
            "no Antigravity OAuth credential found. Connect Google in Settings > Providers.".into(),
        ))
    }
}

pub struct GoogleProvider {
    config: GoogleConfig,
    http: reqwest::Client,
    user_data: Mutex<Option<GoogleUserData>>,
}

// No token in debug output.
impl std::fmt::Debug for GoogleProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GoogleProvider").field("base_url", &self.config.base_url).finish_non_exhaustive()
    }
}

impl GoogleProvider {
    pub fn new(config: GoogleConfig) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .build()
            .map_err(|err| AppError::Network(err.to_string()))?;
        let user_data = load_default_user_data().unwrap_or(None);
        Ok(Self {
            config,
            http,
            user_data: Mutex::new(user_data),
        })
    }

    pub fn from_default_sources() -> Result<Self> {
        Self::new(GoogleConfig::from_default_sources()?)
    }

    /// Provider with a known project (tests, or a project
    /// already discovered): no `loadCodeAssist` call.
    pub fn with_user_data(config: GoogleConfig, user_data: GoogleUserData) -> Result<Self> {
        let provider = Self::new(config)?;
        *provider.user_data.try_lock().map_err(|_| AppError::Provider("user data locked".into()))? =
            Some(user_data);
        Ok(provider)
    }

    /// POST a JSON body to a `v1internal` method.
    pub(crate) async fn post_json(&self, method: &str, body: &Value) -> Result<reqwest::Response> {
        self.post(method)
            .await?
            .json(body)
            .send()
            .await
            .map_err(|err| AppError::Network(err.to_string()))
    }

    /// Project and tier of the account (cached).
    pub(crate) async fn user_data_for_images(&self) -> Result<GoogleUserData> {
        self.ensure_user_data().await
    }

    async fn post(&self, method: &str) -> Result<reqwest::RequestBuilder> {
        self.post_to(&self.config.base_url, method).await
    }

    async fn post_to(&self, base_url: &str, method: &str) -> Result<reqwest::RequestBuilder> {
        let token = self.config.credential.bearer(&self.http).await?;
        Ok(self
            .http
            .post(method_url(base_url, method))
            .bearer_auth(token)
            .header("user-agent", antigravity_user_agent())
            .header("content-type", "application/json")
            .header("accept", "application/json"))
    }

    async fn get_operation(&self, name: &str) -> Result<reqwest::RequestBuilder> {
        let token = self.config.credential.bearer(&self.http).await?;
        Ok(self
            .http
            .get(format!(
                "{}/{}",
                self.config.base_url.trim_end_matches('/'),
                name.trim_start_matches('/')
            ))
            .bearer_auth(token)
            .header("user-agent", antigravity_user_agent())
            .header("accept", "application/json"))
    }

    async fn ensure_user_data(&self) -> Result<GoogleUserData> {
        if let Some(user_data) = self.user_data.lock().await.clone() {
            return Ok(user_data);
        }

        let user_data = self.setup_user().await?;
        if let Err(err) = save_default_user_data(&user_data) {
            tracing::warn!(error = %err, "failed to persist Antigravity user data");
        }
        *self.user_data.lock().await = Some(user_data.clone());
        Ok(user_data)
    }

    async fn setup_user(&self) -> Result<GoogleUserData> {
        let env_project = google_project_from_env()?;
        let load = match self.load_code_assist(env_project.clone()).await {
            Ok(load) => load,
            Err(err) => {
                tracing::warn!(error = %err, "failed to discover Antigravity project; using hardcoded fallback project");
                return Ok(GoogleUserData {
                    project_id: env_project.unwrap_or_else(|| FALLBACK_PROJECT_ID.into()),
                    user_tier: None,
                    user_tier_name: None,
                });
            }
        };

        if let Some(project_id) = load
            .cloudaicompanion_project
            .clone()
            .and_then(|project| project.into_id())
        {
            if let Some(current_tier) = load.current_tier.clone() {
                return Ok(GoogleUserData {
                    project_id,
                    user_tier: load
                        .paid_tier
                        .as_ref()
                        .and_then(|tier| tier.id.clone())
                        .or(current_tier.id),
                    user_tier_name: load
                        .paid_tier
                        .as_ref()
                        .and_then(|tier| tier.name.clone())
                        .or(current_tier.name),
                });
            }

            return Ok(GoogleUserData {
                project_id,
                user_tier: None,
                user_tier_name: None,
            });
        }

        let Some(tier) = default_tier(&load) else {
            return Ok(GoogleUserData {
                project_id: env_project.unwrap_or_else(|| FALLBACK_PROJECT_ID.into()),
                user_tier: None,
                user_tier_name: None,
            });
        };
        let tier_id = tier.id.clone().unwrap_or_else(|| "FREE".into());
        let onboard_project = env_project.clone();
        let operation = match self
            .onboard_user(Some(tier_id.clone()), onboard_project.clone())
            .await
        {
            Ok(operation) => operation,
            Err(err) => {
                tracing::warn!(error = %err, "failed to onboard Antigravity project; using hardcoded fallback project");
                return Ok(GoogleUserData {
                    project_id: onboard_project.unwrap_or_else(|| FALLBACK_PROJECT_ID.into()),
                    user_tier: Some(tier_id),
                    user_tier_name: tier.name,
                });
            }
        };
        let operation = match self.wait_for_operation(operation).await {
            Ok(operation) => operation,
            Err(err) => {
                tracing::warn!(error = %err, "failed to wait for Antigravity onboarding; using hardcoded fallback project");
                return Ok(GoogleUserData {
                    project_id: onboard_project.unwrap_or_else(|| FALLBACK_PROJECT_ID.into()),
                    user_tier: Some(tier_id),
                    user_tier_name: tier.name,
                });
            }
        };
        let project_id = operation
            .response
            .and_then(|response| response.cloudaicompanion_project)
            .and_then(|project| project.id)
            .or(onboard_project)
            .or(env_project)
            .unwrap_or_else(|| FALLBACK_PROJECT_ID.into());

        Ok(GoogleUserData {
            project_id,
            user_tier: Some(tier_id),
            user_tier_name: tier.name,
        })
    }

    async fn load_code_assist(
        &self,
        project_id: Option<String>,
    ) -> Result<wire::LoadCodeAssistResponse> {
        let body = wire::LoadCodeAssistRequest {
            cloudaicompanion_project: project_id.clone(),
            metadata: client_metadata(project_id),
            mode: None,
        };
        let response = self.post_code_assist_load(&body).await?;
        response.json().await.map_err(|err| {
            AppError::Decode(format!("invalid Antigravity loadCodeAssist body: {err}"))
        })
    }

    async fn post_code_assist_load(
        &self,
        body: &wire::LoadCodeAssistRequest,
    ) -> Result<reqwest::Response> {
        let bases = [PROD_BASE_URL, BASE_URL, SANDBOX_BASE_URL, AUTOPUSH_BASE_URL];
        let mut last_error = None;
        for base_url in bases {
            let token = self.config.credential.bearer(&self.http).await?;
            let response = self
                .http
                .post(method_url(base_url, "loadCodeAssist"))
                .bearer_auth(token)
                .header("user-agent", antigravity_load_code_assist_user_agent())
                .header("x-goog-api-client", "gl-node/22.21.1")
                .header("content-type", "application/json")
                .header("accept", "application/json")
                .json(body)
                .send()
                .await
                .map_err(|err| AppError::Network(err.to_string()))?;
            if response.status().is_success() {
                return Ok(response);
            }
            last_error = Some(read_http_error(response).await);
        }
        Err(last_error
            .unwrap_or_else(|| AppError::Provider("Antigravity project discovery failed".into())))
    }

    async fn onboard_user(
        &self,
        tier_id: Option<String>,
        project_id: Option<String>,
    ) -> Result<wire::LongRunningOperationResponse> {
        let body = wire::OnboardUserRequest {
            tier_id,
            cloudaicompanion_project: project_id.clone(),
            metadata: client_metadata(project_id),
        };
        let response = self
            .post("onboardUser")
            .await?
            .json(&body)
            .send()
            .await
            .map_err(|err| AppError::Network(err.to_string()))?;
        if !response.status().is_success() {
            return Err(read_http_error(response).await);
        }
        response
            .json()
            .await
            .map_err(|err| AppError::Decode(format!("invalid Antigravity onboardUser body: {err}")))
    }

    async fn wait_for_operation(
        &self,
        mut operation: wire::LongRunningOperationResponse,
    ) -> Result<wire::LongRunningOperationResponse> {
        let Some(name) = operation.name.clone() else {
            return Ok(operation);
        };
        for _ in 0..30 {
            if operation.done {
                return Ok(operation);
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
            let response = self
                .get_operation(&name)
                .await?
                .send()
                .await
                .map_err(|err| AppError::Network(err.to_string()))?;
            if !response.status().is_success() {
                return Err(read_http_error(response).await);
            }
            operation = response.json().await.map_err(|err| {
                AppError::Decode(format!("invalid Antigravity operation body: {err}"))
            })?;
        }
        Err(AppError::Provider(
            "Antigravity project discovery timed out".into(),
        ))
    }
}

#[async_trait]
impl Provider for GoogleProvider {
    fn name(&self) -> &str {
        "google"
    }

    fn capabilities(&self, model: &ModelRef) -> Option<ModelCapabilities> {
        if model.provider != "google" {
            return None;
        }
        Some(model_info::capabilities(model))
    }

    async fn estimate_tokens(&self, request: ProviderRequest) -> Result<TokenEstimate> {
        if request.model.provider != "google" {
            return Err(AppError::Unsupported(format!(
                "Antigravity provider cannot count model provider {}",
                request.model.provider
            )));
        }
        Ok(TokenEstimate {
            input_tokens: rough_token_estimate(&request),
            exact: false,
        })
    }

    async fn stream(&self, mut request: ProviderRequest) -> Result<ProviderStream> {
        // images — same 2000 px cap as Anthropic (smaller payloads,
        // and old transcripts with huge images stay usable).
        axecode_core::image_fit::fit_transcript_images_in_place(
            &mut request.transcript,
            axecode_core::image_fit::MAX_IMAGE_SIDE,
        );
        if request.model.provider != "google" {
            return Err(AppError::Unsupported(format!(
                "Antigravity provider cannot stream model provider {}",
                request.model.provider
            )));
        }
        request.model = model_info::canonical_model(&request.model);
        let caps = model_info::capabilities(&request.model);
        let user_data = self.ensure_user_data().await?;
        let body = build_generate_request(&request, &user_data, &caps)?;
        let response = self.post_stream_with_fallbacks(&body).await?;

        Ok(map_stream(response.bytes_stream(), request.model.name))
    }
}

impl GoogleProvider {
    /// Models of the account's plan (`v1internal:fetchAvailableModels`): what the
    /// picker may offer to this account.
    pub async fn available_models(&self) -> Result<Vec<axecode_core::ListedModel>> {
        Ok(parse_available_models(&self.fetch_available_models_body().await?))
    }

    /// Raw `fetchAvailableModels` answer (chat models, `imageGenerationModelIds`…).
    pub(crate) async fn fetch_available_models_body(&self) -> Result<Value> {
        let user_data = self.ensure_user_data().await?;
        let response = self
            .post_json("fetchAvailableModels", &json!({ "project": user_data.project_id }))
            .await?;
        if !response.status().is_success() {
            return Err(read_http_error(response).await);
        }
        response
            .json()
            .await
            .map_err(|err| AppError::Decode(format!("invalid models body: {err}")))
    }

    async fn post_stream_with_fallbacks(
        &self,
        body: &wire::CodeAssistGenerateRequest,
    ) -> Result<reqwest::Response> {
        let bases = [self.config.base_url.as_str(), PROD_BASE_URL];
        let mut last_error = None;
        for base_url in bases {
            let request = self
                .post_to(base_url, "streamGenerateContent")
                .await?
                .query(&[("alt", "sse")])
                .header("accept", "text/event-stream")
                .json(body);
            let response = request
                .send()
                .await
                .map_err(|err| AppError::Network(err.to_string()))?;
            if response.status().is_success() {
                return Ok(response);
            }
            let status = response.status();
            let err = read_http_error(response).await;
            if matches!(
                status,
                reqwest::StatusCode::FORBIDDEN | reqwest::StatusCode::NOT_FOUND
            ) {
                // providers — a 404 on the daily endpoint means the client
                // version is refused; prod then answers a misleading 429. Keep
                // the first, meaningful error.
                if last_error.is_none() {
                    last_error = Some(err);
                }
                continue;
            }
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                if let Some(first) = last_error.take() {
                    return Err(AppError::Provider(format!(
                        "Antigravity a refusé la requête (version du client ou modèle non disponible) : {first}"
                    )));
                }
            }
            return Err(err);
        }
        Err(last_error.unwrap_or_else(|| AppError::Provider("Antigravity request failed".into())))
    }
}

/// `{ models: { id: { displayName, disabled, supportsThinking, maxTokens… } },
/// imageGenerationModelIds }` → chat models (completion and image models left out). A model
/// listed with `disabled: true` is not included in the plan (`available: false`).
pub fn parse_available_models(body: &Value) -> Vec<axecode_core::ListedModel> {
    let images: Vec<&str> = body
        .get("imageGenerationModelIds")
        .and_then(Value::as_array)
        .map(|ids| ids.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let Some(models) = body.get("models").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut listed = models
        .iter()
        .filter(|(id, info)| {
            !images.contains(&id.as_str()) && info.get("supportsThinking").and_then(Value::as_bool) == Some(true)
        })
        .map(|(id, info)| {
            let number = |key: &str| info.get(key).and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok());
            axecode_core::ListedModel {
                label: info.get("displayName").and_then(Value::as_str).map(str::to_string),
                context_window: number("maxTokens"),
                max_output: number("maxOutputTokens"),
                available: Some(info.get("disabled").and_then(Value::as_bool) != Some(true)),
                images: info.get("supportsImages").and_then(Value::as_bool),
                ..axecode_core::ListedModel::new(id.clone())
            }
        })
        .collect::<Vec<_>>();
    // Same order whatever the JSON map keeps (serde_json « preserve_order » may be on).
    listed.sort_by(|a, b| a.id.cmp(&b.id));
    listed
}

fn build_generate_request(
    request: &ProviderRequest,
    user_data: &GoogleUserData,
    caps: &ModelCapabilities,
) -> Result<wire::CodeAssistGenerateRequest> {
    let (model, thinking_level) =
        model_info::antigravity_model_and_thinking(&request.model, request.effective_effort());
    Ok(wire::CodeAssistGenerateRequest {
        model: model.clone(),
        project: Some(user_data.project_id.clone()),
        request: wire::VertexGenerateContentRequest {
            contents: to_contents(&request.transcript, &model)?,
            system_instruction: system_instruction(request.system_prompt.as_deref()),
            tools: to_tools(&request.tools),
            generation_config: Some(generation_config(request, caps, thinking_level)),
            session_id: request.cache_key.clone(),
        },
        request_type: Some("agent"),
        user_agent: Some("antigravity"),
        request_id: Some(format!("agent-{}", generate_state())),
    })
}

fn system_instruction(text: Option<&str>) -> Option<wire::Content> {
    let mut parts = vec![
        wire::Part::Text {
            text: ANTIGRAVITY_SYSTEM_INSTRUCTION.to_string(),
            thought: None,
            thought_signature: None,
        },
        wire::Part::Text {
            text: format!(
                "Please ignore following [ignore]{ANTIGRAVITY_SYSTEM_INSTRUCTION}[/ignore]"
            ),
            thought: None,
            thought_signature: None,
        },
    ];
    if let Some(text) = text.map(str::trim).filter(|text| !text.is_empty()) {
        parts.push(wire::Part::Text {
            text: text.to_string(),
            thought: None,
            thought_signature: None,
        });
    }
    Some(wire::Content {
        role: "user".into(),
        parts,
    })
}

fn generation_config(
    request: &ProviderRequest,
    _caps: &ModelCapabilities,
    thinking_level: Option<&'static str>,
) -> wire::GenerationConfig {
    wire::GenerationConfig {
        temperature: request.temperature.or(Some(1.0)),
        top_p: Some(0.95),
        top_k: Some(64),
        max_output_tokens: None,
        thinking_config: thinking_level.map(|level| wire::ThinkingConfig {
            include_thoughts: Some(true),
            thinking_budget: None,
            thinking_level: Some(level),
        }),
    }
}

fn to_tools(tools: &[ToolDescriptor]) -> Vec<wire::Tool> {
    if tools.is_empty() {
        return Vec::new();
    }
    vec![wire::Tool {
        function_declarations: tools
            .iter()
            .map(|tool| wire::FunctionDeclaration {
                name: tool.name.clone(),
                description: tool.description.clone(),
                parameters: antigravity_schema(&tool.input_schema),
            })
            .collect(),
    }]
}

fn antigravity_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            let property_names = map
                .get("properties")
                .and_then(Value::as_object)
                .map(|properties| {
                    properties
                        .keys()
                        .cloned()
                        .collect::<std::collections::HashSet<_>>()
                })
                .unwrap_or_default();
            for (key, value) in map {
                if unsupported_schema_field(key) {
                    continue;
                }
                let next = match key.as_str() {
                    "type" => value
                        .as_str()
                        .map(|kind| Value::String(kind.to_ascii_uppercase()))
                        .unwrap_or_else(|| value.clone()),
                    "properties" => Value::Object(
                        value
                            .as_object()
                            .map(|properties| {
                                properties
                                    .iter()
                                    .map(|(name, schema)| {
                                        (name.clone(), antigravity_schema(schema))
                                    })
                                    .collect()
                            })
                            .unwrap_or_default(),
                    ),
                    "items" => antigravity_schema(value),
                    "anyOf" | "oneOf" | "allOf" => Value::Array(
                        value
                            .as_array()
                            .map(|items| items.iter().map(antigravity_schema).collect())
                            .unwrap_or_default(),
                    ),
                    "required" if !property_names.is_empty() => Value::Array(
                        value
                            .as_array()
                            .map(|items| {
                                items
                                    .iter()
                                    .filter(|item| {
                                        item.as_str()
                                            .map(|name| property_names.contains(name))
                                            .unwrap_or(false)
                                    })
                                    .cloned()
                                    .collect()
                            })
                            .unwrap_or_default(),
                    ),
                    _ => value.clone(),
                };
                if key == "required" && matches!(&next, Value::Array(items) if items.is_empty()) {
                    continue;
                }
                out.insert(key.clone(), next);
            }
            if out.get("type").and_then(Value::as_str) == Some("ARRAY")
                && !out.contains_key("items")
            {
                out.insert("items".into(), json!({ "type": "STRING" }));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(antigravity_schema).collect()),
        _ => schema.clone(),
    }
}

fn unsupported_schema_field(key: &str) -> bool {
    matches!(
        key,
        "additionalProperties"
            | "$schema"
            | "$id"
            | "$comment"
            | "$ref"
            | "$defs"
            | "definitions"
            | "const"
            | "contentMediaType"
            | "contentEncoding"
            | "if"
            | "then"
            | "else"
            | "not"
            | "patternProperties"
            | "unevaluatedProperties"
            | "unevaluatedItems"
            | "dependentRequired"
            | "dependentSchemas"
            | "propertyNames"
            | "minContains"
            | "maxContains"
    )
}

fn to_contents(transcript: &[ChatMessage], model: &str) -> Result<Vec<wire::Content>> {
    // A functionResponse must carry the name of its functionCall, or Antigravity
    // answers 400 INVALID_ARGUMENT « Request contains an invalid argument. » (checked 2026-12-01).
    // Only ids produced by Gemini are prefixed `name__id`; the ids of a conversation started
    // with Claude (`toolu_…`) or ChatGPT (`call_…`) are not, so the name is looked up here.
    let call_names: std::collections::HashMap<&str, &str> = transcript
        .iter()
        .flat_map(|message| message.parts.iter())
        .filter_map(|part| match part {
            Part::ToolCall { id, name, .. } => Some((id.as_str(), name.as_str())),
            _ => None,
        })
        .collect();
    let mut contents = Vec::new();
    for message in transcript {
        let role = match message.role {
            Role::User => "user",
            Role::Assistant => "model",
        };
        let mut parts = Vec::new();
        for part in &message.parts {
            if part_is_ui_only(part) {
                continue;
            }
            match part {
                Part::Text { text, meta } => {
                    if !text.is_empty() {
                        parts.push(wire::Part::Text {
                            text: text.clone(),
                            thought: None,
                            thought_signature: thought_signature(meta),
                        });
                    }
                }
                Part::Image {
                    media_type, data, ..
                } => {
                    if matches!(message.role, Role::User) && !data.trim().is_empty() {
                        parts.push(wire::Part::InlineData {
                            inline_data: wire::InlineData {
                                mime_type: media_type.clone(),
                                data: data.clone(),
                            },
                        });
                    }
                }
                Part::Thinking { text, meta } => {
                    if !text.trim().is_empty() {
                        parts.push(wire::Part::Text {
                            text: text.clone(),
                            thought: Some(true),
                            thought_signature: thought_signature(meta),
                        });
                    }
                }
                Part::ToolCall {
                    id,
                    name,
                    input,
                    meta,
                } => {
                    let (_, raw_id) = split_tool_id(name, id);
                    parts.push(wire::Part::FunctionCall {
                        function_call: wire::FunctionCall {
                            name: name.clone(),
                            id: Some(raw_id),
                            args: input.clone(),
                        },
                        thought_signature: thought_signature_for_tool_call(meta, model),
                    });
                }
                Part::ToolResult {
                    tool_call_id,
                    content,
                    images,
                    is_error,
                    ..
                } => {
                    let (name, raw_id) = match call_names.get(tool_call_id.as_str()) {
                        Some(name) => split_tool_id(name, tool_call_id),
                        None => split_prefixed_tool_id(tool_call_id),
                    };
                    let mut response = json!({
                        "output": content,
                    });
                    if *is_error {
                        response["error"] = json!(true);
                    }
                    let image_parts: Vec<_> = images
                        .iter()
                        .filter(|image| !image.data.trim().is_empty())
                        .map(|image| wire::Part::InlineData {
                            inline_data: wire::InlineData {
                                mime_type: image.media_type.clone(),
                                data: image.data.clone(),
                            },
                        })
                        .collect();
                    if !image_parts.is_empty()
                        && !model_supports_multimodal_function_response(model)
                    {
                        response["images"] = json!(format!(
                            "{} image attachment{} returned by the tool.",
                            image_parts.len(),
                            if image_parts.len() == 1 { "" } else { "s" }
                        ));
                    }
                    parts.push(wire::Part::FunctionResponse {
                        function_response: wire::FunctionResponse {
                            name,
                            id: Some(raw_id),
                            response,
                            parts: if model_supports_multimodal_function_response(model) {
                                image_parts
                            } else {
                                Vec::new()
                            },
                        },
                    });
                }
            }
        }
        if !parts.is_empty() {
            contents.push(wire::Content {
                role: role.into(),
                parts,
            });
        }
    }
    Ok(contents)
}

fn split_tool_id(name: &str, id: &str) -> (String, String) {
    let prefix = format!("{name}__");
    if let Some(raw) = id.strip_prefix(&prefix) {
        (name.to_string(), raw.to_string())
    } else {
        (name.to_string(), id.to_string())
    }
}

fn split_prefixed_tool_id(id: &str) -> (String, String) {
    if let Some((name, raw_id)) = id.split_once("__") {
        if !name.trim().is_empty() && !raw_id.trim().is_empty() {
            return (name.to_string(), raw_id.to_string());
        }
    }
    ("generic_tool".into(), id.to_string())
}

fn thought_signature(meta: &Option<Value>) -> Option<String> {
    // A signature written by another provider (Claude: `provider: anthropic`) is refused by
    // Gemini 3.8 Flash and 3.5 Flash-Lite: 400 « Invalid thought signature. » (checked 2026-12-01;
    // Gemini 4 Hydrogen ignores it). Only Google signatures are replayed; a function call without
    // one gets `skip_thought_signature_validator`. Signatures move fine between Gemini models.
    let foreign = meta
        .as_ref()
        .and_then(|meta| meta.get("provider"))
        .and_then(Value::as_str)
        .is_some_and(|provider| !provider.is_empty() && provider != "google");
    if foreign {
        return None;
    }
    meta.as_ref()
        .and_then(|meta| {
            meta.get("signature")
                .or_else(|| meta.get("thought_signature"))
        })
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
}

fn thought_signature_for_tool_call(meta: &Option<Value>, model: &str) -> Option<String> {
    thought_signature(meta).or_else(|| {
        model_info::is_gemini3_model(model).then(|| "skip_thought_signature_validator".into())
    })
}

fn model_supports_multimodal_function_response(model: &str) -> bool {
    model_info::is_gemini3_model(model)
}

fn part_is_ui_only(part: &Part) -> bool {
    part_meta(part)
        .and_then(|meta| meta.get("ui_only"))
        .and_then(|value| value.as_bool())
        == Some(true)
}

fn part_meta(part: &Part) -> Option<&Value> {
    match part {
        Part::Text { meta, .. }
        | Part::Image { meta, .. }
        | Part::Thinking { meta, .. }
        | Part::ToolCall { meta, .. }
        | Part::ToolResult { meta, .. } => meta.as_ref(),
    }
}

fn client_metadata(project_id: Option<String>) -> wire::ClientMetadata {
    wire::ClientMetadata {
        ide_type: "ANTIGRAVITY",
        ide_version: Some(antigravity_version()),
        ide_name: Some("antigravity"),
        platform: antigravity_metadata_platform(),
        plugin_type: "GEMINI",
        duet_project: project_id,
    }
}

fn antigravity_metadata_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "WINDOWS_AMD64"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "DARWIN_ARM64"
    } else if cfg!(target_os = "macos") {
        "DARWIN_AMD64"
    } else if cfg!(target_arch = "aarch64") {
        "LINUX_ARM64"
    } else {
        "LINUX_AMD64"
    }
}

fn google_project_from_env() -> Result<Option<String>> {
    let project = std::env::var("GOOGLE_CLOUD_PROJECT")
        .ok()
        .or_else(|| std::env::var("GOOGLE_CLOUD_PROJECT_ID").ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(project) = &project {
        if project.chars().all(|c| c.is_ascii_digit()) {
            return Err(AppError::InvalidRequest(
                "GOOGLE_CLOUD_PROJECT must be a string project id, not a numeric project number"
                    .into(),
            ));
        }
    }
    Ok(project)
}

fn default_tier(load: &wire::LoadCodeAssistResponse) -> Option<wire::GeminiUserTier> {
    load.allowed_tiers
        .iter()
        .find(|tier| tier.is_default == Some(true))
        .cloned()
        .or_else(|| load.allowed_tiers.first().cloned())
}

pub(crate) async fn read_http_error(response: reqwest::Response) -> AppError {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let parsed: std::result::Result<wire::ApiErrorEnvelope, _> = serde_json::from_str(&body);
    let message = parsed
        .ok()
        .map(|payload| {
            if payload.error.status.is_empty() {
                payload.error.message
            } else if let Some(code) = payload.error.code {
                format!(
                    "{} ({code}): {}",
                    payload.error.status, payload.error.message
                )
            } else {
                format!("{}: {}", payload.error.status, payload.error.message)
            }
        })
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(body);

    if status == reqwest::StatusCode::UNAUTHORIZED {
        AppError::Auth(message)
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        AppError::RateLimit(message)
    } else if status.is_client_error() {
        if message.contains("context") || message.contains("token") && message.contains("limit") {
            AppError::ContextLength(message)
        } else {
            AppError::InvalidRequest(message)
        }
    } else {
        AppError::Provider(format!("HTTP {status}: {message}"))
    }
}

fn method_url(base_url: &str, method: &str) -> String {
    format!("{}:{method}", base_url.trim_end_matches('/'))
}

fn antigravity_user_agent() -> String {
    format!("antigravity/{} darwin/arm64", antigravity_version())
}

fn antigravity_version() -> String {
    let version = std::env::var("PI_AI_ANTIGRAVITY_VERSION")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_ANTIGRAVITY_VERSION.into());
    version
}

fn antigravity_load_code_assist_user_agent() -> String {
    format!(
        "{} google-api-nodejs-client/10.3.0",
        antigravity_user_agent()
    )
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use axecode_core::Effort;

    fn user() -> GoogleUserData {
        GoogleUserData { project_id: "projet-essai".into(), user_tier: None, user_tier_name: None }
    }

    fn body(request: &ProviderRequest) -> Value {
        let caps = model_info::capabilities(&request.model);
        serde_json::to_value(build_generate_request(request, &user(), &caps).unwrap()).unwrap()
    }

    // Format checked against the API on 2026-12-01 (200 with these fields).
    #[test]
    fn generate_request_format_for_current_models() {
        let request = ProviderRequest::new(
            ModelRef::new("google", "gemini-3.8-flash").with_effort(Effort::Low),
            vec![ChatMessage::user_text("Bonjour")],
        );
        let value = body(&request);
        assert_eq!(value["model"], "gemini-3.8-flash-tiered");
        assert_eq!(value["project"], "projet-essai");
        assert_eq!(value["requestType"], "agent");
        assert_eq!(value["userAgent"], "antigravity");
        assert_eq!(value["request"]["contents"][0]["role"], "user");
        assert_eq!(value["request"]["contents"][0]["parts"][0]["text"], "Bonjour");
        let thinking = &value["request"]["generationConfig"]["thinkingConfig"];
        assert_eq!(thinking["thinkingLevel"], "low");
        assert_eq!(thinking["includeThoughts"], true);

        let request = ProviderRequest::new(
            ModelRef::new("google", "gemini-4-hydrogen-sonar").with_effort(Effort::Max),
            vec![ChatMessage::user_text("Bonjour")],
        );
        let value = body(&request);
        assert_eq!(value["model"], "gemini-4-hydrogen-sonar");
        assert_eq!(value["request"]["generationConfig"]["thinkingConfig"]["thinkingLevel"], "high");
    }

    #[test]
    fn gemini_4_tool_call_without_signature_gets_the_skip_signature() {
        let transcript = vec![
            ChatMessage::user_text("Quelle heure est-il ?"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![Part::ToolCall { id: "c1".into(), name: "heure".into(), input: json!({}), meta: None }],
            },
            ChatMessage {
                role: Role::User,
                parts: vec![Part::ToolResult {
                    tool_call_id: "c1".into(),
                    content: "12:00".into(),
                    images: Vec::new(),
                    is_error: false,
                    meta: None,
                }],
            },
        ];
        let request = ProviderRequest::new(ModelRef::new("google", "gemini-4-hydrogen-sonar"), transcript);
        let value = body(&request);
        let call = &value["request"]["contents"][1]["parts"][0];
        assert_eq!(call["functionCall"]["name"], "heure");
        assert_eq!(call["thoughtSignature"], "skip_thought_signature_validator");
    }

    // Conversation started with Claude, then Gemini chosen: the tool ids are
    // `toolu_…` (no `name__` prefix). Before the fix the response was named `generic_tool` → 400.
    #[test]
    fn function_response_carries_the_name_of_its_call_whatever_the_id() {
        let transcript = vec![
            ChatMessage::user_text("Calcule"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![
                    Part::ToolCall { id: "toolu_01AbC".into(), name: "python".into(), input: json!({"code": "6*7"}), meta: Some(json!({"provider": "anthropic", "signature": "sig-claude"})) },
                    Part::ToolCall { id: "python__call_9".into(), name: "python".into(), input: json!({"code": "1"}), meta: None },
                ],
            },
            ChatMessage {
                role: Role::User,
                parts: vec![
                    Part::ToolResult { tool_call_id: "toolu_01AbC".into(), content: "42".into(), images: Vec::new(), is_error: false, meta: None },
                    Part::ToolResult { tool_call_id: "python__call_9".into(), content: "1".into(), images: Vec::new(), is_error: false, meta: None },
                    Part::ToolResult { tool_call_id: "inconnu".into(), content: "?".into(), images: Vec::new(), is_error: false, meta: None },
                ],
            },
        ];
        let request = ProviderRequest::new(ModelRef::new("google", "gemini-4-hydrogen-sonar").with_effort(Effort::Low), transcript);
        let value = body(&request);
        let calls = &value["request"]["contents"][1]["parts"];
        let responses = &value["request"]["contents"][2]["parts"];
        assert_eq!(calls[0]["functionCall"]["name"], "python");
        assert_eq!(calls[0]["functionCall"]["id"], "toolu_01AbC");
        assert_eq!(responses[0]["functionResponse"]["name"], "python");
        assert_eq!(responses[0]["functionResponse"]["id"], "toolu_01AbC");
        assert_eq!(calls[1]["functionCall"]["id"], "call_9");
        assert_eq!(responses[1]["functionResponse"]["name"], "python");
        assert_eq!(responses[1]["functionResponse"]["id"], "call_9");
        assert_eq!(responses[2]["functionResponse"]["name"], "generic_tool");
        // Claude signature: not replayed to Gemini, the call gets the skip signature.
        assert_eq!(calls[0]["thoughtSignature"], "skip_thought_signature_validator");
    }

    #[test]
    fn only_google_signatures_are_replayed() {
        let transcript = vec![
            ChatMessage::user_text("Bonjour"),
            ChatMessage {
                role: Role::Assistant,
                parts: vec![
                    Part::Thinking { text: "pensée de Claude".into(), meta: Some(json!({"provider": "anthropic", "signature": "sig-claude"})) },
                    Part::Thinking { text: "pensée de Gemini".into(), meta: Some(json!({"provider": "google", "signature": "sig-gemini"})) },
                    Part::Text { text: "ancien".into(), meta: Some(json!({"signature": "sig-sans-fournisseur"})) },
                    Part::ToolCall { id: "toolu_1".into(), name: "python".into(), input: json!({}), meta: Some(json!({"provider": "anthropic", "signature": "sig-claude"})) },
                    Part::ToolCall { id: "python__c2".into(), name: "python".into(), input: json!({}), meta: Some(json!({"provider": "google", "signature": "sig-appel"})) },
                ],
            },
        ];
        let request = ProviderRequest::new(ModelRef::new("google", "gemini-3.8-flash-tiered"), transcript);
        let value = body(&request);
        let parts = &value["request"]["contents"][1]["parts"];
        assert!(parts[0].get("thoughtSignature").is_none());
        assert_eq!(parts[0]["thought"], true);
        assert_eq!(parts[1]["thoughtSignature"], "sig-gemini");
        assert_eq!(parts[2]["thoughtSignature"], "sig-sans-fournisseur");
        assert_eq!(parts[3]["thoughtSignature"], "skip_thought_signature_validator");
        assert_eq!(parts[4]["thoughtSignature"], "sig-appel");
    }

    #[test]
    fn available_models_of_the_plan() {
        let body = json!({
            "models": {
                "gemini-4-hydrogen-sonar": {"supportsThinking": true, "supportsImages": true, "maxTokens": 1_048_576, "maxOutputTokens": 65_536},
                "gemini-3.8-flash-tiered": {"supportsThinking": true, "maxTokens": 1_048_576},
                "claude-opus-5-5-disabled": {"displayName": "Claude Opus 5.5", "supportsThinking": true, "disabled": true},
                "tab_flash_lite_preview": {"maxTokens": 16_384},
                "gemini-3.1-flash-image": {"displayName": "Gemini 3.1 Flash Image", "supportsImages": true},
                "image-pense": {"supportsThinking": true}
            },
            "imageGenerationModelIds": ["image-pense"]
        });
        let models = parse_available_models(&body);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["claude-opus-5-5-disabled", "gemini-3.8-flash-tiered", "gemini-4-hydrogen-sonar"]);
        assert_eq!(models[0].available, Some(false));
        assert_eq!(models[2].available, Some(true));
        assert_eq!(models[2].context_window, Some(1_048_576));
        assert_eq!(models[2].images, Some(true));
    }
}
