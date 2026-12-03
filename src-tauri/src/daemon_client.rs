// daemon — the app executable doubles as the background service
// (`axecode --daemon serve`) and, in IDE mode, as a client attached to it.

use crate::*;

use axecode_app::repl::{ProviderResolver, ReplDeps, ReplFactory};
use axecode_daemon::{client::DaemonClient, protocol::Event as DaemonEvent};

pub(crate) const DAEMON_FLAG: &str = "--daemon";
pub(crate) const DAEMON_EVENT: &str = "axe://daemon";

// ----- daemon mode ----------------------------------------------------------

type Registry = Arc<StdMutex<HashMap<String, Arc<dyn Provider>>>>;

fn daemon_registry() -> Registry {
    let mut providers: HashMap<String, Arc<dyn Provider>> = HashMap::new();
    if let Ok(provider) = AnthropicProvider::from_default_sources() {
        providers.insert("anthropic".into(), Arc::new(provider));
    }
    if let Ok(provider) = OpenAiProvider::from_default_sources() {
        providers.insert("openai".into(), Arc::new(provider));
    }
    if let Ok(provider) = GoogleProvider::from_default_sources() {
        providers.insert("google".into(), Arc::new(provider));
    }
    if let Ok(provider) = KimiProvider::from_default_sources() {
        providers.insert("kimi".into(), Arc::new(provider));
    }
    // gemini-web
    if let Ok(provider) = axecode_gemini_web::GeminiWebProvider::from_default_sources() {
        providers.insert(axecode_gemini_web::PROVIDER_ID.into(), Arc::new(provider));
    }
    let openrouter_models = AppStore::open_default()
        .and_then(|store| store.load_openrouter_models())
        .unwrap_or_default();
    if let Ok(provider) =
        OpenRouterProvider::from_default_sources(openrouter_capabilities(&openrouter_models))
    {
        providers.insert(OPENROUTER_PROVIDER_ID.into(), Arc::new(provider));
    }
    // comptes Claude / ChatGPT ajoutés (anthropic~2, openai~2…).
    crate::comptes::installer_comptes_ajoutes(&mut providers);
    let registry = Arc::new(StdMutex::new(providers));
    if let Err(err) = custom_providers::install_custom_providers(&registry) {
        tracing::warn!(error = %err, "unable to install configurable providers");
    }
    // uh-cli — fournisseur scripté des essais (seulement si AXECODE_FAUX_SCRIPT est posé),
    // ajouté après les fournisseurs configurables (leur installation retire les autres ids).
    if let Some(provider) = axecode_app::fournisseur_faux::depuis_env() {
        if let Ok(mut guard) = registry.lock() {
            guard.insert(axecode_app::fournisseur_faux::FAUX_PROVIDER_ID.into(), provider);
        }
    }
    registry
}

/// Providers are rebuilt on a miss, and when the provider settings, keys or
/// a provider login changed on disk, so that what is done in the IDE after the
/// daemon started is picked up without restarting it.
struct DaemonProviders {
    registry: StdMutex<Registry>,
    stamp: StdMutex<Option<std::time::SystemTime>>,
}

impl DaemonProviders {
    fn new() -> Self {
        Self {
            stamp: StdMutex::new(custom_providers::settings_stamp()),
            registry: StdMutex::new(daemon_registry()),
        }
    }
}

impl ProviderResolver for DaemonProviders {
    fn provider(&self, provider_id: &str) -> std::result::Result<Arc<dyn Provider>, String> {
        let lookup = |registry: &Registry| {
            registry
                .lock()
                .ok()
                .and_then(|providers| providers.get(provider_id).cloned())
        };
        let stamp = custom_providers::settings_stamp();
        let changed = self.stamp.lock().map(|known| *known != stamp).unwrap_or(true);
        let current = self.registry.lock().map_err(|_| "registre indisponible (verrou)")?.clone();
        if !changed {
            if let Some(provider) = lookup(&current) {
                return Ok(custom_providers::with_overrides(provider));
            }
        }
        if let Ok(mut known) = self.stamp.lock() {
            *known = stamp;
        }
        let fresh = daemon_registry();
        let found = lookup(&fresh);
        if let Ok(mut slot) = self.registry.lock() {
            *slot = fresh;
        }
        found
            .map(custom_providers::with_overrides)
            .ok_or_else(|| format!("provider `{provider_id}` is not configured or missing credentials"))
    }
}

/// Resource directories next to the executable (Windows/Linux installers
/// and the macOS bundle layout).
fn resource_dirs() -> Vec<PathBuf> {
    let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) else {
        return Vec::new();
    };
    vec![
        dir.clone(),
        dir.join("resources"),
        dir.join("../Resources"),
        dir.join("../lib/axecode"),
        dir.join("../lib/SavIDE"),
        // migration - installation of before the rename (read only).
    ]
}

/// Returns true when the process was started in daemon mode (and ran it).
pub(crate) fn run_daemon_if_requested() -> bool {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) != Some(DAEMON_FLAG) {
        return false;
    }
    let deps = Arc::new(ReplDeps {
        providers: Arc::new(DaemonProviders::new()),
        resource_dirs: resource_dirs(),
        hooks: daemon_hooks(),
    });
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    if let Err(err) = runtime.block_on(axecode_daemon::cli::run(args[1..].to_vec(), Arc::new(ReplFactory { deps }))) {
        eprintln!("axecode daemon: {err:#}");
        std::process::exit(1);
    }
    true
}

/// Turn hooks contributed by other chantiers (goal, heartbeat, refine...).
fn daemon_hooks() -> Vec<Arc<dyn axecode_app::repl::TurnHook>> {
    // goal — /goal, /autonomous, /heartbeat, /refine, /compact.
    let providers: Arc<dyn ProviderResolver> =
        Arc::new(DaemonProviders::new());
    vec![
        axecode_app::session_commands::SessionCommandsHook::new(providers),
        Arc::new(crate::navigateur::HookNavigateur), // module navigateur du REPL
        axecode_daemon::automatisations::crochet_repl(), // automatisations — module REPL `automatisations`
    ]
    // goal end
}

// ----- IDE client -----------------------------------------------------------

#[derive(Default)]
pub(crate) struct DaemonState {
    pub(crate) client: Mutex<Option<DaemonClient>>,
}

/// flux-unique — identifiant propre à chaque client démon (une reconnexion = nouvelle source).
pub(crate) fn next_source_id() -> u64 {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn data_dir() -> std::result::Result<PathBuf, String> {
    axecode_daemon::util::default_data_dir().map_err(|e| e.to_string())
}

async fn connect(app: &AppHandle) -> std::result::Result<DaemonClient, String> {
    // Pendant une installation, ne jamais relancer le démon (ni son python.exe).
    crate::updater::demon_autorise()?;
    let state = app.state::<DaemonState>();
    let mut slot = state.client.lock().await;
    if let Some(client) = slot.as_ref().filter(|c| !c.is_closed()) {
        return Ok(client.clone());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<DaemonEvent>();
    let client = axecode_daemon::ensure_daemon(&data_dir()?, &exe, &[DAEMON_FLAG], Some(tx)).await?;
    let _ = client
        .call("hello", json!({"client": format!("ide:{}", std::process::id())}))
        .await;
    let _ = client.call("sessions.attach", json!({"sessionId": "*"})).await;
    let app_events = app.clone();
    let source = format!("local:{}", next_source_id());
    // 0.1.91 : morceaux en flux regroupés (au plus 1 envoi / 80 ms / session) ; la page ne
    // reçoit les morceaux que des sessions qu'elle affiche (fenêtre figée pendant les tours).
    tokio::spawn(crate::flux_regroupe::relayer(rx, move |event| {
        bridge_event(&app_events, event, &source);
        if crate::flux_regroupe::pour_la_page(event) {
            let _ = app_events.emit(DAEMON_EVENT, event);
        }
    }));
    *slot = Some(client.clone());
    Ok(client)
}

/// Starts (or attaches to) the daemon at IDE startup, in the background.
// miroir-vm - option (b) : les conversations locales tournent sur le PC mais sont
// recopiees sur la VM (espace axe-cloud, dossier .axe-conversations/) toutes les 60 s.
fn start_vm_mirror(app: &AppHandle) {
    if crate::EDITION_LOCALE {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use base64::Engine as _;
        let mut since: i64 = 0;
        let mut dossier_ok = false;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            let state = app.state::<crate::DesktopState>();
            let Ok(list) = state.store.conversations_updated_since(since) else { continue };
            let (mut ok_max, mut echec_min) = (since, i64::MAX);
            for (ws, id, upd) in list {
                if ws.starts_with("axe-cloud://") { continue; }
                let Ok(Some(conv)) = state.store.load_conversation(&ws, &id) else { continue };
                let body = serde_json::json!({"workspace": ws, "conversation": conv}).to_string().into_bytes();
                // miroir-vm - creation du dossier tant qu'elle n'a pas reussi.
                if !dossier_ok {
                    dossier_ok = crate::connections::call_on(&app, Some("axe-cloud"), "fs.mkdir",
                        json!({"path": ".axe-conversations"})).await.is_ok();
                }
                // sub-n - grosses conversations (> 1 Mo) : la trame unique bloquait le miroir.
                // Envoi en morceaux de 512 Ko (1er tronque, suivants en append) ; un fichier
                // incomplet est reecrit au tour suivant car `since` n'avance que si TOUT a reussi.
                let part = format!(".axe-conversations/{id}.json");
                let mut res: std::result::Result<(), String> = Ok(());
                for (i, morceau) in body.chunks(512 * 1024).enumerate() {
                    let data = base64::engine::general_purpose::STANDARD.encode(morceau);
                    let r = tokio::time::timeout(std::time::Duration::from_secs(60),
                        crate::connections::call_on(&app, Some("axe-cloud"), "fs.write_bytes",
                            json!({"path": &part, "data": data, "append": i > 0}))).await;
                    match r {
                        Ok(Ok(_)) => {}
                        Ok(Err(e)) => { res = Err(format!("morceau {i}: {e}")); break; }
                        Err(_) => { res = Err(format!("morceau {i}: delai depasse (60 s)")); break; }
                    }
                }
                if let Err(e) = &res { tracing::warn!(conversation = %id, error = %e, "miroir VM"); }
                // miroir-vm - etat visible dans l'appli (badge) : ok / erreur exacte.
                let _ = tauri::Emitter::emit(&app, "axe://mirror-status", json!({
                    "ok": res.is_ok(), "id": id, "error": res.as_ref().err(),
                    "atMs": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)}));
                if res.is_ok() { ok_max = ok_max.max(upd); } else { echec_min = echec_min.min(upd); }
            }
            // sub-n - ne pas depasser une conversation en echec : on la retentera.
            since = since.max(if echec_min == i64::MAX { ok_max } else { ok_max.min(echec_min - 1) });
        }
    });
}

pub(crate) fn attach_on_startup(app: &AppHandle) {
    start_vm_mirror(app);
    // providers — in-session model changes are journaled (model_switch)
    // when the conversation already lives in the daemon.
    let listener_app = app.clone();
    tauri::Listener::listen(app, "axe://model-switch", move |event| {
        let Ok(payload) = serde_json::from_str::<Value>(event.payload()) else { return };
        let (Some(id), Some(to)) = (
            payload.get("conversationId").and_then(Value::as_str).map(str::to_string),
            payload.get("to").cloned(),
        ) else {
            return;
        };
        let app = listener_app.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(client) = connect(&app).await {
                if client.call("sessions.get", json!({"sessionId": id})).await.is_ok() {
                    let _ = client
                        .call("sessions.set_model", json!({"sessionId": id, "model": to}))
                        .await;
                }
            }
        });
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = connect(&app).await {
            tracing::warn!(error = %err, "unable to attach to the background service");
        }
    });
}

#[tauri::command]
pub(crate) async fn daemon_status(
    app: AppHandle,
    connection: Option<String>, // remote
) -> std::result::Result<Value, String> {
    // remote
    if let Some(id) = connection.as_deref().filter(|id| *id != crate::connections::LOCAL_ID) {
        let mut status = crate::connections::call_on(&app, Some(id), "status", json!({})).await?;
        status["running"] = json!(true);
        status["remote"] = json!(true);
        return Ok(status);
    }
    // remote end
    let lock = axecode_daemon::protocol::read_lock(&data_dir()?);
    let state = app.state::<DaemonState>();
    let connected = state.client.lock().await.as_ref().is_some_and(|c| !c.is_closed());
    if !connected && lock.is_none() {
        return Ok(json!({"running": false}));
    }
    let client = connect(&app).await?;
    let mut status = client.call("status", json!({})).await?;
    status["running"] = json!(true);
    Ok(status)
}

#[derive(Deserialize)]
pub(crate) struct DaemonShutdownInput {
    #[serde(default)]
    force: bool,
    #[serde(default)]
    connection: Option<String>, // remote
}

#[tauri::command]
pub(crate) async fn daemon_shutdown(
    app: AppHandle,
    input: DaemonShutdownInput,
) -> std::result::Result<Value, String> {
    // remote
    if let Some(id) = input.connection.as_deref().filter(|id| *id != crate::connections::LOCAL_ID) {
        return crate::connections::call_on(&app, Some(id), "shutdown", json!({"force": input.force})).await;
    }
    // remote end
    let client = connect(&app).await?;
    let result = client.call("shutdown", json!({"force": input.force})).await?;
    *app.state::<DaemonState>().client.lock().await = None;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn daemon_sessions(
    app: AppHandle,
    connection: Option<String>, // remote
) -> std::result::Result<Value, String> {
    crate::connections::call_on(&app, connection.as_deref(), "sessions.list", json!({})).await
}

#[derive(Deserialize)]
pub(crate) struct DaemonCallInput {
    method: String,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    connection: Option<String>, // remote
}

/// Generic passthrough for the Agents view, `/tree`, etc.
#[tauri::command]
pub(crate) async fn daemon_call(
    app: AppHandle,
    input: DaemonCallInput,
) -> std::result::Result<Value, String> {
    crate::connections::call_on(&app, input.connection.as_deref(), &input.method, input.params).await
}

/// harness — direct daemon call for other IDE modules.
pub(crate) async fn daemon_call_value(
    app: &AppHandle,
    method: &str,
    params: Value,
) -> std::result::Result<Value, String> {
    connect(app).await?.call(method, params).await
}

// ----- chat bridge: IDE conversations run as daemon REPL sessions ----------

#[derive(Default)]
pub(crate) struct BridgeTurn {
    workspace_id: String,
    in_text: bool,
    in_thinking: bool,
    /// parcours-collegue — dernière erreur affichée (journal puis flux : une seule fois).
    last_error: Option<String>,
    /// flux-unique — source (client démon) qui alimente ce tour, et dernier événement reçu.
    stream_owner: Option<(String, std::time::Instant)>,
}

/// flux-unique — le même tour peut arriver par plusieurs clients démon (démon local
/// + une ou plusieurs connexions distantes vers la même VM, ou une connexion rouverte
/// pendant que l'ancienne vit encore). Chaque client relaie les mêmes deltas avec son
/// propre retard : le texte s'affichait en double, entremêlé (« Ça corÇa corrige »).
/// Une seule source alimente un tour ; une autre ne prend la main que si la première
/// se tait depuis plus de `STREAM_OWNER_TIMEOUT`.
const STREAM_OWNER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

pub(crate) fn accept_stream_source(
    owner: &mut Option<(String, std::time::Instant)>,
    source: &str,
    now: std::time::Instant,
) -> bool {
    match owner {
        Some((id, seen)) if id != source && now.saturating_duration_since(*seen) < STREAM_OWNER_TIMEOUT => false,
        _ => {
            *owner = Some((source.to_string(), now));
            true
        }
    }
}

#[derive(Default)]
pub(crate) struct Bridge {
    turns: StdMutex<HashMap<String, BridgeTurn>>,
    /// commandes — conversation -> dossier, pour suivre les tours lancés par le
    /// service lui-même (réveil /heartbeat, /autonomous) : avant, ils étaient ignorés.
    known: StdMutex<HashMap<String, String>>,
}

/// commandes — `(message, at_ms)` si l'entrée de journal est un réveil /heartbeat.
pub(crate) fn heartbeat_from_entry(data: &Value) -> Option<(String, i64)> {
    if data.get("kind").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let message = data.get("message")?;
    if message.get("role").and_then(Value::as_str) != Some("user") {
        return None;
    }
    let text: String = message
        .get("parts")?
        .as_array()?
        .iter()
        .filter(|p| p.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|p| p.get("text").and_then(Value::as_str))
        .collect();
    let ts = data.get("ts").and_then(Value::as_i64).unwrap_or(0);
    // guet — réveil d'un guet : même bulle discrète « guet g… : terminée ».
    if let Some((id, statut, _)) = axecode_app::guet::lire_reveil(&text) {
        return Some((format!("guet {id} : {}", axecode_app::guet::libelle_statut(&statut)), ts));
    }
    // Mode sans fin : la relance passe telle quelle (bulle « sans fin : relance n° … »).
    if axecode_app::session_commands::is_sans_fin_continue(&text) {
        return Some((text.trim().to_string(), ts));
    }
    let (body, at_ms) = axecode_app::session_commands::parse_heartbeat_text(&text)?;
    Some((body, at_ms.unwrap_or(ts)))
}

/// commandes — un tour que l'IDE n'a pas lancé commence (réveil, continuation) :
/// il faut le suivre si la conversation est connue de ce poste.
fn adopts_turn(event: &DaemonEvent) -> bool {
    match event.event.as_str() {
        "entry" => heartbeat_from_entry(&event.data).is_some(),
        "status" => event.data.get("status").and_then(Value::as_str) == Some("running"),
        _ => false,
    }
}

fn bridge(app: &AppHandle) -> tauri::State<'_, Bridge> {
    app.state::<Bridge>()
}

/// Whether chat turns go through the REPL agent (Settings > Outils).
pub(crate) fn repl_agent_enabled() -> bool {
    data_dir()
        .map(|dir| axecode_app::repl::ReplSettings::load(&dir).agent_enabled)
        .unwrap_or(true)
}

// v2-l2.4c — espace cloud : l'IDE travaille sur un identifiant virtuel
// `axe-cloud://<connexion>/<racine>` qui n'existe pas sur le poste. L'agent doit
// alors tourner sur le service, dans le dossier réel exposé par `fs.root`.

/// Identifiant de connexion d'un chemin d'espace virtuel cloud (le segment
/// entre `axe-cloud://` et le `/` suivant), ou `None` pour un dossier local.
pub(crate) fn cloud_connection_id(workspace_path: &Path) -> Option<String> {
    let raw = workspace_path.to_string_lossy();
    let rest = raw.strip_prefix("axe-cloud://")?;
    let connection = rest.split('/').next().unwrap_or("").trim();
    if connection.is_empty() {
        None
    } else {
        Some(connection.to_string())
    }
}

/// Chemin réel côté service d'un espace cloud, par un appel `fs.root` sur la
/// connexion. `None` quand le chemin n'est pas cloud ou que l'appel échoue.
pub(crate) async fn cloud_service_workspace(
    app: &AppHandle,
    workspace_path: &Path,
) -> Option<PathBuf> {
    let connection = cloud_connection_id(workspace_path)?;
    let root = crate::connections::call_on(app, Some(&connection), "fs.root", json!({}))
        .await
        .ok()?;
    let path = root.get("path").and_then(Value::as_str).map(str::trim)?;
    if path.is_empty() {
        None
    } else {
        // cloud-sous-dossier — `axe-cloud://<connexion>/<racine>/<sous/dossier>` ouvert
        // depuis l'accueil : l'agent travaille dans le sous-dossier, pas à la racine.
        let mut out = PathBuf::from(path);
        for part in cloud_subdir_parts(workspace_path).unwrap_or_default() {
            out.push(part);
        }
        Some(out)
    }
}

/// Segments du sous-dossier d'un chemin virtuel cloud (après `<connexion>/<racine>`).
/// `None` si un segment est dangereux (`..`, `.`, `\`, `:`).
pub(crate) fn cloud_subdir_parts(workspace_path: &Path) -> Option<Vec<String>> {
    let raw = workspace_path.to_string_lossy();
    let rest = raw.strip_prefix("axe-cloud://")?;
    let parts: Vec<String> = rest
        .split('/')
        .filter(|p| !p.is_empty())
        .skip(2)
        .map(str::to_string)
        .collect();
    if parts
        .iter()
        .any(|p| p == "." || p == ".." || p.contains('\\') || p.contains(':'))
    {
        return None;
    }
    Some(parts)
}

pub(crate) fn is_bridged(app: &AppHandle, conversation_id: &str) -> bool {
    bridge(app)
        .turns
        .lock()
        .map(|t| t.contains_key(conversation_id))
        .unwrap_or(false)
}

/// Runs a chat turn in the daemon. `conversation_id` is the session id.
/// file-demon — prépare la session du service et le message (commun à
/// l'envoi direct et à la file d'attente tenue par le service).
async fn prepare_repl(
    app: &AppHandle,
    state: &DesktopState,
    input: &SendMessageInput,
) -> std::result::Result<(DaemonClient, SavedConversation, ChatMessage, ModelRef, bool, String), String> {
    let workspace_root = normalize_workspace_root(&input.workspace_path).map_err(error_to_string)?;
    let workspace_id = workspace_root.display().to_string();
    let stored = state
        .store
        .load_conversation(&workspace_id, &input.conversation_id)
        .map_err(error_to_string)?;
    // parcours-collegue — conversation d'espace créée par « + » : pas de ligne locale.
    let (mut conversation, adopted) = conversation_to_send(
        stored,
        cloud_connection_id(&workspace_root).is_some(),
        &workspace_id,
        &input.conversation_id,
        &state.default_model,
    )?;
    let model = model_with_optional_selection(
        &conversation.model,
        input.model.as_ref().map(|m| ModelInput { provider: m.provider.clone(), name: m.name.clone() }),
        input.thinking,
    );
    // v2-l2.4c — sur un chemin virtuel cloud, le prompt additionnel peut
    // rester vide : cela ne doit pas bloquer l'envoi.
    let extra = system_prompt_for_workspace(&workspace_root, "").unwrap_or_default();
    let message = build_user_message(
        input.text.trim(),
        &input.attachments,
        &workspace_root,
        None,
        input.message_visibility.unwrap_or(MessageVisibilityInput::Normal),
    );
    // un-seul-espace - conversation d'un espace cloud : le tour part sur le daemon
    // de la VM (avant : daemon LOCAL du PC, d'ou les messages sans reponse).
    let client = match cloud_connection_id(&workspace_root) {
        Some(id) => crate::connections::connect_remote(app, &id).await?,
        None => connect(app).await?,
    };
    // v2-l2.4c — espace cloud : l'agent tourne sur le service, dans le
    // chemin réel (`fs.root`) ; l'IDE ne garde que l'identifiant virtuel.
    // freechat — sinon, une conversation libre travaille dans son dossier privé.
    let session_workspace = match cloud_service_workspace(app, &workspace_root).await {
        Some(service_root) => service_root,
        None => crate::freechat::session_workspace(&workspace_root, &conversation.id),
    };
    let session_name = crate::freechat::session_name(&conversation.title, input.text.trim());
    let ensure = json!({
        "sessionId": conversation.id,
        "request": {
            "name": session_name,
            "workspaceId": session_workspace.display().to_string(),
            "model": model,
            "systemPromptExtra": extra.trim(),
        },
        "history": conversation.history,
    });
    let local = cloud_connection_id(&workspace_root).is_none();
    let mut client = client;
    let mut ensured = client.call("sessions.ensure", ensure.clone()).await;
    // moteur-local — a local daemon that stopped answering: forget it, the next
    // connection probes it and replaces it, then the request is sent once more.
    if local && ensured.as_ref().is_err_and(|e| axecode_daemon::client::is_timeout(e)) {
        *app.state::<DaemonState>().client.lock().await = None;
        client = connect(app).await?;
        ensured = client.call("sessions.ensure", ensure).await;
    }
    ensured.map_err(|e| {
        if local && axecode_daemon::client::is_timeout(&e) {
            data_dir()
                .map(|dir| axecode_daemon::client::not_started(&dir, "il ne répond pas (sessions.ensure, 60 s)"))
                .unwrap_or(e)
        } else {
            e
        }
    })?;
    // parcours-collegue — conversation adoptée : son modèle n'est connu que du service,
    // le modèle choisi dans le compositeur lui est toujours appliqué.
    if adopted || conversation.model != model {
        client
            .call("sessions.set_model", json!({"sessionId": conversation.id, "model": model}))
            .await?;
    }
    Ok((client, conversation, message, model, adopted, workspace_id))
}

/// reecrire-repl — « Modifier » un message déjà envoyé dans une conversation REPL
/// (sans dossier, dossier en mode REPL) : la branche du journal repart du parent
/// du message visé (`sessions.move_leaf`), puis le nouveau texte est envoyé au REPL.
/// Avant, la réécriture repassait par l'agent classique, sans le REPL.
pub(crate) fn rewrite_parent_entry(
    history: &[ChatMessage],
    tree: &Value,
    index: usize,
) -> std::result::Result<String, String> {
    let target = history.get(index).ok_or("index de réécriture hors limites")?;
    if !crate::turns::is_rewritable_user_message(target) {
        return Err("l'index de réécriture doit viser un message utilisateur modifiable".into());
    }
    let rank = history[..index].iter().filter(|m| crate::turns::is_rewritable_user_message(m)).count();
    let entries: Vec<axecode_core::session::JournalEntry> = tree
        .get("entries")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .ok_or("journal illisible")?;
    let by_id: std::collections::HashMap<&str, &axecode_core::session::JournalEntry> =
        entries.iter().map(|e| (e.id.as_str(), e)).collect();
    let mut path = Vec::new();
    let mut cursor = tree.get("leaf").and_then(Value::as_str).and_then(|id| by_id.get(id).copied());
    while let Some(entry) = cursor {
        path.push(entry);
        if path.len() > entries.len() {
            break;
        }
        cursor = entry.parent.as_deref().and_then(|id| by_id.get(id).copied());
    }
    path.reverse();
    let found = path
        .iter()
        .filter(|e| matches!(&e.kind, axecode_core::session::JournalEntryKind::Message { message, .. }
            if crate::turns::is_rewritable_user_message(message)))
        .nth(rank)
        .ok_or("message à modifier introuvable dans le journal")?;
    found.parent.clone().ok_or_else(|| "message à modifier sans parent".into())
}

pub(crate) async fn send_repl_message(
    app: AppHandle,
    state: &DesktopState,
    input: &SendMessageInput,
) -> std::result::Result<(), String> {
    let (client, mut conversation, message, model, adopted, workspace_id) =
        prepare_repl(&app, state, input).await?;
    if let Some(index) = input.rewrite_from_history_index {
        let history: Vec<ChatMessage> = serde_json::from_value(
            client.call("sessions.history", json!({"sessionId": conversation.id})).await?,
        )
        .map_err(|e| e.to_string())?;
        let tree = client.call("sessions.tree", json!({"sessionId": conversation.id})).await?;
        let parent = rewrite_parent_entry(&history, &tree, index)?;
        client
            .call("sessions.move_leaf", json!({"sessionId": conversation.id, "entryId": parent, "label": "réécriture"}))
            .await?;
        conversation.history = history;
        conversation.history.truncate(index);
    }
    if let Ok(mut known) = bridge(&app).known.lock() {
        known.insert(conversation.id.clone(), workspace_id.clone());
    }
    if let Ok(mut turns) = bridge(&app).turns.lock() {
        turns.insert(
            conversation.id.clone(),
            BridgeTurn { workspace_id: workspace_id.clone(), ..Default::default() },
        );
    }
    register_active_turn(&app, state, &workspace_id, &conversation.id).await;
    let _ = emit_agent_event(&app, &workspace_id, &conversation.id, &AgentEvent::TurnStarted);
    // Mirror the user message in the legacy store right away (titles, lists).
    conversation.history.push(message.clone());
    conversation.model = model;
    if !adopted {
        let _ = state.store.save_conversation(&conversation);
    }
    client
        .call("sessions.send", json!({"sessionId": conversation.id, "message": message}))
        .await?;
    Ok(())
}

/// parcours-collegue — la conversation à envoyer, et si elle est « adoptée ».
/// Une conversation d'un espace cloud créée par « + » (`sessions.create` sur la VM)
/// n'a pas de ligne dans le magasin du PC : avant, l'envoi s'arrêtait sur
/// « conversation introuvable ». Le service la connaît (historique, titre) : on l'envoie
/// telle quelle, sans l'écrire dans le magasin du PC. Hors espace cloud, rien ne change.
pub(crate) fn conversation_to_send(
    stored: Option<SavedConversation>,
    cloud_workspace: bool,
    workspace_id: &str,
    conversation_id: &str,
    default_model: &ModelRef,
) -> std::result::Result<(SavedConversation, bool), String> {
    match stored {
        Some(conversation) => Ok((conversation, false)),
        None if cloud_workspace => Ok((
            SavedConversation {
                id: conversation_id.to_string(),
                workspace_id: workspace_id.to_string(),
                title: String::new(),
                model: default_model.clone(),
                mode_model_settings: ModeModelSettings::new(default_model),
                system_prompt: String::new(),
                todo_list: TodoListState::default(),
                plan_workflow: PlanWorkflowState::default(),
                goal_workflow: GoalWorkflowState::default(),
                history: Vec::new(),
            },
            true,
        )),
        None => Err("conversation introuvable".into()),
    }
}

/// parcours-collegue — message d'une entrée de journal « turn_error » (événement `entry`).
pub(crate) fn journal_turn_error(data: &Value) -> Option<String> {
    if data.get("kind").and_then(Value::as_str) != Some("extension")
        || data.get("name").and_then(Value::as_str) != Some("turn_error")
    {
        return None;
    }
    let message = data
        .get("payload")
        .and_then(|payload| payload.get("error"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    (!message.is_empty()).then(|| message.to_string())
}

/// parcours-collegue — la même erreur arrive deux fois (entrée de journal puis flux) :
/// elle n'est transmise qu'une fois.
fn first_turn_error(turn: &mut BridgeTurn, message: String) -> Option<String> {
    if turn.last_error.as_deref() == Some(message.as_str()) {
        return None;
    }
    turn.last_error = Some(message.clone());
    Some(message)
}

pub(crate) async fn cancel_repl_turn(app: &AppHandle, conversation_id: &str) -> bool {
    // un-seul-espace - arreter aussi le tour s'il tourne sur la VM.
    let ids: Vec<String> = app.state::<crate::connections::ConnectionsState>().clients.lock().await.keys().cloned().collect();
    let mut stopped = false;
    for id in ids {
        if let Ok(c) = crate::connections::connect_remote(app, &id).await {
            stopped |= c.call("sessions.stop", json!({"sessionId": conversation_id})).await.is_ok();
        }
    }
    if stopped { return true; }
    match connect(app).await {
        Ok(client) => client
            .call("sessions.stop", json!({"sessionId": conversation_id}))
            .await
            .is_ok(),
        Err(_) => false,
    }
}

fn close_open_parts(app: &AppHandle, conversation_id: &str, turn: &mut BridgeTurn) {
    if turn.in_text {
        let _ = emit_agent_event(app, &turn.workspace_id, conversation_id, &AgentEvent::TextFinished);
        turn.in_text = false;
    }
    if turn.in_thinking {
        let _ = emit_agent_event(app, &turn.workspace_id, conversation_id, &AgentEvent::ThinkingFinished);
        turn.in_thinking = false;
    }
}

/// Translates daemon events of bridged sessions into chat `AgentEvent`s.
pub(crate) fn bridge_event(app: &AppHandle, event: &DaemonEvent, source: &str) {
    let Some(session_id) = event.session_id.as_deref() else { return };
    let mut events: Vec<AgentEvent> = Vec::new();
    let mut finished = false;
    let workspace_id = {
        let bridge = bridge(app);
        let Ok(mut turns) = bridge.turns.lock() else { return };
        // commandes — tour lancé par le service (réveil /heartbeat, /autonomous).
        if !turns.contains_key(session_id) && adopts_turn(event) {
            let known = bridge.known.lock().ok().and_then(|k| k.get(session_id).cloned());
            let workspace = known.or_else(|| {
                app.state::<DesktopState>().store.conversation_workspace_by_id(session_id).ok().flatten()
            });
            if let Some(workspace_id) = workspace {
                // Enregistré AVANT l'émission de « turn_started » (numéros d'ordre de la reprise),
                // puis signalé à l'accueil et aux listes (active-turns-changed).
                let state = app.state::<DesktopState>();
                let ajoute = state
                    .active_turn_details
                    .lock()
                    .map(|mut active| {
                        crate::turns::record_adopted_turn(&mut active, &workspace_id, session_id, crate::turns::now_ms())
                    })
                    .unwrap_or(false);
                if ajoute {
                    let app = app.clone();
                    let details = state.active_turn_details.clone();
                    tauri::async_runtime::spawn(async move {
                        emit_active_turns_changed(&app, &details).await;
                    });
                }
                turns.insert(session_id.to_string(), BridgeTurn { workspace_id, ..Default::default() });
                events.push(AgentEvent::TurnStarted);
            }
        }
        let Some(turn) = turns.get_mut(session_id) else { return };
        if matches!(event.event.as_str(), "stream" | "entry")
            && !accept_stream_source(&mut turn.stream_owner, source, std::time::Instant::now())
        {
            return;
        }
        match event.event.as_str() {
            "stream" => {
                let data = event.data.get("event").cloned().unwrap_or_default();
                let kind = data.get("type").and_then(Value::as_str).unwrap_or("");
                let text = |key: &str| data.get(key).and_then(Value::as_str).unwrap_or("").to_string();
                match kind {
                    "text_delta" => {
                        if turn.in_thinking {
                            events.push(AgentEvent::ThinkingFinished);
                            turn.in_thinking = false;
                        }
                        if !turn.in_text {
                            events.push(AgentEvent::TextStarted);
                            turn.in_text = true;
                        }
                        events.push(AgentEvent::TextChunk { delta: text("delta") });
                    }
                    "thinking_delta" => {
                        if !turn.in_thinking {
                            events.push(AgentEvent::ThinkingStarted);
                            turn.in_thinking = true;
                        }
                        events.push(AgentEvent::ThinkingChunk { delta: text("delta") });
                    }
                    "repl_start" => {
                        if turn.in_text {
                            events.push(AgentEvent::TextFinished);
                            turn.in_text = false;
                        }
                        if turn.in_thinking {
                            events.push(AgentEvent::ThinkingFinished);
                            turn.in_thinking = false;
                        }
                        let id = text("callId");
                        let code = text("code");
                        let summary = code.lines().find(|l| !l.trim().is_empty()).unwrap_or("").to_string();
                        events.push(AgentEvent::ToolStarted { id: id.clone(), name: "python".into() });
                        events.push(AgentEvent::ToolReady { id, summary, args_pretty: code });
                    }
                    "repl_stream" => events.push(AgentEvent::ToolOutputDelta {
                        id: text("callId"),
                        delta: text("text"),
                    }),
                    "repl_done" => {
                        let output = [text("stdout"), text("stderr")]
                            .into_iter()
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join("\n");
                        events.push(AgentEvent::ToolFinished {
                            id: text("callId"),
                            output,
                            is_error: data.get("isError").and_then(Value::as_bool).unwrap_or(false),
                            file_changes: Vec::new(),
                            images: Vec::new(),
                            meta: Some(json!({"repl": data})),
                        });
                        for change in data.get("fileChanges").and_then(Value::as_array).into_iter().flatten() {
                            if let Some(path) = change.get("path").and_then(Value::as_str) {
                                emit_workspace_file_change(app, Path::new(&turn.workspace_id), path);
                            }
                        }
                    }
                    "turn_error" => {
                        if let Some(message) = first_turn_error(turn, text("error")) {
                            events.push(AgentEvent::Error { message });
                        }
                    }
                    // reprise — stream cut, the daemon sends the request
                    // again: the live message starts over.
                    "stream_retry" => {
                        turn.in_text = false;
                        turn.in_thinking = false;
                        events.push(AgentEvent::StreamRetry);
                    }
                    // bascule — fournisseur en panne : la suite part chez un secours.
                    "provider_failover" => {
                        turn.in_text = false;
                        turn.in_thinking = false;
                        events.push(AgentEvent::ProviderFailover { from: text("from"), to: text("to") });
                    }
                    _ => {}
                }
            }
            // parcours-collegue — erreur de tour seulement journalisée (fournisseur absent de
            // l'espace, moteur Python arrêté, worker relancé trop souvent : daemon worker.rs) :
            // avant, le tour se terminait sans rien afficher.
            "entry" => {
                if let Some((message, at_ms)) = heartbeat_from_entry(&event.data) {
                    events.push(AgentEvent::HeartbeatReceived { message, at_ms });
                }
                if let Some(message) = journal_turn_error(&event.data) {
                    if let Some(message) = first_turn_error(turn, message) {
                        events.push(AgentEvent::Error { message });
                    }
                }
            }
            "status" => {
                if event.data.get("status").and_then(Value::as_str) != Some("running") {
                    finished = true;
                }
            }
            _ => {}
        }
        if finished {
            let mut turn = turns.remove(session_id).unwrap_or_default();
            close_open_parts(app, session_id, &mut turn);
            turn.workspace_id
        } else {
            turn.workspace_id.clone()
        }
    };
    for agent_event in &events {
        let _ = emit_agent_event(app, &workspace_id, session_id, agent_event);
    }
    if finished {
        let app = app.clone();
        let session_id = session_id.to_string();
        tauri::async_runtime::spawn(async move { finish_turn(app, workspace_id, session_id).await });
    }
}

/// Mirrors the journal transcript into the legacy store and closes the turn.
async fn finish_turn(app: AppHandle, workspace_id: String, session_id: String) {
    let state = app.state::<DesktopState>();
    if let Ok(client) = connect(&app).await {
        if let Ok(history) = client.call("sessions.history", json!({"sessionId": session_id})).await {
            if let Ok(history) = serde_json::from_value::<Vec<ChatMessage>>(history) {
                if let Ok(Some(mut conversation)) = state.store.load_conversation(&workspace_id, &session_id) {
                    conversation.history = history;
                    let _ = state.store.save_conversation(&conversation);
                }
            }
        }
    }
    // file-envoi-affiche — pendant la copie, le service a déjà envoyé le message
    // suivant de la file et le pont a adopté son tour (« turn_started » émis) : la fin
    // de l'ancien tour, émise maintenant, arriverait APRÈS ce début et l'IDE montrerait
    // « Envoyer » (et plus de suivi) pendant tout le nouveau tour. Ce tour-là finira seul.
    if relaunched(&app, &session_id) {
        return;
    }
    let _ = emit_agent_event(&app, &workspace_id, &session_id, &AgentEvent::TurnFinished { duration_ms: None });
    state
        .active_turn_details
        .lock()
        .map(|mut active| active.remove(&session_id))
        .ok();
    emit_active_turns_changed(&app, &state.active_turn_details).await;
}

/// file-envoi-affiche — un nouveau tour de la session est déjà suivi par le pont.
fn relaunched(app: &AppHandle, session_id: &str) -> bool {
    bridge(app).turns.lock().map(|turns| turns.contains_key(session_id)).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tour relancé par le service (formes réelles : dossier local sous forme \\?\) : il entre
    // dans les tours en cours, et un tour déjà suivi n'est pas remis à zéro.
    #[test]
    fn tour_adopte_compte_comme_tour_en_cours() {
        let mut active = HashMap::new();
        let ws = r"\\?\C:\Users\utilisateur\Documents\mon-projet";
        let id = "45127dc0-5b2f-4f50-a166-5a7523cc769e";
        assert!(crate::turns::record_adopted_turn(&mut active, ws, id, 1));
        let tours = crate::turns::active_turn_summaries_from_map(&active);
        assert_eq!(tours.len(), 1);
        assert_eq!(tours[0].workspace_id, ws);
        assert_eq!(tours[0].conversation_id, id);
        active.get_mut(id).unwrap().next_sequence = 7;
        assert!(!crate::turns::record_adopted_turn(&mut active, ws, id, 2));
        assert_eq!(active[id].next_sequence, 7);
        assert_eq!(active[id].started_at_ms, 1);
    }

    // reecrire-repl — « Modifier » le 2e message : la branche repart de la réponse 1.
    #[test]
    fn reecriture_repart_du_parent_du_message() {
        use axecode_core::session::{JournalEntry, JournalEntryKind};
        let msg = |id: &str, parent: &str, m: ChatMessage| JournalEntry {
            id: id.into(), parent: Some(parent.into()), ts: 0,
            kind: JournalEntryKind::Message { message: m, usage: None, turn_id: None },
        };
        let root = JournalEntry { id: "r".into(), parent: None, ts: 0, kind: JournalEntryKind::SessionCreated {
            name: "x".into(), workspace_id: "w".into(), model: ModelRef::new("p", "m"), parent_id: None, system_prompt_extra: None } };
        let entries = vec![root,
            msg("u1", "r", ChatMessage::user_text("un")), msg("a1", "u1", ChatMessage::assistant_text("A")),
            msg("u2", "a1", ChatMessage::user_text("deux")), msg("a2", "u2", ChatMessage::assistant_text("B"))];
        let tree = json!({"leaf": "a2", "entries": entries});
        let history = vec![ChatMessage::user_text("un"), ChatMessage::assistant_text("A"),
            ChatMessage::user_text("deux"), ChatMessage::assistant_text("B")];
        assert_eq!(rewrite_parent_entry(&history, &tree, 2).unwrap(), "a1");
        assert_eq!(rewrite_parent_entry(&history, &tree, 0).unwrap(), "r");
        assert!(rewrite_parent_entry(&history, &tree, 1).is_err());
    }

    // flux-unique — reproduit la capture : deux clients démon relaient le même flux
    // avec un décalage ; sans filtre « Ça corÇa corrige », avec filtre le texte exact.
    #[test]
    fn doubled_stream_from_two_clients_is_filtered() {
        let deltas = ["Ça cor", "rige", " l'orthographe."];
        // Ordre d'arrivée : A0, B0, A1, A2, B1, B2 (B en retard sur A).
        let arrivals = [("A", 0), ("B", 0), ("A", 1), ("A", 2), ("B", 1), ("B", 2)];
        let naive: String = arrivals.iter().map(|(_, i)| deltas[*i]).collect();
        assert!(naive.starts_with("Ça corÇa corrige"));
        let now = std::time::Instant::now();
        let mut owner = None;
        let filtered: String = arrivals
            .iter()
            .filter(|(src, _)| accept_stream_source(&mut owner, src, now))
            .map(|(_, i)| deltas[*i])
            .collect();
        assert_eq!(filtered, "Ça corrige l'orthographe.");
        // La source muette depuis plus du délai cède la main (connexion morte).
        let later = now + STREAM_OWNER_TIMEOUT + std::time::Duration::from_secs(1);
        assert!(accept_stream_source(&mut owner, "B", later));
        assert!(!accept_stream_source(&mut owner, "A", later));
    }

    // v2-l2.4c — analyse pure du chemin d'espace virtuel cloud.
    #[test]
    fn cloud_connection_id_reads_the_virtual_path() {
        assert_eq!(
            cloud_connection_id(Path::new("axe-cloud://axe-cloud/work")).as_deref(),
            Some("axe-cloud")
        );
        assert_eq!(
            cloud_connection_id(Path::new("axe-cloud://conn-abcd/srv/projet")).as_deref(),
            Some("conn-abcd")
        );
        // Racine absente ou vide : on ne garde que la connexion connue.
        assert_eq!(
            cloud_connection_id(Path::new("axe-cloud://conn-abcd")).as_deref(),
            Some("conn-abcd")
        );
        assert_eq!(
            cloud_connection_id(Path::new("axe-cloud://conn-abcd/")).as_deref(),
            Some("conn-abcd")
        );
        // Connexion vide : pas un espace cloud exploitable.
        assert_eq!(cloud_connection_id(Path::new("axe-cloud://")), None);
        assert_eq!(cloud_connection_id(Path::new("axe-cloud:///work")), None);
        // Chemins locaux ignorés.
        assert_eq!(cloud_connection_id(Path::new("/home/user/projet")), None);
        assert_eq!(cloud_connection_id(Path::new("C:\\projets\\demo")), None);
    }
}

#[cfg(test)]
mod bridge_turn_error_tests {
    use super::*;

    // Entrée diffusée par un vrai démon dont l'espace n'a pas le fournisseur axe-cloud
    // (22/10, scripts/faux-compteur/essai-demon.mjs) : aucun événement de flux, seulement
    // `entry` (worker_restart x3 puis turn_error), puis `status: idle`.
    fn entree(error: &str) -> Value {
        json!({"id": "a8950def", "parent": "bcf21100", "ts": 1792666695889u64,
               "kind": "extension", "name": "turn_error", "payload": {"error": error}})
    }

    #[test]
    fn reveil_heartbeat_reconnu_dans_le_journal() {
        let entry = json!({"kind": "message", "ts": 5, "message": {"role": "user", "parts": [
            {"type": "text", "text": axecode_app::session_commands::heartbeat_text("coucou", 42)}]}});
        assert_eq!(heartbeat_from_entry(&entry), Some(("coucou".to_string(), 42)));
        let nu = json!({"kind": "message", "ts": 5, "message": {"role": "user", "parts": [
            {"type": "text", "text": "<heartbeat>\ncoucou\n</heartbeat>"}]}});
        assert_eq!(heartbeat_from_entry(&nu), Some(("coucou".to_string(), 5)));
        let normal = json!({"kind": "message", "message": {"role": "user", "parts": [{"type": "text", "text": "bonjour"}]}});
        assert_eq!(heartbeat_from_entry(&normal), None);
        let guet = json!({"kind": "message", "ts": 9, "message": {"role": "user", "parts": [
            {"type": "text", "text": "<guet id=\"g1a2b3c\" statut=\"termine\" at_ms=\"9\">\nfini\n</guet>"}]}});
        assert_eq!(heartbeat_from_entry(&guet), Some(("guet g1a2b3c : terminée".to_string(), 9)));
        let assistant = json!({"kind": "message", "message": {"role": "assistant", "parts": [{"type": "text", "text": "<heartbeat>\nx\n</heartbeat>"}]}});
        assert_eq!(heartbeat_from_entry(&assistant), None);
        // Mode sans fin : la relance est suivie (tour adopté) et passée telle quelle à l'IDE.
        let relance = axecode_app::session_commands::sans_fin_continue_text("lot 3", 7, 2);
        let sans_fin = json!({"kind": "message", "ts": 7, "message": {"role": "user", "parts": [{"type": "text", "text": relance.clone()}]}});
        assert_eq!(heartbeat_from_entry(&sans_fin), Some((relance, 7)));
    }

    #[test]
    fn erreur_seulement_journalisee_est_transmise() {
        assert_eq!(
            journal_turn_error(&entree("runtime error: provider `axe-cloud` is not declared")).as_deref(),
            Some("runtime error: provider `axe-cloud` is not declared")
        );
        let relance = json!({"kind": "extension", "name": "worker_restart", "payload": {"attempt": 1}});
        assert_eq!(journal_turn_error(&relance), None);
        let message = json!({"kind": "message", "message": {"role": "user", "parts": []}});
        assert_eq!(journal_turn_error(&message), None);
        assert_eq!(journal_turn_error(&entree("  ")), None);
    }

    #[test]
    fn meme_erreur_journal_puis_flux_une_seule_fois() {
        // 401 du compteur : le démon envoie l'entrée de journal PUIS l'événement de flux.
        let mut turn = BridgeTurn::default();
        let m = "auth error: Anthropic rejected the API key (authentication_error: Clé invalide ou révoquée.). Check the key in Settings > Providers.".to_string();
        assert_eq!(first_turn_error(&mut turn, m.clone()), Some(m.clone()));
        assert_eq!(first_turn_error(&mut turn, m.clone()), None);
        assert_eq!(first_turn_error(&mut turn, "autre".into()).as_deref(), Some("autre"));
    }
}

#[cfg(test)]
mod conversation_to_send_tests {
    use super::*;

    fn model() -> ModelRef {
        ModelRef::new("google", "gemini-3.8-flash")
    }

    // parcours-collegue — « + » dans l'espace d'un collègue : session créée sur la VM,
    // aucune ligne dans le magasin du PC. Avant : « conversation not found ».
    #[test]
    fn espace_cloud_conversation_absente_du_pc_est_envoyee() {
        let ws = "axe-cloud://axe-cloud/home/collegue/work";
        let (conversation, adopted) = conversation_to_send(None, true, ws, "8b198dda", &model())
            .expect("une conversation d'espace doit pouvoir recevoir un message");
        assert!(adopted);
        assert_eq!(conversation.id, "8b198dda");
        assert_eq!(conversation.workspace_id, ws);
        assert!(conversation.history.is_empty());
    }

    #[test]
    fn conversation_du_pc_inchangee() {
        let stored = conversation_to_send(None, true, "axe-cloud://c/work", "a", &model()).unwrap().0;
        let mut local = stored.clone();
        local.title = "Locale".into();
        let (conversation, adopted) =
            conversation_to_send(Some(local), false, "C:/projets/x", "a", &model()).unwrap();
        assert!(!adopted);
        assert_eq!(conversation.title, "Locale");
    }

    #[test]
    fn hors_espace_cloud_toujours_introuvable() {
        let err = conversation_to_send(None, false, "C:/projets/x", "zz", &model()).unwrap_err();
        assert_eq!(err, "conversation introuvable");
    }
}

#[cfg(test)]
mod cloud_subdir_tests {
    use super::cloud_subdir_parts;
    use std::path::Path;

    #[test]
    fn subdir_follows_virtual_path() {
        assert_eq!(cloud_subdir_parts(Path::new("axe-cloud://axe-cloud/work")), Some(vec![]));
        assert_eq!(
            cloud_subdir_parts(Path::new("axe-cloud://axe-cloud/work/portail/src")),
            Some(vec!["portail".to_string(), "src".to_string()])
        );
        assert_eq!(cloud_subdir_parts(Path::new("axe-cloud://axe-cloud/work/../etc")), None);
        assert_eq!(cloud_subdir_parts(Path::new("/home/x")), None);
    }
}

/// file-demon — met un message dans la file du service (envoyé par le
/// service à la fin du tour, même si l'IDE montre un autre dossier).
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueuePushInput {
    pub(crate) message: SendMessageInput,
    pub(crate) item_id: String,
    #[serde(default)]
    pub(crate) index: Option<usize>,
    #[serde(default)]
    pub(crate) display: Option<Value>,
}

#[tauri::command]
pub(crate) async fn queue_push(
    app: AppHandle,
    state: tauri::State<'_, DesktopState>,
    input: QueuePushInput,
) -> std::result::Result<Value, String> {
    let (client, conversation, message, model, _adopted, _ws) =
        prepare_repl(&app, &state, &input.message).await?;
    let mut params = json!({
        "sessionId": conversation.id,
        "item": {
            "id": input.item_id,
            "text": input.message.text.trim(),
            "message": message,
            "model": model,
            "display": input.display,
        },
    });
    if let Some(index) = input.index {
        params["index"] = json!(index);
    }
    client.call("queue.push", params).await
}
