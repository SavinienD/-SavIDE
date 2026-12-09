//! `Provider` implementation over the Gemini web app.

use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex as StdMutex,
    },
    time::{Duration, Instant},
};

use async_trait::async_trait;
use futures::{channel::mpsc, StreamExt};
use serde_json::{json, Value};
use axecode_core::{
    AppError, ChatMessage, Effort, EffortMode, ModelCapabilities, ModelRef, Part, PartKind, Provider,
    ProviderRequest, ProviderStream, Result, Role, StopReason, StreamEvent, TokenEstimate,
    ToolCallIntro, Usage,
};

use crate::{
    browser,
    cookies::{now_ms, CookieJar},
    host::{self, BrowserHost, ReadyPage},
    prompt,
    protocol::{self, ChatPointer, FrameParser, UserStatus, WebModel},
};

pub const PROVIDER_ID: &str = "gemini-web";
pub const DEFAULT_MODEL: &str = "gemini-argon";
const CONTEXT_WINDOW: u32 = 1_000_000;
const MAX_OUTPUT: u32 = 65_536;
const STATUS_TTL: Duration = Duration::from_secs(30 * 60);
const CHUNK_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Clone)]
struct ChatState {
    pointer: ChatPointer,
    model: String,
    sent: usize,
    prefix_hash: u64,
    system: String,
    chars: usize,
}

pub struct GeminiWebProvider {
    host: Arc<BrowserHost>,
    status: tokio::sync::Mutex<Option<(UserStatus, Instant)>>,
    reqid: AtomicU64,
    client_session: String,
    chats: Arc<StdMutex<HashMap<String, ChatState>>>,
}

fn not_connected() -> AppError {
    AppError::Auth("Gemini web : pas connecté. Settings > Providers > Gemini (app web) > Se connecter.".into())
}

impl GeminiWebProvider {
    /// Available once the sign-in flow saved a session.
    pub fn from_default_sources() -> Result<Self> {
        CookieJar::load_default().filter(CookieJar::is_logged_in).ok_or_else(not_connected)?;
        Ok(Self::new())
    }

    pub fn new() -> Self {
        Self {
            host: BrowserHost::new(),
            status: tokio::sync::Mutex::new(None),
            reqid: AtomicU64::new(rand::random_range(10_000..99_999)),
            client_session: uuid::Uuid::new_v4().to_string().to_uppercase(),
            chats: Default::default(),
        }
    }

    fn next_reqid(&self) -> u64 {
        self.reqid.fetch_add(100_000, Ordering::SeqCst) + 100_000
    }

    async fn user_status(&self, page: &ReadyPage, force: bool) -> Result<UserStatus> {
        let mut cached = self.status.lock().await;
        if !force {
            if let Some((status, at)) = cached.as_ref() {
                if at.elapsed() < STATUS_TTL {
                    return Ok(status.clone());
                }
            }
        }
        let path = host::rpc_path(
            protocol::BATCH_URL,
            &page.tokens,
            self.next_reqid(),
            &[("rpcids", protocol::RPC_USER_STATUS), ("source-path", "/app")],
        );
        let headers = vec![
            (protocol::MODEL_HEADER.to_string(), protocol::batch_model_header(&self.client_session)),
            ("x-goog-ext-73010989-jspb".to_string(), "[0]".to_string()),
        ];
        let (status, body) = page
            .post(&path, &headers, &protocol::batch_form(protocol::RPC_USER_STATUS, "[]", &page.tokens.at))
            .await?;
        if status != 200 {
            return Err(AppError::Provider(format!("Gemini web : statut du compte illisible (HTTP {status}).")));
        }
        let frames = FrameParser::default().feed(&body);
        let parsed = protocol::rpc_bodies(&frames, protocol::RPC_USER_STATUS)
            .into_iter()
            .next()
            .map(|b| protocol::parse_user_status(&b))
            .ok_or_else(|| AppError::Provider("Gemini web : statut du compte absent de la réponse.".into()))?;
        if parsed.status_code == Some(1016) || parsed.models.is_empty() {
            return Err(AppError::Auth(
                "Gemini web : la session Google n'est plus valide. Settings > Providers > Gemini (app web) > Se connecter.".into(),
            ));
        }
        *cached = Some((parsed.clone(), Instant::now()));
        Ok(parsed)
    }

    /// Models offered to the signed-in account (validates the session).
    pub async fn models(&self) -> Result<Vec<WebModel>> {
        let page = self.host.page().await?;
        Ok(self.user_status(&page, true).await?.models)
    }
}

fn thinking_level(effort: Option<Effort>) -> i64 {
    match effort {
        Some(Effort::High | Effort::Xhigh | Effort::Max) | None => 2,
        _ => 1,
    }
}

fn hash_rendered(rendered: &[String]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    rendered.hash(&mut hasher);
    hasher.finish()
}

fn resolve_model<'a>(models: &'a [WebModel], name: &str) -> Result<&'a WebModel> {
    let wanted = name.trim().to_lowercase();
    models
        .iter()
        .find(|m| m.slug == wanted || m.id == wanted)
        .or_else(|| models.iter().find(|m| protocol::slugify(&m.label) == wanted))
        .ok_or_else(|| {
            let offered: Vec<String> = models.iter().map(|m| format!("{} ({})", m.slug, m.label)).collect();
            AppError::InvalidRequest(format!(
                "Gemini web : le modèle {name} n'est pas proposé à ce compte. Modèles disponibles : {}",
                offered.join(", ")
            ))
        })
}

#[async_trait]
impl Provider for GeminiWebProvider {
    fn name(&self) -> &str {
        PROVIDER_ID
    }

    fn capabilities(&self, model: &ModelRef) -> Option<ModelCapabilities> {
        if model.provider != PROVIDER_ID {
            return None;
        }
        Some(ModelCapabilities {
            model: model.clone(),
            context_window: CONTEXT_WINDOW,
            preferred_window: CONTEXT_WINDOW / 10 * 9,
            max_output_tokens: MAX_OUTPUT,
            supports_thinking: true,
            visible_thinking: true,
            supports_tools: true,
            supports_images: false,
            effort_mode: EffortMode::Tier,
        })
    }

    async fn estimate_tokens(&self, request: ProviderRequest) -> Result<TokenEstimate> {
        let text = prompt::opening_prompt(request.system_prompt.as_deref(), &request.tools, &request.transcript);
        Ok(TokenEstimate { input_tokens: (text.len() / 4) as u32, exact: false })
    }

    async fn stream(&self, request: ProviderRequest) -> Result<ProviderStream> {
        if request.model.provider != PROVIDER_ID {
            return Err(AppError::InvalidRequest(format!("{PROVIDER_ID} cannot serve {}", request.model.provider)));
        }
        let rendered: Vec<String> = request.transcript.iter().map(prompt::render_message).collect();
        let system = request.system_prompt.clone().unwrap_or_default();
        let key = request.cache_key.clone();
        let thinking = thinking_level(request.effective_effort());
        let has_tools = !request.tools.is_empty();
        let default_tool = request.tools.first().map(|t| t.name.clone()).unwrap_or_else(|| "python".into());

        let page = self.host.page().await?;
        let status = self.user_status(&page, false).await?;
        let model = resolve_model(&status.models, &request.model.name)?.clone();
        let existing = key.as_ref().and_then(|k| self.chats.lock().ok()?.get(k).cloned()).filter(|chat| {
            chat.model == model.slug && chat.sent < rendered.len() && hash_rendered(&rendered[..chat.sent]) == chat.prefix_hash
        });
        let (pointer, prompt_text, previous_chars) = match &existing {
            Some(chat) => {
                let update = prompt::system_diff(&chat.system, &system);
                (
                    chat.pointer.clone(),
                    prompt::followup_prompt(&request.transcript[chat.sent..], Some(&update), has_tools),
                    chat.chars,
                )
            }
            None => (
                ChatPointer::default(),
                prompt::opening_prompt(request.system_prompt.as_deref(), &request.tools, &request.transcript),
                0,
            ),
        };
        let (extra_headers, freq) = protocol::generate_payload(&protocol::GenerateRequest {
            prompt: &prompt_text,
            language: &page.tokens.language,
            pointer: &pointer,
            model: &model,
            capacity: status.capacity,
            thinking,
            client_session: &self.client_session,
            temporary: true,
            files: &[],
        });
        let path = host::rpc_path(protocol::GENERATE_URL, &page.tokens, self.next_reqid(), &[]);
        let form = vec![("at".to_string(), page.tokens.at.clone()), ("f.req".to_string(), freq)];
        let mut chunks = page.post_stream(&path, &extra_headers, &form).await?;
        let first = tokio::time::timeout(Duration::from_secs(90), chunks.recv())
            .await
            .map_err(|_| AppError::Network("Gemini web : pas de réponse de Google en 90 s.".into()))?;
        match first {
            Some(first) => {
                if let Some(error) = first.get("error").and_then(Value::as_str) {
                    return Err(AppError::Network(format!("Gemini web : requête échouée : {error}")));
                }
                let code = first.get("status").and_then(Value::as_u64).unwrap_or(0);
                if code != 200 {
                    // Tokens may be stale: reload the page next time.
                    *self.status.lock().await = None;
                    return Err(match code {
                        429 => AppError::RateLimit("Gemini web : trop de requêtes (429).".into()),
                        401 | 403 => AppError::Auth(
                            "Gemini web : session refusée. Settings > Providers > Gemini (app web) > Se connecter.".into(),
                        ),
                        400 => AppError::RetryableStream { message: "Gemini web : requête refusée (400), nouvel essai.".into(), delay_ms: Some(1000) },
                        other => AppError::Provider(format!("Gemini web : HTTP {other}.")),
                    });
                }
            }
            None => return Err(AppError::Network("Gemini web : navigateur fermé pendant la requête.".into())),
        }

        let (tx, rx) = mpsc::unbounded::<Result<StreamEvent>>();
        let chats = self.chats.clone();
        let model_label = model.label.clone();
        let model_slug = model.slug.clone();
        tokio::spawn(async move {
            let send = |event: Result<StreamEvent>| {
                let _ = tx.unbounded_send(event);
            };
            send(Ok(StreamEvent::MessageStart { model: model_slug.clone() }));
            let mut parser = FrameParser::default();
            let mut full_text = String::new();
            let mut emitted = String::new();
            let mut thoughts_emitted = String::new();
            let mut thoughts_all = String::new();
            let mut next_index = 0usize;
            let mut thinking_index: Option<usize> = None;
            let mut text_index: Option<usize> = None;
            let mut pointer = pointer;
            loop {
                let message = match tokio::time::timeout(CHUNK_TIMEOUT, chunks.recv()).await {
                    Ok(Some(message)) => message,
                    Ok(None) => {
                        send(Err(AppError::Stream("Gemini web : navigateur fermé pendant la réponse.".into())));
                        return;
                    }
                    Err(_) => {
                        send(Err(AppError::Stream("Gemini web : réponse interrompue (aucune donnée depuis 10 min).".into())));
                        return;
                    }
                };
                if let Some(error) = message.get("error").and_then(Value::as_str) {
                    send(Err(AppError::Stream(format!("Gemini web : flux interrompu : {error}"))));
                    return;
                }
                if message.get("done").is_some() {
                    break;
                }
                let Some(text) = message.get("chunk").and_then(Value::as_str) else { continue };
                for part in parser.feed(&text) {
                    let update = protocol::frame_update(&part);
                    if let Some(code) = update.error_code {
                        let message = protocol::error_message(code, &model_label);
                        send(Err(match code {
                            1037 | 1060 => AppError::RateLimit(message),
                            1013 => AppError::RetryableStream { message, delay_ms: Some(2000) },
                            _ => AppError::Provider(message),
                        }));
                        return;
                    }
                    if let Some(cid) = update.cid {
                        pointer.cid = cid;
                    }
                    if let Some(rid) = update.rid {
                        pointer.rid = rid;
                    }
                    if let Some(rcid) = update.rcid {
                        pointer.rcid = rcid;
                    }
                    if let Some(thoughts) = update.thoughts {
                        if thoughts.starts_with(&thoughts_emitted) && thoughts.len() > thoughts_emitted.len() && text_index.is_none() {
                            let index = *thinking_index.get_or_insert_with(|| {
                                let i = next_index;
                                next_index += 1;
                                send(Ok(StreamEvent::PartStart { index: i, kind: PartKind::Thinking, tool: None }));
                                i
                            });
                            send(Ok(StreamEvent::ThinkingDelta { index, delta: thoughts[thoughts_emitted.len()..].to_string() }));
                            thoughts_emitted = thoughts.clone();
                        }
                        thoughts_all = thoughts;
                    }
                    if let Some(text) = update.text {
                        let clean = protocol::clean_partial(&text);
                        let visible = &clean[..prompt::visible_len(clean)];
                        if visible.starts_with(emitted.as_str()) && visible.len() > emitted.len() {
                            if let Some(index) = thinking_index.take() {
                                send(Ok(StreamEvent::PartStop { index }));
                            }
                            let index = *text_index.get_or_insert_with(|| {
                                let i = next_index;
                                next_index += 1;
                                send(Ok(StreamEvent::PartStart { index: i, kind: PartKind::Text, tool: None }));
                                i
                            });
                            send(Ok(StreamEvent::TextDelta { index, delta: visible[emitted.len()..].to_string() }));
                            emitted = visible.to_string();
                        }
                        full_text = text;
                    }
                }
            }
            if full_text.trim().is_empty() {
                send(Err(AppError::RetryableStream {
                    message: "Gemini web : réponse vide (refus ou erreur passagère de Google).".into(),
                    delay_ms: Some(1500),
                }));
                return;
            }
            let (visible, calls) = prompt::parse_reply(&full_text, &default_tool);
            if visible.starts_with(emitted.as_str()) && visible.len() > emitted.len() {
                if let Some(index) = thinking_index.take() {
                    send(Ok(StreamEvent::PartStop { index }));
                }
                let index = *text_index.get_or_insert_with(|| {
                    let i = next_index;
                    next_index += 1;
                    send(Ok(StreamEvent::PartStart { index: i, kind: PartKind::Text, tool: None }));
                    i
                });
                send(Ok(StreamEvent::TextDelta { index, delta: visible[emitted.len()..].to_string() }));
                emitted = visible.clone();
            }
            if let Some(index) = thinking_index.take() {
                send(Ok(StreamEvent::PartStop { index }));
            }
            if let Some(index) = text_index.take() {
                send(Ok(StreamEvent::PartStop { index }));
            }
            let mut assistant_parts: Vec<Part> = Vec::new();
            if !emitted.is_empty() {
                assistant_parts.push(Part::Text { text: emitted.clone(), meta: None });
            }
            for call in &calls {
                let index = next_index;
                next_index += 1;
                let id = format!("gweb_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
                let input = json!({ "code": call.code });
                send(Ok(StreamEvent::PartStart {
                    index,
                    kind: PartKind::ToolCall,
                    tool: Some(ToolCallIntro { id: id.clone(), name: call.name.clone() }),
                }));
                send(Ok(StreamEvent::ToolJsonDelta { index, chunk: input.to_string() }));
                send(Ok(StreamEvent::PartStop { index }));
                assistant_parts.push(Part::ToolCall { id, name: call.name.clone(), input, meta: None });
            }
            let chars = previous_chars + prompt_text.len() + full_text.len() + thoughts_all.len();
            if let Some(key) = key {
                let assistant = ChatMessage { role: Role::Assistant, parts: assistant_parts };
                let mut all = rendered.clone();
                all.push(prompt::render_message(&assistant));
                if let Ok(mut chats) = chats.lock() {
                    chats.insert(
                        key,
                        ChatState {
                            pointer,
                            model: model_slug,
                            sent: all.len(),
                            prefix_hash: hash_rendered(&all),
                            system,
                            chars,
                        },
                    );
                }
            }
            let usage = Usage {
                input_tokens: ((previous_chars + prompt_text.len()) / 4) as u32,
                output_tokens: ((full_text.len() + thoughts_all.len()) / 4) as u32,
                total_tokens: (chars / 4) as u32,
                reasoning_tokens: (thoughts_all.len() / 4) as u32,
                ..Usage::default()
            };
            send(Ok(StreamEvent::MessageStop {
                stop_reason: if calls.is_empty() { StopReason::EndTurn } else { StopReason::ToolUse },
                usage,
            }));
        });
        Ok(rx.boxed())
    }
}

// ----- Images (Nano Banana) through the app -----------------------------------

/// An image to edit or to use as a reference.
#[derive(Debug, Clone)]
pub struct WebImageInput {
    pub media_type: String,
    pub data: Vec<u8>,
    pub file_name: String,
}

#[derive(Debug, Clone, Default)]
pub struct WebImageRequest {
    pub prompt: String,
    pub aspect_ratio: Option<String>,
    pub references: Vec<WebImageInput>,
    /// Model of the app (`gemini-pro`…); by default the most capable one offered.
    pub model: Option<String>,
}

#[derive(Debug, Clone)]
pub struct WebImage {
    pub media_type: String,
    pub data: Vec<u8>,
    /// `full` (original), `2048` (large preview) or `preview`.
    pub size: &'static str,
}

#[derive(Debug, Clone)]
pub struct WebImageResult {
    pub images: Vec<WebImage>,
    /// Model of the app used (label).
    pub model: String,
    /// Text of the reply, placeholders removed.
    pub text: String,
}

const IMAGE_TIMEOUT: Duration = Duration::from_secs(240);

/// Model used to draw: the one asked, else the most capable text model of the account (the app
/// picks its image model, Nano Banana, from it).
fn image_model<'a>(models: &'a [WebModel], wanted: Option<&str>) -> Result<&'a WebModel> {
    if let Some(name) = wanted.map(str::trim).filter(|n| !n.is_empty()) {
        return resolve_model(models, name);
    }
    for key in ["argon", "pro", "think", "advanced"] {
        if let Some(model) = models.iter().find(|m| m.slug.contains(key) || m.label.to_lowercase().contains(key)) {
            return Ok(model);
        }
    }
    models.first().ok_or_else(|| AppError::Provider("Gemini web : aucun modèle proposé à ce compte.".into()))
}

/// Shared provider of this process (one browser for chat and images).
static SHARED: std::sync::OnceLock<StdMutex<Option<Arc<GeminiWebProvider>>>> = std::sync::OnceLock::new();

/// A Gemini (app web) session is saved (no network access).
pub fn is_connected() -> bool {
    CookieJar::load_default().is_some_and(|jar| jar.is_logged_in())
}

impl GeminiWebProvider {
    /// The process-wide provider (created on first use), so that every image
    /// request reuses the same browser and its inactivity watchdog.
    pub fn shared() -> Result<Arc<Self>> {
        if !is_connected() {
            return Err(not_connected());
        }
        let slot = SHARED.get_or_init(|| StdMutex::new(None));
        let mut guard = slot.lock().map_err(|_| AppError::Provider("Gemini web : état verrouillé.".into()))?;
        Ok(guard.get_or_insert_with(|| Arc::new(Self::new())).clone())
    }

    /// Asks the app for an image (Nano Banana of the subscription), with the
    /// images to edit attached, and downloads the result at full size with the session of the
    /// dedicated profile.
    pub async fn generate_image(&self, request: WebImageRequest) -> Result<WebImageResult> {
        let prompt_text = request.prompt.trim();
        if prompt_text.is_empty() {
            return Err(AppError::InvalidRequest("prompt is required".into()));
        }
        let page = self.host.page().await?;
        let status = self.user_status(&page, false).await?;
        let model = image_model(&status.models, request.model.as_deref())?.clone();
        let mut files = Vec::new();
        for (index, reference) in request.references.iter().enumerate() {
            let name = if reference.file_name.trim().is_empty() {
                format!("image-{}.{}", index + 1, reference.media_type.rsplit('/').next().unwrap_or("png"))
            } else {
                reference.file_name.clone()
            };
            let id = page.upload(&reference.data, &name, &reference.media_type).await?;
            files.push((id, name));
        }
        let prompt = protocol::image_prompt(prompt_text, request.aspect_ratio.as_deref(), !files.is_empty());
        let pointer = ChatPointer::default();
        let (extra_headers, freq) = protocol::generate_payload(&protocol::GenerateRequest {
            prompt: &prompt,
            language: &page.tokens.language,
            pointer: &pointer,
            model: &model,
            capacity: status.capacity,
            thinking: 1,
            client_session: &self.client_session,
            temporary: true,
            files: &files,
        });
        let path = host::rpc_path(protocol::GENERATE_URL, &page.tokens, self.next_reqid(), &[]);
        let form = vec![("at".to_string(), page.tokens.at.clone()), ("f.req".to_string(), freq)];
        let mut chunks = page.post_stream(&path, &extra_headers, &form).await?;
        let mut parser = FrameParser::default();
        let mut collected = ImageReply::default();
        loop {
            let message = match tokio::time::timeout(IMAGE_TIMEOUT, chunks.recv()).await {
                Ok(Some(message)) => message,
                Ok(None) => return Err(AppError::Stream("Gemini web : navigateur fermé pendant la création de l'image.".into())),
                Err(_) => return Err(AppError::Stream("Gemini web : pas d'image après 4 minutes.".into())),
            };
            if let Some(error) = message.get("error").and_then(Value::as_str) {
                return Err(AppError::Network(format!("Gemini web : requête échouée : {error}")));
            }
            if let Some(code) = message.get("status").and_then(Value::as_u64) {
                if code != 200 {
                    *self.status.lock().await = None;
                    return Err(match code {
                        429 => AppError::RateLimit("Gemini web : trop de requêtes (429). Réessayez dans quelques minutes.".into()),
                        401 | 403 => AppError::Auth(
                            "Gemini web : session refusée. Connectez Gemini (app web) dans Réglages > Fournisseurs.".into(),
                        ),
                        other => AppError::Provider(format!("Gemini web : HTTP {other}.")),
                    });
                }
                continue;
            }
            if message.get("done").is_some() {
                break;
            }
            let Some(text) = message.get("chunk").and_then(Value::as_str) else { continue };
            for part in parser.feed(text) {
                collected.absorb(&protocol::frame_update(&part), &model.label)?;
            }
        }
        if collected.images.is_empty() {
            let said = protocol::strip_artifacts(&collected.text);
            return Err(AppError::Provider(if said.is_empty() {
                "Gemini web : la réponse ne contient aucune image (refus de Google ou format de l'app changé).".into()
            } else {
                format!("Gemini web : pas d'image dans la réponse. Gemini a répondu : {}", said.chars().take(400).collect::<String>())
            }));
        }
        let mut images = Vec::new();
        let mut last_error = None;
        for generated in &collected.images {
            match self.download_image(&page, &collected.pointer, generated).await {
                Ok(image) => images.push(image),
                Err(err) => last_error = Some(err),
            }
        }
        if images.is_empty() {
            return Err(last_error.unwrap_or_else(|| AppError::Provider("Gemini web : image non téléchargée.".into())));
        }
        Ok(WebImageResult { images, model: model.label.clone(), text: protocol::strip_artifacts(&collected.text) })
    }

    /// Original file (RPC `c8o8Fe`, then the two redirections the app follows), else the
    /// 2048 px preview, else the preview as given.
    async fn download_image(&self, page: &ReadyPage, pointer: &ChatPointer, image: &protocol::GeneratedImage) -> Result<WebImage> {
        if let Some(image_id) = image.image_id.as_deref().filter(|_| !pointer.rid.is_empty()) {
            match self.full_size_url(page, pointer, image_id).await {
                Ok(Some(url)) => match fetch_image(page, &url).await {
                    Ok((media_type, data)) => return Ok(WebImage { media_type, data, size: "full" }),
                    Err(err) => tracing::info!(error = %err, "gemini-web full-size image not downloaded"),
                },
                Ok(None) => {}
                Err(err) => tracing::info!(error = %err, "gemini-web full-size url unavailable"),
            }
        }
        if let Ok((media_type, data)) = fetch_image(page, &protocol::large_preview_url(&image.url)).await {
            return Ok(WebImage { media_type, data, size: "2048" });
        }
        let (media_type, data) = fetch_image(page, &image.url).await?;
        Ok(WebImage { media_type, data, size: "preview" })
    }

    async fn full_size_url(&self, page: &ReadyPage, pointer: &ChatPointer, image_id: &str) -> Result<Option<String>> {
        let path = host::rpc_path(
            protocol::BATCH_URL,
            &page.tokens,
            self.next_reqid(),
            &[("rpcids", protocol::RPC_FULL_SIZE_IMAGE), ("source-path", "/app")],
        );
        let headers = vec![
            (protocol::MODEL_HEADER.to_string(), protocol::batch_model_header(&self.client_session)),
            ("x-goog-ext-73010989-jspb".to_string(), "[0]".to_string()),
        ];
        let payload = protocol::full_size_payload(pointer, image_id);
        let (status, body) = page
            .post(&path, &headers, &protocol::batch_form(protocol::RPC_FULL_SIZE_IMAGE, &payload, &page.tokens.at))
            .await?;
        if status != 200 {
            return Ok(None);
        }
        let frames = FrameParser::default().feed(&body);
        let Some(original) = protocol::rpc_bodies(&frames, protocol::RPC_FULL_SIZE_IMAGE)
            .into_iter()
            .find_map(|b| protocol::parse_full_size(&b))
        else {
            return Ok(None);
        };
        // The original answers with the address of the file, twice (as gemini_webapi does).
        let mut url = format!("{original}=d-I?alr=yes");
        for _ in 0..2 {
            let (code, body) = page.download(&url).await?;
            let next = String::from_utf8_lossy(&body).trim().to_string();
            if code != 200 || !next.starts_with("http") {
                return Ok(None);
            }
            url = next;
        }
        Ok(Some(url))
    }
}

/// Downloads an image and checks that the bytes are one.
async fn fetch_image(page: &ReadyPage, url: &str) -> Result<(String, Vec<u8>)> {
    let (status, data) = page.download(url).await?;
    match protocol::image_media_type(&data) {
        Some(media_type) if status == 200 || status == 0 => Ok((media_type.to_string(), data)),
        _ => Err(AppError::Provider(format!("Gemini web : téléchargement de l'image refusé (HTTP {status}, {} octets).", data.len()))),
    }
}

/// What the streamed frames of an image request said, kept up to date frame after frame.
#[derive(Default)]
struct ImageReply {
    pointer: ChatPointer,
    text: String,
    images: Vec<protocol::GeneratedImage>,
}

impl ImageReply {
    fn absorb(&mut self, update: &protocol::FrameUpdate, model: &str) -> Result<()> {
        if let Some(code) = update.error_code {
            let message = protocol::error_message(code, model);
            return Err(match code {
                1037 | 1060 => AppError::RateLimit(message),
                _ => AppError::Provider(message),
            });
        }
        if let Some(cid) = &update.cid {
            self.pointer.cid = cid.clone();
        }
        if let Some(rid) = &update.rid {
            self.pointer.rid = rid.clone();
        }
        if let Some(rcid) = &update.rcid {
            self.pointer.rcid = rcid.clone();
        }
        if let Some(text) = &update.text {
            self.text = text.clone();
        }
        if !update.images.is_empty() {
            self.images = update.images.clone();
        }
        Ok(())
    }
}

/// Connection state shown in Settings.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiWebStatus {
    pub connected: bool,
    pub browser_found: bool,
    pub browser_path: Option<String>,
    pub updated_ms: Option<i64>,
    pub models: Vec<GeminiWebModelInfo>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiWebModelInfo {
    pub id: String,
    pub label: String,
    pub description: String,
}

/// Offline status, or online check (`verify`) that lists the account models.
pub async fn status(verify: bool) -> GeminiWebStatus {
    let jar = CookieJar::load_default();
    let browser = browser::find_browser();
    let mut status = GeminiWebStatus {
        connected: jar.as_ref().is_some_and(CookieJar::is_logged_in),
        browser_found: browser.is_some(),
        browser_path: browser.map(|p| p.display().to_string()),
        updated_ms: jar.as_ref().map(|j| j.updated_ms),
        models: Vec::new(),
        error: None,
    };
    if verify && status.connected {
        match GeminiWebProvider::from_default_sources() {
            Ok(provider) => match provider.models().await {
                Ok(models) => {
                    status.models = models
                        .into_iter()
                        .map(|m| GeminiWebModelInfo { id: m.slug, label: m.label, description: m.description })
                        .collect();
                }
                Err(err) => {
                    status.error = Some(err.to_string());
                }
            },
            Err(err) => status.error = Some(err.to_string()),
        }
    }
    status
}

/// Interactive sign-in in the dedicated browser profile, then saves the jar.
pub async fn login(timeout: Duration) -> Result<GeminiWebStatus> {
    let mut jar = browser::login(timeout).await?;
    jar.last_rotation_ms = now_ms();
    jar.save_default()?;
    Ok(status(true).await)
}

pub fn logout() -> Result<()> {
    browser::logout()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_mapping() {
        assert_eq!(thinking_level(Some(Effort::Low)), 1);
        assert_eq!(thinking_level(Some(Effort::High)), 2);
        assert_eq!(thinking_level(None), 2);
    }

    #[test]
    fn image_reply_keeps_pointer_text_and_images() {
        let mut reply = ImageReply::default();
        for part in FrameParser::default().feed(include_str!("../tests/fixtures/image_stream.txt")) {
            reply.absorb(&protocol::frame_update(&part), "Pro").unwrap();
        }
        assert_eq!(reply.pointer, ChatPointer { cid: "c_fixture1".into(), rid: "r_fixture1".into(), rcid: "rc_fixture1".into() });
        assert_eq!(reply.images.len(), 1);
        let quota = protocol::FrameUpdate { error_code: Some(1037), ..Default::default() };
        assert!(matches!(reply.absorb(&quota, "Pro"), Err(AppError::RateLimit(_))));
    }

    #[test]
    fn image_model_prefers_the_most_capable() {
        let m = |slug: &str, label: &str| WebModel { id: slug.into(), slug: slug.into(), label: label.into(), description: String::new(), number: 1 };
        let models = vec![m("gemini-fast", "Rapide"), m("gemini-pro", "3.1 Pro")];
        assert_eq!(image_model(&models, None).unwrap().slug, "gemini-pro");
        assert_eq!(image_model(&models, Some("gemini-fast")).unwrap().slug, "gemini-fast");
        assert_eq!(image_model(&models[..1], None).unwrap().slug, "gemini-fast");
        assert!(image_model(&[], None).is_err());
    }

    #[test]
    fn model_resolution() {
        let models = vec![WebModel { id: "95a4".into(), slug: "gemini-argon".into(), label: "4 Argon".into(), description: String::new(), number: 8 }];
        assert_eq!(resolve_model(&models, "gemini-argon").unwrap().id, "95a4");
        assert_eq!(resolve_model(&models, "gemini-4-argon").unwrap().id, "95a4");
        assert!(resolve_model(&models, "gemini-zz").is_err());
    }
}
