use crate::*;

pub(super) fn model_with_optional_selection(
    current: &ModelRef,
    model: Option<ModelInput>,
    thinking: Option<ThinkingLevelInput>,
) -> ModelRef {
    let mut selected = match model {
        Some(model) => ModelRef::new(model.provider, model.name),
        None => current.clone(),
    };
    if let Some(thinking) = thinking {
        selected.effort = Some(thinking.into_effort());
    }
    selected
}

pub(super) fn provider_registry_snapshot(
    state: &DesktopState,
) -> std::result::Result<HashMap<String, Arc<dyn Provider>>, String> {
    state
        .providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())
        .map(|providers| {
            providers
                .iter()
                .map(|(id, provider)| (id.clone(), custom_providers::with_overrides(provider.clone()))) // providers
                .collect()
        })
}

pub(super) fn provider_from_registry(
    state: &DesktopState,
    provider_id: &str,
) -> std::result::Result<Arc<dyn Provider>, String> {
    state
        .providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .get(provider_id)
        .cloned()
        .map(custom_providers::with_overrides) // providers
        .ok_or_else(|| format!("provider `{provider_id}` is not configured or missing credentials"))
}

#[tauri::command]
pub(super) async fn list_configured_model_providers(
    state: State<'_, DesktopState>,
) -> std::result::Result<Vec<String>, String> {
    // Les comptes d'abonnement suivent la source unique (comptes.rs) : un
    // compte refusé n'a plus de modèles, un compte redevenu utilisable les retrouve sans redémarrage.
    crate::comptes::synchroniser_partage(&state.providers, &[]);
    let mut providers = state
        .providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    providers.sort();
    Ok(providers)
}

pub(super) fn install_google_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    let provider = GoogleProvider::from_default_sources().map_err(error_to_string)?;
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .insert("google".into(), Arc::new(provider) as Arc<dyn Provider>);
    Ok(())
}

pub(super) fn install_kimi_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    let provider = KimiProvider::from_default_sources().map_err(error_to_string)?;
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .insert("kimi".into(), Arc::new(provider) as Arc<dyn Provider>);
    Ok(())
}

pub(super) fn install_openrouter_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
    models: &[OpenRouterModelRecord],
) -> std::result::Result<(), String> {
    let provider = OpenRouterProvider::from_default_sources(openrouter_capabilities(models))
        .map_err(error_to_string)?;
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .insert(
            OPENROUTER_PROVIDER_ID.into(),
            Arc::new(provider) as Arc<dyn Provider>,
        );
    Ok(())
}

pub(super) fn openrouter_capabilities(models: &[OpenRouterModelRecord]) -> Vec<ModelCapabilities> {
    models
        .iter()
        .map(|model| {
            axecode_openrouter::capabilities_from_parts(
                &model.id,
                model.context_window,
                model.max_output_tokens,
                model.supports_images,
                model.supports_thinking,
                model.supports_tools,
            )
        })
        .collect()
}

pub(super) fn default_openrouter_model_ref(model: &OpenRouterModelRecord) -> ModelRef {
    let mut model_ref = ModelRef::new(OPENROUTER_PROVIDER_ID, model.id.clone());
    model_ref.effort = Some(if model.supports_thinking {
        Effort::Medium
    } else {
        Effort::None
    });
    model_ref
}

pub(super) fn remove_openai_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .remove("openai");
    Ok(())
}

pub(super) fn remove_anthropic_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .remove("anthropic");
    Ok(())
}

pub(super) fn remove_google_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .remove("google");
    Ok(())
}

pub(super) fn remove_kimi_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .remove("kimi");
    Ok(())
}

pub(super) fn remove_openrouter_provider(
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .remove(OPENROUTER_PROVIDER_ID);
    Ok(())
}

pub(super) fn openai_provider_status_from_auth(
    auth: OpenAiAuthStatus,
    connection_state: &str,
    login_id: Option<String>,
    error: Option<String>,
) -> OpenAiProviderStatus {
    OpenAiProviderStatus {
        connected: auth.connected,
        connection_state: connection_state.to_string(),
        needs_reconnect: auth.needs_reconnect,
        email: auth.email,
        account_id: auth.account_id,
        plan_type: auth.plan_type,
        expires_at_ms: auth.expires_at_ms,
        last_refresh_ms: auth.last_refresh_ms,
        login_id,
        error,
    }
}

pub(super) fn anthropic_provider_status_from_auth(
    auth: AnthropicAuthStatus,
    connection_state: &str,
    login_id: Option<String>,
    error: Option<String>,
) -> AnthropicProviderStatus {
    AnthropicProviderStatus {
        connected: auth.connected,
        connection_state: connection_state.to_string(),
        needs_reconnect: auth.needs_reconnect,
        email: auth.email,
        plan_type: auth.plan,
        expires_at_ms: auth.expires_at_ms,
        last_refresh_ms: auth.last_refresh_ms,
        login_id,
        error,
    }
}

pub(super) fn google_provider_status_from_auth(
    auth: GoogleAuthStatus,
    connection_state: &str,
    login_id: Option<String>,
    error: Option<String>,
) -> GoogleProviderStatus {
    GoogleProviderStatus {
        connected: auth.connected,
        connection_state: connection_state.to_string(),
        email: auth.email,
        project_id: auth.project_id,
        user_tier: auth.user_tier,
        expires_at_ms: auth.expires_at_ms,
        last_refresh_ms: auth.last_refresh_ms,
        login_id,
        error,
    }
}

pub(super) fn kimi_provider_status_from_auth(
    auth: KimiAuthStatus,
    connection_state: &str,
    login_id: Option<String>,
    error: Option<String>,
) -> KimiProviderStatus {
    KimiProviderStatus {
        connected: auth.connected,
        connection_state: connection_state.to_string(),
        expires_at_ms: auth.expires_at_ms,
        last_refresh_ms: auth.last_refresh_ms,
        login_id,
        error,
    }
}

pub(super) fn openrouter_provider_status_from_auth(
    auth: OpenRouterAuthStatus,
    connection_state: &str,
    model_count: usize,
    error: Option<String>,
) -> OpenRouterProviderStatus {
    OpenRouterProviderStatus {
        connected: auth.connected && connection_state == "connected",
        connection_state: connection_state.to_string(),
        key_preview: auth.key_preview,
        last_validated_ms: auth.last_validated_ms,
        model_count,
        error,
    }
}

pub(super) async fn bind_openai_oauth_listener() -> Result<tokio::net::TcpListener> {
    const DEFAULT_PORT: u16 = 1455;
    const FALLBACK_PORT: u16 = 1457;

    match tokio::net::TcpListener::bind(("127.0.0.1", DEFAULT_PORT)).await {
        Ok(listener) => Ok(listener),
        Err(default_err) => {
            tokio::net::TcpListener::bind(("127.0.0.1", FALLBACK_PORT))
                .await
                .with_context(|| {
                    format!(
                        "impossible d'ouvrir les ports de retour OAuth {DEFAULT_PORT} ou {FALLBACK_PORT} : {default_err}"
                    )
                })
        }
    }
}

pub(super) async fn run_openai_oauth_server(
    listener: tokio::net::TcpListener,
    redirect_uri: String,
    expected_state: String,
    pkce: PkceCodes,
    cancel: Arc<Notify>,
    cible: PathBuf, // fichier du compte (principal ou ajouté)
) -> Result<()> {
    let http = reqwest::Client::builder()
        .user_agent("axecode/0.1")
        .build()
        .context("impossible de créer le client OAuth")?;

    loop {
        tokio::select! {
            _ = cancel.notified() => {
                anyhow::bail!("Connexion annulée");
            }
            accepted = listener.accept() => {
                let (mut stream, _) = accepted.context("échec de la réception du retour OAuth")?;
                if let Some(result) = handle_openai_oauth_request(
                    &http,
                    &mut stream,
                    &redirect_uri,
                    &expected_state,
                    &pkce,
                    &cible,
                ).await? {
                    return result;
                }
            }
        }
    }
}

pub(super) async fn handle_openai_oauth_request(
    http: &reqwest::Client,
    stream: &mut tokio::net::TcpStream,
    redirect_uri: &str,
    expected_state: &str,
    pkce: &PkceCodes,
    cible: &Path,
) -> Result<Option<Result<()>>> {
    let mut buffer = [0u8; 8192];
    let read = stream
        .read(&mut buffer)
        .await
        .context("échec de la lecture du retour OAuth")?;
    if read == 0 {
        return Ok(None);
    }

    let request = String::from_utf8_lossy(&buffer[..read]);
    let Some(first_line) = request.lines().next() else {
        write_http_response(stream, 400, "Bad Request", "Requête invalide").await?;
        return Ok(None);
    };
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        write_http_response(stream, 405, "Method Not Allowed", "Méthode non autorisée").await?;
        return Ok(None);
    }

    let parsed = parse_local_oauth_url(target)?;
    match parsed.path() {
        "/auth/callback" => {
            let params = parsed
                .query_pairs()
                .into_owned()
                .collect::<HashMap<String, String>>();
            if params.get("state").map(String::as_str) != Some(expected_state) {
                write_html_response(stream, 400, openai_login_error_html("Jeton d'état (state) différent")).await?;
                return Ok(Some(Err(anyhow::anyhow!("Jeton d'état (state) différent"))));
            }
            if let Some(error) = params.get("error") {
                let message = params
                    .get("error_description")
                    .filter(|value| !value.trim().is_empty())
                    .cloned()
                    .unwrap_or_else(|| error.clone());
                write_html_response(stream, 400, openai_login_error_html(&message)).await?;
                return Ok(Some(Err(anyhow::anyhow!(message))));
            }
            let Some(code) = params.get("code").filter(|value| !value.is_empty()) else {
                write_html_response(
                    stream,
                    400,
                    openai_login_error_html("Code d'autorisation manquant"),
                )
                .await?;
                return Ok(Some(Err(anyhow::anyhow!("Code d'autorisation manquant"))));
            };

            match axecode_openai::exchange_oauth_code_into(http, cible, code, redirect_uri, pkce).await {
                Ok(_) => {
                    write_html_response(stream, 200, openai_login_success_html()).await?;
                    Ok(Some(Ok(())))
                }
                Err(err) => {
                    let message = err.to_string();
                    write_html_response(stream, 500, openai_login_error_html(&message)).await?;
                    Ok(Some(Err(anyhow::anyhow!(message))))
                }
            }
        }
        "/cancel" => {
            write_http_response(stream, 200, "OK", "Connexion annulée").await?;
            Ok(Some(Err(anyhow::anyhow!("Connexion annulée"))))
        }
        _ => {
            write_http_response(stream, 404, "Not Found", "Introuvable").await?;
            Ok(None)
        }
    }
}

pub(super) async fn bind_anthropic_oauth_listener() -> Result<tokio::net::TcpListener> {
    const CALLBACK_PORT: u16 = 53692;
    tokio::net::TcpListener::bind(("127.0.0.1", CALLBACK_PORT))
        .await
        .context("impossible d'ouvrir le port de retour OAuth Anthropic 53692")
}

pub(super) async fn run_anthropic_oauth_server(
    listener: tokio::net::TcpListener,
    redirect_uri: String,
    expected_state: String,
    pkce: AnthropicPkceCodes,
    cancel: Arc<Notify>,
    cible: PathBuf, // fichier du compte (principal ou ajouté)
) -> Result<()> {
    let http = reqwest::Client::builder()
        .user_agent("axecode/0.1")
        .build()
        .context("impossible de créer le client OAuth")?;

    loop {
        tokio::select! {
            _ = cancel.notified() => {
                anyhow::bail!("Connexion annulée");
            }
            accepted = listener.accept() => {
                let (mut stream, _) = accepted.context("échec de la réception du retour OAuth")?;
                if let Some(result) = handle_anthropic_oauth_request(
                    &http,
                    &mut stream,
                    &redirect_uri,
                    &expected_state,
                    &pkce,
                    &cible,
                ).await? {
                    return result;
                }
            }
        }
    }
}

pub(super) async fn handle_anthropic_oauth_request(
    http: &reqwest::Client,
    stream: &mut tokio::net::TcpStream,
    redirect_uri: &str,
    expected_state: &str,
    pkce: &AnthropicPkceCodes,
    cible: &Path,
) -> Result<Option<Result<()>>> {
    let mut buffer = [0u8; 8192];
    let read = stream
        .read(&mut buffer)
        .await
        .context("échec de la lecture du retour OAuth")?;
    if read == 0 {
        return Ok(None);
    }

    let request = String::from_utf8_lossy(&buffer[..read]);
    let Some(first_line) = request.lines().next() else {
        write_http_response(stream, 400, "Bad Request", "Requête invalide").await?;
        return Ok(None);
    };
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        write_http_response(stream, 405, "Method Not Allowed", "Méthode non autorisée").await?;
        return Ok(None);
    }

    let parsed = parse_local_oauth_url(target)?;
    match parsed.path() {
        "/callback" => {
            let params = parsed
                .query_pairs()
                .into_owned()
                .collect::<HashMap<String, String>>();
            if let Some(error) = params.get("error") {
                let message = params
                    .get("error_description")
                    .filter(|value| !value.trim().is_empty())
                    .cloned()
                    .unwrap_or_else(|| error.clone());
                write_html_response(stream, 400, openai_login_error_html(&message)).await?;
                return Ok(Some(Err(anyhow::anyhow!(message))));
            }
            if params.get("state").map(String::as_str) != Some(expected_state) {
                write_html_response(stream, 400, openai_login_error_html("Jeton d'état (state) différent")).await?;
                return Ok(Some(Err(anyhow::anyhow!("Jeton d'état (state) différent"))));
            }
            let Some(code) = params.get("code").filter(|value| !value.is_empty()) else {
                write_html_response(
                    stream,
                    400,
                    openai_login_error_html("Code d'autorisation manquant"),
                )
                .await?;
                return Ok(Some(Err(anyhow::anyhow!("Code d'autorisation manquant"))));
            };

            match axecode_anthropic::exchange_oauth_code_into(http, None, cible, code, expected_state, redirect_uri, pkce)
                .await
            {
                Ok(_) => {
                    write_html_response(stream, 200, anthropic_login_success_html()).await?;
                    Ok(Some(Ok(())))
                }
                Err(err) => {
                    let message = err.to_string();
                    write_html_response(stream, 500, openai_login_error_html(&message)).await?;
                    Ok(Some(Err(anyhow::anyhow!(message))))
                }
            }
        }
        "/cancel" => {
            write_http_response(stream, 200, "OK", "Connexion annulée").await?;
            Ok(Some(Err(anyhow::anyhow!("Connexion annulée"))))
        }
        _ => {
            write_http_response(stream, 404, "Not Found", "Introuvable").await?;
            Ok(None)
        }
    }
}

pub(super) async fn bind_google_oauth_listener() -> Result<tokio::net::TcpListener> {
    // Antigravity expects the redirect URI http://localhost:51121/oauth-callback,
    // so we must bind that exact port (not a random one).
    tokio::net::TcpListener::bind(("127.0.0.1", 51121))
        .await
        .context("impossible d'ouvrir le port de retour OAuth Google")
}

pub(super) async fn run_google_oauth_server(
    listener: tokio::net::TcpListener,
    redirect_uri: String,
    expected_state: String,
    pkce: GooglePkceCodes,
    cancel: Arc<Notify>,
) -> Result<()> {
    let http = reqwest::Client::builder()
        .user_agent("axecode/0.1")
        .build()
        .context("impossible de créer le client OAuth")?;

    loop {
        tokio::select! {
            _ = cancel.notified() => {
                anyhow::bail!("Connexion annulée");
            }
            accepted = listener.accept() => {
                let (mut stream, _) = accepted.context("échec de la réception du retour OAuth")?;
                if let Some(result) = handle_google_oauth_request(
                    &http,
                    &mut stream,
                    &redirect_uri,
                    &expected_state,
                    &pkce,
                ).await? {
                    return result;
                }
            }
        }
    }
}

pub(super) async fn handle_google_oauth_request(
    http: &reqwest::Client,
    stream: &mut tokio::net::TcpStream,
    redirect_uri: &str,
    expected_state: &str,
    pkce: &GooglePkceCodes,
) -> Result<Option<Result<()>>> {
    let mut buffer = [0u8; 8192];
    let read = stream
        .read(&mut buffer)
        .await
        .context("échec de la lecture du retour OAuth")?;
    if read == 0 {
        return Ok(None);
    }

    let request = String::from_utf8_lossy(&buffer[..read]);
    let Some(first_line) = request.lines().next() else {
        write_http_response(stream, 400, "Bad Request", "Requête invalide").await?;
        return Ok(None);
    };
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        write_http_response(stream, 405, "Method Not Allowed", "Méthode non autorisée").await?;
        return Ok(None);
    }

    let parsed = parse_local_oauth_url(target)?;
    match parsed.path() {
        "/oauth-callback" => {
            let params = parsed
                .query_pairs()
                .into_owned()
                .collect::<HashMap<String, String>>();
            if let Some(error) = params.get("error") {
                let message = params
                    .get("error_description")
                    .filter(|value| !value.trim().is_empty())
                    .cloned()
                    .unwrap_or_else(|| error.clone());
                write_html_response(stream, 400, openai_login_error_html(&message)).await?;
                return Ok(Some(Err(anyhow::anyhow!(message))));
            }
            if params.get("state").map(String::as_str) != Some(expected_state) {
                write_html_response(stream, 400, openai_login_error_html("Jeton d'état (state) différent")).await?;
                return Ok(Some(Err(anyhow::anyhow!("Jeton d'état (state) différent"))));
            }
            let Some(code) = params.get("code").filter(|value| !value.is_empty()) else {
                write_html_response(
                    stream,
                    400,
                    openai_login_error_html("Code d'autorisation manquant"),
                )
                .await?;
                return Ok(Some(Err(anyhow::anyhow!("Code d'autorisation manquant"))));
            };

            match exchange_google_oauth_code(http, code, redirect_uri, pkce).await {
                Ok(_) => {
                    write_html_response(stream, 200, google_login_success_html()).await?;
                    Ok(Some(Ok(())))
                }
                Err(err) => {
                    let message = err.to_string();
                    write_html_response(stream, 500, openai_login_error_html(&message)).await?;
                    Ok(Some(Err(anyhow::anyhow!(message))))
                }
            }
        }
        "/cancel" => {
            write_http_response(stream, 200, "OK", "Connexion annulée").await?;
            Ok(Some(Err(anyhow::anyhow!("Connexion annulée"))))
        }
        _ => {
            write_http_response(stream, 404, "Not Found", "Introuvable").await?;
            Ok(None)
        }
    }
}

pub(super) fn parse_local_oauth_url(target: &str) -> Result<url::Url> {
    if target.starts_with('/') {
        url::Url::parse(&format!("http://localhost{target}")).context("adresse de retour OAuth invalide")
    } else {
        url::Url::parse(target).context("adresse de retour OAuth invalide")
    }
}

pub(super) async fn write_http_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    reason: &str,
    body: &str,
) -> Result<()> {
    write_response(stream, status, reason, "text/plain; charset=utf-8", body).await
}

pub(super) async fn write_html_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    body: String,
) -> Result<()> {
    let reason = if status < 400 { "OK" } else { "Error" };
    write_response(stream, status, reason, "text/html; charset=utf-8", &body).await
}

pub(super) async fn write_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &str,
) -> Result<()> {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .await
        .context("échec de l'écriture de la réponse OAuth")
}

pub(super) fn openai_login_success_html() -> String {
    r#"<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <title>SavIDE connecté</title>
    <style>
      body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b0d;color:#f4f4f5;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      main{max-width:420px;padding:32px;text-align:center}
      h1{font-size:22px;margin:0 0 10px}
      p{margin:0;color:#a1a1aa;line-height:1.5}
    </style>
  </head>
  <body><main><h1>OpenAI est connecté</h1><p>Vous pouvez fermer cet onglet et revenir à SavIDE.</p></main></body>
</html>"#
        .to_string()
}

pub(super) fn anthropic_login_success_html() -> String {
    r#"<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <title>SavIDE connecté</title>
    <style>
      body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b0d;color:#f4f4f5;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      main{max-width:420px;padding:32px;text-align:center}
      h1{font-size:22px;margin:0 0 10px}
      p{margin:0;color:#a1a1aa;line-height:1.5}
    </style>
  </head>
  <body><main><h1>Anthropic est connecté</h1><p>Vous pouvez fermer cet onglet et revenir à SavIDE.</p></main></body>
</html>"#
        .to_string()
}

pub(super) fn google_login_success_html() -> String {
    r#"<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <title>SavIDE connecté</title>
    <style>
      body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b0d;color:#f4f4f5;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      main{max-width:420px;padding:32px;text-align:center}
      h1{font-size:22px;margin:0 0 10px}
      p{margin:0;color:#a1a1aa;line-height:1.5}
    </style>
  </head>
  <body><main><h1>Google est connecté</h1><p>Vous pouvez fermer cet onglet et revenir à SavIDE.</p></main></body>
</html>"#
        .to_string()
}

pub(super) fn openai_login_error_html(message: &str) -> String {
    let escaped = html_escape(message);
    format!(
        r#"<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8">
    <title>Échec de la connexion de SavIDE</title>
    <style>
      body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0b0d;color:#f4f4f5;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}}
      main{{max-width:480px;padding:32px;text-align:center}}
      h1{{font-size:22px;margin:0 0 10px}}
      p{{margin:0;color:#a1a1aa;line-height:1.5;overflow-wrap:anywhere}}
    </style>
  </head>
  <body><main><h1>Échec de la connexion</h1><p>{escaped}</p></main></body>
</html>"#
    )
}

pub(super) fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[tauri::command]
pub(super) async fn get_openai_provider_status(
    state: State<'_, DesktopState>,
) -> std::result::Result<OpenAiProviderStatus, String> {
    let mut active_login = state.openai_login.lock().await;
    let attempt = active_login.clone();
    if let Some(attempt) = attempt {
        let outcome = attempt
            .outcome
            .lock()
            .map_err(|_| "état de connexion indisponible".to_string())?
            .clone();

        if let Some(outcome) = outcome {
            *active_login = None;
            let auth = load_default_auth_status().map_err(error_to_string)?;
            if outcome.success {
                return Ok(openai_provider_status_from_auth(
                    auth,
                    "connected",
                    None,
                    None,
                ));
            }
            return Ok(openai_provider_status_from_auth(
                auth,
                "error",
                None,
                outcome.error,
            ));
        }

        let auth = load_default_auth_status().map_err(error_to_string)?;
        return Ok(openai_provider_status_from_auth(
            auth,
            "connecting",
            Some(attempt.id),
            None,
        ));
    }

    let auth = load_default_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(openai_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn start_openai_oauth_login(
    state: State<'_, DesktopState>,
    nouveau_compte: Option<bool>, // « Ajouter un compte »
) -> std::result::Result<StartOpenAiLoginOutput, String> {
    let (cible, rang) = cible_connexion("openai", nouveau_compte.unwrap_or(false))?;
    if let Some(existing) = state.openai_login.lock().await.take() {
        existing.cancel.notify_one();
    }

    let listener = bind_openai_oauth_listener()
        .await
        .map_err(error_to_string)?;
    let port = listener.local_addr().map_err(error_to_string)?.port();
    let redirect_uri = format!("http://localhost:{port}/auth/callback");
    let pkce = generate_pkce();
    let oauth_state = generate_state();
    let auth_url = oauth_authorize_url(&redirect_uri, &pkce, &oauth_state);
    let login_id = generate_state();
    let cancel = Arc::new(Notify::new());
    let outcome = Arc::new(StdMutex::new(None));

    {
        let mut active_login = state.openai_login.lock().await;
        *active_login = Some(OpenAiLoginAttempt {
            id: login_id.clone(),
            cancel: cancel.clone(),
            outcome: outcome.clone(),
        });
    }

    let providers = state.providers.clone();
    let store = state.store.clone();
    tauri::async_runtime::spawn(async move {
        let result =
            run_openai_oauth_server(listener, redirect_uri, oauth_state, pkce, cancel, cible).await;
        let login_outcome = match result {
            Ok(()) => match installer_apres_connexion("openai", rang.as_deref(), &providers) {
                Ok(()) if rang.is_none() => {
                    outils_par_abonnement_chatgpt(&store);
                    OpenAiLoginOutcome { success: true, error: None }
                }
                Ok(()) => OpenAiLoginOutcome {
                    success: true,
                    error: None,
                },
                Err(err) => OpenAiLoginOutcome {
                    success: false,
                    error: Some(err),
                },
            },
            Err(err) => OpenAiLoginOutcome {
                success: false,
                error: Some(err.to_string()),
            },
        };
        if let Ok(mut slot) = outcome.lock() {
            *slot = Some(login_outcome);
        }
    });

    Ok(StartOpenAiLoginOutput { login_id, auth_url })
}

/// ChatGPT connecté : la recherche web et les images passent par l'abonnement, même si une
/// clé API OpenAI est saisie (la case des Réglages > REPL permet de revenir à la clé).
fn outils_par_abonnement_chatgpt(store: &AppStore) {
    let result = store.load_tool_settings().and_then(|mut settings| {
        if settings.prefer_chatgpt_subscription() {
            store.save_tool_settings(&settings)?;
        }
        Ok(())
    });
    if let Err(err) = result {
        tracing::warn!(error = %err, "unable to switch OpenAI tools to the ChatGPT subscription");
    }
}

#[tauri::command]
pub(super) async fn cancel_openai_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<OpenAiProviderStatus, String> {
    if let Some(attempt) = state.openai_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    let auth = load_default_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(openai_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn disconnect_openai_provider(
    state: State<'_, DesktopState>,
) -> std::result::Result<OpenAiProviderStatus, String> {
    if let Some(attempt) = state.openai_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    delete_default_auth().map_err(error_to_string)?;
    remove_openai_provider(&state.providers)?;
    cancel_active_turns_for_provider(&state, "openai").await;
    // Un compte ajouté devient le principal : la carte reste « Connecté ».
    for (ancien, _) in crate::comptes::apres_changement(&state.providers, None) {
        cancel_active_turns_for_provider(&state, &ancien).await;
    }
    let auth = load_default_auth_status().map_err(error_to_string)?;
    if auth.connected {
        let etat = "connected";
        return Ok(openai_provider_status_from_auth(auth, etat, None, None));
    }
    let mut tool_settings = state.store.load_tool_settings().map_err(error_to_string)?;
    if tool_settings.openai_image_use_subscription {
        tool_settings.openai_image_use_subscription = false;
        state
            .store
            .save_tool_settings(&tool_settings)
            .map_err(error_to_string)?;
    }
    Ok(openai_provider_status_from_auth(
        OpenAiAuthStatus::disconnected(),
        "disconnected",
        None,
        None,
    ))
}

#[tauri::command]
pub(super) async fn get_anthropic_provider_status(
    state: State<'_, DesktopState>,
) -> std::result::Result<AnthropicProviderStatus, String> {
    let mut active_login = state.anthropic_login.lock().await;
    let attempt = active_login.clone();
    if let Some(attempt) = attempt {
        let outcome = attempt
            .outcome
            .lock()
            .map_err(|_| "état de connexion indisponible".to_string())?
            .clone();

        if let Some(outcome) = outcome {
            *active_login = None;
            let auth = load_default_anthropic_auth_status().map_err(error_to_string)?;
            if outcome.success {
                return Ok(anthropic_provider_status_from_auth(
                    auth,
                    "connected",
                    None,
                    None,
                ));
            }
            return Ok(anthropic_provider_status_from_auth(
                auth,
                "error",
                None,
                outcome.error,
            ));
        }

        let auth = load_default_anthropic_auth_status().map_err(error_to_string)?;
        return Ok(anthropic_provider_status_from_auth(
            auth,
            "connecting",
            Some(attempt.id),
            None,
        ));
    }
    drop(active_login);

    let mut auth = load_default_anthropic_auth_status().map_err(error_to_string)?;
    // Login made before the e-mail was kept: read the Claude profile once.
    if auth.connected && auth.email.is_none() {
        if let Ok(http) = reqwest::Client::builder().user_agent("axecode/0.1").build() {
            if let Ok(filled) = axecode_anthropic::ensure_default_account(&http).await {
                auth = filled;
            }
        }
    }
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(anthropic_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn start_anthropic_oauth_login(
    state: State<'_, DesktopState>,
    nouveau_compte: Option<bool>, // « Ajouter un compte »
) -> std::result::Result<StartAnthropicLoginOutput, String> {
    let (cible, rang) = cible_connexion("anthropic", nouveau_compte.unwrap_or(false))?;
    if let Some(existing) = state.anthropic_login.lock().await.take() {
        existing.cancel.notify_one();
    }

    let listener = bind_anthropic_oauth_listener()
        .await
        .map_err(error_to_string)?;
    let port = listener.local_addr().map_err(error_to_string)?.port();
    let redirect_uri = format!("http://localhost:{port}/callback");
    let pkce = generate_anthropic_pkce();
    let oauth_state = pkce.code_verifier.clone();
    let auth_url = anthropic_oauth_authorize_url(&redirect_uri, &pkce, &oauth_state);
    let login_id = generate_anthropic_state();
    let cancel = Arc::new(Notify::new());
    let outcome = Arc::new(StdMutex::new(None));

    {
        let mut active_login = state.anthropic_login.lock().await;
        *active_login = Some(AnthropicLoginAttempt {
            id: login_id.clone(),
            cancel: cancel.clone(),
            outcome: outcome.clone(),
        });
    }

    let providers = state.providers.clone();
    tauri::async_runtime::spawn(async move {
        let result =
            run_anthropic_oauth_server(listener, redirect_uri, oauth_state, pkce, cancel, cible).await;
        let login_outcome = match result {
            Ok(()) => match installer_apres_connexion("anthropic", rang.as_deref(), &providers) {
                Ok(()) => AnthropicLoginOutcome {
                    success: true,
                    error: None,
                },
                Err(err) => AnthropicLoginOutcome {
                    success: false,
                    error: Some(err),
                },
            },
            Err(err) => AnthropicLoginOutcome {
                success: false,
                error: Some(err.to_string()),
            },
        };
        if let Ok(mut slot) = outcome.lock() {
            *slot = Some(login_outcome);
        }
    });

    Ok(StartAnthropicLoginOutput { login_id, auth_url })
}

#[tauri::command]
pub(super) async fn cancel_anthropic_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<AnthropicProviderStatus, String> {
    if let Some(attempt) = state.anthropic_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    let auth = load_default_anthropic_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(anthropic_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn disconnect_anthropic_provider(
    state: State<'_, DesktopState>,
) -> std::result::Result<AnthropicProviderStatus, String> {
    if let Some(attempt) = state.anthropic_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    delete_default_anthropic_auth().map_err(error_to_string)?;
    remove_anthropic_provider(&state.providers)?;
    cancel_active_turns_for_provider(&state, "anthropic").await;
    // Un compte ajouté devient le principal : la carte reste « Connecté ».
    for (ancien, _) in crate::comptes::apres_changement(&state.providers, None) {
        cancel_active_turns_for_provider(&state, &ancien).await;
    }
    let auth = load_default_anthropic_auth_status().map_err(error_to_string)?;
    let etat = if auth.connected { "connected" } else { "disconnected" };
    Ok(anthropic_provider_status_from_auth(auth, etat, None, None))
}

/// Plan, quotas and models of the linked Google subscription (Google card).
#[tauri::command]
pub(super) async fn google_abonnement() -> std::result::Result<axecode_google::Overview, String> {
    let provider = axecode_google::GoogleProvider::from_default_sources().map_err(error_to_string)?;
    match tokio::time::timeout(std::time::Duration::from_secs(20), provider.overview()).await {
        Ok(result) => result.map_err(error_to_string),
        Err(_) => Err("Google ne répond pas (20 s).".into()),
    }
}

#[tauri::command]
pub(super) async fn get_google_provider_status(
    state: State<'_, DesktopState>,
) -> std::result::Result<GoogleProviderStatus, String> {
    let mut active_login = state.google_login.lock().await;
    let attempt = active_login.clone();
    if let Some(attempt) = attempt {
        let outcome = attempt
            .outcome
            .lock()
            .map_err(|_| "état de connexion indisponible".to_string())?
            .clone();

        if let Some(outcome) = outcome {
            *active_login = None;
            let auth = load_default_google_auth_status().map_err(error_to_string)?;
            if outcome.success {
                return Ok(google_provider_status_from_auth(
                    auth,
                    "connected",
                    None,
                    None,
                ));
            }
            return Ok(google_provider_status_from_auth(
                auth,
                "error",
                None,
                outcome.error,
            ));
        }

        let auth = load_default_google_auth_status().map_err(error_to_string)?;
        return Ok(google_provider_status_from_auth(
            auth,
            "connecting",
            Some(attempt.id),
            None,
        ));
    }

    let mut auth = load_default_google_auth_status().map_err(error_to_string)?;
    if auth.connected && refresh_google_plan_once().await {
        auth = load_default_google_auth_status().map_err(error_to_string)?;
    }
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(google_provider_status_from_auth(auth, state, None, None))
}

/// The plan shown on the Google card is read again from Google once per
/// process (and after each sign-in): a saved « Google AI Pro » stays wrong after a change of
/// plan otherwise (the account is Google AI Plus today).
static GOOGLE_PLAN_CHECKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

async fn refresh_google_plan_once() -> bool {
    if GOOGLE_PLAN_CHECKED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return false;
    }
    let Ok(provider) = axecode_google::GoogleProvider::from_default_sources() else {
        return false;
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(8), provider.refresh_account()).await,
        Ok(Ok(_))
    )
}

#[tauri::command]
pub(super) async fn start_google_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<StartGoogleLoginOutput, String> {
    if let Some(existing) = state.google_login.lock().await.take() {
        existing.cancel.notify_one();
    }

    let listener = bind_google_oauth_listener()
        .await
        .map_err(error_to_string)?;
    let port = listener.local_addr().map_err(error_to_string)?.port();
    // Antigravity OAuth client whitelists this exact redirect URI.
    let _ = port;
    let redirect_uri = "http://localhost:51121/oauth-callback".to_string();
    let pkce = generate_google_pkce();
    let oauth_state = generate_google_state();
    let auth_url = google_oauth_authorize_url(&redirect_uri, &pkce, &oauth_state);
    let login_id = generate_google_state();
    let cancel = Arc::new(Notify::new());
    let outcome = Arc::new(StdMutex::new(None));

    {
        let mut active_login = state.google_login.lock().await;
        *active_login = Some(GoogleLoginAttempt {
            id: login_id.clone(),
            cancel: cancel.clone(),
            outcome: outcome.clone(),
        });
    }

    let providers = state.providers.clone();
    tauri::async_runtime::spawn(async move {
        let result =
            run_google_oauth_server(listener, redirect_uri, oauth_state, pkce, cancel).await;
        let login_outcome = match result {
            Ok(()) => match install_google_provider(&providers) {
                Ok(()) => {
                    // Plan of the account just connected, read now.
                    GOOGLE_PLAN_CHECKED.store(false, std::sync::atomic::Ordering::SeqCst);
                    let _ = refresh_google_plan_once().await;
                    GoogleLoginOutcome {
                        success: true,
                        error: None,
                    }
                }
                Err(err) => GoogleLoginOutcome {
                    success: false,
                    error: Some(err),
                },
            },
            Err(err) => GoogleLoginOutcome {
                success: false,
                error: Some(err.to_string()),
            },
        };
        if let Ok(mut slot) = outcome.lock() {
            *slot = Some(login_outcome);
        }
    });

    Ok(StartGoogleLoginOutput { login_id, auth_url })
}

#[tauri::command]
pub(super) async fn cancel_google_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<GoogleProviderStatus, String> {
    if let Some(attempt) = state.google_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    let auth = load_default_google_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(google_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn disconnect_google_provider(
    state: State<'_, DesktopState>,
) -> std::result::Result<GoogleProviderStatus, String> {
    if let Some(attempt) = state.google_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    delete_default_google_auth().map_err(error_to_string)?;
    remove_google_provider(&state.providers)?;
    Ok(google_provider_status_from_auth(
        GoogleAuthStatus::disconnected(),
        "disconnected",
        None,
        None,
    ))
}

#[tauri::command]
pub(super) async fn get_kimi_provider_status(
    state: State<'_, DesktopState>,
) -> std::result::Result<KimiProviderStatus, String> {
    let mut active_login = state.kimi_login.lock().await;
    let attempt = active_login.clone();
    if let Some(attempt) = attempt {
        let outcome = attempt
            .outcome
            .lock()
            .map_err(|_| "état de connexion indisponible".to_string())?
            .clone();

        if let Some(outcome) = outcome {
            *active_login = None;
            let auth = load_default_kimi_auth_status().map_err(error_to_string)?;
            if outcome.success {
                return Ok(kimi_provider_status_from_auth(
                    auth,
                    "connected",
                    None,
                    None,
                ));
            }
            return Ok(kimi_provider_status_from_auth(
                auth,
                "error",
                None,
                outcome.error,
            ));
        }

        let auth = load_default_kimi_auth_status().map_err(error_to_string)?;
        return Ok(kimi_provider_status_from_auth(
            auth,
            "connecting",
            Some(attempt.id),
            None,
        ));
    }

    let auth = load_default_kimi_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(kimi_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn start_kimi_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<StartKimiLoginOutput, String> {
    if let Some(existing) = state.kimi_login.lock().await.take() {
        existing.cancel.notify_one();
    }

    let http = reqwest::Client::builder()
        .user_agent("axecode/0.1")
        .build()
        .map_err(error_to_string)?;
    let auth = request_kimi_device_authorization(&http)
        .await
        .map_err(error_to_string)?;
    let login_id = generate_kimi_state();
    let auth_url = auth.verification_uri_complete.clone();
    let user_code = auth.user_code.clone();
    let cancel = Arc::new(Notify::new());
    let outcome = Arc::new(StdMutex::new(None));

    {
        let mut active_login = state.kimi_login.lock().await;
        *active_login = Some(KimiLoginAttempt {
            id: login_id.clone(),
            cancel: cancel.clone(),
            outcome: outcome.clone(),
        });
    }

    let providers = state.providers.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_kimi_device_login(http, auth, cancel).await;
        let login_outcome = match result {
            Ok(()) => match install_kimi_provider(&providers) {
                Ok(()) => KimiLoginOutcome {
                    success: true,
                    error: None,
                },
                Err(err) => KimiLoginOutcome {
                    success: false,
                    error: Some(err),
                },
            },
            Err(err) => KimiLoginOutcome {
                success: false,
                error: Some(err.to_string()),
            },
        };
        if let Ok(mut slot) = outcome.lock() {
            *slot = Some(login_outcome);
        }
    });

    Ok(StartKimiLoginOutput {
        login_id,
        auth_url,
        user_code,
    })
}

pub(super) async fn run_kimi_device_login(
    http: reqwest::Client,
    auth: KimiDeviceAuthorization,
    cancel: Arc<Notify>,
) -> Result<()> {
    tokio::select! {
        _ = cancel.notified() => {
            anyhow::bail!("Connexion annulée");
        }
        result = wait_for_kimi_device_token(&http, &auth) => {
            result.map(|_| ()).map_err(|err| anyhow::anyhow!(err.to_string()))
        }
    }
}

#[tauri::command]
pub(super) async fn cancel_kimi_oauth_login(
    state: State<'_, DesktopState>,
) -> std::result::Result<KimiProviderStatus, String> {
    if let Some(attempt) = state.kimi_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    let auth = load_default_kimi_auth_status().map_err(error_to_string)?;
    let state = if auth.connected {
        "connected"
    } else {
        "disconnected"
    };
    Ok(kimi_provider_status_from_auth(auth, state, None, None))
}

#[tauri::command]
pub(super) async fn disconnect_kimi_provider(
    state: State<'_, DesktopState>,
) -> std::result::Result<KimiProviderStatus, String> {
    if let Some(attempt) = state.kimi_login.lock().await.take() {
        attempt.cancel.notify_one();
    }
    delete_default_kimi_auth().map_err(error_to_string)?;
    remove_kimi_provider(&state.providers)?;
    Ok(kimi_provider_status_from_auth(
        KimiAuthStatus::disconnected(),
        "disconnected",
        None,
        None,
    ))
}

#[tauri::command]
pub(super) async fn get_openrouter_provider_status(
    state: State<'_, DesktopState>,
) -> std::result::Result<OpenRouterProviderStatus, String> {
    let model_count = state
        .store
        .load_openrouter_models()
        .map_err(error_to_string)?
        .len();
    let auth = load_default_openrouter_auth_status().map_err(error_to_string)?;
    let Some(api_key) = load_default_openrouter_api_key().map_err(error_to_string)? else {
        remove_openrouter_provider(&state.providers)?;
        return Ok(openrouter_provider_status_from_auth(
            auth,
            "disconnected",
            model_count,
            None,
        ));
    };

    match validate_openrouter_api_key_remote(&api_key).await {
        Ok(()) => {
            let auth = touch_default_openrouter_auth_validation().map_err(error_to_string)?;
            let models = state
                .store
                .load_openrouter_models()
                .map_err(error_to_string)?;
            install_openrouter_provider(&state.providers, &models)?;
            Ok(openrouter_provider_status_from_auth(
                auth,
                "connected",
                models.len(),
                None,
            ))
        }
        Err(err) => {
            remove_openrouter_provider(&state.providers)?;
            Ok(openrouter_provider_status_from_auth(
                auth,
                "error",
                model_count,
                Some(err.to_string()),
            ))
        }
    }
}

#[tauri::command]
pub(super) async fn validate_openrouter_api_key(
    state: State<'_, DesktopState>,
    input: ValidateOpenRouterApiKeyInput,
) -> std::result::Result<OpenRouterProviderStatus, String> {
    let api_key = input.api_key.trim().to_string();
    if api_key.is_empty() {
        return Ok(openrouter_provider_status_from_auth(
            OpenRouterAuthStatus::disconnected(),
            "disconnected",
            state
                .store
                .load_openrouter_models()
                .map_err(error_to_string)?
                .len(),
            None,
        ));
    }

    validate_openrouter_api_key_remote(&api_key)
        .await
        .map_err(error_to_string)?;
    let auth = save_default_openrouter_api_key(&api_key).map_err(error_to_string)?;
    let models = state
        .store
        .load_openrouter_models()
        .map_err(error_to_string)?;
    install_openrouter_provider(&state.providers, &models)?;
    Ok(openrouter_provider_status_from_auth(
        auth,
        "connected",
        models.len(),
        None,
    ))
}

#[tauri::command]
pub(super) async fn disconnect_openrouter_provider(
    state: State<'_, DesktopState>,
) -> std::result::Result<OpenRouterProviderStatus, String> {
    cancel_active_turns_for_provider(&state, OPENROUTER_PROVIDER_ID).await;
    delete_default_openrouter_auth().map_err(error_to_string)?;
    remove_openrouter_provider(&state.providers)?;
    let model_count = state
        .store
        .load_openrouter_models()
        .map_err(error_to_string)?
        .len();
    Ok(openrouter_provider_status_from_auth(
        OpenRouterAuthStatus::disconnected(),
        "disconnected",
        model_count,
        None,
    ))
}

#[tauri::command]
pub(super) async fn list_openrouter_models(
    state: State<'_, DesktopState>,
) -> std::result::Result<Vec<OpenRouterModelRecord>, String> {
    state
        .store
        .load_openrouter_models()
        .map_err(error_to_string)
}

#[tauri::command]
pub(super) async fn search_openrouter_models(
    state: State<'_, DesktopState>,
    input: SearchOpenRouterModelsInput,
) -> std::result::Result<Vec<OpenRouterCatalogModel>, String> {
    let query = input.query.trim().to_ascii_lowercase();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let api_key = load_default_openrouter_api_key()
        .map_err(error_to_string)?
        .ok_or_else(|| "OpenRouter n'est pas connecté".to_string())?;
    let catalog = match fetch_openrouter_model_catalog(&api_key).await {
        Ok(catalog) => catalog,
        Err(err) => {
            if matches!(err, axecode_core::AppError::Auth(_)) {
                remove_openrouter_provider(&state.providers)?;
            }
            return Err(error_to_string(err));
        }
    };
    let mut matches = catalog
        .into_iter()
        .filter(|model| {
            model.name.to_ascii_lowercase().contains(&query)
                || model.id.to_ascii_lowercase().contains(&query)
        })
        .collect::<Vec<_>>();
    matches.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
    });
    matches.truncate(20);
    Ok(matches)
}

#[tauri::command]
pub(super) async fn add_openrouter_model(
    state: State<'_, DesktopState>,
    input: AddOpenRouterModelInput,
) -> std::result::Result<Vec<OpenRouterModelRecord>, String> {
    let model = OpenRouterModelRecord {
        id: input.model.id,
        name: input.model.name,
        context_window: input.model.context_window,
        max_output_tokens: input.model.max_output_tokens,
        supports_images: input.model.supports_images,
        supports_thinking: input.model.supports_thinking,
        supports_tools: input.model.supports_tools,
        added_at_ms: now_ms(),
    };
    let models = state
        .store
        .add_openrouter_model(model)
        .map_err(error_to_string)?;
    refresh_openrouter_provider_if_present(&state, &models)?;
    Ok(models)
}

#[tauri::command]
pub(super) async fn remove_openrouter_model(
    state: State<'_, DesktopState>,
    input: RemoveOpenRouterModelInput,
) -> std::result::Result<Vec<OpenRouterModelRecord>, String> {
    let models = state
        .store
        .remove_openrouter_model(&input.id)
        .map_err(error_to_string)?;
    refresh_openrouter_provider_if_present(&state, &models)?;
    Ok(models)
}

pub(super) fn refresh_openrouter_provider_if_present(
    state: &DesktopState,
    models: &[OpenRouterModelRecord],
) -> std::result::Result<(), String> {
    let present = state
        .providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .contains_key(OPENROUTER_PROVIDER_ID);
    if present {
        install_openrouter_provider(&state.providers, models)?;
    }
    Ok(())
}

/// fichier où la connexion écrit les jetons : celui du compte principal, ou
/// celui d'un nouveau compte (premier rang libre) pour « Ajouter un compte ».
pub(super) fn cible_connexion(base: &str, nouveau_compte: bool) -> std::result::Result<(PathBuf, Option<String>), String> {
    let dossier = crate::comptes::dossier().ok_or_else(|| "dossier de données local introuvable".to_string())?;
    if nouveau_compte {
        let rang = crate::comptes::rang_libre_dans(&dossier, base);
        Ok((crate::comptes::fichier_dans(&dossier, base, &rang), Some(rang)))
    } else {
        Ok((crate::comptes::fichier_dans(&dossier, base, ""), None))
    }
}

/// après une connexion réussie, principal (carte) ou ajouté : le compte est rangé puis installé.
/// Pour les deux : même e-mail qu'un compte existant = ce compte, renouvelé (jamais un doublon) ;
/// sans principal, il le devient ; registre aligné.
pub(super) fn installer_apres_connexion(
    base: &str,
    rang: Option<&str>,
    providers: &Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>,
) -> std::result::Result<(), String> {
    let id = crate::comptes::identifiant(base, rang.unwrap_or(""));
    let changes = crate::comptes::apres_changement(providers, Some(&id));
    let id = changes.into_iter().find(|(ancien, _)| *ancien == id).map(|(_, nouveau)| nouveau).unwrap_or(id);
    let installe = providers
        .lock()
        .map_err(|_| "registre des fournisseurs indisponible".to_string())?
        .contains_key(&id);
    if installe { Ok(()) } else { Err(format!("compte {id} illisible après la connexion")) }
}

pub(super) async fn cancel_active_turns_for_provider(state: &DesktopState, provider_id: &str) {
    let active = state
        .active_turns
        .lock()
        .await
        .iter()
        .map(|(conversation_id, cancel)| (conversation_id.clone(), cancel.clone()))
        .collect::<Vec<_>>();
    for (conversation_id, cancel) in active {
        match state.store.load_conversation_model_by_id(&conversation_id) {
            Ok(Some(model)) if model.provider == provider_id => {
                cancel.cancel_all();
            }
            Ok(_) => {}
            Err(err) => {
                tracing::warn!(conversation_id, error = %err, "unable to inspect active turn model before provider disconnect");
            }
        }
    }
}
