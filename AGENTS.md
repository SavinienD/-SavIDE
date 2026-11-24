Code map:
- L'agent doit garder à jour cette carte simple des fichiers à chaque création, suppression, renommage, déplacement ou modification.
- Version de l'application : 0.1.53 (Cargo.toml, Cargo.lock, package.json, package-lock.json et src-tauri/tauri.conf.json).

.
├── .gitignore
├── AGENTS.md
├── Cargo.lock
├── Cargo.toml
├── docs # dont worktrees-toml.md (format de worktrees.toml) ; sans-interface.md (savide -p, --mode json, --mode acp)
├── EDIT_FILE_HARNESS_COMPARISON.md
├── EDIT_TOOL_COMPARISON.md
├── FEATURES.md
├── GLOB_HARNESS_COMPARISON.md
├── GREP_HARNESS_COMPARISON.md
├── index.html
├── LICENSE
├── package-lock.json
├── package.json
├── README.md
├── remote # cleanup — relais auto-hébergé (Docker derrière reverse proxy TLS)
│   ├── .dockerignore
│   ├── Dockerfile # node:20-alpine, port 8787, healthcheck /healthz
│   ├── docker-compose.yml # 127.0.0.1:8787, variables VAPID via .env
│   ├── README.md
│   ├── server.mjs
│   ├── package.json
│   └── public
│       ├── app.js
│       ├── index.html
│       ├── manifest.webmanifest
│       ├── styles.css
│       ├── sw.js
│       └── icons
│           └── icon.svg
├── refero-heroes
│   ├── errors.json
│   ├── metadata.json
│   └── screenshots
│       ├── 001-auros.png
│       ├── 002-gsap.png
│       ├── 003-your-workplace-has-the-answer-just-ask-dala-for-it.png
│       ├── 004-structured.png
│       ├── 005-jeton.png
│       ├── 006-air.png
│       ├── 007-reflect-notes.png
│       ├── 008-ditto.png
│       ├── 009-linear.png
│       └── 010-apple.png
├── test-stop.md
├── scripts
│   ├── capture-refero-heroes.mjs
│   ├── essai-acp.py # essai de bout en bout de --mode acp (fournisseur faux, sans DISPLAY)
│   ├── essai-sans-interface.sh # essais de -p / --mode json (fournisseur faux, sans DISPLAY)
│   ├── prepare-python.mjs # repl — python-build-standalone 3.12 + IPython/dill + openpyxl/python-docx/pypdf (viewers) -> src-tauri/binaries/python-runtime
│   └── prepare-sidecars.mjs
├── python # repl — kernel IPython du REPL (python -m axecode_kernel)
│   ├── axecode_kernel
│   │   ├── __init__.py
│   │   ├── __main__.py # boucle JSON-lines stdin/stdout, exec, catalog, snapshot/restore dill, gc
│   │   ├── bridge.py # RPC kernel→Rust bridge.call(method, params), images, file changes
│   │   ├── files.py / shell.py / web.py / images.py / context.py / question.py / todo.py / skills.py / mcp.py / compact.py # modules préchargés
│   │   ├── _documents.py # viewers — texte des xlsx/docx/pdf/pptx/odt/epub pour files.read (privé, non préchargé)
│   │   ├── automatisations.py # automatisations — module automatisations : creer, lister, modifier, supprimer, lancer, historique (RPC automatisations.* du service)
│   │   ├── rlm.py / messages.py / harness.py / refine.py / goal.py / heartbeat.py # modules E/D/F (brain)
│   │   ├── navigateur.py # ouvrir/lire(delta)/cliquer/remplir/touche/attendre/capture sur l'onglet Navigateur (host calls navigateur.*)
│   │   └── agents_cli.py # agents en ligne de commande (Claude Code, Codex…) confiés depuis le REPL : disponibles / lancer / attendre / resultat / arreter
│   └── tests # pytest files + shell + documents ; test_rlm.py / test_messages.py ; test_sommeil.py : un nouveau noyau reprend les variables de l'instantané
├── web # webui — app web des conversations (Vite + React, npm run build:web -> web/dist, embarquée dans le service)
│   ├── index.html / vite.config.ts / tsconfig.json
│   ├── public # manifest.webmanifest, icon.svg, sw.js (PWA)
│   └── src
│       ├── api.ts # login HTTP + client WebSocket /ws (protocole JSON-lines du service)
│       ├── App.tsx # garde de connexion, coquille liste/conversation (responsive), route #/new (freechat)
│       ├── ConversationList.tsx # recherche, filtre projet, archivées, section « Conversations libres » (freechat)
│       ├── NewConversation.tsx # freechat — démarrer une conversation libre (sessions.create sans dossier)
│       ├── Conversation.tsx # journal live (entry/stream), streaming
│       ├── Transcript.tsx # messages, cartes Python dépliables, réflexion repliée
│       ├── items.ts # journal -> éléments affichables
│       ├── Login.tsx / Markdown.tsx / main.tsx / styles.css
├── tsconfig.json
├── tsconfig.node.json
├── vite.config.ts # viewers — plugin pdfjsAssets (cmaps/polices/wasm de pdf.js servis sous /pdfjs/)
├── .github
│   ├── assets
│   │   ├── architecture.png
│   │   ├── harness.png
│   │   ├── hero.png
│   │   ├── modes.png
│   │   ├── screenshot.png
│   │   └── swarm.png
│   └── workflows
│       └── release.yml
├── crates
│   ├── axecode-anthropic
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── auth.rs
│   │       ├── cli_version.rs # version Claude Code annoncée (npm registry + auto-réparation sur erreur serveur)
│   │       ├── client.rs # requêtes HTTP Anthropic, user-agent claude-cli dynamique
│   │       ├── compat.rs # providers — découverte de modèles Anthropic-compatibles, usage OAuth
│   │       ├── lib.rs
│   │       ├── model_info.rs
│   │       ├── stream.rs
│   │       └── wire.rs
│   ├── axecode-app
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── agent.rs
│   │       ├── appel_unique.rs # appel unique au modèle (sans session, outils ni harnais) : rlm.query/query_lot, commande ia_appel_unique
│   │       ├── agent
│   │       │   ├── assistant_message.rs
│   │       │   ├── cancel.rs
│   │       │   ├── clean_context.rs
│   │       │   ├── compaction.rs
│   │       │   ├── context.rs
│   │       │   ├── events.rs
│   │       │   ├── history.rs
│   │       │   ├── approbation.rs # « Demander avant d'agir » : réglages, demandes en attente, crochet avant chaque cellule
│   │       │   ├── mode.rs
│   │       │   ├── tests.rs
│   │       │   ├── tool_dispatch.rs
│   │       │   ├── tool_preflight.rs
│   │       │   ├── tool_summary.rs
│   │       │   └── turn.rs
│   │       ├── bash.rs
│   │       ├── compact.rs
│   │       ├── fournisseur_faux.rs # uh-cli — fournisseur `faux` scripté (AXECODE_FAUX_SCRIPT) des essais sans vraie API
│   │       ├── edit.rs
│   │       ├── glob.rs
│   │       ├── grep.rs
│   │       ├── image.rs
│   │       ├── lib.rs
│   │       ├── mcp.rs
│   │       ├── import_mcp.rs # serveurs MCP de Claude Code, Codex, Cursor, VS Code (liste sans secret, import)
│   │       ├── powershell.rs
│   │       ├── question.rs
│   │       ├── read.rs
│   │       ├── repl # repl — agent à outil unique python(code)
│   │       │   ├── mod.rs # ReplDeps, ProviderResolver, TurnHook
│   │       │   ├── runtime.rs # ReplRuntime/ReplFactory (SessionRuntime), kernel, routage host calls
│   │       │   ├── turn.rs # boucle de tour, streaming, exécution python
│   │       │   ├── host.rs # host calls built-in (todo, context, compact, web, images, question, skills, mcp)
│   │       │   ├── prompt.rs # prompt de base REPL + catalogue des modules actifs
│   │       │   ├── output.rs # troncature des sorties + résumé
│   │       │   ├── compaction.rs # compaction (résumé ; variables du kernel gardées)
│   │       │   ├── dernier_appel.rs # dernier appel au modèle par session (jetons, fenêtre, seuil de compactage, cache de prompt)
│   │       │   └── settings.rs # repl-settings.json (modules, seuil, max_tokens, plafond)
│   │       ├── rlm.rs # rlm — sous-agents persistants rlm.* + messagerie famille nucléaire messages.* (FamilyHost), garde-fou quota
│   │       ├── rlm # suivi.rs : fiche de lancement, statut final (réussi/échoué/bloqué/arrêté), stop/retry, worktree/fusionner/liberer, comparer, diffusion « all »
│   │       ├── rlm_git.rs # worktrees git des sous-agents (branche sous-agent/<nom>, hors du dépôt), état, fusion (annulée sur conflit), libération
│   │       ├── orchestre.rs # agents_spawn / agents_wait / agents_result ; agents_cli.* du noyau (mode non interactif des CLI)
│   │       ├── session_commands.rs # goal — TurnHook /goal /autonomous (budgets + gate) /heartbeat /refine /compact
│   │       ├── skill.rs
│   │       ├── skills_url.rs # skill installé depuis une adresse git ou .zip (aperçu, version, mise à jour)
│   │       ├── store.rs
│   │       ├── subagent.rs
│   │       ├── team.rs
│   │       ├── team
│   │       │   ├── agent_turns.rs
│   │       │   ├── context.rs
│   │       │   ├── descriptors.rs
│   │       │   ├── launch.rs
│   │       │   ├── live.rs
│   │       │   ├── messaging.rs
│   │       │   ├── model.rs
│   │       │   ├── render.rs
│   │       │   ├── session.rs
│   │       │   ├── status_stop.rs
│   │       │   ├── task_board.rs
│   │       │   └── tests.rs
│   │       ├── text.rs
│   │       ├── todo.rs
│   │       ├── tool_names.rs
│   │       ├── tool_run.rs
│   │       ├── web.rs
│   │       ├── write.rs
│   │       └── workspace.rs
│   ├── axecode-core
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── error.rs
│   │       ├── lib.rs
│   │       ├── message.rs
│   │       ├── model.rs
│   │       ├── provider.rs
│   │       ├── stream.rs
│   │       ├── session.rs # daemon — traits SessionRuntime/KernelSnapshot/TurnSink/SessionHost, journal
│   │       └── tool.rs
│   ├── axecode-daemon # daemon — service d'arrière-plan
│   │   ├── Cargo.toml
│   │   ├── build.rs # webui — ré-embarque web/dist quand il change
│   │   ├── src
│   │   │   ├── auth.rs # remote — remote-auth.json : mots de passe argon2, jetons SHA-256, CLI set-password/token/auth
│   │   │   ├── automatisations.rs # automatisations — prompts planifiés : <données>/automatisations.json, RPC automatisations.*, planificateur (tic 10 s, rattrapage, jamais deux exécutions), garde le service en vie
│   │   │   ├── activite_rpc.rs # indic-travail — RPC activite.etat : guets, mode sans fin, relance /goal (session_state) et agents CLI en cours par dossier
│   │   │   ├── automatisations_horaire.rs # horaires (tous les jours, jours de la semaine, toutes les N heures, cron) -> prochaine exécution, en clair
│   │   │   ├── automatisations_execution.rs # une exécution : conversation (nouvelle ou la même), suivi, bilan lu dans le journal
│   │   │   ├── automatisations_tests.rs # tests avec une horloge simulée
│   │   │   ├── cli.rs # serve [--listen host:port --allow-host h]/status/shutdown/set-password/token partagés
│   │   │   ├── client.rs # DaemonClient (pipe + connect_ws distant), ensure_daemon, lancement détaché
│   │   │   ├── approbation_rpc.rs # RPC approbation.* (liste, repondre, mode, regler)
│   │   │   ├── brain_rpc.rs # v2-l2.4 — RPC skills.*/harness.* : cerveau commun (skills + harnais) de l'espace du service, réglages skill-settings.json
│   │   │   ├── daemon.rs # état, clients, broadcast
│   │   │   ├── contexte_rpc.rs # RPC sessions.context : jauge du contexte et minuteur du cache de l'en-tête du chat
│   │   │   ├── journal.rs # JSONL append-only + arbre + fork
│   │   │   ├── share_rpc.rs # v2-l4 — RPC share.* : espace commun (Git), publication/suppression
│   │   │   ├── term_rpc.rs # v2-l3 — RPC term.* : terminaux PTY du service
│   │   │   ├── workspace_rpc.rs # v2-l2/l2.4 — RPC fs.* (dont index « ouvrir vite », corbeille trash/trash_list/restore ; fs.read_bytes par morceaux) et git.* (status/commit/repos + branches/checkout/push/pull/worktrees), confinés à la racine
│   │   │   ├── lib.rs
│   │   │   ├── listen.rs # remote — écoute WebSocket /ws authentifiée, contrôle Host/Origin, /healthz, HttpFallback (web UI)
│   │   │   ├── main.rs # binaire de dev (runtime echo)
│   │   │   ├── migrate.rs # import SQLite -> JSONL
│   │   │   ├── protocol.rs # JSON-lines, lock daemon.json, méthodes
│   │   │   ├── scratch.rs # freechat — dossiers privés des conversations libres (<data>/scratch/<id>), détection is_scratch
│   │   │   ├── sommeil.rs # délai d'endormissement des conversations (sommeil.json, RPC sommeil.get/set ; 0 = jamais)
│   │   │   ├── server.rs # socket, dispatch, arrêt auto, SessionHost
│   │   │   ├── sessions.rs # create/ensure/fork/set_model/send/stop, relocate (freechat)
│   │   │   ├── stub.rs # EchoRuntime
│   │   │   ├── transport.rs # named pipe / unix socket
│   │   │   ├── util.rs
│   │   │   ├── webui # webui — interface web servie sur --listen (HttpFallback)
│   │   │   │   ├── mod.rs # assets embarqués (rust-embed web/dist), login cookie, CSP, CSRF, /api/*, méthodes webui.sessions/revoke
│   │   │   │   └── session.rs # sessions navigateur (web-sessions.json, SHA-256), limitation des tentatives
│   │   │   └── worker.rs # workers supervisés, snapshots (le kernel REPL les restaure lui-même), relance
│   │   └── tests/daemon.rs + tests/remote.rs + tests/sommeil.rs (délai réglable, « jamais »)
│   ├── axecode-repl # repl — process kernel, exec, RPC inverse, KernelSnapshot
│   │   ├── Cargo.toml
│   │   ├── src
│   │   │   ├── lib.rs
│   │   │   ├── process.rs
│   │   │   └── python.rs # découverte python + paquet axecode_kernel
│   │   └── tests/kernel.rs
│   ├── axecode-agents # file des agents externes (src/store.rs) ; agents CLI : catalogue-cli.json, src/catalogue.rs (détection, réglages agents-cli.json, lignes de commande)
│   ├── axecode-harness # harness — Continual Harness
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── consignes.rs # consignes du dossier : AGENTS.md, CLAUDE.md, .claude/CLAUDE.md (ordre, plafond commun, état)
│   │       ├── host.rs # host calls harness.* / refine.history|rollback, archivage des plans
│   │       ├── import.rs # import du kit brain
│   │       ├── inject.rs # couche injectée par tour (notes, mémoires, skills, sous-agents, plans)
│   │       ├── lib.rs
│   │       ├── model.rs # types, portées, frontmatter YAML
│   │       ├── refine.rs # /refine : planification, application, journal, rollback
│   │       ├── skills_externes.rs # skills de Claude Code / Codex / ~/.agents copiés dans le harnais (.origine.json, mises à jour)
│   │       └── store.rs # CRUD fichiers + index.json (global ~/.axecode/harness, projet .axecode/harness)
│   ├── axecode-google
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── auth.rs
│   │       ├── client.rs
│   │       ├── lib.rs
│   │       ├── model_info.rs
│   │       ├── stream.rs
│   │       └── wire.rs
│   ├── axecode-kimi
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── auth.rs
│   │       ├── client.rs
│   │       ├── lib.rs
│   │       ├── model_info.rs
│   │       ├── stream.rs
│   │       └── wire.rs
│   ├── axecode-openai
│   │   ├── Cargo.toml
│   │   └── src
│   │       ├── auth.rs
│   │       ├── client.rs
│   │       ├── lib.rs
│   │       ├── model_info.rs
│   │       ├── responses_stream.rs
│   │       ├── stream.rs
│   │       ├── websocket.rs
│   │       └── wire.rs
│   └── axecode-openrouter
│       ├── Cargo.toml
│       └── src
│           ├── auth.rs
│           ├── client.rs
│           ├── lib.rs
│           ├── model_info.rs
│           ├── stream.rs
│           └── wire.rs
├── src-tauri
│   ├── Cargo.toml
│   ├── binaries
│   │   └── .gitkeep
│   ├── build.rs
│   ├── tauri.sidecars.conf.json
│   ├── tauri.conf.json
│   ├── tauri.windows.conf.json
│   ├── capabilities
│   │   └── default.json
│   ├── gen
│   │   └── schemas
│   │       ├── acl-manifests.json
│   │       ├── capabilities.json
│   │       ├── desktop-schema.json
│   │       └── macOS-schema.json
│   ├── icons
│   │   ├── 128x128.png
│   │   ├── 128x128@2x.png
│   │   ├── 32x32.png
│   │   ├── 64x64.png
│   │   ├── Square107x107Logo.png
│   │   ├── Square142x142Logo.png
│   │   ├── Square150x150Logo.png
│   │   ├── Square284x284Logo.png
│   │   ├── Square30x30Logo.png
│   │   ├── Square310x310Logo.png
│   │   ├── Square44x44Logo.png
│   │   ├── Square71x71Logo.png
│   │   ├── Square89x89Logo.png
│   │   ├── StoreLogo.png
│   │   ├── icon.icns
│   │   ├── icon.ico
│   │   ├── icon.png
│   │   ├── nsis-sidebar.bmp
│   │   ├── source.svg
│   │   ├── android
│   │   │   ├── mipmap-anydpi-v26
│   │   │   │   └── ic_launcher.xml
│   │   │   ├── mipmap-hdpi
│   │   │   │   ├── ic_launcher.png
│   │   │   │   ├── ic_launcher_foreground.png
│   │   │   │   └── ic_launcher_round.png
│   │   │   ├── mipmap-mdpi
│   │   │   │   ├── ic_launcher.png
│   │   │   │   ├── ic_launcher_foreground.png
│   │   │   │   └── ic_launcher_round.png
│   │   │   ├── mipmap-xhdpi
│   │   │   │   ├── ic_launcher.png
│   │   │   │   ├── ic_launcher_foreground.png
│   │   │   │   └── ic_launcher_round.png
│   │   │   ├── mipmap-xxhdpi
│   │   │   │   ├── ic_launcher.png
│   │   │   │   ├── ic_launcher_foreground.png
│   │   │   │   └── ic_launcher_round.png
│   │   │   ├── mipmap-xxxhdpi
│   │   │   │   ├── ic_launcher.png
│   │   │   │   ├── ic_launcher_foreground.png
│   │   │   │   └── ic_launcher_round.png
│   │   │   └── values
│   │   │       └── ic_launcher_background.xml
│   │   └── ios
│   │       ├── AppIcon-20x20@1x.png
│   │       ├── AppIcon-20x20@2x-1.png
│   │       ├── AppIcon-20x20@2x.png
│   │       ├── AppIcon-20x20@3x.png
│   │       ├── AppIcon-29x29@1x.png
│   │       ├── AppIcon-29x29@2x-1.png
│   │       ├── AppIcon-29x29@2x.png
│   │       ├── AppIcon-29x29@3x.png
│   │       ├── AppIcon-40x40@1x.png
│   │       ├── AppIcon-40x40@2x-1.png
│   │       ├── AppIcon-40x40@2x.png
│   │       ├── AppIcon-40x40@3x.png
│   │       ├── AppIcon-512@2x.png
│   │       ├── AppIcon-60x60@2x.png
│   │       ├── AppIcon-60x60@3x.png
│   │       ├── AppIcon-76x76@1x.png
│   │       ├── AppIcon-76x76@2x.png
│   │       └── AppIcon-83.5x83.5@2x.png
│   └── src
│       ├── context.rs
│       ├── cloud.rs # cloud — connexion cloud (boucle locale + PKCE S256, /app/jeton), jeton dans connection-secrets.json, IPC cloud_login/state/logout/api/open_web, connexion « cloud » (wss /ws, Bearer)
│       ├── cloud_tests.rs # tests du mode cloud (boucle locale 127.0.0.1) + cloud_e2e ignoré (contre la passerelle déployée)
│       ├── connections.rs # remote — registre Local/Distante/SSH (connections.json + connection-secrets.json), tunnels ssh, IPC connections_*, call_on(connexion)
│       ├── conversations.rs
│       ├── daemon_client.rs # daemon — mode --daemon (service + REPL), attache IDE, IPC daemon_* (param connection), bridge chat -> sessions ; v2-l2.4c — cloud_connection_id/cloud_service_workspace (espace cloud -> chemin réel du service)
│       ├── sans_interface # mode sans interface de l'exécutable (sort avant Tauri) : mod.rs (entrée, console Windows), args.rs (options, message /autonomous + /goal), commun.rs (service, conversation, copie dans le stockage de l'appli, réveils en attente), print.rs (-p texte / --mode json, attente des réveils), acp.rs + acp_maj.rs (--mode acp : JSON-RPC, session/update, options modèle et réflexion)
│       ├── freechat.rs # freechat — conversations libres : espace partagé <data>/scratch côté IDE, IPC freechat_index/open/relocate, synchro service -> store (conversations libres créées sur le web / la Vue Agents), renommage/suppression répercutés
│       ├── custom_providers.rs # providers — instances configurables (providers.json + provider-keys.json), IPC provider_*, modelOverrides, détection Ollama/LM Studio
│       ├── git.rs # + état de la branche (avance/retard, opération en cours), fetch, commit avec « modifier le dernier », poussée --force-with-lease, abandon fusion/rebase, hook qui refuse un commit
│       ├── forges # rédaction IA (contexte.rs : diff tronqué, masque.rs : secrets masqués/exclus) ; forges GitHub, GitLab et Forgejo/Gitea (detection.rs, jetons.rs forge-tokens.json, http.rs, api.rs, gitlab.rs, commandes.rs forge_*, tests.rs faux serveur)
│       ├── diff.rs # revue des changements — fichiers modifiés (HEAD ou branche de base), textes du diff, indexation d'un bloc ou de lignes (patch partiel + git apply --cached)
│       ├── conflits.rs # revue des changements — conflits : versions base / nôtre / leur, marquer résolu, continuer, abandonner
│       ├── harness.rs # harness — IPC harness_* (CRUD, promote/demote, refinements, rollback, import brain, refine start/status), couche harness par tour
│       ├── interop.rs # IPC interop_* : consignes, skills (Claude Code, Codex, adresse), import MCP
│       ├── harness_backup.rs # cleanup — sauvegarde périodique du harness (config harness-backup.json, IPC harness_backup_*)
│       ├── ia_appel.rs # commande ia_appel_unique (appel unique au modèle depuis l'interface)
│       ├── lib.rs
│       ├── main.rs
│       ├── models.rs
│       ├── navigateur # navigateur intégré : vue.rs (vue wry enfant, sans IPC Tauri ; Linux : gtk::Overlay), mod.rs (commandes navigateur_*), adresse.rs (http/https seulement), page.rs + page/agent.js + page/design.js (scripts évalués dans la page : lecture compacte, actions, Design Mode), ports.rs (ports du dossier : /proc, PEB sous Windows, lsof), pont.rs (pont local appli ↔ service pour le module REPL navigateur), capture.rs (PNG : WebView2 CDP, WebKitGTK), etat.rs, telechargements.rs
│       ├── notifications.rs # centre des notifications : événements (cloche), états des sessions (vue Tableau), réglages, <données>/notifications.json ; une même fin signalée par plusieurs fenêtres n'est gardée qu'une fois ; notification du système (Windows : toast WinRT, clic = ouvrir ; macOS : osascript ; Linux : notify-send) seulement si aucune fenêtre focalisée n'affiche la conversation
│       ├── offline.rs # v2-l6 — mode désynchronisé : miroir local + journal (<data>/offline/<connexion>) et IPC offline_* (prepare, list, read, write, create, delete, rename, journal, sync, resolve, forget)
│       ├── palette.rs # palette_fichiers (Ctrl+P : rg --files, .gitignore respecté, repli sur la liste interne)
│       ├── recherche_conversations.rs # IPC palette_conversations / palette_recherche_conversations (Ctrl+K)
│       ├── recherche_conversations/moteur.rs # moteur pur : texte des messages en mémoire, relu si la conversation change ; extrait autour du mot
│       ├── ouvrir_avec.rs # « Ouvrir dans… » (VS Code, Cursor, Zed… trouvés), dossier des journaux, relance en administrateur (Windows), menu natif Aide
│       ├── explorateur_git.rs # IPC explorateur_git (git status : modifié, nouveau, ignoré, conflit) et palette_recherche_dossier (recherche limitée à un sous-dossier)
│       ├── platform.rs
│       ├── providers.rs
│       ├── quota.rs # providers — IPC provider_quota : quotas de tous les comptes Claude (oauth/usage) et ChatGPT (wham/usage), historique d'épuisement, tests avec un faux serveur
│       ├── remote.rs
│       ├── repl_settings.rs # repl — IPC repl_settings_get/save, repl_catalog
│       ├── state.rs
│       ├── terminal.rs # PTY multi-onglets ; sélection PowerShell/WSL bash ; terminaux d'agents CLI (spawn_agent_terminal), réglages agents_cli_*
│       ├── tests.rs
│       ├── turns.rs # v2-l2.4c — send_message force le pont REPL en cloud (agent sur le service)
│       ├── updater.rs
│       ├── viewers.rs # viewers — viewer_read_bytes (plages, ArrayBuffer brut), viewer_zip_list/read/extract, viewer_sqlite_tables/rows (lecture seule, query_only) ; viewer_write_bytes (écriture atomique d'un .docx édité)
│       ├── editeur.rs # editeur_fichier_head (contenu à HEAD par git cat-file --filters, délai 10 s, 20 Mo) ; editeur_image_markdown (image collée/déposée -> images/ à côté du .md)
│       ├── workflow.rs
│       ├── workspace.rs
│       ├── worktrees.rs # worktrees — commandes worktrees_* : réglages du dépôt (worktrees.toml), création en arrière-plan (tâches : annuler, reprendre, oublier, sortie du script), liste par dépôt, suppression / archivage, nettoyage, prune
│       └── worktrees # config.rs (worktrees.toml + scripts d'orca.yaml, empreinte des commandes), depot.rs (appels git), partage.rs (liens, jonctions, copies, mesure), taches.rs (tâches de fond), script.rs (scripts dans un PTY), nettoyage.rs (fusionnés, introuvables, anciens, taille), tests.rs
└── src
    ├── App.tsx
    ├── main.tsx
    ├── styles.css
    ├── types.ts
    ├── vite-env.d.ts
    ├── axe
    │   ├── AppearanceSection.tsx # Settings > Apparence (color picker de fond)
    │   ├── CustomProvidersPanel.tsx # Settings > Providers : instances configurables
    │   ├── HarnessBackupSection.tsx # Settings > Harness : sauvegarde périodique
    │   ├── QuotaIndicator.tsx # quotas des abonnements dans la barre de titre : vue compacte, détail par compte, % utilisé ou restant, alerte au seuil (ide-notification)
    │   ├── quotas.ts / quotas.css # logique et styles de l'indicateur (réglages, alertes, heure de réinitialisation)
    │   ├── reprise # reprise automatique après une limite d'abonnement
    │   │   ├── repriseAuto.ts # détection de la limite, heure de reprise (quotas), file des reprises, garde-fou
    │   │   ├── surveillanceReprise.ts # surveillance (événements du service local), relance sessions.send à l'heure dite
    │   │   └── BandeauReprise.tsx / reprise.css # bandeau « reprise automatique à HH:MM » annulable, au-dessus du compositeur
    │   ├── providers.ts # types + IPC provider_*, entrées du sélecteur de modèles
    │   ├── theme.css # accent orange + styles des composants
    │   └── theme.ts # tons dérivés de --axe-bg par luminance, persistance
    ├── components
    │   ├── automatisations # automatisations — écran Automatisations (Ctrl+Maj+L) : prompts planifiés tenus par le service
    │   │   ├── Automatisations.tsx # montage global (raccourci, événement ide-ouvrir-automatisations, notifications de fin) + bouton de la vue Agents
    │   │   ├── EcranAutomatisations.tsx # liste de tous les dossiers, historique (date, durée, statut, conversation), Lancer / Pause / Modifier / Supprimer
    │   │   ├── FormulaireAutomatisation.tsx # création guidée : horaire en clair et prochaines exécutions (aperçu du service)
    │   │   ├── automatisationsApi.ts # RPC automatisations.* sur la connexion active
    │   │   ├── horaires.ts # aides pures : formulaire de l'horaire, dates, durées, tri, erreurs en clair
    │   │   ├── notifications.ts # fin d'exécution -> ide-notification ; au démarrage, un mot sur les exécutions faites appli fermée
    │   │   ├── useNotificationsAutomatisations.ts # écoute de l'événement « automatisations » du service (monté avec l'écran)
    │   │   └── automatisations.css
    │   ├── agents # agents
    │   │   ├── AgentsView.tsx # Vue Agents : arbre des sessions running/idle/inactive, connexion active ou toutes les machines groupées, conversations libres (freechat), ouvrir, message, arrêt
    │   │   ├── ExternalAgents.tsx # agents — agents externes du service (agents.*) : liste 2 s, lancement (brief/libellé/modèle/commande), journal en direct, arrêt, résultat ; lecture seule hors ligne, inerte en local
    │   │   ├── ConnectionSelector.tsx # remote — sélecteur de connexion de la barre latérale (masqué s'il n'y a que Local)
    │   │   ├── RemoteConversations.tsx # remote — sessions d'une connexion distante : liste, création (modèles cloud proposés), fil depuis sessions.tree (erreurs de tour visibles), changement de modèle, envoi, arrêt
    │   │   ├── SessionTree.tsx # /tree : arbre du journal, revenir à un point, fork (par connexion)
    │   │   ├── agents.css
    │   │   ├── AgentsTableau.tsx / tableauAgents.ts # Vue « Tableau » : colonnes Attend votre réponse / Travaille / Fini, non lu / Échec / Au repos (bascule Arbre / Tableau mémorisée, portée ce dossier / tous les dossiers)
    │   │   ├── agentsApi.ts # wrappers daemon_call / daemon_sessions / axe://daemon, routage par connexion ; serviceAgentsApi (agents.list/spawn/status/stop/result en cloud)
    │   │   └── remoteItems.ts # remote — modèles proposés pour une session distante (axe-cloud d'abord, mémorisés par connexion), fil affichable (messages + erreurs), explications lisibles des erreurs
    │   ├── cloud # cloud — mode cloud (connexion Google, onglets Agent / Atelier / Terminal)
    │   │   ├── CloudLogin.tsx # écran « Se connecter avec Google » (attente, refus, Mode local)
    │   │   ├── CloudShell.tsx # barre + onglets Agent / Atelier (RemoteConversations sur la connexion axe-cloud) / Terminal + menu compte
    │   │   ├── AgentTab.tsx # chat avec l'agent du serveur (tâche + relecture), tickets, liens rapides
    │   │   ├── TerminalTab.tsx # agent / OpenCode / bash : lien unique /app/code-web ouvert dans le navigateur système
    │   │   ├── cloud.css # classes axc-*
    │   │   └── cloudApi.ts # IPC cloud_* + API JSON /prime/api/* et /app/*
    │   ├── settings # harness (fichiers harness)
    │   │   ├── BrainImportWizard.tsx # import unique du kit brain dans le harness
    │   │   ├── HarnessPane.tsx # Settings > Harness
│   │   ├── harness.css
│   │   ├── harnessApi.ts # wrappers IPC harness_* ; RPC harness.* en cloud (v2-l2.4)
│   │   ├── ApiKeyField.tsx # cleanup — champ de clé API masqué
│   │   ├── ConnectionsPane.tsx # remote — Settings > Connexions (ajout, test, état, connexion active)
│   │   ├── connectionsApi.ts # remote — IPC connections_*, connexion active partagée (useActiveConnection)
│   │   ├── PythonSkillPreview.tsx # cleanup — Settings > Skills : aperçu d'un skill Python du harness
│   │   ├── ReplServicesSection.tsx # cleanup — Outils REPL : fournisseurs recherche web / images + clés
│   │   ├── ReplToolsPane.tsx # repl — Settings > Outils REPL
│   │   ├── ServicePane.tsx # daemon — Settings > Service
│   │   └── repl.css
    │   ├── NouvelleConversation.tsx # e13 — champ de création d'une conversation (le nom est exigé)
    │   ├── ConversationList.tsx
    │   ├── EditorPane.tsx # onglets de fichiers + Monaco ; sauvegarde auto, marge Git, Markdown côte à côte, images du .md, avant / après
    │   ├── editeur # éditeur de fichiers
    │   │   ├── reglagesEditeur.ts / ReglagesEditeurBloc.tsx # Réglages > Éditeur : sauvegarde automatique (désactivée / après 1 s / en quittant l'onglet), retour à la ligne, minimap
    │   │   ├── sauvegardeAuto.ts / onglets.ts / fermeture.ts / MenuOnglet.tsx # planificateur d'enregistrement ; « Fermer tous les fichiers » (Ctrl+Maj+W), « Rouvrir l'onglet fermé » (Ctrl+Alt+O)
    │   │   ├── margeGit.ts / useMargeGit.ts # marques de la marge par rapport à HEAD (diff de Myers) ; useFichierHead
    │   │   ├── modeMarkdown.ts / rehypeAncresLignes.ts / defilementSynchro.ts / useDefilementSynchro.ts # .md : source / côte à côte / aperçu, ancres data-ligne, défilement synchronisé
    │   │   ├── imagesMarkdown.ts / useImagesMarkdown.ts # image collée ou déposée dans un .md -> images/ + lien ; images relatives de l'aperçu
    │   │   ├── imageAvantApres.ts # type d'image, cadre commun et glissière de la comparaison avant / après
    │   │   └── editeur.css
    │   ├── FileTree.tsx
    │   ├── palette # Ctrl+P / Ctrl+K « aller partout vite »
    │   │   ├── Palette.tsx # fenêtre commune (champ + liste, tout au clavier) ; palette.css
    │   │   ├── PaletteEspace.tsx # accroche unique dans Workspace.tsx : raccourcis, récents, ouverture (autre colonne)
    │   │   ├── PaletteFichiers.tsx # Ctrl+P : fichier par son nom (récents d'abord)
    │   │   ├── flou.ts # recherche approximative sans casse ni accents (tests/paletteFichiers.test.cjs)
    │   │   ├── recents.ts / ouvertureFichier.ts / paletteApi.ts # fichiers récents par dossier, colonne voisine, IPC
    │   │   ├── PaletteAller.tsx / sourcesAller.ts # Ctrl+K : onglets, conversations, dossiers, sous-agents, terminaux, Réglages, texte des conversations (tests/paletteAller.test.cjs)
    │   │   ├── PaletteAccueil.tsx # Ctrl+K sur l'accueil (accroche dans App.tsx)
    │   │   ├── indexReglages.ts # sections des Réglages (mêmes data-section que SettingsPane ; édition locale : sans Service ni Appareils)
    │   │   ├── RechercheReglages.tsx / moteurRechercheReglages.ts # recherche dans les Réglages : champ en haut du volet, index des réglages (+ raccourcis), signalement (tests/rechercheReglages.test.cjs)
    │   │   ├── etatGit.ts / useEtatGit.ts / explorateur.css # couleurs git de l'explorateur (fichiers et dossiers) (tests/explorateurGit.test.cjs)
    │   │   ├── rechercheDossier.ts # « Rechercher dans ce dossier » : dossier gardé pour le volet de recherche
    │   │   ├── ouvrirAvec.ts / actionsAide.ts / AideAppli.tsx # éditeurs du poste, actions de Ctrl+K, bloc Aide de Réglages > À propos (tests/ouvrirAvec.test.cjs)
    │   ├── TerminalPanel.tsx # multi-onglets PTY : Ctrl+Tab, renommage, PowerShell/WSL et scrollback texte local ; agents CLI (état, Relancer), recherche, scindé, gestionnaire, glisser un fichier
    │   ├── agents-cli # agents en ligne de commande dans les terminaux
    │   │   ├── catalogueCli.ts / ReglagesAgentsCli.tsx # catalogue (crates/axecode-agents/catalogue-cli.json), Réglages > Agents CLI
    │   │   ├── NouvelAgentMenu.tsx / MenuFlottant.tsx / ActionsTerminal.tsx # menus de la barre des terminaux
    │   │   ├── etatAgent.ts # état travaille / attend / fini (BEL, OSC 9, OSC 777, invites), notification ide-notification
    │   │   ├── outilsTerminal.ts / RechercheTerminal.tsx # recherche (Ctrl+F), copie de la sortie, fichier glissé
    │   │   ├── stockageCommandes.ts / CommandesEnregistrees.tsx # commandes et prompts enregistrés (terminal, chat, Réglages)
    │   │   └── agents-cli.css
    │   ├── GitPanel.tsx # onglets Dépôt / PR / Issues ; Rédiger (IA), compteurs, fetch, amend, forcer, abandon, Réparer avec l'IA
    │   ├── pr # gitApi.ts, forgeApi.ts, consignes.ts (prompts + consignes pour l'agent), redaction.ts (appel unique), versAgent.ts (texte mis dans la saisie de la conversation), PrOnglet.tsx, IssuesOnglet.tsx, pr.css
    │   ├── revue # vue « Changements » (Ctrl+Maj+D) : diff Monaco, notes de relecture envoyées à l'agent, indexation partielle, conflits à 3 volets
    │   │   ├── HoteRevue.tsx / VueRevue.tsx / ListeFichiers.tsx / DiffMonaco.tsx / PanneauNotes.tsx / ChoixConversation.tsx
    │   │   ├── VueConflits.tsx / MonacoSimple.tsx / NoteApercu.tsx (crochet de l'aperçu Markdown)
    │   │   ├── revueApi.ts / notes.ts / envoi.ts / selectionDiff.ts / blocsConflit.ts / apercuNotes.ts / infoBulle.ts (modules purs testés)
    │   │   └── revue.css
    │   ├── RemotePanel.tsx
    │   ├── SearchPane.tsx
    │   ├── SettingsPane.tsx
    │   ├── Splitter.tsx
    │   ├── UpdateBadge.tsx
    │   ├── UpdaterLockScreen.tsx
    │   ├── viewers # viewers — visionneuses multiformat de l'éditeur, chargées à la demande
    │   │   ├── registry.ts # extension -> visionneuse (overlay sur Monaco ou remplacement)
    │   │   ├── ViewerHost.tsx # point d'entrée (React.lazy par famille), usesFileViewer, message .doc/.ppt
    │   │   ├── bytes.ts # readBytes/readAllBytes par morceaux, entrées zip (readZipEntry/listZip), assetDirUrl
    │   │   ├── common.tsx # OpenWithDefaultApp, ViewerLoading, ViewerError
    │   │   ├── SpreadsheetViewer.tsx # xlsx/xls/ods/csv/tsv (SheetJS), onglets de feuilles, recherche
    │   │   ├── SheetGrid.tsx # grille virtualisée, en-têtes figés, 1re ligne figée (aussi pour SQLite)
    │   │   ├── HtmlPreview.tsx # iframe sandbox, scripts sur autorisation, <base> du dossier
    │   │   ├── SafeFrame.tsx # HTML non fiable : sanitizer + iframe sans scripts + CSP, liens -> navigateur
    │   │   ├── DocumentFrame.tsx # barre de recherche + panneau latéral autour de SafeFrame
    │   │   ├── DocxViewer.tsx # Word .docx (mammoth -> HTML) ; bouton « Modifier » -> DocxEditeur
    │   │   ├── DocxEditeur.tsx # éditeur riche TipTap (gras…, surlignage, couleur, police, taille, titres, listes, alignement, Ctrl+S, copie, avis des pertes)
    │   │   ├── editeurExtensions.ts # extensions TipTap (attributs data-docx-*, nœuds Word gardés tels quels, palettes)
    │   │   ├── docxVersHtml.ts / htmlVersDocx.ts / docxPaquet.ts # docx -> HTML de l'éditeur -> docx (corps seul régénéré, reste du paquet gardé ; nouveauDocx)
    │   │   ├── brouillons.ts / sourceFichier.ts # brouillons non enregistrés ; lecture/écriture binaire PC (viewer_*_bytes) ou espace cloud (fs.read_bytes / fs.write_bytes)
    │   │   ├── pages.ts / PagesViewer.tsx # Apple Pages : Preview.pdf, sinon texte des Index/*.iwa (snappy + protobuf) ou index.xml(.gz) ancien, sinon vignette ; « Modifier » -> .docx à côté
    │   │   ├── pptx.ts / PptxViewer.tsx # PowerPoint .pptx : diapositives approximatives (texte, images, tableaux) + mode Texte
    │   │   ├── EpubViewer.tsx # epub : chapitres du spine, images intégrées
    │   │   ├── MediaViewer.tsx # audio/vidéo natifs (protocole asset, lecture par plages)
    │   │   ├── ImageZoom.tsx / SvgViewer.tsx # images zoomables (ajuster, 1:1, Ctrl+molette), SVG aperçu + code
    │   │   ├── ImageAvantApres.tsx # image modifiée : avant (dernier commit) / après, glissière ou côte à côte
    │   │   ├── MermaidViewer.tsx # .mmd / .mermaid : diagramme par-dessus le code (zoom au clic)
    │   │   ├── triFiltre.ts # tableaux : tri par colonne (nombres, textes, vides à la fin) et filtre des lignes
    │   │   ├── JsonViewer.tsx / NotebookViewer.tsx # arbre JSON repliable, rendu ipynb (cellules + sorties)
    │   │   ├── SqliteViewer.tsx / ZipViewer.tsx / FontViewer.tsx # tables SQLite, contenu zip + extraction, aperçu de police
    │   │   ├── FallbackViewer.tsx / HexViewer.tsx # repli : texte paginé (gros fichiers) ou vue hexadécimale virtualisée, lecture par plages
    │   │   ├── pdf # pdfDoc.ts (worker + transport par plages), PdfViewer.tsx (pages virtualisées, zoom, recherche, miniatures), PdfPage.tsx
    │   │   └── viewers.css
    │   ├── Welcome.tsx # freechat — écran d'accueil : « Nouvelle conversation » / « Ouvrir un dossier », conversations libres et dossiers récents
    │   ├── WindowControls.tsx
    │   ├── Workspace.tsx # dispositions « ide » et « chat » (freechat : même ChatPane, FreechatView)
    │   ├── worktrees # worktrees — WorktreesRacine.tsx (monté par Workspace : « Nouveau worktree », cartes des tâches, ouverture avec conversation et terminaux), NouveauWorktree.tsx, TachesWorktrees.tsx, TerminalScript.tsx, ListeWorktrees.tsx (onglet « Worktrees » du volet bas), Confirmations.tsx, Menu.tsx, NettoyageWorktrees.tsx (écran de nettoyage), Dialogue.tsx, logique.ts, magasin.ts, terminauxDepart.ts, evenements.ts, worktreesApi.ts, worktrees.css
    │   ├── navigateur # onglet Navigateur : OngletNavigateur.tsx (barre, accueil + ports, volet élément choisi), useOngletNavigateur.tsx (accroche du Workspace), navigateurApi.ts, liens.ts (liens du chat et du terminal), appareils.ts, recouvrement.ts, design.ts, versChat.ts, NavigateurReglages.tsx, navigateur.css
    │   ├── notifications # notifications des agents
    │   │   ├── Cloche.tsx # cloche de la barre du haut : événements récents, non-lus, « Tout marquer lu », clic = ouvrir (badge de l'icône : notifications.rs)
    │   │   ├── contrat.ts # CONTRAT COMMUN « ide-notification » (CustomEvent des autres écrans) : documentation, notifier(), écoute
    │   │   ├── SommeilSection.tsx # Réglages > Notifications : endormir une conversation inactive après N min (RPC sommeil.*)
    │   │   ├── NotificationsSection.tsx # Réglages > Notifications : événements, notification du système, son court, ne pas déranger, essai
    │   │   ├── son.ts # son court synthétisé (WebAudio, aucun fichier), préparé au premier geste
    │   │   ├── notifications.css
    │   │   ├── notificationsApi.ts # IPC notifications_* (src-tauri/src/notifications.rs), types, événements de l'état et de l'ouverture
    │   │   ├── suivi.ts # fins de tour repérées dans les événements du service (fini, attend votre réponse, échec), pur
    │   │   ├── ouvrir.ts # ouvreurs de conversation (espace affiché, puis secours de l'appli), pur
    │   │   ├── store.ts # état du centre partagé par les composants d'une fenêtre
    │   │   ├── useServiceNotifications.ts # monté par App.tsx : suit le service, signale au centre, ouvre la conversation d'une notification
    │   │   └── useNotificationsEspace.ts # monté par Workspace.tsx : conversation affichée (lue), ouvreur prioritaire
    │   ├── freechat # freechat — mode conversation libre
    │   │   ├── FreechatView.tsx # vue plein écran : barre latérale (libres + par projet, recherche), chat centré, ouvrir un dossier pour la conversation
    │   │   ├── freechatApi.ts # IPC freechat_*, utilitaires (titres, chemins, dates relatives)
    │   │   └── freechat.css
    │   └── chat
    │       ├── AIThinkingBlock.tsx
    │       ├── ChatPane.tsx
    │       ├── JaugeContexte.tsx / jaugeContexteDonnees.ts / jaugeContexte.css # jauge du contexte et minuteur du cache (en-tête du chat)
    │       ├── actionsConversation.ts # e17a — callbacks du chat liés explicitement à un fil
    │       ├── DotmSquare2.tsx
    │       ├── DotmSquare5.tsx
    │       ├── FileChangeBlock.tsx
    │       ├── Markdown.tsx
    │       ├── MermaidDiagram.tsx
    │       ├── PlanningNextMoveBlock.tsx
    │       ├── Questionnaire.tsx
    │       ├── ReplCard.tsx # repl — carte condensée d'une exécution python
    │       ├── SlashCommands.tsx # slash — parseur + autocomplétion /goal /autonomous /heartbeat /compact /refine /tree /login /settings
    │       ├── TodoStrip.tsx
    │       ├── ToolCard.tsx
    │       ├── dotmatrix-core.tsx
    │       ├── dotmatrix-hooks.ts
    │       ├── slash.css
    │       └── stream.ts
    ├── lib
    │   ├── cloudOnline.ts # v2-l6 — état de joignabilité du service cloud, sondes 15→60 s, garde d'écriture hors ligne
    │   ├── cloudOffline.ts # v2-l6 (tranche 2) — copie locale (miroir) hors ligne : offline_* , état en attente, sync/conflits
    │   ├── appelUnique.ts # appelUnique() : commande ia_appel_unique
    │   ├── fileIcon.ts
    │   ├── ipc.ts # IPC local + remote_* ; cloudRpc et routage skills.* en cloud (v2-l2.4) ; lectures/écritures via le miroir hors ligne ; conversations (list/load/rename) routées vers le service en cloud (v2-l7)
    │   ├── language.ts
    │   ├── models.ts
    │   ├── qrcode.ts # QR code fabriqué localement (SVG, sans réseau) pour l'appairage du téléphone
    │   ├── recents.ts
    │   ├── activiteDossiers.ts # indic-travail — rond « au travail » d'un dossier / d'une conversation : tours, sous-agents (racine), guets, sans fin, agents CLI (pur, tests/activiteDossiers.test.cjs)
    │   ├── useActivite.ts # indic-travail — collecte partagée par connexion (événements + sessions.list 30 s + activite.etat 5 s, fenêtre visible), useComptesDossiers
    │   └── tools.ts
