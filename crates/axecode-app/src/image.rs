use std::{
    env, fs,
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use eventsource_stream::Eventsource;
use futures_util::StreamExt;
use reqwest::{
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE},
    StatusCode,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use axecode_core::ToolDescriptor;
use axecode_openai::Credential;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::read::detect_image_media_type;
use crate::openai_compte::{self, OpenAiRoute};
use crate::store::ImageProvider;
use crate::tool_names;
use crate::tool_run::{FileChange, FileChangeKind, ToolRunImage, ToolRunResult};

const OPENAI_IMAGES_URL: &str = "https://api.openai.com/v1/images/generations";
const OPENAI_CODEX_RESPONSES_URL: &str = "https://chatgpt.com/backend-api/codex/responses";
const GPT_IMAGE_MODEL: &str = "gpt-image-2";
/// Model behind the ChatGPT-subscription image path. Deliberately independent
/// from `axecode_openai::MODEL_ID` so the picker and this endpoint can move
/// separately; GPT-6 Astra is the Codex-account model this path targets.
const OPENAI_RESPONSES_IMAGE_MODEL: &str = "gpt-6-astra";
const NANO_BANANA_MODEL: &str = "gemini-3.1-flash-image-preview";
const NANO_BANANA_URL: &str =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image-preview:generateContent";
const OPENAI_SUBSCRIPTION_IMAGE_INSTRUCTIONS: &str = "You are SavIDE, a concise coding assistant. When the user asks for an image, immediately call the image_generation tool with their prompt. Do not reply with text.";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
const USER_AGENT: &str = "axecode/0.1";

#[derive(Debug, Clone)]
pub struct CreateImageTool {
    http: reqwest::Client,
    workspace_root: PathBuf,
    image_provider: ImageProvider,
    openai_image_use_subscription: bool,
    openai_api_key: Option<String>,
    nano_banana_api_key: Option<String>,
    write_lock: Option<Arc<Semaphore>>,
    /// Tests : compte ChatGPT et adresses OpenAI remplacés.
    openai_auth_path: Option<PathBuf>,
    openai_images_url: String,
    chatgpt_url: String,
    /// API personnalisée quand le fournisseur est `Custom`.
    custom_provider: Option<crate::media::MediaProviderConfig>,
    /// Compte Google lié (abonnement) : `None` = celui de
    /// Réglages > Fournisseurs ; `google_default = false` (tests) = aucun.
    google: Option<Arc<axecode_google::GoogleProvider>>,
    google_default: bool,
    /// 2e route : l'app Gemini (profil dédié) ; `None` + `gemini_web_default`
    /// = la session de Réglages > Fournisseurs > Gemini (app web) si elle est enregistrée.
    gemini_web: Option<Arc<dyn GeminiWebImages>>,
    gemini_web_default: bool,
}

/// Création d'images par l'app Gemini (abonnement Google AI) ; remplaçable
/// dans les tests.
#[async_trait::async_trait]
pub trait GeminiWebImages: Send + Sync + std::fmt::Debug {
    async fn generate(
        &self,
        request: axecode_gemini_web::WebImageRequest,
    ) -> axecode_core::Result<axecode_gemini_web::WebImageResult>;
}

/// La session Gemini (app web) enregistrée, partagée par le processus.
#[derive(Debug)]
struct SessionGeminiWeb;

#[async_trait::async_trait]
impl GeminiWebImages for SessionGeminiWeb {
    async fn generate(
        &self,
        request: axecode_gemini_web::WebImageRequest,
    ) -> axecode_core::Result<axecode_gemini_web::WebImageResult> {
        axecode_gemini_web::GeminiWebProvider::shared()?.generate_image(request).await
    }
}

/// Une session Gemini (app web) est-elle enregistrée ?
pub fn gemini_web_connected() -> bool {
    axecode_gemini_web::is_connected()
}

impl CreateImageTool {
    pub fn new(workspace_root: impl Into<PathBuf>) -> Self {
        Self::with_api_key(workspace_root, None)
    }

    pub fn with_api_key(workspace_root: impl Into<PathBuf>, api_key: Option<String>) -> Self {
        Self::with_settings(
            workspace_root,
            ImageProvider::GptImage2,
            false,
            api_key,
            None,
        )
    }

    pub fn with_settings(
        workspace_root: impl Into<PathBuf>,
        image_provider: ImageProvider,
        openai_image_use_subscription: bool,
        openai_api_key: Option<String>,
        nano_banana_api_key: Option<String>,
    ) -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(REQUEST_TIMEOUT)
                .user_agent(USER_AGENT)
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            workspace_root: workspace_root.into(),
            image_provider,
            openai_image_use_subscription,
            openai_api_key: normalize_configured_key(openai_api_key),
            nano_banana_api_key: normalize_configured_key(nano_banana_api_key),
            write_lock: None,
            openai_auth_path: None,
            openai_images_url: OPENAI_IMAGES_URL.into(),
            chatgpt_url: OPENAI_CODEX_RESPONSES_URL.into(),
            custom_provider: None,
            google: None,
            google_default: true,
            gemini_web: None,
            gemini_web_default: true,
        }
    }

    /// Outil configuré d'après les réglages.
    pub fn from_settings(workspace_root: impl Into<PathBuf>, settings: &crate::store::ToolSettings) -> Self {
        Self::with_settings(
            workspace_root,
            settings.image_provider,
            settings.openai_image_use_subscription,
            settings.openai_image_api_key(),
            settings.nano_banana_api_key(),
        )
        .with_custom_provider(settings.default_media_provider(crate::media::MediaKind::Image).cloned())
    }

    /// API personnalisée utilisée quand le fournisseur est `Custom`.
    pub fn with_custom_provider(mut self, provider: Option<crate::media::MediaProviderConfig>) -> Self {
        self.custom_provider = provider;
        self
    }

    #[cfg(test)]
    fn with_test_endpoints(mut self, auth_path: PathBuf, images_url: String, chatgpt_url: String) -> Self {
        self.openai_auth_path = Some(auth_path);
        self.openai_images_url = images_url;
        self.chatgpt_url = chatgpt_url;
        self.google_default = false;
        self.gemini_web_default = false;
        self
    }

    /// Compte Google à utiliser (tests : faux serveur).
    pub fn with_google_provider(mut self, provider: Option<Arc<axecode_google::GoogleProvider>>) -> Self {
        self.google_default = false;
        self.gemini_web_default = false;
        self.google = provider;
        self
    }

    /// Route de l'app Gemini à utiliser (tests : faux).
    pub fn with_gemini_web(mut self, route: Option<Arc<dyn GeminiWebImages>>) -> Self {
        self.gemini_web_default = false;
        self.gemini_web = route;
        self
    }

    /// Route de l'app Gemini, si une session est enregistrée.
    fn gemini_web_route(&self) -> Option<Arc<dyn GeminiWebImages>> {
        if let Some(route) = &self.gemini_web {
            return Some(route.clone());
        }
        (self.gemini_web_default && gemini_web_connected()).then(|| Arc::new(SessionGeminiWeb) as Arc<dyn GeminiWebImages>)
    }

    /// Compte Google lié (abonnement), s'il y en a un.
    fn google_provider(&self) -> Option<Arc<axecode_google::GoogleProvider>> {
        if let Some(provider) = &self.google {
            return Some(provider.clone());
        }
        if !self.google_default || !google_subscription_linked() {
            return None;
        }
        axecode_google::GoogleProvider::from_default_sources().ok().map(Arc::new)
    }

    pub fn with_workspace_write_lock(mut self, write_lock: Arc<Semaphore>) -> Self {
        self.write_lock = Some(write_lock);
        self
    }

    pub fn descriptor(&self) -> ToolDescriptor {
        match self.image_provider {
            ImageProvider::GptImage2 => ToolDescriptor {
                name: tool_names::CREATE_IMAGE.into(),
                description: "Use this when the user asks to generate or create a new image. Returns the generated image visually.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "prompt": {
                            "type": "string",
                            "description": "Detailed description of the image to create. Keep user-visible text exact when text appears inside the image.",
                            "maxLength": 32000
                        },
                        "size": {
                            "type": "string",
                            "enum": [
                                "1024x1024",
                                "1024x1536",
                                "1536x1024",
                                "3840x2160"
                            ],
                            "description": "Output size and format. Choose one based on what you want."
                        },
                        "n": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 10,
                            "description": "Number of images to generate. Defaults to 1."
                        },
                        "output_format": {
                            "type": "string",
                            "enum": ["png", "jpeg", "webp"],
                            "description": "Returned image format. Defaults to png."
                        },
                        "background": {
                            "type": "string",
                            "enum": ["auto", "opaque"],
                            "description": "Background style. gpt-image-2 does not support transparent backgrounds."
                        },
                        "moderation": {
                            "type": "string",
                            "enum": ["auto", "low"],
                            "description": "Content filtering strictness. Defaults to low."
                        }
                    },
                    "required": ["prompt"],
                    "additionalProperties": false
                }),
            },
            ImageProvider::Custom => ToolDescriptor {
                name: tool_names::CREATE_IMAGE.into(),
                description: "Use this when the user asks to generate or create a new image. Returns the generated image visually.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "prompt": {"type": "string", "description": "Detailed description of the image to create.", "maxLength": 32000},
                        "size": {"type": "string", "description": "Optional size, e.g. 1024x1024."},
                        "aspect_ratio": {"type": "string", "description": "Optional aspect ratio, e.g. 16:9."}
                    },
                    "required": ["prompt"],
                    "additionalProperties": false
                }),
            },
            ImageProvider::NanoBanana3 => ToolDescriptor {
                name: tool_names::CREATE_IMAGE.into(),
                description: "Create or edit images with Nano Banana 3 through the linked Google account (subscription). Use this when the user asks to generate or edit an image. Returns the generated image visually.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "prompt": {
                            "type": "string",
                            "description": "Detailed description of the image to create, or the edit to make. Keep user-visible text exact.",
                            "maxLength": 32000
                        },
                        "aspect_ratio": {
                            "type": "string",
                            "enum": axecode_google::images::ASPECT_RATIOS,
                            "description": "Image aspect ratio. Defaults to 1:1."
                        },
                        "image_size": {
                            "type": "string",
                            "enum": axecode_google::images::IMAGE_SIZES,
                            "description": "Output image size. Defaults to 1K."
                        },
                        "reference_images": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "Paths of images to edit or to use as references (relative to the workspace or absolute)."
                        }
                    },
                    "required": ["prompt"],
                    "additionalProperties": false
                }),
            },
            ImageProvider::NanoBanana2 => ToolDescriptor {
                name: tool_names::CREATE_IMAGE.into(),
                description: "Create images with Nano Banana 2. Use this when the user asks to generate or create a new image. Returns the generated image visually.".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "prompt": {
                            "type": "string",
                            "description": "Detailed description of the image to create. Keep user-visible text exact when text appears inside the image.",
                            "maxLength": 32000
                        },
                        "aspect_ratio": {
                            "type": "string",
                            "enum": [
                                "1:1",
                                "1:4",
                                "1:8",
                                "2:3",
                                "3:2",
                                "3:4",
                                "4:1",
                                "4:3",
                                "4:5",
                                "5:4",
                                "8:1",
                                "9:16",
                                "16:9",
                                "21:9"
                            ],
                            "description": "Image aspect ratio. Defaults to 1:1."
                        },
                        "image_size": {
                            "type": "string",
                            "enum": ["512", "1K", "2K", "4K"],
                            "description": "Output image size. Defaults to 1K."
                        }
                    },
                    "required": ["prompt"],
                    "additionalProperties": false
                }),
            },
        }
    }

    pub async fn run(&self, input: Value) -> ToolRunResult {
        match self.create(input).await {
            Ok(output) => output,
            Err(err) => ToolRunResult::err(err.to_string(), Vec::new()),
        }
    }

    async fn create(&self, input: Value) -> Result<ToolRunResult> {
        match self.image_provider {
            ImageProvider::GptImage2 => self.create_gpt_image(input).await,
            ImageProvider::NanoBanana2 => self.create_nano_banana(input).await,
            ImageProvider::NanoBanana3 => {
                let parsed: GoogleImageInput = serde_json::from_value(input)
                    .map_err(|err| anyhow::anyhow!("invalid create_image input: {err}"))?;
                self.create_google_image(parsed).await
            }
            ImageProvider::Custom => match &self.custom_provider {
                Some(cfg) => Ok(crate::media::run_tool(cfg, &self.workspace_root, input).await),
                None => bail!("Génération d'images : aucune API personnalisée d'images. Ajoutez-en une dans Réglages > REPL > Recherche web et images, ou choisissez GPT Image 2."),
            },
        }
    }

    async fn create_gpt_image(&self, input: Value) -> Result<ToolRunResult> {
        let parsed: GptImageInput = serde_json::from_value(input)
            .map_err(|err| anyhow::anyhow!("invalid create_image input: {err}"))?;
        let prompt = parsed.prompt.trim();
        if prompt.is_empty() {
            bail!("prompt is required");
        }

        let size = normalize_size(parsed.size.as_deref())?;
        let quality = "high";
        let n = parsed.n.unwrap_or(1);
        if !(1..=4).contains(&n) {
            bail!("n must be between 1 and 4");
        }
        let output_format = normalize_output_format(parsed.output_format.as_deref())?;
        let background = normalize_background(parsed.background.as_deref())?;
        let moderation = normalize_moderation(parsed.moderation.as_deref())?;

        // Clé API saisie d'abord, sauf si la case « Utiliser l'abonnement » est cochée
        // (d'office à la connexion de ChatGPT) ; sinon l'abonnement ChatGPT connecté ;
        // la variable OPENAI_API_KEY ne sert qu'à défaut d'abonnement.
        let api_key = match openai_compte::openai_route(
            self.openai_api_key.as_deref(),
            self.openai_auth_path.as_deref(),
            self.openai_image_use_subscription,
        ) {
            OpenAiRoute::ApiKey(key) => key,
            // Sans compte OpenAI, l'abonnement Google lié (Nano Banana 3).
            OpenAiRoute::None if self.google_provider().is_some() || self.gemini_web_route().is_some() => {
                return self
                    .create_google_image(GoogleImageInput {
                        prompt: prompt.to_string(),
                        aspect_ratio: Some(aspect_ratio_for_size(size).to_string()),
                        ..Default::default()
                    })
                    .await
            }
            OpenAiRoute::None => bail!("Génération d'images impossible : {}", openai_compte::AUCUN_COMPTE_OPENAI),
            OpenAiRoute::Subscription(credential) => return self
                .create_gpt_image_with_subscription(
                    credential,
                    prompt,
                    size,
                    quality,
                    n,
                    output_format,
                    background,
                    moderation,
                )
                .await,
        };

        let mut body = Map::new();
        body.insert("model".into(), json!(GPT_IMAGE_MODEL));
        body.insert("prompt".into(), json!(prompt));
        body.insert("size".into(), json!(size));
        body.insert("quality".into(), json!(quality));
        body.insert("n".into(), json!(n));
        body.insert("output_format".into(), json!(output_format));
        if let Some(background) = background {
            body.insert("background".into(), json!(background));
        }
        if let Some(moderation) = moderation {
            body.insert("moderation".into(), json!(moderation));
        }
        let response = self
            .http
            .post(&self.openai_images_url)
            .header(AUTHORIZATION, format!("Bearer {api_key}"))
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "application/json")
            .json(&Value::Object(body))
            .send()
            .await
            .context("OpenAI image request failed")?;

        let status = response.status();
        let request_id = response
            .headers()
            .get("x-request-id")
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let text = response
            .text()
            .await
            .context("unable to read OpenAI image response")?;
        if !status.is_success() {
            bail!(
                "{}",
                format_openai_error(status, request_id.as_deref(), &text)
            );
        }

        let payload: ImageGenerationResponse =
            serde_json::from_str(&text).context("invalid OpenAI image response")?;
        let mut file_changes = Vec::new();
        let _write_permit = self.acquire_write_permit().await?;
        let images = payload
            .data
            .iter()
            .enumerate()
            .map(|(idx, item)| {
                let data = item.b64_json.as_deref().ok_or_else(|| {
                    anyhow::anyhow!("image {} did not include base64 data", idx + 1)
                })?;
                let bytes = decode_image(data, idx + 1)?;
                let image_format = image_format_for_bytes_or_output_format(&bytes, output_format);
                let relative_path = self.save_image(&bytes, image_format.extension, idx)?;
                file_changes.push(FileChange {
                    relative_path: relative_path.clone(),
                    kind: FileChangeKind::Added,
                    summary: format!("Added generated image ({} bytes)", bytes.len()),
                    binary: true,
                    added_lines: 0,
                    removed_lines: 0,
                    truncated: false,
                    lines: Vec::new(),
                });
                Ok(ToolRunImage {
                    media_type: image_format.media_type.to_string(),
                    data: String::new(),
                    path: Some(
                        self.workspace_root
                            .join(&relative_path)
                            .display()
                            .to_string(),
                    ),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if images.is_empty() {
            bail!("OpenAI returned no images");
        }

        let mut output = format!(
            "model: {GPT_IMAGE_MODEL}\nimages: {}\nsize: {size}\nquality: {quality}\nformat: {output_format}",
            images.len()
        );
        if let Some(request_id) = request_id {
            output.push_str(&format!("\nrequest_id: {request_id}"));
        }
        output.push_str("\nsaved:");
        for image in &images {
            if let Some(path) = &image.path {
                match PathBuf::from(path).strip_prefix(&self.workspace_root) {
                    Ok(relative) => output.push_str(&format!("\n- {}", relative.display())),
                    Err(_) => output.push_str(&format!("\n- {path}")),
                }
            }
        }
        let revised_prompts = payload
            .data
            .iter()
            .filter_map(|item| item.revised_prompt.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        if !revised_prompts.is_empty() {
            output.push_str("\n\nrevised_prompt:\n");
            output.push_str(&revised_prompts.join("\n\n---\n\n"));
        }
        output.push_str("\n\n[Image jointe en visuel.]");

        // Images des données de l'appli : pas un changement du projet.
        file_changes.retain(|c| !std::path::Path::new(&c.relative_path).is_absolute());
        Ok(ToolRunResult::ok_with_images(output, images, file_changes))
    }

    async fn create_gpt_image_with_subscription(
        &self,
        credential: Credential,
        prompt: &str,
        size: &str,
        quality: &str,
        n: u8,
        output_format: &str,
        background: Option<&str>,
        moderation: Option<&str>,
    ) -> Result<ToolRunResult> {
        let bearer = credential.bearer(&self.http).await?;
        if !bearer.is_oauth {
            bail!(
                "OpenAI subscription image generation requires OpenAI OAuth. Connect OpenAI in Settings > Providers."
            );
        }

        let mut generated = Vec::new();
        for _ in 0..n {
            let mut images = self
                .request_subscription_image(
                    &bearer.token,
                    bearer.account_id.as_deref(),
                    prompt,
                    size,
                    quality,
                    output_format,
                    background,
                    moderation,
                )
                .await?;
            generated.append(&mut images);
            if generated.len() >= n as usize {
                break;
            }
        }
        generated.truncate(n as usize);

        let mut file_changes = Vec::new();
        let _write_permit = self.acquire_write_permit().await?;
        let images = generated
            .iter()
            .enumerate()
            .map(|(idx, item)| {
                let bytes = decode_image(&item.b64_json, idx + 1)?;
                let image_format = image_format_for_bytes_or_output_format(&bytes, output_format);
                let relative_path = self.save_image(&bytes, image_format.extension, idx)?;
                file_changes.push(FileChange {
                    relative_path: relative_path.clone(),
                    kind: FileChangeKind::Added,
                    summary: format!("Added generated image ({} bytes)", bytes.len()),
                    binary: true,
                    added_lines: 0,
                    removed_lines: 0,
                    truncated: false,
                    lines: Vec::new(),
                });
                Ok(ToolRunImage {
                    media_type: image_format.media_type.to_string(),
                    data: String::new(),
                    path: Some(
                        self.workspace_root
                            .join(&relative_path)
                            .display()
                            .to_string(),
                    ),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if images.is_empty() {
            bail!("OpenAI subscription returned no images");
        }

        let mut output = format!(
            "model: {GPT_IMAGE_MODEL}\nsource: OpenAI subscription\nimages: {}\nsize: {size}\nquality: {quality}\nformat: {output_format}",
            images.len()
        );
        let request_ids = generated
            .iter()
            .filter_map(|item| item.request_id.as_deref())
            .collect::<Vec<_>>();
        if !request_ids.is_empty() {
            output.push_str("\nrequest_id:");
            for request_id in request_ids {
                output.push_str(&format!("\n- {request_id}"));
            }
        }
        output.push_str("\nsaved:");
        for image in &images {
            if let Some(path) = &image.path {
                match PathBuf::from(path).strip_prefix(&self.workspace_root) {
                    Ok(relative) => output.push_str(&format!("\n- {}", relative.display())),
                    Err(_) => output.push_str(&format!("\n- {path}")),
                }
            }
        }
        let revised_prompts = generated
            .iter()
            .filter_map(|item| item.revised_prompt.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        if !revised_prompts.is_empty() {
            output.push_str("\n\nrevised_prompt:\n");
            output.push_str(&revised_prompts.join("\n\n---\n\n"));
        }
        output.push_str("\n\n[Image jointe en visuel.]");

        // Images des données de l'appli : pas un changement du projet.
        file_changes.retain(|c| !std::path::Path::new(&c.relative_path).is_absolute());
        Ok(ToolRunResult::ok_with_images(output, images, file_changes))
    }

    async fn request_subscription_image(
        &self,
        access_token: &str,
        account_id: Option<&str>,
        prompt: &str,
        size: &str,
        quality: &str,
        output_format: &str,
        background: Option<&str>,
        moderation: Option<&str>,
    ) -> Result<Vec<SubscriptionImageItem>> {
        let mut image_tool = Map::new();
        image_tool.insert("type".into(), json!("image_generation"));
        image_tool.insert("action".into(), json!("generate"));
        image_tool.insert("output_format".into(), json!(output_format));
        image_tool.insert("quality".into(), json!(quality));
        if size != "auto" {
            image_tool.insert("size".into(), json!(size));
        }
        if let Some(background) = background {
            image_tool.insert("background".into(), json!(background));
        }
        if let Some(moderation) = moderation {
            image_tool.insert("moderation".into(), json!(moderation));
        }

        let body = json!({
            "model": OPENAI_RESPONSES_IMAGE_MODEL,
            "instructions": OPENAI_SUBSCRIPTION_IMAGE_INSTRUCTIONS,
            "input": [{
                "type": "message",
                "role": "user",
                "content": [{ "type": "input_text", "text": prompt }],
            }],
            "tools": [Value::Object(image_tool)],
            "tool_choice": "auto",
            "stream": true,
            "store": false,
        });

        let mut request = self
            .http
            .post(&self.chatgpt_url)
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .header("openai-beta", "responses=experimental")
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "text/event-stream");
        if let Some(account_id) = account_id {
            request = request.header("chatgpt-account-id", account_id);
        }

        let response = request
            .json(&body)
            .send()
            .await
            .context("OpenAI subscription image request failed")?;

        let status = response.status();
        let request_id = response
            .headers()
            .get("x-request-id")
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        if !status.is_success() {
            if let Some(message) = openai_compte::subscription_refused(status.as_u16()) {
                bail!("Génération d'images : {message}");
            }
            let text = response
                .text()
                .await
                .context("unable to read OpenAI subscription image response")?;
            bail!(
                "{}",
                format_openai_error(status, request_id.as_deref(), &text)
            );
        }

        let calls = collect_subscription_image_calls(response).await?;
        subscription_images_from_calls(calls, request_id)
    }

    async fn create_nano_banana(&self, input: Value) -> Result<ToolRunResult> {
        let parsed: NanoBananaInput = serde_json::from_value(input)
            .map_err(|err| anyhow::anyhow!("invalid create_image input: {err}"))?;
        let prompt = parsed.prompt.trim();
        if prompt.is_empty() {
            bail!("prompt is required");
        }

        let api_key = load_nano_banana_api_key(self.nano_banana_api_key.as_deref())?;
        let aspect_ratio = normalize_aspect_ratio(parsed.aspect_ratio.as_deref())?;
        let image_size = normalize_image_size(parsed.image_size.as_deref())?;

        let body = json!({
            "contents": [{
                "parts": [{ "text": prompt }]
            }],
            "generationConfig": {
                "responseModalities": ["IMAGE"],
                "imageConfig": {
                    "aspectRatio": aspect_ratio,
                    "imageSize": image_size
                },
                "thinkingConfig": {
                    "thinkingLevel": "High",
                    "includeThoughts": false
                }
            }
        });
        let response = self
            .http
            .post(NANO_BANANA_URL)
            .header("x-goog-api-key", api_key)
            .header(CONTENT_TYPE, "application/json")
            .header(ACCEPT, "application/json")
            .json(&body)
            .send()
            .await
            .context("Nano Banana 2 image request failed")?;

        let status = response.status();
        let request_id = response
            .headers()
            .get("x-goog-request-id")
            .or_else(|| response.headers().get("x-request-id"))
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let text = response
            .text()
            .await
            .context("unable to read Nano Banana 2 image response")?;
        if !status.is_success() {
            bail!(
                "{}",
                format_gemini_error(status, request_id.as_deref(), &text)
            );
        }

        let payload: GeminiGenerateResponse =
            serde_json::from_str(&text).context("invalid Nano Banana 2 image response")?;
        let parts = payload
            .candidates
            .iter()
            .filter_map(|candidate| candidate.content.as_ref())
            .flat_map(|content| content.parts.iter())
            .filter(|part| !part.thought)
            .collect::<Vec<_>>();
        let notes = parts
            .iter()
            .filter_map(|part| part.text.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>();
        let image_parts = parts
            .iter()
            .filter_map(|part| part.inline_data.as_ref())
            .collect::<Vec<_>>();

        let mut file_changes = Vec::new();
        let _write_permit = self.acquire_write_permit().await?;
        let images = image_parts
            .iter()
            .enumerate()
            .map(|(idx, item)| {
                let bytes = decode_image(&item.data, idx + 1)?;
                let image_format = image_format_for_bytes_or_media_type(&bytes, &item.mime_type);
                let relative_path = self.save_image(&bytes, image_format.extension, idx)?;
                file_changes.push(FileChange {
                    relative_path: relative_path.clone(),
                    kind: FileChangeKind::Added,
                    summary: format!("Added generated image ({} bytes)", bytes.len()),
                    binary: true,
                    added_lines: 0,
                    removed_lines: 0,
                    truncated: false,
                    lines: Vec::new(),
                });
                Ok(ToolRunImage {
                    media_type: image_format.media_type.to_string(),
                    data: String::new(),
                    path: Some(
                        self.workspace_root
                            .join(&relative_path)
                            .display()
                            .to_string(),
                    ),
                })
            })
            .collect::<Result<Vec<_>>>()?;
        if images.is_empty() {
            bail!("Nano Banana 2 returned no images");
        }

        let mut output = format!(
            "model: {NANO_BANANA_MODEL}\nimages: {}\naspect_ratio: {aspect_ratio}\nimage_size: {image_size}\nthinking_level: high",
            images.len()
        );
        if let Some(request_id) = request_id {
            output.push_str(&format!("\nrequest_id: {request_id}"));
        }
        output.push_str("\nsaved:");
        for image in &images {
            if let Some(path) = &image.path {
                match PathBuf::from(path).strip_prefix(&self.workspace_root) {
                    Ok(relative) => output.push_str(&format!("\n- {}", relative.display())),
                    Err(_) => output.push_str(&format!("\n- {path}")),
                }
            }
        }
        if !notes.is_empty() {
            output.push_str("\n\nnotes:\n");
            output.push_str(&notes.join("\n\n---\n\n"));
        }
        output.push_str("\n\n[Image jointe en visuel.]");

        // Images des données de l'appli : pas un changement du projet.
        file_changes.retain(|c| !std::path::Path::new(&c.relative_path).is_absolute());
        Ok(ToolRunResult::ok_with_images(output, images, file_changes))
    }

    /// Nano Banana 3 par l'abonnement Google lié (aucune clé).
    async fn create_google_image(&self, input: GoogleImageInput) -> Result<ToolRunResult> {
        let prompt = input.prompt.trim().to_string();
        if prompt.is_empty() {
            bail!("prompt is required");
        }
        // Deux routes de l'abonnement Google, dans l'ordre : Antigravity
        // (compte Google lié), puis l'app Gemini (profil dédié, Réglages > Gemini (app web)).
        let antigravity = self.google_provider();
        let web = self.gemini_web_route();
        if antigravity.is_none() && web.is_none() {
            bail!("Génération d'images impossible : {GOOGLE_A_CONNECTER}");
        }
        let mut references = Vec::new();
        for path in &input.reference_images {
            let full = if std::path::Path::new(path).is_absolute() {
                PathBuf::from(path)
            } else {
                self.workspace_root.join(path)
            };
            let data = fs::read(&full).with_context(|| format!("image de référence illisible : {}", full.display()))?;
            let mime_type = detect_image_media_type(&data)
                .map(str::to_string)
                .unwrap_or_else(|| "image/png".into());
            let file_name = full.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            references.push((mime_type, data, file_name));
        }
        let aspect_ratio = input.aspect_ratio.clone().unwrap_or_else(|| "1:1".into());
        let edition = !references.is_empty();

        let mut antigravity_error = None;
        if let Some(provider) = antigravity {
            let request = axecode_google::ImageRequest {
                prompt: prompt.clone(),
                model: input.model.clone(),
                aspect_ratio: input.aspect_ratio.clone(),
                image_size: input.image_size.clone(),
                references: references
                    .iter()
                    .map(|(mime_type, data, _)| axecode_google::InlineImage { mime_type: mime_type.clone(), data: data.clone() })
                    .collect(),
            };
            match provider.generate_image(request).await {
                Ok(result) => {
                    let images = result.images.into_iter().map(|item| (item.mime_type, item.data)).collect();
                    return self
                        .google_images_output(&result.model, "Google subscription", images, &aspect_ratio, edition, result.notes)
                        .await;
                }
                Err(err) => antigravity_error = Some(err.to_string()),
            }
        }
        let Some(web) = web else {
            bail!(
                "Nano Banana (abonnement Google) : {}. Connectez Gemini (app web) dans Réglages > Fournisseurs pour créer les images par l'app Gemini.",
                antigravity_error.unwrap_or_default()
            );
        };
        let request = axecode_gemini_web::WebImageRequest {
            prompt,
            aspect_ratio: input.aspect_ratio.clone(),
            references: references
                .into_iter()
                .map(|(media_type, data, file_name)| axecode_gemini_web::WebImageInput { media_type, data, file_name })
                .collect(),
            model: None,
        };
        match web.generate(request).await {
            Ok(result) => {
                let mut notes = Vec::new();
                if let Some(err) = &antigravity_error {
                    notes.push(format!("Antigravity indisponible pour les images ({err}) : image créée par l'app Gemini."));
                }
                if !result.text.trim().is_empty() {
                    notes.push(result.text.clone());
                }
                let sizes: Vec<&str> = result.images.iter().map(|image| image.size).collect();
                notes.push(format!("taille téléchargée : {}", sizes.join(", ")));
                let model = format!("Nano Banana (app Gemini, {})", result.model);
                let images = result.images.into_iter().map(|image| (image.media_type, image.data)).collect();
                self.google_images_output(&model, "Google subscription (Gemini app)", images, &aspect_ratio, edition, notes)
                    .await
            }
            Err(err) => match antigravity_error {
                Some(first) => bail!("Nano Banana (abonnement Google) : Antigravity : {first} ; app Gemini : {err}"),
                None => bail!("Nano Banana (app Gemini) : {err}"),
            },
        }
    }

    /// Images de l'abonnement Google enregistrées et décrites au modèle.
    async fn google_images_output(
        &self,
        model: &str,
        source: &str,
        items: Vec<(String, Vec<u8>)>,
        aspect_ratio: &str,
        edition: bool,
        notes: Vec<String>,
    ) -> Result<ToolRunResult> {
        let mut file_changes = Vec::new();
        let _write_permit = self.acquire_write_permit().await?;
        let mut images = Vec::new();
        for (idx, (mime_type, data)) in items.iter().enumerate() {
            let image_format = image_format_for_bytes_or_media_type(data, mime_type);
            let relative_path = self.save_image(data, image_format.extension, idx)?;
            file_changes.push(FileChange {
                relative_path: relative_path.clone(),
                kind: FileChangeKind::Added,
                summary: format!("Added generated image ({} bytes)", data.len()),
                binary: true,
                added_lines: 0,
                removed_lines: 0,
                truncated: false,
                lines: Vec::new(),
            });
            images.push(ToolRunImage {
                media_type: image_format.media_type.to_string(),
                data: String::new(),
                path: Some(self.workspace_root.join(&relative_path).display().to_string()),
            });
        }
        let mut output = format!(
            "model: {model}\nsource: {source}\nimages: {}\naspect_ratio: {aspect_ratio}",
            images.len()
        );
        if edition {
            output.push_str("\nedit: reference images sent");
        }
        output.push_str("\nsaved:");
        for image in &images {
            if let Some(path) = &image.path {
                match PathBuf::from(path).strip_prefix(&self.workspace_root) {
                    Ok(relative) => output.push_str(&format!("\n- {}", relative.display())),
                    Err(_) => output.push_str(&format!("\n- {path}")),
                }
            }
        }
        if !notes.is_empty() {
            output.push_str("\n\nnotes:\n");
            output.push_str(&notes.join("\n\n---\n\n"));
        }
        output.push_str("\n\n[Image jointe en visuel.]");
        file_changes.retain(|c| !std::path::Path::new(&c.relative_path).is_absolute());
        Ok(ToolRunResult::ok_with_images(output, images, file_changes))
    }

    fn save_image(&self, bytes: &[u8], extension: &str, idx: usize) -> Result<String> {
        // Jamais dans le projet : données de l'appli, par projet. Avec
        // `images.generate(path=...)`, le fichier est ensuite DÉPLACÉ au chemin
        // demandé (repl::host::place_generated_images).
        let dir = axecode_harness::project_data_dir(&self.workspace_root).join("images");
        fs::create_dir_all(&dir).with_context(|| format!("unable to create {}", dir.display()))?;
        let name = format!("{}-{}.{}", now_ms(), idx + 1, extension);
        let path = dir.join(name);
        fs::write(&path, bytes).context("unable to save generated image")?;
        Ok(path.display().to_string())
    }

    async fn acquire_write_permit(&self) -> Result<Option<OwnedSemaphorePermit>> {
        let Some(write_lock) = &self.write_lock else {
            return Ok(None);
        };
        write_lock
            .clone()
            .acquire_owned()
            .await
            .map(Some)
            .map_err(|_| anyhow::anyhow!("workspace write lock is closed"))
    }
}

#[derive(Debug, Deserialize)]
struct GptImageInput {
    prompt: String,
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    n: Option<u8>,
    #[serde(default)]
    output_format: Option<String>,
    #[serde(default)]
    background: Option<String>,
    #[serde(default)]
    moderation: Option<String>,
}

/// Entrée de Nano Banana 3 (abonnement Google).
#[derive(Debug, Default, Deserialize)]
struct GoogleImageInput {
    prompt: String,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    image_size: Option<String>,
    /// Images à modifier ou de référence (chemins).
    #[serde(default, alias = "images", alias = "reference_image")]
    reference_images: Vec<String>,
}

/// Dire quoi connecter quand aucun compte Google n'est lié.
/// La route de l'app Gemini d'abord (c'est elle qui crée les images de l'offre).
pub const GOOGLE_A_CONNECTER: &str =
    "aucun accès Google connecté. Connectez Gemini (app web) dans Réglages > Fournisseurs (images Nano Banana de l'abonnement Google AI), ou Google dans Réglages > Fournisseurs > Google.";

/// Un compte Google est-il lié (Réglages > Fournisseurs) ?
pub fn google_subscription_linked() -> bool {
    axecode_google::load_default_auth_status().map(|s| s.connected).unwrap_or(false)
}

/// Taille GPT Image → format Nano Banana.
fn aspect_ratio_for_size(size: &str) -> &'static str {
    match size {
        "1024x1536" => "2:3",
        "1536x1024" => "3:2",
        "3840x2160" => "16:9",
        _ => "1:1",
    }
}

#[derive(Debug, Deserialize)]
struct NanoBananaInput {
    prompt: String,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    image_size: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ImageGenerationResponse {
    data: Vec<ImageGenerationItem>,
}

#[derive(Debug, Deserialize)]
struct ImageGenerationItem {
    #[serde(default)]
    b64_json: Option<String>,
    #[serde(default)]
    revised_prompt: Option<String>,
}

struct SubscriptionImageItem {
    b64_json: String,
    revised_prompt: Option<String>,
    request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeminiGenerateResponse {
    #[serde(default)]
    candidates: Vec<GeminiCandidate>,
}

#[derive(Debug, Deserialize)]
struct GeminiCandidate {
    #[serde(default)]
    content: Option<GeminiContent>,
}

#[derive(Debug, Deserialize)]
struct GeminiContent {
    #[serde(default)]
    parts: Vec<GeminiPart>,
}

#[derive(Debug, Deserialize)]
struct GeminiPart {
    #[serde(default)]
    text: Option<String>,
    #[serde(default, rename = "inlineData", alias = "inline_data")]
    inline_data: Option<GeminiInlineData>,
    #[serde(default)]
    thought: bool,
}

#[derive(Debug, Deserialize)]
struct GeminiInlineData {
    #[serde(rename = "mimeType", alias = "mime_type")]
    mime_type: String,
    data: String,
}

#[derive(Debug, Deserialize)]
struct OpenAiErrorEnvelope {
    error: OpenAiError,
}

#[derive(Debug, Deserialize)]
struct OpenAiError {
    message: String,
    #[serde(rename = "type")]
    kind: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GeminiErrorEnvelope {
    error: GeminiError,
}

#[derive(Debug, Deserialize)]
struct GeminiError {
    message: String,
    status: Option<String>,
    code: Option<u16>,
}

fn normalize_configured_key(key: Option<String>) -> Option<String> {
    key.map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
}

fn load_nano_banana_api_key(configured: Option<&str>) -> Result<String> {
    configured
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string)
        .or_else(|| {
            env::var("GEMINI_API_KEY")
                .ok()
                .map(|key| key.trim().to_string())
        })
        .or_else(|| {
            env::var("GOOGLE_API_KEY")
                .ok()
                .map(|key| key.trim().to_string())
        })
        .filter(|key| !key.is_empty())
        .ok_or_else(|| {
            anyhow::anyhow!(
                "Nano Banana 2 API key is missing. Add it in Settings > Tools before using create_image."
            )
        })
}

fn normalize_size(raw: Option<&str>) -> Result<&'static str> {
    match raw.unwrap_or("auto").trim().to_ascii_lowercase().as_str() {
        "" | "auto" => Ok("auto"),
        "1024x1024" | "square" => Ok("1024x1024"),
        "1024x1536" | "portrait" => Ok("1024x1536"),
        "1536x1024" | "landscape" => Ok("1536x1024"),
        "2560x1440" | "2k" => Ok("2560x1440"),
        "3840x2160" | "4k" => Ok("3840x2160"),
        other => bail!(
            "unsupported size `{other}`; use auto, 1024x1024, 1024x1536, 1536x1024, 2560x1440, or 3840x2160"
        ),
    }
}

fn normalize_output_format(raw: Option<&str>) -> Result<&'static str> {
    match raw.unwrap_or("png").trim().to_ascii_lowercase().as_str() {
        "" | "png" => Ok("png"),
        "jpg" | "jpeg" => Ok("jpeg"),
        "webp" => Ok("webp"),
        other => bail!("unsupported output_format `{other}`; use png, jpeg, or webp"),
    }
}

fn normalize_background(raw: Option<&str>) -> Result<Option<&'static str>> {
    match raw.unwrap_or("auto").trim().to_ascii_lowercase().as_str() {
        "" | "auto" => Ok(None),
        "opaque" => Ok(Some("opaque")),
        "transparent" => {
            bail!("gpt-image-2 does not support transparent backgrounds; use opaque or auto")
        }
        other => bail!("unsupported background `{other}`; use auto or opaque"),
    }
}

fn normalize_moderation(raw: Option<&str>) -> Result<Option<&'static str>> {
    match raw.unwrap_or("low").trim().to_ascii_lowercase().as_str() {
        "" | "low" => Ok(Some("low")),
        "auto" => Ok(None),
        other => bail!("unsupported moderation `{other}`; use auto or low"),
    }
}

fn normalize_aspect_ratio(raw: Option<&str>) -> Result<&'static str> {
    match raw.unwrap_or("1:1").trim() {
        "" | "1:1" => Ok("1:1"),
        "1:4" => Ok("1:4"),
        "1:8" => Ok("1:8"),
        "2:3" => Ok("2:3"),
        "3:2" => Ok("3:2"),
        "3:4" => Ok("3:4"),
        "4:1" => Ok("4:1"),
        "4:3" => Ok("4:3"),
        "4:5" => Ok("4:5"),
        "5:4" => Ok("5:4"),
        "8:1" => Ok("8:1"),
        "9:16" => Ok("9:16"),
        "16:9" => Ok("16:9"),
        "21:9" => Ok("21:9"),
        other => bail!(
            "unsupported aspect_ratio `{other}`; use 1:1, 1:4, 1:8, 2:3, 3:2, 3:4, 4:1, 4:3, 4:5, 5:4, 8:1, 9:16, 16:9, or 21:9"
        ),
    }
}

fn normalize_image_size(raw: Option<&str>) -> Result<&'static str> {
    match raw.unwrap_or("1K").trim() {
        "" | "1K" => Ok("1K"),
        "512" => Ok("512"),
        "2K" => Ok("2K"),
        "4K" => Ok("4K"),
        other => bail!("unsupported image_size `{other}`; use 512, 1K, 2K, or 4K"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ImageFormat {
    media_type: &'static str,
    extension: &'static str,
}

fn image_format_for_output_format(output_format: &str) -> ImageFormat {
    match output_format {
        "jpeg" => ImageFormat {
            media_type: "image/jpeg",
            extension: "jpg",
        },
        "webp" => ImageFormat {
            media_type: "image/webp",
            extension: "webp",
        },
        _ => ImageFormat {
            media_type: "image/png",
            extension: "png",
        },
    }
}

fn image_format_for_media_type(raw: &str) -> ImageFormat {
    match raw
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/jpeg" | "image/jpg" => ImageFormat {
            media_type: "image/jpeg",
            extension: "jpg",
        },
        "image/gif" => ImageFormat {
            media_type: "image/gif",
            extension: "gif",
        },
        "image/webp" => ImageFormat {
            media_type: "image/webp",
            extension: "webp",
        },
        _ => ImageFormat {
            media_type: "image/png",
            extension: "png",
        },
    }
}

fn image_format_for_bytes_or_output_format(bytes: &[u8], output_format: &str) -> ImageFormat {
    image_format_from_bytes(bytes).unwrap_or_else(|| image_format_for_output_format(output_format))
}

fn image_format_for_bytes_or_media_type(bytes: &[u8], media_type: &str) -> ImageFormat {
    image_format_from_bytes(bytes).unwrap_or_else(|| image_format_for_media_type(media_type))
}

fn image_format_from_bytes(bytes: &[u8]) -> Option<ImageFormat> {
    let media_type = detect_image_media_type(bytes)?;
    Some(image_format_for_media_type(media_type))
}

fn decode_image(data: &str, idx: usize) -> Result<Vec<u8>> {
    BASE64_STANDARD
        .decode(data)
        .with_context(|| format!("image {idx} returned invalid base64"))
}

fn subscription_images_from_calls(
    calls: Vec<Value>,
    request_id: Option<String>,
) -> Result<Vec<SubscriptionImageItem>> {
    let raw_calls = calls.clone();
    let images = calls
        .into_iter()
        .filter_map(|item| {
            let b64_json = item
                .get("result")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())?
                .to_string();
            let revised_prompt = item
                .get("revised_prompt")
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(SubscriptionImageItem {
                b64_json,
                revised_prompt,
                request_id: request_id.clone(),
            })
        })
        .collect::<Vec<_>>();
    if images.is_empty() {
        if raw_calls.is_empty() {
            bail!(
                "OpenAI subscription returned no image_generation_call (the backend may not support the image_generation tool for this account/model)"
            );
        }
        let summary = raw_calls
            .iter()
            .map(|item| {
                let status = item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("<missing>");
                let result_kind = match item.get("result") {
                    None => "no-result",
                    Some(Value::String(_)) => "result:string",
                    Some(Value::Null) => "result:null",
                    Some(Value::Object(_)) => "result:object",
                    Some(Value::Array(_)) => "result:array",
                    Some(_) => "result:other",
                };
                format!("status={status},{result_kind}")
            })
            .collect::<Vec<_>>()
            .join("; ");
        bail!(
            "OpenAI subscription returned {} image_generation_call(s) but no usable result ({summary})",
            raw_calls.len(),
        );
    }
    Ok(images)
}

async fn collect_subscription_image_calls(response: reqwest::Response) -> Result<Vec<Value>> {
    let mut stream = response.bytes_stream().eventsource();
    let mut calls = Vec::new();
    let mut last_error: Option<String> = None;
    let mut completed = false;
    while let Some(event) = stream.next().await {
        let event =
            event.map_err(|err| anyhow::anyhow!("OpenAI subscription image SSE error: {err}"))?;
        let data = event.data.trim();
        if data.is_empty() || data == "[DONE]" {
            continue;
        }
        let value: Value = match serde_json::from_str(data) {
            Ok(value) => value,
            Err(_) => continue,
        };
        match value.get("type").and_then(Value::as_str) {
            Some("response.output_item.done") => {
                if let Some(item) = value.get("item") {
                    if item.get("type").and_then(Value::as_str) == Some("image_generation_call") {
                        calls.push(item.clone());
                    }
                }
            }
            Some("response.completed") => {
                if calls.is_empty() {
                    if let Some(output) = value
                        .get("response")
                        .and_then(|response| response.get("output"))
                        .and_then(Value::as_array)
                    {
                        for item in output {
                            if item.get("type").and_then(Value::as_str)
                                == Some("image_generation_call")
                            {
                                calls.push(item.clone());
                            }
                        }
                    }
                }
                completed = true;
                break;
            }
            Some("response.failed" | "response.incomplete") => {
                last_error = value
                    .get("response")
                    .and_then(|response| response.get("error"))
                    .and_then(|error| error.get("message"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                break;
            }
            _ => {}
        }
    }
    if !completed && last_error.is_none() && calls.is_empty() {
        bail!("OpenAI subscription image stream ended before completion");
    }
    if let Some(message) = last_error {
        bail!(message);
    }
    Ok(calls)
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- compte OpenAI par défaut des images ----

    const PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

    fn cle_env_absente() -> bool {
        env::var("OPENAI_API_KEY").map(|k| k.trim().is_empty()).unwrap_or(true)
    }

    fn espace() -> PathBuf {
        let ws = std::env::temp_dir().join(format!("axecode-img-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&ws).unwrap();
        ws
    }

    fn nettoyer(out: &ToolRunResult, ws: &PathBuf) {
        for image in &out.images {
            if let Some(p) = &image.path {
                let _ = fs::remove_file(p);
            }
        }
        let _ = fs::remove_dir_all(ws);
    }

    #[tokio::test]
    async fn images_use_the_chatgpt_subscription_without_api_key() {
        if !cle_env_absente() {
            return;
        }
        use crate::faux_http::{compte_chatgpt, lancer, Reponse};
        let dir = tempfile::tempdir().unwrap();
        let serveur = lancer(|_, _| {
            Reponse::sse(&[
                json!({"type": "response.output_item.done", "item": {"type": "image_generation_call", "status": "completed", "result": PNG_B64}}),
                json!({"type": "response.completed", "response": {"output": []}}),
            ])
        })
        .await;
        let ws = espace();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::GptImage2, false, None, None)
            .with_test_endpoints(compte_chatgpt(dir.path()), format!("{}/img", serveur.base), format!("{}/codex", serveur.base));
        let out = tool.run(json!({"prompt": "un carré rouge"})).await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("source: OpenAI subscription"), "{}", out.content);
        let reqs = serveur.requetes();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].path, "/codex");
        assert_eq!(reqs[0].header("authorization"), Some("Bearer jeton-test"));
        nettoyer(&out, &ws);
    }

    #[tokio::test]
    async fn a_revoked_chatgpt_login_says_to_reconnect() {
        if !cle_env_absente() {
            return;
        }
        use crate::faux_http::{compte_chatgpt, lancer, Reponse};
        let dir = tempfile::tempdir().unwrap();
        let serveur = lancer(|_, _| Reponse::status(401, r#"{"error":{"code":"token_revoked"}}"#)).await;
        let ws = espace();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::GptImage2, false, None, None)
            .with_test_endpoints(compte_chatgpt(dir.path()), format!("{}/img", serveur.base), format!("{}/codex", serveur.base));
        let out = tool.run(json!({"prompt": "x"})).await;
        assert!(out.is_error && out.content.contains("reconnectez ChatGPT"), "{}", out.content);
        let _ = fs::remove_dir_all(&ws);
    }

    #[tokio::test]
    async fn images_prefer_the_api_key_and_explain_what_to_connect() {
        if !cle_env_absente() {
            return;
        }
        use crate::faux_http::{compte_chatgpt, lancer, Reponse};
        let dir = tempfile::tempdir().unwrap();
        let serveur = lancer(|_, _| Reponse::json(json!({"data": [{"b64_json": PNG_B64}]}))).await;
        let ws = espace();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::GptImage2, false, Some("sk-test".into()), None)
            .with_test_endpoints(compte_chatgpt(dir.path()), format!("{}/img", serveur.base), format!("{}/codex", serveur.base));
        let out = tool.run(json!({"prompt": "un carré rouge"})).await;
        assert!(!out.is_error, "{}", out.content);
        let reqs = serveur.requetes();
        assert_eq!(reqs[0].path, "/img");
        assert_eq!(reqs[0].header("authorization"), Some("Bearer sk-test"));
        nettoyer(&out, &ws);

        let ws = espace();
        let sans = CreateImageTool::with_settings(&ws, ImageProvider::GptImage2, false, None, None)
            .with_test_endpoints(dir.path().join("absent.json"), format!("{}/img", serveur.base), format!("{}/codex", serveur.base));
        let out = sans.run(json!({"prompt": "un carré rouge"})).await;
        assert!(out.is_error);
        assert!(out.content.contains("Réglages > Fournisseurs > OpenAI") && out.content.contains("clé API OpenAI"), "{}", out.content);
        assert_eq!(serveur.requetes().len(), 1, "aucun appel sans compte");
        let _ = fs::remove_dir_all(&ws);
    }

    // Nano Banana 3 par l'abonnement Google (faux serveur, aucun appel réel).
    async fn faux_google(
        premier_refus: bool,
    ) -> (crate::faux_http::FauxServeur, Arc<axecode_google::GoogleProvider>) {
        use crate::faux_http::{lancer, Reponse};
        let serveur = lancer(move |req, _| {
            if req.path.ends_with(":fetchAvailableModels") {
                Reponse::json(json!({"imageGenerationModelIds": ["gemini-3.1-flash-image", "gemini-nano-banana-3"], "models": {}}))
            } else if req.path.ends_with(":writeTrajectoryAcls") {
                Reponse::json(json!({}))
            } else if premier_refus && req.body.contains("\"model\":\"gemini-nano-banana-3\"") {
                Reponse::status(500, r#"{"error":{"code":500,"message":"Internal error encountered.","status":"INTERNAL"}}"#)
            } else {
                Reponse::json(json!({"response": {"candidates": [{"content": {"parts": [
                    {"inlineData": {"mimeType": "image/png", "data": PNG_B64}}
                ]}, "finishReason": "STOP"}]}}))
            }
        })
        .await;
        let credential = axecode_google::auth::Credential::from_oauth_parts("jeton-google", "", i64::MAX / 2, None);
        let config = axecode_google::GoogleConfig { credential, base_url: format!("{}/v1internal", serveur.base) };
        let user = axecode_google::GoogleUserData { project_id: "aicode-consumers".into(), user_tier: None, user_tier_name: None };
        let provider = Arc::new(axecode_google::GoogleProvider::with_user_data(config, user).unwrap());
        (serveur, provider)
    }

    // 2e route : l'app Gemini (faux, aucun appel réel).
    #[derive(Debug)]
    struct FauxGeminiWeb {
        reponse: std::result::Result<Vec<u8>, String>,
        vus: std::sync::Mutex<Vec<axecode_gemini_web::WebImageRequest>>,
    }

    #[async_trait::async_trait]
    impl GeminiWebImages for FauxGeminiWeb {
        async fn generate(
            &self,
            request: axecode_gemini_web::WebImageRequest,
        ) -> axecode_core::Result<axecode_gemini_web::WebImageResult> {
            self.vus.lock().unwrap().push(request);
            match &self.reponse {
                Ok(data) => Ok(axecode_gemini_web::WebImageResult {
                    images: vec![axecode_gemini_web::WebImage { media_type: "image/png".into(), data: data.clone(), size: "full" }],
                    model: "3.1 Pro".into(),
                    text: "Voici votre image.".into(),
                }),
                Err(message) => Err(axecode_core::AppError::Provider(message.clone())),
            }
        }
    }

    fn faux_web(reponse: std::result::Result<Vec<u8>, String>) -> Arc<FauxGeminiWeb> {
        Arc::new(FauxGeminiWeb { reponse, vus: Default::default() })
    }

    fn png() -> Vec<u8> {
        BASE64_STANDARD.decode(PNG_B64).unwrap()
    }

    /// Antigravity refuse toutes les images (constat réel du 09/12/2026 : 429 / 500).
    async fn faux_google_epuise() -> (crate::faux_http::FauxServeur, Arc<axecode_google::GoogleProvider>) {
        use crate::faux_http::{lancer, Reponse};
        let serveur = lancer(move |req, _| {
            if req.path.ends_with(":fetchAvailableModels") {
                Reponse::json(json!({"imageGenerationModelIds": ["gemini-nano-banana-3"], "models": {}}))
            } else if req.path.ends_with(":writeTrajectoryAcls") {
                Reponse::json(json!({}))
            } else {
                Reponse::status(429, r#"{"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}"#)
            }
        })
        .await;
        let credential = axecode_google::auth::Credential::from_oauth_parts("jeton-google", "", i64::MAX / 2, None);
        let config = axecode_google::GoogleConfig { credential, base_url: format!("{}/v1internal", serveur.base) };
        let user = axecode_google::GoogleUserData { project_id: "aicode-consumers".into(), user_tier: None, user_tier_name: None };
        (serveur, Arc::new(axecode_google::GoogleProvider::with_user_data(config, user).unwrap()))
    }

    #[tokio::test]
    async fn antigravity_refused_then_gemini_app_draws_the_image() {
        let (_serveur, google) = faux_google_epuise().await;
        let web = faux_web(Ok(png()));
        let ws = espace();
        fs::write(ws.join("ref.png"), png()).unwrap();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(Some(google))
            .with_gemini_web(Some(web.clone()));
        let out = tool.run(json!({"prompt": "Rends le logo bleu", "aspect_ratio": "16:9", "reference_images": ["ref.png"]})).await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("source: Google subscription (Gemini app)"), "{}", out.content);
        assert!(out.content.contains("Antigravity indisponible"), "{}", out.content);
        assert_eq!(out.images.len(), 1);
        let vus = web.vus.lock().unwrap();
        assert_eq!(vus[0].aspect_ratio.as_deref(), Some("16:9"));
        assert_eq!(vus[0].references[0].file_name, "ref.png");
        assert_eq!(vus[0].references[0].media_type, "image/png");
        drop(vus);
        nettoyer(&out, &ws);
    }

    #[tokio::test]
    async fn gemini_app_alone_and_clear_messages_without_route() {
        let ws = espace();
        let seul = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(None)
            .with_gemini_web(Some(faux_web(Ok(png()))));
        let out = seul.run(json!({"prompt": "un chat roux"})).await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("model: Nano Banana (app Gemini, 3.1 Pro)"), "{}", out.content);
        nettoyer(&out, &ws);

        let ws = espace();
        let refus = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(None)
            .with_gemini_web(Some(faux_web(Err("Gemini web : pas d'image dans la réponse.".into()))));
        let err = refus.run(json!({"prompt": "un chat roux"})).await;
        assert!(err.is_error && err.content.contains("Nano Banana (app Gemini)"), "{}", err.content);

        let rien = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(None)
            .with_gemini_web(None);
        let err = rien.run(json!({"prompt": "x"})).await;
        assert!(err.is_error && err.content.contains("Connectez Gemini (app web) dans Réglages"), "{}", err.content);

        let (_serveur, google) = faux_google_epuise().await;
        let sans_web = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(Some(google))
            .with_gemini_web(None);
        let err = sans_web.run(json!({"prompt": "x"})).await;
        assert!(err.is_error && err.content.contains("Connectez Gemini (app web) dans Réglages"), "{}", err.content);
        let _ = fs::remove_dir_all(&ws);
    }

    #[tokio::test]
    async fn nano_banana_3_with_the_google_subscription() {
        let (serveur, google) = faux_google(false).await;
        let ws = espace();
        fs::write(ws.join("ref.png"), BASE64_STANDARD.decode(PNG_B64).unwrap()).unwrap();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(Some(google));
        let out = tool
            .run(json!({"prompt": "Rends le logo bleu", "aspect_ratio": "16:9", "reference_images": ["ref.png"]}))
            .await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("model: gemini-nano-banana-3"), "{}", out.content);
        assert!(out.content.contains("source: Google subscription"), "{}", out.content);
        assert_eq!(out.images.len(), 1);
        let reqs = serveur.requetes();
        let chemins: Vec<&str> = reqs.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(chemins, ["/v1internal:fetchAvailableModels", "/v1internal:writeTrajectoryAcls", "/v1internal:generateContent"]);
        assert_eq!(reqs[2].header("authorization"), Some("Bearer jeton-google"));
        let corps: Value = serde_json::from_str(&reqs[2].body).unwrap();
        assert_eq!(corps["requestType"], "image_gen");
        assert_eq!(corps["request"]["generationConfig"]["imageConfig"]["aspectRatio"], "16:9");
        assert_eq!(corps["request"]["contents"][0]["parts"][1]["inlineData"]["mimeType"], "image/png");
        let acl: Value = serde_json::from_str(&reqs[1].body).unwrap();
        assert!(corps["requestId"].as_str().unwrap().contains(acl["trajectoryId"].as_str().unwrap()));
        nettoyer(&out, &ws);
    }

    #[tokio::test]
    async fn another_image_model_of_the_plan_when_nano_banana_3_fails() {
        let (serveur, google) = faux_google(true).await;
        let ws = espace();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None)
            .with_google_provider(Some(google));
        let out = tool.run(json!({"prompt": "Un logo rouge en forme de C"})).await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("model: gemini-3.1-flash-image"), "{}", out.content);
        assert_eq!(serveur.requetes().iter().filter(|r| r.path.ends_with(":generateContent")).count(), 2);
        nettoyer(&out, &ws);
    }

    #[tokio::test]
    async fn without_openai_account_images_use_the_linked_google_account() {
        if !cle_env_absente() {
            return;
        }
        let (_serveur, google) = faux_google(false).await;
        let dir = tempfile::tempdir().unwrap();
        let ws = espace();
        let tool = CreateImageTool::with_settings(&ws, ImageProvider::GptImage2, false, None, None)
            .with_test_endpoints(dir.path().join("absent.json"), "http://127.0.0.1:9/img".into(), "http://127.0.0.1:9/codex".into())
            .with_google_provider(Some(google));
        let out = tool.run(json!({"prompt": "un carré rouge", "size": "1536x1024"})).await;
        assert!(!out.is_error, "{}", out.content);
        assert!(out.content.contains("source: Google subscription") && out.content.contains("aspect_ratio: 3:2"), "{}", out.content);
        let sans = CreateImageTool::with_settings(&ws, ImageProvider::NanoBanana3, false, None, None).with_google_provider(None);
        let err = sans.run(json!({"prompt": "x"})).await;
        assert!(err.is_error && err.content.contains("Réglages > Fournisseurs > Google"), "{}", err.content);
        nettoyer(&out, &ws);
    }

    #[test]
    fn saved_image_never_lands_in_the_project() {
        let ws = std::env::temp_dir().join(format!("axecode-img-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&ws).unwrap();
        let tool = CreateImageTool::new(&ws);
        let saved = PathBuf::from(tool.save_image(b"png", "png", 0).unwrap());
        assert!(saved.is_file());
        assert!(!saved.starts_with(&ws), "{}", saved.display());
        assert_eq!(fs::read_dir(&ws).unwrap().count(), 0, "rien dans le projet");
        let _ = fs::remove_file(&saved);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn generated_image_format_prefers_detected_png_over_requested_webp() {
        let format = image_format_for_bytes_or_output_format(b"\x89PNG\r\n\x1a\nrest", "webp");

        assert_eq!(format.media_type, "image/png");
        assert_eq!(format.extension, "png");
    }

    #[test]
    fn generated_image_format_prefers_detected_png_over_advertised_webp() {
        let format = image_format_for_bytes_or_media_type(b"\x89PNG\r\n\x1a\nrest", "image/webp");

        assert_eq!(format.media_type, "image/png");
        assert_eq!(format.extension, "png");
    }

    #[test]
    fn generated_image_format_prefers_detected_gif_over_requested_png() {
        let format = image_format_for_bytes_or_output_format(b"GIF89arest", "png");

        assert_eq!(format.media_type, "image/gif");
        assert_eq!(format.extension, "gif");
    }

    #[test]
    fn generated_image_format_falls_back_to_requested_format_when_unknown() {
        let format = image_format_for_bytes_or_output_format(b"not an image signature", "webp");

        assert_eq!(format.media_type, "image/webp");
        assert_eq!(format.extension, "webp");
    }
}

fn format_openai_error(status: StatusCode, request_id: Option<&str>, body: &str) -> String {
    let mut message = serde_json::from_str::<OpenAiErrorEnvelope>(body)
        .map(|payload| match payload.error.kind {
            Some(kind) => format!("{kind}: {}", payload.error.message),
            None => payload.error.message,
        })
        .unwrap_or_else(|_| body.trim().to_string());
    if message.is_empty() {
        message = status.to_string();
    }
    if let Some(request_id) = request_id {
        format!("OpenAI image request failed ({status}, request {request_id}): {message}")
    } else {
        format!("OpenAI image request failed ({status}): {message}")
    }
}

fn format_gemini_error(status: StatusCode, request_id: Option<&str>, body: &str) -> String {
    let mut message = serde_json::from_str::<GeminiErrorEnvelope>(body)
        .map(|payload| match (payload.error.status, payload.error.code) {
            (Some(kind), Some(code)) => format!("{kind} ({code}): {}", payload.error.message),
            (Some(kind), None) => format!("{kind}: {}", payload.error.message),
            (None, Some(code)) => format!("{code}: {}", payload.error.message),
            (None, None) => payload.error.message,
        })
        .unwrap_or_else(|_| body.trim().to_string());
    if message.is_empty() {
        message = status.to_string();
    }
    if let Some(request_id) = request_id {
        format!("Nano Banana 2 image request failed ({status}, request {request_id}): {message}")
    } else {
        format!("Nano Banana 2 image request failed ({status}): {message}")
    }
}
