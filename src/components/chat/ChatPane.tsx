import { getActiveConnection } from "../settings/connectionsApi"; // journal-espace
import { filtrerMentionsConversation } from "./mentionsLibre"; // mention-libre
import { historiquePrompts, memoriserPrompt, naviguer, type EtatHistorique } from "./historiquePrompts";
import {
  Fragment, // providers
  memo,
  createContext, // couleurs
  useContext, // couleurs
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
  useSyncExternalStore, // file-attente
} from "react";
import { Icon } from "@iconify/react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { AIThinkingBlock } from "./AIThinkingBlock";
import { FileChangeBlock } from "./FileChangeBlock";
import { FileLinkedText, Markdown } from "./Markdown";
import { BarreLiens } from "./BarreLiens";
import { debutAffiche, TRANCHE_MESSAGES, useRappelsStables } from "./rappelsStables"; // frappe fluide, rendu limité
import { ActionsCheminChatContext, type ActionsCheminChat } from "./MenuCheminChat";
import { cheminsACopier } from "../../lib/cheminsChat";
import { PlanningNextMoveBlock } from "./PlanningNextMoveBlock";
import { Questionnaire, type QuestionItem } from "./Questionnaire";
import {
  AiAgentGlyph,
  subAgentToolTitle,
  ToolCard,
  type ToolCardTeamAgent,
} from "./ToolCard";
import { TodoStrip, type QueuedPromptStripItem } from "./TodoStrip";
import { filesPartagees } from "./fileAttente"; // file-attente
import { abonnerPauses, fileEnPause, instantanePauses, reprendreFile } from "./fileDemon"; // file-pause
import { deplacerFile, ecouterFilesDemon, migrerFilesNavigateur, pousserFile, relireFileDemon, retirerFile } from "./fileDemon"; // file-demon
import { abonnerMouvements, annoncerDepart, annulerDepart, DEPARTS } from "./fileDemon"; // file-envoi-affiche
import { ERREUR_DEPART } from "./departFile"; // file-envoi-affiche
import { avecNote, noteConversation } from "./arrierePlan"; // arriere-plan
import { fileIcon } from "../../lib/fileIcon";
import { DicteeBouton } from "../../axe/voix/DicteeBouton"; // voix
import { BoutonCommandesChat } from "../agents-cli/CommandesEnregistrees"; // commandes et prompts enregistrés
import { insererTexteDicte, remplacerTexteDicte } from "../../axe/voix/inserer"; // voix
import { brancherBrouillons, enregistrerComposeur } from "../../axe/voix/dicteeCible";
import { brancherCompositeur } from "../pr/versAgent"; // panneau Git : consignes envoyées à l'agent
import { ajouterAuTexte, enregistrerCibleChat } from "../navigateur/versChat"; // élément choisi dans le navigateur
import { api, cloudConnectionFromPath } from "../../lib/ipc";
import { actionsDuPc, modelesEspace, NOTE_COMPACTION_ESPACE } from "../../lib/modelesEspace"; // parcours-collegue
import { expliquerErreurIA } from "../../lib/erreursIA"; // parcours-collegue
import { canonicalToolName, isToolName } from "../../lib/tools";
import { erreurMoteurEnFrancais } from "../../lib/erreursMoteur";
import {
  MODELS,
  PROVIDERS,
  THINKING_LEVELS,
  availableModelsForProviders,
  modelRefFromId,
  modelsWithOpenRouter,
  modelEntryIcon,
  titreGroupeModele,
  selectionFromRef,
  selectionsFromSettings,
  thinkingFromRef,
  type ModelEntry,
  type ModeModelSelection,
  type ModeModelSelections,
  type ModelId,
} from "../../lib/models";
import { texteBascule } from "../../axe/bascule"; // bascule
import { customModelEntries, providerApi, type ProviderSettingsView } from "../../axe/providers"; // providers
import { runClientSlashCommand, SLASH_COMMANDS, useSlashCommandMenu } from "./SlashCommands"; // slash
import { classeJeton, decouperJetons } from "./jetonsMessage"; // couleurs
import { IndicateursSession } from "./IndicateursSession"; // commandes
import { MenuModeles } from "./MenuModeles";
import { useCatalogueModeles } from "../../lib/useCatalogueModeles";
import { modeleDeRemplacement, modelesProposes } from "../../lib/catalogueModeles";
import { fournisseursUtilisables, modelesAvecComptes, type CompteModele } from "../../lib/comptesModeles";
import { estReveilGuet, formatHeure, texteRelanceSansFin, texteReveil } from "./logiqueIndicateurs"; // commandes
import { ValidationActions } from "./ValidationActions";
import { BoutonValidation } from "./BoutonValidation";
import type {
  AgentMode,
  AttachmentInput,
  ChatMessage,
  ContextEstimate,
  FileChange,
  GoalWorkflowState,
  InstalledSkill,
  MessageVisibility,
  ModeModelSettings,
  ModelRef,
  OpenRouterModel,
  Part,
  PlanArtifact,
  PlanControl,
  PlanWorkflowState,
  QuestionAnswer,
  ServiceTier,
  StreamTokenUsage,
  ThinkingLevel,
  WorkspaceEntry,
  WorkspaceFileChangedPayload,
} from "../../types";
import {
  applyEvent,
  appendUserMessage,
  beginTurn,
  initialStateFromHistory,
  type ChatBlock,
  type ChatViewState,
  type SubAgentBlock,
} from "./stream";
import { bornerVues, toucherVue } from "./vuesConversations"; // mémoire
import type { AgentEvent } from "../../types";
import { libelleStop } from "./arretForce"; // stop-force
import { agentsApi } from "../agents/agentsApi"; // sub-n
import { JaugeContexte } from "./JaugeContexte"; // jauge du contexte et minuteur du cache
import { BandeauReprise } from "../../axe/reprise/BandeauReprise"; // reprise après une limite d'abonnement
import { estWindows, formaterTexte, modPrincipal } from "../../lib/plateforme";
import { changeLesSessions, regrouper } from "../../lib/regroupement"; // 0.1.91 : fenêtre figée pendant les tours

type Attachment = {
  path: string;
  name: string;
  origin: "sidebar" | "finder" | "manual";
};

type RewriteState = {
  historyIndex: number;
  originalText: string;
  originalAttachments: Attachment[];
  revertWorkspaceChanges: boolean;
};

type RewriteRestoreCheckState = {
  key: string;
  status: "checking" | "ready";
  restorable: boolean;
};

type QueuedPrompt = QueuedPromptStripItem & {
  model: ModelRef;
  thinking: ThinkingLevel;
  mode: AgentMode;
  serviceTier: ServiceTier | null;
  createdAtMs: number;
};

type EditingQueuedPrompt = {
  conversationId: string;
  id: string;
  index: number;
  createdAtMs: number;
};

type ComposerDraft = {
  text: string;
  attachments: Attachment[];
  inlineMentions: InlineMention[];
  editingQueuedPrompt: EditingQueuedPrompt | null;
};

const MODES: {
  value: AgentMode;
  label: string;
  icon: string;
}[] = [
  { value: "act", label: "Agir", icon: "solar:bolt-circle-linear" },
  { value: "plan", label: "Plan", icon: "solar:clipboard-list-linear" },
  { value: "goal", label: "Objectif", icon: "solar:flag-2-linear" },
];

const FAST_SERVICE_TIER_STORAGE_KEY = "axecode.fastServiceTier";

const CONTEXT_BREAKDOWN_COLORS: Record<string, string> = {
  system: "#85888f",
  tools: "#8b5cf6",
  rules: "#2da47d",
  skills: "#d19935",
  mcp: "#c44c96",
  subagents: "#4f9bcb",
  conversation: "#e57e56",
  input: "#e57e56",
  output: "#4f9bcb",
  reasoning: "#8b5cf6",
  cache: "#2da47d",
  cache_write: "#d19935",
};

type Props = {
  workspacePath: string;
  conversationId: string;
  activeModel: ModelRef;
  modeModelSettings: ModeModelSettings;
  streamingModel: ModelRef | null;
  planWorkflow: PlanWorkflowState;
  goalWorkflow: GoalWorkflowState;
  isStreaming: boolean;
  history: ChatMessage[];
  subscribeEvents: (
    handler: (conversationId: string, event: AgentEvent, sequence?: number) => void,
  ) => () => void;
  onSend: (
    text: string,
    attachments: AttachmentInput[],
    model: ModelRef,
    thinking: ThinkingLevel,
    mode: AgentMode,
    serviceTier?: ServiceTier | null,
    rewriteFromHistoryIndex?: number,
    planControl?: PlanControl,
    messageVisibility?: MessageVisibility,
    revertWorkspaceChanges?: boolean,
  ) => Promise<void>;
  onCompact: (
    model: ModelRef,
    thinking: ThinkingLevel,
    serviceTier?: ServiceTier | null,
    options?: { continueAfter?: boolean; instruction?: string },
  ) => Promise<void>;
  onModeChange: (mode: AgentMode) => Promise<void>;
  onModelPreferenceChange: (
    mode: AgentMode,
    model: ModelRef,
    thinking: ThinkingLevel,
  ) => Promise<void>;
  onImplementPlanFresh: (
    plan: PlanArtifact,
    prompt?: string,
  ) => Promise<void>;
  onStop: () => Promise<void>;
  /** arriere-plan — le travail en cours part dans une session d'arrière-plan. */
  onBackground?: () => Promise<{ id: string; nom: string }>;
  /** stop-force — « Arrêt forcé… » : l'arrêt a été renvoyé, un clic libère la conversation. */
  stopForce?: boolean;
  onOpenFile: (path: string) => void;
  /** Clic droit sur un chemin : l'afficher dans l'explorateur. */
  onRevealPath?: (path: string) => void;
  /** mention-libre — conversation sans dossier : « @ » limité à ce sous-dossier. */
  mentionScope?: string | null;
  onOpenSettings: (section?: "providers") => void;
  externalDrops: ExternalDropFeed;
  dropZoneRef: RefObject<HTMLDivElement>;
};

function preserveTrailingTurnDuration(
  next: ChatViewState,
  current: ChatViewState,
): ChatViewState {
  const trailing = current.blocks[current.blocks.length - 1];
  if (trailing?.kind !== "turn-duration") return next;
  if (next.blocks[next.blocks.length - 1]?.kind === "turn-duration") return next;
  return { ...next, blocks: [...next.blocks, trailing] };
}

function isHistoryViewBehindCurrentTurn(
  current: ChatViewState,
  nextFromHistory: ChatViewState,
): boolean {
  const currentComparable = current.blocks.filter(isHistoryComparableBlock);
  const nextComparable = nextFromHistory.blocks.filter(isHistoryComparableBlock);
  if (nextComparable.length >= currentComparable.length) return false;
  return hasAssistantContentAfterLatestUser(currentComparable);
}

function isHistoryComparableBlock(block: ChatBlock): boolean {
  return block.kind !== "turn-duration" && block.kind !== "plan-writing";
}

function hasAssistantContentAfterLatestUser(blocks: ChatBlock[]): boolean {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block.kind === "user-text") return false;
    if (isAssistantHistoryContentBlock(block)) return true;
  }
  return false;
}

function isAssistantHistoryContentBlock(block: ChatBlock): boolean {
  if (block.kind === "tool" && block.hidden) return false;
  return (
    block.kind === "assistant-text" ||
    block.kind === "thinking" ||
    block.kind === "tool" ||
    block.kind === "plan" ||
    block.kind === "agent-status"
  );
}

function optimisticNextUserHistoryIndex(
  history: ChatMessage[],
  view: ChatViewState,
): number {
  let next = history.length;
  let latestUserBlockIndex = -1;
  let latestUserHistoryIndex = -1;
  view.blocks.forEach((block, index) => {
    if (block.kind !== "user-text" && block.kind !== "compaction-summary") return;
    next = Math.max(next, block.historyIndex + 1);
    if (block.kind === "user-text" && block.historyIndex >= latestUserHistoryIndex) {
      latestUserBlockIndex = index;
      latestUserHistoryIndex = block.historyIndex;
    }
  });
  if (
    latestUserBlockIndex >= 0 &&
    view.blocks
      .slice(latestUserBlockIndex + 1)
      .some(isAssistantHistoryContentBlock)
  ) {
    next = Math.max(next, latestUserHistoryIndex + 2);
  }
  return next;
}

type MentionState = {
  query: string;
  tokenStart: number;
  index: number;
};

type InlineMention = {
  path: string;
  absolutePath: string;
  name: string;
};

type ContextEstimateState =
  | { status: "loading"; estimate: ContextEstimate | null }
  | { status: "ready"; estimate: ContextEstimate }
  | { status: "error"; estimate: ContextEstimate | null };

type ConversationContextEstimateState = ContextEstimateState & {
  conversationId: string;
};

type SubAgentViewRecord = {
  id: string;
  agentId?: string;
  name: string;
  title: string;
  model?: ModelRef;
  history?: ChatMessage[];
  view: ChatViewState;
};

type TeamAgentRosterItem = SubAgentViewRecord & {
  color: string;
  status: "running" | "idle" | "finished" | "error" | "stopped";
  task?: string;
};

type PartialModeModelSelections = Partial<Record<AgentMode, ModeModelSelection>>;

const MENTION_MAX_RESULTS = 10;
const EMPTY_ACTIVE_TEAM_NAMES: ReadonlySet<string> = new Set();
const EMPTY_QUEUED_PROMPTS: QueuedPrompt[] = [];
const AUTO_COMPACT_OUTPUT_TOKEN_MAX = 32_000;
const GOAL_CONTINUATION_PROMPT =
  "Continue working toward the active goal. Do not repeat completed work. If the goal is now truly complete, audit it and call update_goal with status complete.";
const PROVIDERS_CHANGED_EVENT = "axecode:providers-changed";
const TOOL_SETTINGS_CHANGED_EVENT = "axecode:tool-settings-changed";
const AGENT_TEAMS_TOOL_NAME = "team_run";
const AGENT_TEAMS_DISABLED_TITLE = "Activez les équipes d'agents dans les Réglages.";
const IMPLEMENT_PLAN_PROMPT =
  "Implement completely this plan. Use the attached plan as the source of truth.";
const IMPLEMENT_PLAN_WITH_SWARM_PROMPT = `${IMPLEMENT_PLAN_PROMPT} Launch with agent swarm only, let them build.`;

function selectionForAvailableModels(
  selection: ModeModelSelection,
  availableModels: readonly ModelEntry[],
): ModeModelSelection {
  // Modèle retiré : le remplaçant de la même famille, pas le premier venu.
  const entry = modeleDeRemplacement(selection.model, availableModels);
  if (!entry) return selection;
  return {
    model: entry.value,
    thinking: entry.thinking.includes(selection.thinking)
      ? selection.thinking
      : entry.defaultThinking,
  };
}

function serviceTierForSelection(
  selection: ModeModelSelection,
  availableModels: readonly ModelEntry[],
  fastEnabled: boolean,
): ServiceTier | null {
  const entry = availableModels.find((model) => model.value === selection.model);
  return fastEnabled && entry?.supportsFast ? "fast" : null;
}

function mergeModeSelections(
  base: ModeModelSelections,
  override: PartialModeModelSelections | undefined,
): ModeModelSelections {
  if (!override) return base;
  return {
    act: override.act ?? base.act,
    plan: override.plan ?? base.plan,
    goal: override.goal ?? base.goal,
  };
}

function sameModeSelection(
  a: ModeModelSelection | undefined,
  b: ModeModelSelection | undefined,
): boolean {
  return a?.model === b?.model && a?.thinking === b?.thinking;
}

function thinkingLevelLabel(
  level: (typeof THINKING_LEVELS)[number] | undefined,
  model: ModelEntry | null,
): string | undefined {
  if (!level) return undefined;
  if (model?.provider === "kimi" && level.value !== "off") return "Réflexion";
  return level.label;
}

function loadFastServiceTierPreference(): boolean {
  try {
    return window.localStorage.getItem(FAST_SERVICE_TIER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveFastServiceTierPreference(enabled: boolean) {
  try {
    if (enabled) {
      window.localStorage.setItem(FAST_SERVICE_TIER_STORAGE_KEY, "1");
    } else {
      window.localStorage.removeItem(FAST_SERVICE_TIER_STORAGE_KEY);
    }
  } catch {
    // Preference persistence is best-effort.
  }
}

export type ExternalDropFeed = {
  /** `cible` : la zone (.chat-col) sous le pointeur ; seule cette conversation reçoit. */
  subscribe(handler: (attachments: Attachment[], cible: Element | null) => void): () => void;
  subscribeDrag(handler: (active: boolean, cible: Element | null) => void): () => void;
};

const BROUILLONS_PARTAGES = new Map<string, ComposerDraft>();
// Texte dicté pour une conversation qui n'est plus affichée : ajouté à SON
// brouillon (repris quand on la rouvre), jamais à la saisie affichée.
brancherBrouillons({
  lire: (id) => BROUILLONS_PARTAGES.get(id)?.text ?? "",
  ecrire: (id, texte) => {
    const avant = BROUILLONS_PARTAGES.get(id);
    BROUILLONS_PARTAGES.set(id, avant ? { ...avant, text: texte } : buildComposerDraft(texte, [], [], null));
  },
});

// file-attente — la file d'attente de chaque conversation est partagée par
// tous les volets et gardée dans le stockage local (voir fileAttente.ts) :
// changer de colonne, remonter le volet, compacter ou redémarrer ne la perd plus.
const FILES_PARTAGEES = filesPartagees<QueuedPrompt>();
const setPromptQueuesByConversation = (
  maj: (current: Map<string, QueuedPrompt[]>) => Map<string, QueuedPrompt[]>,
) => FILES_PARTAGEES.modifierFiles(maj);

export function ChatPane({
  workspacePath,
  conversationId,
  activeModel,
  modeModelSettings,
  streamingModel,
  planWorkflow,
  goalWorkflow,
  isStreaming,
  history,
  subscribeEvents,
  onSend,
  onCompact,
  onModeChange,
  onModelPreferenceChange,
  onImplementPlanFresh,
  onStop,
  onBackground, // arriere-plan
  stopForce = false,
  onOpenFile,
  onRevealPath,
  mentionScope,
  onOpenSettings,
  externalDrops,
  dropZoneRef,
}: Props) {
  // defil178 — rappel stable : onOpenFile change à chaque onglet ouvert (Workspace.openFile
  // dépend des onglets) ; avant, chaque clic sur un lien de fichier recréait aussi le contenu
  // de tous les messages Markdown (lien cliqué et focus perdus, diagrammes recalculés).
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const ouvrirFichier = useCallback((path: string) => onOpenFileRef.current(path), []);
  // Actions du clic droit sur un chemin (valeur stable : rien n'est recréé).
  const onRevealPathRef = useRef(onRevealPath);
  onRevealPathRef.current = onRevealPath;
  const workspacePathRef = useRef(workspacePath);
  workspacePathRef.current = workspacePath;
  const avecExplorateur = Boolean(onRevealPath);
  const actionsChemin = useMemo<ActionsCheminChat>(
    () => ({
      afficher: avecExplorateur ? (chemin) => onRevealPathRef.current?.(chemin) : undefined,
      copier: (chemin, genre) => {
        const c = cheminsACopier(chemin, workspacePathRef.current ?? "", estWindows());
        void navigator.clipboard?.writeText(genre === "relatif" ? c.relatif ?? c.complet : c.complet).catch(() => {});
      },
    }),
    [avecExplorateur],
  );
  const conversationViewsRef = useRef<Map<string, ChatViewState>>(new Map());
  // sub-n — sous-agents (descendants) de la conversation active en cours d'execution.
  const [agentsAuTravail, setAgentsAuTravail] = useState(0);
  // bg-c — le plus récent des agents au travail : le clic sur le bandeau ouvre sa conversation.
  const agentRecentRef = useRef<{ id: string; name: string; conn: string } | null>(null);
  // bg-b — recompte à la fin de chaque tour (pas seulement sur événement / 10 s).
  const rechargerAgentsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let vivant = true;
    const charger = async () => {
      try {
        const conn = getActiveConnection(); // journal-espace — la machine qui a listé l'agent
        const all = await agentsApi.list(conn);
        const enfants = new Map<string, string[]>();
        for (const x of all) if (x.parentId) enfants.set(x.parentId, [...(enfants.get(x.parentId) ?? []), x.id]);
        const parId = new Map(all.map((x) => [x.id, x]));
        let n = 0;
        let recent: { id: string; name: string; t: number } | null = null;
        const pile = [...(enfants.get(conversationId) ?? [])];
        const vus = new Set<string>();
        while (pile.length) {
          const id = pile.pop()!;
          if (vus.has(id)) continue;
          vus.add(id);
          const m = parId.get(id);
          if (m?.status === "running") {
            n++;
            if (!recent || m.updatedAtMs > recent.t) recent = { id, name: m.name, t: m.updatedAtMs };
          }
          pile.push(...(enfants.get(id) ?? []));
        }
        if (vivant) {
          agentRecentRef.current = recent ? { id: recent.id, name: recent.name, conn } : null;
          setAgentsAuTravail(n);
        }
      } catch {
        if (vivant) setAgentsAuTravail(0);
      }
    };
    void charger();
    rechargerAgentsRef.current = () => void charger();
    // 0.1.91 : relecture seulement quand une session change d'état (jamais sur le texte en flux),
    // et au plus une par seconde (avant : un appel `daemon_sessions` par événement du service).
    const relire = regrouper(() => void charger());
    let unlisten: (() => void) | undefined;
    let fini = false;
    void agentsApi.onEvent((ev) => { if (changeLesSessions(ev)) relire(); }).then((fn) => (fini ? fn() : (unlisten = fn)));
    const timer = window.setInterval(() => void charger(), 10_000);
    return () => { vivant = false; fini = true; relire.annuler(); unlisten?.(); window.clearInterval(timer); };
  }, [conversationId]);
  // sub-n end
  // e17b — brouillons partagés entre toutes les instances de ChatPane : détacher ou
  // changer de colonne remonte un autre ChatPane, le texte non envoyé doit suivre.
  const composerDraftsRef = useRef<Map<string, ComposerDraft>>(BROUILLONS_PARTAGES);
  const [view, setView] = useState<ChatViewState>(() => {
    const initial = initialStateFromHistory(history);
    return isStreaming ? beginTurn(initial) : initial;
  });
  const viewRef = useRef(view);
  // bg-b — fin du tour : les agents qui ont fini ne sont plus comptés « au travail ».
  useEffect(() => {
    if (view.status !== "streaming") rechargerAgentsRef.current?.();
  }, [view.status]);
  const appliedHistoryRef = useRef(history);
  const viewConversationIdRef = useRef(conversationId);
  const [subAgentViews, setSubAgentViews] = useState<
    Map<string, SubAgentViewRecord>
  >(() => subAgentViewsFromHistory(history));
  const subAgentViewsRef = useRef(subAgentViews);
  const subAgentViewsByConversationRef = useRef<
    Map<string, Map<string, SubAgentViewRecord>>
  >(new Map([[conversationId, subAgentViews]]));
  const [activeTeamNamesByConversation, setActiveTeamNamesByConversation] =
    useState<Map<string, Set<string>>>(() => new Map());
  // file-attente — instantané du magasin partagé (files, envois, compactions).
  const etatFiles = useSyncExternalStore(FILES_PARTAGEES.abonner, FILES_PARTAGEES.instantane);
  const promptQueuesByConversation = etatFiles.files;
  // Compaction + relance, ou mise en arrière-plan : rien ne part de la file.
  const conversationOccupee = etatFiles.occupations.has(conversationId);
  // file-envoi-affiche — message de la file « en départ » (envoyer maintenant, double
  // Entrée) : bulle « en cours d'envoi » et bouton Stop jusqu'à ce que le service l'envoie.
  useSyncExternalStore(DEPARTS.abonner, DEPARTS.instantane);
  const departFile = DEPARTS.enDepart(conversationId) as QueuedPrompt | null;
  const historyRef = useRef(history);
  historyRef.current = history;
  // Conversations dont la fin de l'ancien tour (arrivée après le départ du message suivant
  // de la file, avant le début de son tour) ne doit pas remettre « Envoyer ».
  const finAncienTourRef = useRef(new Set<string>());
  const [editingQueuedPrompt, setEditingQueuedPrompt] =
    useState<EditingQueuedPrompt | null>(null);
  const [activeSubAgentId, setActiveSubAgentId] = useState<string | null>(null);
  const activeSubAgentIdRef = useRef<string | null>(null);
  const [autoCloseSubAgentId, setAutoCloseSubAgentId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const histRef = useRef<EtatHistorique>({ index: null, brouillon: "" });
  // slash
  const [slashNotice, setSlashNotice] = useState<string | null>(null);
  const slashCompactRef = useRef<((directive?: string) => Promise<void>) | null>(null);
  // slash end
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dropActive, setDropActive] = useState(false);
  // Élément de CETTE conversation : un fichier déposé ne va qu'à celle sous le pointeur.
  const zoneDepotRef = useRef<HTMLDivElement | null>(null);
  const refZoneDepot = useCallback(
    (el: HTMLDivElement | null) => {
      zoneDepotRef.current = el;
      (dropZoneRef as MutableRefObject<HTMLDivElement | null>).current = el;
    },
    [dropZoneRef],
  );
  const [optimisticModeSelectionsByConversation, setOptimisticModeSelectionsByConversation] =
    useState<Map<string, PartialModeModelSelections>>(() => new Map());
  const [mode, setMode] = useState<AgentMode>(() =>
    planWorkflow.status !== "idle"
      ? "plan"
      : goalWorkflow.status === "active"
        ? "goal"
        : "act",
  );
  const [rewriteState, setRewriteState] = useState<RewriteState | null>(null);
  const [rewriteRestoreCheck, setRewriteRestoreCheck] =
    useState<RewriteRestoreCheckState | null>(null);
  const [compactInstructionOpen, setCompactInstructionOpen] = useState(false);
  const [compactInstruction, setCompactInstruction] = useState("");
  const rewindFileChanges = useMemo(
    () =>
      rewriteState
        ? aggregateFileChanges(
            fileChangesAfterHistoryIndex(history, rewriteState.historyIndex),
          )
        : [],
    [history, rewriteState],
  );
  const [modelOpen, setModelOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [modeOpen, setModeOpen] = useState(false);
  const [fastServiceTierEnabled, setFastServiceTierEnabled] = useState(
    loadFastServiceTierPreference,
  );
  const [configuredProviders, setConfiguredProviders] = useState<string[]>([]);
  // hotfix — « Connect a provider » seulement après une réponse : un échec
  // (moteur pas prêt au démarrage, colonne montée trop tôt) est réessayé.
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providersRetry, setProvidersRetry] = useState(0);
  const providersAttemptsRef = useRef(0);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  const [customProviders, setCustomProviders] = useState<ProviderSettingsView | null>(null); // providers
  const [agentTeamsEnabled, setAgentTeamsEnabled] = useState(false);
  const modelRef = useRef<HTMLDivElement | null>(null);
  const thinkingRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  const composerResizeStateRef = useRef<
    { startY: number; startHeight: number } | null
  >(null);
  const handleComposerResizeMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const ta = textareaRef.current;
      if (!ta) return;
      event.preventDefault();
      const startHeight =
        composerHeight ?? Math.round(ta.getBoundingClientRect().height);
      composerResizeStateRef.current = {
        startY: event.clientY,
        startHeight,
      };
      const previousCursor = document.body.style.cursor;
      const previousUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "ns-resize";
      document.body.style.userSelect = "none";
      const handleMove = (ev: MouseEvent) => {
        const state = composerResizeStateRef.current;
        if (!state) return;
        const delta = state.startY - ev.clientY; // drag up = grow
        const next = Math.max(36, Math.min(800, state.startHeight + delta));
        setComposerHeight(next);
      };
      const handleUp = () => {
        composerResizeStateRef.current = null;
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousUserSelect;
        window.removeEventListener("mousemove", handleMove);
        window.removeEventListener("mouseup", handleUp);
      };
      window.addEventListener("mousemove", handleMove);
      window.addEventListener("mouseup", handleUp);
    },
    [composerHeight],
  );
  const handleComposerResizeDoubleClick = useCallback(() => {
    setComposerHeight(null);
  }, []);
  const compactInstructionInputRef = useRef<HTMLInputElement | null>(null);
  const compactPopoverRef = useRef<HTMLDivElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const mentionLoadingRef = useRef(false);
  const mentionFilesRef = useRef<WorkspaceEntry[] | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  const inlineMentionsRef = useRef<InlineMention[]>([]);
  const mentionWorkspacePathRef = useRef(workspacePath);
  const mentionRequestSeqRef = useRef(0);
  const mentionRefreshTimerRef = useRef<number | null>(null);
  const [mentionFiles, setMentionFiles] = useState<WorkspaceEntry[] | null>(
    null,
  );
  const [mention, setMention] = useState<MentionState | null>(null);
  const [inlineMentions, setInlineMentions] = useState<InlineMention[]>([]);
  const skillLoadingRef = useRef(false);
  const skillListRef = useRef<InstalledSkill[] | null>(null);
  const skillMentionRef = useRef<MentionState | null>(null);
  const [skillList, setSkillList] = useState<InstalledSkill[] | null>(null);
  const [skillMention, setSkillMention] = useState<MentionState | null>(null);
  // Slash commands menu: at the start of the message or after a blank (token under the caret).
  const jetonSlash = useMemo(
    () => (skillMention ? { debut: skillMention.tokenStart, requete: skillMention.query } : null),
    [skillMention],
  );
  const slashMenu = useSlashCommandMenu(text, setText, jetonSlash, (curseur) => {
    pendingCaretRef.current = curseur;
    setSkillMention(null);
  });
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const overlayInnerRef = useRef<HTMLDivElement | null>(null);
  const planWritingRef = useRef<{ conversationId: string; placeholderId: string } | null>(null);
  const pendingPlanWriteModeRef = useRef<"update" | null>(null);
  // file-attente — envoi en cours, éléments bloqués, essais : dans FILES_PARTAGEES.
  const lastEnterAtRef = useRef(0);
  const contextEstimateConversationIdRef = useRef(conversationId);
  const contextEstimateSignatureRef = useRef<string | null>(null);
  const autoCompactAttemptKeysRef = useRef<Set<string>>(new Set());
  const goalContinuationKeysRef = useRef<Set<string>>(new Set());
  const [contextEstimate, setContextEstimate] =
    useState<ConversationContextEstimateState>({
      conversationId,
      status: "loading",
      estimate: null,
    });
  const subAgentContextEstimateIdRef = useRef<string | null>(null);
  const [subAgentContextEstimate, setSubAgentContextEstimate] =
    useState<ContextEstimateState>({
      status: "loading",
      estimate: null,
    });

  const [previewImage, setPreviewImage] = useState<string | null>(null);

  useEffect(() => {
    activeSubAgentIdRef.current = activeSubAgentId;
  }, [activeSubAgentId]);

  useLayoutEffect(() => {
    contextEstimateConversationIdRef.current = conversationId;
    contextEstimateSignatureRef.current = null;
    setContextEstimate((previous) =>
      previous.conversationId === conversationId
        ? previous
        : { conversationId, status: "loading", estimate: null },
    );
  }, [conversationId]);

  useEffect(() => {
    if (!previewImage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewImage(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [previewImage]);

  const [comptesModeles, setComptesModeles] = useState<CompteModele[]>([]);
  const loadConfiguredProviders = useCallback(async () => {
    let found = false;
    try {
      const [providers, models, custom, comptes] = await Promise.all([
        api.listConfiguredModelProviders(),
        api.listOpenRouterModels().catch(() => []),
        providerApi.get().catch(() => null), // providers
        invoke<CompteModele[]>("list_provider_accounts").catch(() => [] as CompteModele[]),
      ]);
      setComptesModeles(Array.isArray(comptes) ? comptes : []);
      setConfiguredProviders(providers);
      setOpenRouterModels(models);
      setCustomProviders(custom);
      found = providers.length > 0;
    } catch {
      // hotfix — on garde la dernière liste connue (avant : vidée, donc
      // « Connect a provider » et plus aucun modèle jusqu'au prochain focus).
    }
    if (found || providersAttemptsRef.current >= 5) {
      providersAttemptsRef.current = 0;
      setProvidersLoaded(true);
      return;
    }
    providersAttemptsRef.current += 1;
    setProvidersRetry((n) => n + 1);
  }, []);

  useEffect(() => {
    void loadConfiguredProviders();
  }, [loadConfiguredProviders]);

  // hotfix — nouvel essai 2 s, 4 s, 8 s, 16 s, 16 s après un échec ou une liste vide.
  useEffect(() => {
    if (providersRetry === 0) return;
    const delay = Math.min(1000 * 2 ** providersAttemptsRef.current, 16000);
    const timer = window.setTimeout(() => void loadConfiguredProviders(), delay);
    return () => window.clearTimeout(timer);
  }, [providersRetry, loadConfiguredProviders]);

  useEffect(() => {
    if (!modelOpen) return;
    void loadConfiguredProviders();
  }, [modelOpen, loadConfiguredProviders]);

  useEffect(() => {
    const refresh = () => void loadConfiguredProviders();
    window.addEventListener("focus", refresh);
    window.addEventListener(PROVIDERS_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(PROVIDERS_CHANGED_EVENT, refresh);
    };
  }, [loadConfiguredProviders]);

  const loadAgentTeamsEnabled = useCallback(async () => {
    try {
      const settings = await api.listToolSettings(workspacePath);
      setAgentTeamsEnabled(
        settings.tools.some(
          (tool) => canonicalToolName(tool.name) === AGENT_TEAMS_TOOL_NAME && tool.enabled,
        ),
      );
    } catch {
      setAgentTeamsEnabled(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadAgentTeamsEnabled();
  }, [loadAgentTeamsEnabled]);

  useEffect(() => {
    const refresh = () => void loadAgentTeamsEnabled();
    window.addEventListener(TOOL_SETTINGS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(TOOL_SETTINGS_CHANGED_EVENT, refresh);
  }, [loadAgentTeamsEnabled]);

  const customModels = useMemo(() => customModelEntries(customProviders), [customProviders]); // providers
  // parcours-collegue — conversation d'un espace cloud : le tour part sur le démon de
  // l'espace (VM), donc les modèles proposés sont ceux de l'espace, jamais ceux du PC (un
  // collègue n'en a aucun : avant, « Connect a provider » et Send grisé).
  const espaceCloud = cloudConnectionFromPath(workspacePath) !== null;
  // MODELS complété par l'API, puis un groupe par compte ajouté (anthropic~2…).
  const catalogueBrut = useCatalogueModeles();
  // Compte déconnecté selon la liste des comptes du moteur : ses modèles retirés.
  const fournisseursProposes = useMemo(
    () => fournisseursUtilisables(configuredProviders, comptesModeles),
    [configuredProviders, comptesModeles],
  );
  const catalogue = useMemo(
    () => modelesAvecComptes(catalogueBrut, fournisseursProposes, comptesModeles),
    [catalogueBrut, fournisseursProposes, comptesModeles],
  );
  const allModels = useMemo(() => {
    const base = modelsWithOpenRouter(openRouterModels, customModels, catalogue);
    return espaceCloud ? [...modelesEspace(activeModel), ...base] : base;
  }, [espaceCloud, activeModel, openRouterModels, customModels, catalogue]);
  const availableModels = useMemo(
    () =>
      espaceCloud
        ? modelesEspace(activeModel)
        : availableModelsForProviders(fournisseursProposes, openRouterModels, customModels, catalogue),
    [espaceCloud, activeModel, fournisseursProposes, openRouterModels, customModels, catalogue],
  );

  const baseModeSelections = useMemo(
    () => selectionsFromSettings(modeModelSettings, activeModel),
    [activeModel, modeModelSettings],
  );
  const optimisticModeSelections = optimisticModeSelectionsByConversation.get(conversationId);
  const modeSelections = useMemo(
    () => mergeModeSelections(baseModeSelections, optimisticModeSelections),
    [baseModeSelections, optimisticModeSelections],
  );

  const planWorkflowActive = planWorkflow.status !== "idle";
  const goalWorkflowActive = goalWorkflow.status === "active";
  const baseMode: AgentMode =
    goalWorkflow.status === "complete" && mode === "goal" ? "act" : mode;
  const effectiveMode: AgentMode = planWorkflowActive
    ? "plan"
    : goalWorkflowActive
      ? "goal"
      : baseMode;
  const selectorLocked = isStreaming || view.status === "streaming";
  const rawCurrentSelection = selectorLocked
    ? selectionFromRef(streamingModel ?? activeModel)
    : modeSelections[effectiveMode] ?? selectionFromRef(activeModel);
  const currentSelection = selectorLocked
    ? rawCurrentSelection
    : selectionForAvailableModels(rawCurrentSelection, availableModels);
  const model = currentSelection.model;
  const thinking = currentSelection.thinking;
  const modelEntry = availableModels.find((m) => m.value === model) ?? null;
  const displayModelEntry =
    modelEntry ?? allModels.find((m) => m.value === model) ?? null;
  const availableThinking = modelEntry
    ? THINKING_LEVELS.filter((l) => modelEntry.thinking.includes(l.value))
    : [];
  const fastSupported = Boolean(modelEntry?.supportsFast);
  const serviceTier = serviceTierForSelection(
    currentSelection,
    availableModels,
    fastServiceTierEnabled,
  );
  // Surface a clear "connect a provider" affordance when nothing is wired up
  // yet. The selectors stay hidden in that case — there's nothing meaningful
  // to pick from until the user signs into at least one provider.
  const noProvidersConfigured =
    !espaceCloud && !selectorLocked && providersLoaded && configuredProviders.length === 0;
  const thinkingLabel =
    thinkingLevelLabel(
      THINKING_LEVELS.find((l) => l.value === thinking),
      displayModelEntry,
    ) ??
    "Moyenne";
  const modeEntry = MODES.find((entry) => entry.value === effectiveMode) ?? MODES[0];
  const composerAttachments = useMemo(
    () => collectComposerAttachments(attachments, inlineMentions),
    [attachments, inlineMentions],
  );
  useSyncExternalStore(abonnerPauses, instantanePauses); // file-pause
  const queuedPrompts =
    promptQueuesByConversation.get(conversationId) ?? EMPTY_QUEUED_PROMPTS;
  const visibleContextEstimate: ContextEstimateState =
    contextEstimate.conversationId === conversationId
      ? contextEstimate
      : { status: "loading", estimate: null };

  const setSubAgentViewsForConversation = useCallback(
    (
      cid: string,
      updater: (
        current: Map<string, SubAgentViewRecord>,
      ) => Map<string, SubAgentViewRecord>,
    ) => {
      if (cid === viewConversationIdRef.current) {
        setSubAgentViews((current) => {
          const next = updater(current);
          subAgentViewsRef.current = next;
          subAgentViewsByConversationRef.current.set(cid, next);
          return next;
        });
        return;
      }

      const current =
        subAgentViewsByConversationRef.current.get(cid) ??
        new Map<string, SubAgentViewRecord>();
      const next = updater(current);
      subAgentViewsByConversationRef.current.set(cid, next);
    },
    [],
  );

  useLayoutEffect(() => {
    subAgentViewsRef.current = subAgentViews;
    subAgentViewsByConversationRef.current.set(
      viewConversationIdRef.current,
      subAgentViews,
    );
  }, [subAgentViews]);

  useEffect(() => {
    viewRef.current = view;
    conversationViewsRef.current.set(viewConversationIdRef.current, view);
  }, [view]);

  // e17b — le brouillon est rangé à chaque frappe (et donc avant un démontage :
  // détacher / agrandir / déplacer l'onglet ne perd plus le texte non envoyé).
  useEffect(() => {
    if (viewConversationIdRef.current !== conversationId) return;
    composerDraftsRef.current.set(
      conversationId,
      buildComposerDraft(text, attachments, inlineMentions, editingQueuedPrompt),
    );
  }, [conversationId, text, attachments, inlineMentions, editingQueuedPrompt]);

  useLayoutEffect(() => {
    const previousConversationId = viewConversationIdRef.current;
    if (previousConversationId !== conversationId) {
      conversationViewsRef.current.set(previousConversationId, viewRef.current);
      subAgentViewsByConversationRef.current.set(
        previousConversationId,
        subAgentViewsRef.current,
      );
      composerDraftsRef.current.set(
        previousConversationId,
        buildComposerDraft(text, attachments, inlineMentions, editingQueuedPrompt),
      );
      viewConversationIdRef.current = conversationId;
      toucherVue(conversationViewsRef.current, previousConversationId);
    }
    const composerDraft = composerDraftsRef.current.get(conversationId);
    const cached = conversationViewsRef.current.get(conversationId);
    if (cached && isStreaming) {
      const next: ChatViewState =
        cached.status === "streaming"
          ? cached
          : beginTurn(cached);
      appliedHistoryRef.current = history;
      viewRef.current = next;
      conversationViewsRef.current.set(conversationId, next);
      setView(next);
    } else {
      const next = initialStateFromHistory(history);
      const nextView: ChatViewState = isStreaming
        ? beginTurn(next)
        : next;
      appliedHistoryRef.current = history;
      viewRef.current = nextView;
      conversationViewsRef.current.set(conversationId, nextView);
      setView(nextView);
    }
    // les vues des conversations quittées ne s'empilent plus (voir vuesConversations.ts).
    toucherVue(conversationViewsRef.current, conversationId);
    for (const id of bornerVues(
      conversationViewsRef.current,
      conversationId,
      (vue) => vue.status === "streaming",
    )) {
      const sousAgents = subAgentViewsByConversationRef.current.get(id);
      if (!sousAgents || ![...sousAgents.values()].some((r) => r.view.status === "streaming")) {
        subAgentViewsByConversationRef.current.delete(id);
      }
    }
    const storedSubAgentViews = subAgentViewsFromHistory(history);
    const cachedSubAgentViews =
      subAgentViewsByConversationRef.current.get(conversationId);
    const nextSubAgentViews = cachedSubAgentViews
      ? mergeSubAgentViews(cachedSubAgentViews, storedSubAgentViews)
      : storedSubAgentViews;
    subAgentViewsRef.current = nextSubAgentViews;
    subAgentViewsByConversationRef.current.set(conversationId, nextSubAgentViews);
    setSubAgentViews(nextSubAgentViews);
    setActiveSubAgentId(null);
    setAutoCloseSubAgentId(null);
    subAgentContextEstimateIdRef.current = null;
    setSubAgentContextEstimate({ status: "loading", estimate: null });
    planWritingRef.current = null;
    pendingPlanWriteModeRef.current = null;
    setText(composerDraft?.text ?? "");
    setAttachments(cloneComposerAttachments(composerDraft?.attachments ?? []));
    setInlineMentions(cloneInlineMentions(composerDraft?.inlineMentions ?? []));
    setRewriteState(null);
    setCompactInstructionOpen(false);
    setCompactInstruction("");
    setEditingQueuedPrompt(composerDraft?.editingQueuedPrompt ?? null);
    setMention(null);
    setSkillMention(null);
    setMode(
      planWorkflow.status !== "idle"
        ? "plan"
        : goalWorkflow.status === "active"
          ? "goal"
          : "act",
    );
    // Re-init only when switching conversations; within the same
    // conversation the streaming reducer is authoritative (history reloads
    // after turn_finished don't always preserve thinking parts).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => {
    if (planWorkflow.status !== "idle") {
      setMode("plan");
    } else if (goalWorkflow.status === "active") {
      setMode("goal");
    } else if (goalWorkflow.status === "complete") {
      setMode("act");
    }
  }, [goalWorkflow.status, planWorkflow.status]);

  useEffect(() => {
    if (view.status === "streaming" || isStreaming) return;
    if (appliedHistoryRef.current === history) return;
    const nextFromHistory = preserveTrailingTurnDuration(
      initialStateFromHistory(history),
      viewRef.current,
    );
    const current = viewRef.current;
    if (isHistoryViewBehindCurrentTurn(current, nextFromHistory)) {
      appliedHistoryRef.current = history;
      return;
    }
    const next =
      current.lastError && current.status === "stopped"
        ? {
            ...nextFromHistory,
            status: current.status,
            lastError: current.lastError,
          }
        : nextFromHistory;
    appliedHistoryRef.current = history;
    viewRef.current = next;
    conversationViewsRef.current.set(conversationId, next);
    setView(next);
    const storedSubAgentViews = subAgentViewsFromHistory(history);
    setSubAgentViewsForConversation(conversationId, (current) =>
      mergeSubAgentViews(current, storedSubAgentViews),
    );
  }, [conversationId, history, isStreaming, setSubAgentViewsForConversation, view.status]);

  useEffect(() => {
    if (!isStreaming) return;
    setView((prev) =>
      prev.status === "idle" ? beginTurn(prev) : prev,
    );
  }, [isStreaming]);

  useEffect(() => {
    setOptimisticModeSelectionsByConversation((current) => {
      const override = current.get(conversationId);
      if (!override) return current;

      let changed = false;
      const nextOverride: PartialModeModelSelections = { ...override };
      for (const targetMode of MODES.map((entry) => entry.value)) {
        if (sameModeSelection(nextOverride[targetMode], baseModeSelections[targetMode])) {
          delete nextOverride[targetMode];
          changed = true;
        }
      }
      if (!changed) return current;

      const next = new Map(current);
      if (Object.keys(nextOverride).length === 0) {
        next.delete(conversationId);
      } else {
        next.set(conversationId, nextOverride);
      }
      return next;
    });
  }, [baseModeSelections, conversationId]);

  useEffect(() => {
    if (!selectorLocked) return;
    setModelOpen(false);
    setThinkingOpen(false);
    setModeOpen(false);
  }, [selectorLocked]);

  useEffect(() => {
    setInlineMentions((prev) => {
      const next = prev.filter((m) => text.includes(`@${m.path}`));
      return next.length === prev.length ? prev : next;
    });
  }, [text]);

  useEffect(() => {
    mentionRef.current = mention;
  }, [mention]);

  useEffect(() => {
    inlineMentionsRef.current = inlineMentions;
  }, [inlineMentions]);

  useEffect(() => {
    mentionFilesRef.current = mentionFiles;
  }, [mentionFiles]);

  useEffect(() => {
    mentionWorkspacePathRef.current = workspacePath;
    mentionRequestSeqRef.current += 1;
    mentionFilesRef.current = null;
    setMentionFiles(null);
    mentionLoadingRef.current = false;
    if (mentionRefreshTimerRef.current !== null) {
      window.clearTimeout(mentionRefreshTimerRef.current);
      mentionRefreshTimerRef.current = null;
    }
  }, [workspacePath, mentionScope]);

  useEffect(() => {
    return () => {
      if (mentionRefreshTimerRef.current !== null) {
        window.clearTimeout(mentionRefreshTimerRef.current);
        mentionRefreshTimerRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    const target = pendingCaretRef.current;
    if (target === null) return;
    pendingCaretRef.current = null;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(target, target);
  }, [text]);

  // Mirror the textarea's internal scroll offset onto the overlay so that the
  // (invisible) caret drawn by the textarea always sits exactly on top of the
  // glyphs rendered by the overlay. We translate an inner wrapper instead of
  // writing to `overlay.scrollTop` because the overlay uses `overflow: hidden`
  // and programmatic scrolling on a hidden-overflow element is unreliable
  // across engines, and because a transform is always honoured even when the
  // overlay's scrollable area is zero.
  const syncOverlayScroll = useCallback(() => {
    const ta = textareaRef.current;
    const inner = overlayInnerRef.current;
    if (!ta || !inner) return;
    const x = -ta.scrollLeft;
    const y = -ta.scrollTop;
    inner.style.transform = `translate(${x}px, ${y}px)`;
  }, []);

  useLayoutEffect(() => {
    const ta = textareaRef.current;
    const overlay = overlayRef.current;
    if (!ta || !overlay) return;
    syncOverlayScroll();
    // Re-sync once on the next frame: when text shrinks, the browser may
    // clamp `ta.scrollTop` *after* the React commit, so a single sync misses
    // the final value and the caret ends up above the visible text.
    const raf = requestAnimationFrame(() => syncOverlayScroll());
    return () => cancelAnimationFrame(raf);
  }, [text, inlineMentions]);

  const refreshMentionFiles = useCallback(
    async ({ force = false }: { force?: boolean } = {}) => {
      if (!force && mentionFilesRef.current !== null) return;
      if (!force && mentionLoadingRef.current) return;

      const requestWorkspacePath = workspacePath;
      const requestId = ++mentionRequestSeqRef.current;
      mentionLoadingRef.current = true;

      try {
        const files = filtrerMentionsConversation(await api.listAllFiles(requestWorkspacePath), mentionScope);
        if (
          mentionWorkspacePathRef.current !== requestWorkspacePath ||
          requestId !== mentionRequestSeqRef.current
        ) {
          return;
        }

        mentionFilesRef.current = files;
        setMentionFiles(files);

        const availablePaths = new Set(files.map((file) => file.relativePath));
        setInlineMentions((prev) => {
          if (prev.length === 0) return prev;
          const next = prev.filter((m) => availablePaths.has(m.path));
          return next.length === prev.length ? prev : next;
        });
      } catch (err) {
        if (
          mentionWorkspacePathRef.current !== requestWorkspacePath ||
          requestId !== mentionRequestSeqRef.current
        ) {
          return;
        }
        console.error(err);
        mentionFilesRef.current = [];
        setMentionFiles([]);
      } finally {
        if (requestId === mentionRequestSeqRef.current) {
          mentionLoadingRef.current = false;
        }
      }
    },
    [workspacePath, mentionScope],
  );

  const scheduleMentionFilesRefresh = useCallback(() => {
    if (mentionRefreshTimerRef.current !== null) {
      window.clearTimeout(mentionRefreshTimerRef.current);
    }
    mentionRefreshTimerRef.current = window.setTimeout(() => {
      mentionRefreshTimerRef.current = null;
      void refreshMentionFiles({ force: true });
    }, 120);
  }, [refreshMentionFiles]);

  const invalidateMentionFiles = useCallback(
    (reloadIfMentionActive = false) => {
      mentionRequestSeqRef.current += 1;
      mentionLoadingRef.current = false;
      mentionFilesRef.current = null;
      setMentionFiles(null);
      if (reloadIfMentionActive) scheduleMentionFilesRefresh();
    },
    [scheduleMentionFilesRefresh],
  );

  const refreshSkills = useCallback(
    async (force = false) => {
      if (skillLoadingRef.current) return;
      if (!force && skillListRef.current !== null) return;
      skillLoadingRef.current = true;
      try {
        const list = await api.listInstalledSkills(workspacePath);
        skillListRef.current = list;
        setSkillList(list);
      } catch (err) {
        console.error(err);
        if (skillListRef.current === null) {
          skillListRef.current = [];
          setSkillList([]);
        }
      } finally {
        skillLoadingRef.current = false;
      }
    },
    [workspacePath],
  );

  useEffect(() => {
    skillListRef.current = null;
    setSkillList(null);
    void refreshSkills(true);
  }, [refreshSkills]);

  useEffect(() => {
    skillMentionRef.current = skillMention;
  }, [skillMention]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;

    (async () => {
      try {
        const nextUnlisten = await listen<WorkspaceFileChangedPayload>(
          "workspace-file-changed",
          (event) => {
            const payload = event.payload;
            if (payload.workspacePath !== workspacePath) return;
            invalidateMentionFiles(
              mentionRef.current !== null || inlineMentionsRef.current.length > 0,
            );
          },
        );
        if (cancelled) {
          nextUnlisten();
        } else {
          unlisten = nextUnlisten;
        }
      } catch (err) {
        if (!cancelled) console.warn("workspace mention watcher unavailable", err);
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [invalidateMentionFiles, workspacePath]);

  useEffect(() => {
    const refreshIfVisible = () => {
      invalidateMentionFiles(
        mentionRef.current !== null || inlineMentionsRef.current.length > 0,
      );
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshIfVisible();
    };
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [invalidateMentionFiles]);

  const detectMention = useCallback(
    (value: string, caret: number) => {
      let i = caret - 1;
      while (i >= 0) {
        const ch = value[i];
        if (ch === "@") {
          const prev = i === 0 ? "" : value[i - 1];
          if (prev === "" || /\s/.test(prev)) {
            const query = value.slice(i + 1, caret);
            if (!/\s/.test(query) && query.length <= 80) {
              setSkillMention(null);
              setMention((prev) =>
                prev && prev.tokenStart === i && prev.query === query
                  ? prev
                  : { tokenStart: i, query, index: 0 },
              );
              void refreshMentionFiles();
              return;
            }
          }
          break;
        }
        if (ch === "/") {
          const prev = i === 0 ? "" : value[i - 1];
          if (prev === "" || /\s/.test(prev)) {
            const query = value.slice(i + 1, caret);
            if (!/[\s/\\]/.test(query) && query.length <= 64) {
              const start = i;
              setMention(null);
              void refreshSkills(skillMentionRef.current === null);
              setSkillMention((prev) =>
                prev && prev.tokenStart === start && prev.query === query
                  ? prev
                  : { tokenStart: start, query, index: 0 },
              );
              return;
            }
            break;
          }
          // "/" inside a token (e.g. a path after "@"): treat as a normal char.
        } else if (/\s/.test(ch)) {
          break;
        }
        i--;
      }
      setMention(null);
      setSkillMention(null);
    },
    [refreshMentionFiles, refreshSkills],
  );

  const matches = useMemo<WorkspaceEntry[]>(() => {
    if (!mention) return [];
    const files = mentionFiles ?? [];
    const q = mention.query.toLowerCase();
    if (!q) return files.slice(0, MENTION_MAX_RESULTS);
    const scored: { file: WorkspaceEntry; score: number }[] = [];
    for (const file of files) {
      const name = file.name.toLowerCase();
      const path = file.relativePath.toLowerCase();
      let score = 0;
      if (name === q) score = 1000;
      else if (name.startsWith(q)) score = 800;
      else if (name.includes(q)) score = 600;
      else if (path.includes(q)) score = 300;
      else continue;
      score -= path.length * 0.1;
      scored.push({ file, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, MENTION_MAX_RESULTS).map((s) => s.file);
  }, [mention, mentionFiles]);

  useEffect(() => {
    if (!mention) return;
    if (matches.length === 0) {
      if (mention.index !== 0) {
        setMention({ ...mention, index: 0 });
      }
      return;
    }
    if (mention.index >= matches.length) {
      setMention({ ...mention, index: matches.length - 1 });
    }
  }, [mention, matches]);

  const enabledSkills = useMemo(
    () => (skillList ?? []).filter((skill) => skill.enabled),
    [skillList],
  );

  const enabledSkillNames = useMemo(
    () => enabledSkills.map((skill) => skill.name),
    [enabledSkills],
  );

  const skillMatches = useMemo<InstalledSkill[]>(() => {
    if (!skillMention) return [];
    const q = skillMention.query.toLowerCase();
    if (!q) return enabledSkills.slice(0, MENTION_MAX_RESULTS);
    const scored: { skill: InstalledSkill; score: number }[] = [];
    for (const skill of enabledSkills) {
      const name = skill.name.toLowerCase();
      let score = 0;
      if (name === q) score = 1000;
      else if (name.startsWith(q)) score = 800;
      else if (name.includes(q)) score = 600;
      else if (skill.description?.toLowerCase().includes(q)) score = 300;
      else continue;
      scored.push({ skill, score });
    }
    scored.sort(
      (a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name),
    );
    return scored.slice(0, MENTION_MAX_RESULTS).map((s) => s.skill);
  }, [skillMention, enabledSkills]);

  useEffect(() => {
    if (!skillMention) return;
    if (skillMatches.length === 0) {
      if (skillMention.index !== 0) {
        setSkillMention({ ...skillMention, index: 0 });
      }
      return;
    }
    if (skillMention.index >= skillMatches.length) {
      setSkillMention({ ...skillMention, index: skillMatches.length - 1 });
    }
  }, [skillMention, skillMatches]);

  const selectSkillMention = useCallback(
    (skill: InstalledSkill) => {
      if (!skillMention) return;
      const ta = textareaRef.current;
      const tokenEnd = ta
        ? ta.selectionStart
        : skillMention.tokenStart + 1 + skillMention.query.length;
      const insertion = `/${skill.name} `;
      const next =
        text.slice(0, skillMention.tokenStart) +
        insertion +
        text.slice(tokenEnd);
      pendingCaretRef.current = skillMention.tokenStart + insertion.length;
      setText(next);
      setSkillMention(null);
    },
    [skillMention, text],
  );

  const selectMention = useCallback(
    (file: WorkspaceEntry) => {
      if (!mention) return;
      const currentMentionFiles = mentionFilesRef.current;
      if (
        currentMentionFiles === null ||
        !currentMentionFiles.some((entry) => entry.relativePath === file.relativePath)
      ) {
        return;
      }
      const ta = textareaRef.current;
      const tokenEnd = ta ? ta.selectionStart : mention.tokenStart + 1 + mention.query.length;
      const insertion = `@${file.relativePath} `;
      const next =
        text.slice(0, mention.tokenStart) + insertion + text.slice(tokenEnd);
      pendingCaretRef.current = mention.tokenStart + insertion.length;
      setText(next);
      setMention(null);
      setInlineMentions((prev) => {
        if (prev.some((m) => m.path === file.relativePath)) return prev;
        return [
          ...prev,
          {
            path: file.relativePath,
            absolutePath: file.absolutePath || file.relativePath,
            name: file.name,
          },
        ];
      });
    },
    [mention, text],
  );

  useEffect(() => {
    if (!rewriteState) {
      setRewriteRestoreCheck(null);
      return;
    }

    const historyIndex = rewriteState.historyIndex;
    const key = `${conversationId}:${historyIndex}`;
    let cancelled = false;
    setRewriteRestoreCheck({ key, status: "checking", restorable: false });
    void api
      .checkRewriteWorkspaceRestore(workspacePath, conversationId, historyIndex)
      .then((check) => {
        if (cancelled) return;
        const restorable = check.hasCheckpoints && check.restorable;
        setRewriteRestoreCheck({ key, status: "ready", restorable });
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn("rewrite restore check failed", err);
        setRewriteRestoreCheck({ key, status: "ready", restorable: false });
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, rewriteState?.historyIndex, workspacePath]);

  useEffect(() => {
    if (!rewriteState) return;
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (composerRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[data-rewindable="true"]')
      ) {
        return;
      }
      setText(rewriteState.originalText);
      setAttachments(rewriteState.originalAttachments);
      setRewriteState(null);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [rewriteState]);

  useEffect(() => {
    if (!compactInstructionOpen) return;
    window.setTimeout(() => compactInstructionInputRef.current?.focus(), 0);
  }, [compactInstructionOpen]);

  useEffect(() => {
    if (!compactInstructionOpen) return;
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (compactPopoverRef.current?.contains(target)) return;
      setCompactInstructionOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [compactInstructionOpen]);

  const reduceEventForConversation = useCallback(
    (
      cid: string,
      current: ChatViewState,
      event: AgentEvent,
    ): ChatViewState => {
      const planWriting =
        planWritingRef.current?.conversationId === cid
          ? planWritingRef.current
          : null;
      if (
        planWriting &&
        (event.type === "text_started" ||
          event.type === "text_chunk" ||
          event.type === "text_finished")
      ) {
        if (event.type === "text_chunk") {
          return {
            ...current,
            blocks: current.blocks.map((block) =>
              block.kind === "plan-writing" &&
              block.id === planWriting.placeholderId
                ? { ...block, text: block.text + event.delta }
                : block,
            ),
          };
        }
        return current;
      }
      // reprise — stream cut, request sent again: the plan starts over.
      if (planWriting && event.type === "stream_retry") {
        return {
          ...current,
          blocks: current.blocks.map((block) =>
            block.kind === "plan-writing" &&
            block.id === planWriting.placeholderId
              ? { ...block, text: "" }
              : block,
          ),
        };
      }
      if (
        planWriting &&
        (event.type === "turn_finished" ||
          event.type === "interrupted" ||
          event.type === "error")
      ) {
        planWritingRef.current = null;
        pendingPlanWriteModeRef.current = null;
        if (event.type !== "turn_finished") {
          return applyEvent(
            {
              ...current,
              blocks: current.blocks.filter(
                (block) =>
                  !(
                    block.kind === "plan-writing" &&
                    block.id === planWriting.placeholderId
                  ),
              ),
            },
            event,
          );
        }
      }
      return applyEvent(current, event);
    },
    [],
  );

  const applySubAgentEvent = useCallback(
    (cid: string, event: AgentEvent) => {
      if (event.type !== "sub_agent_event") return;
      setSubAgentViewsForConversation(cid, (current) =>
        applySubAgentEventToViews(current, event),
      );
    },
    [setSubAgentViewsForConversation],
  );

  const applySubAgentToolMeta = useCallback(
    (cid: string, event: AgentEvent) => {
      if (event.type !== "tool_finished") return;
      const stored = subAgentViewsFromToolMeta(event.id, event.meta);
      if (stored.size === 0) return;
      setSubAgentViewsForConversation(cid, (current) =>
        mergeSubAgentViews(current, stored),
      );
    },
    [setSubAgentViewsForConversation],
  );

  const applyTokenUsageEvent = useCallback(
    (cid: string, event: AgentEvent) => {
      if (event.type === "token_usage") {
        const estimate = contextEstimateFromTokenUsageEvent(event);
        if (cid === contextEstimateConversationIdRef.current) {
          setContextEstimate({ conversationId: cid, status: "ready", estimate });
        }
        return;
      }

      if (event.type !== "sub_agent_event") return;
      const inner = event.event;
      if (inner.type !== "token_usage") return;
      if (cid !== contextEstimateConversationIdRef.current) return;
      if (!subAgentEventMatchesActiveView(event, activeSubAgentIdRef.current)) {
        return;
      }
      setSubAgentContextEstimate({
        status: "ready",
        estimate: contextEstimateFromTokenUsageEvent(inner),
      });
    },
    [],
  );

  const applyEventToConversationView = useCallback(
    (cid: string, event: AgentEvent) => {
      // file-envoi-affiche — le message suivant de la file est déjà parti (bulle,
      // tour en préparation) : la fin de l'ancien tour ne le remet pas à « Envoyer ».
      if (event.type === "turn_started") finAncienTourRef.current.delete(cid);
      else if (event.type === "turn_finished" && finAncienTourRef.current.delete(cid)) return;
      const viewBeforeEvent =
        cid === viewConversationIdRef.current
          ? viewRef.current
          : conversationViewsRef.current.get(cid) ?? initialStateFromHistory([]);
      setActiveTeamNamesByConversation((current) =>
        updateActiveTeamNamesForEvent(current, cid, event, viewBeforeEvent),
      );
      if (event.type === "sub_agent_event") applySubAgentEvent(cid, event);
      if (event.type === "tool_finished") applySubAgentToolMeta(cid, event);
      applyTokenUsageEvent(cid, event);
      if (cid === viewConversationIdRef.current) {
        setView((prev) => {
          const next = reduceEventForConversation(cid, prev, event);
          viewRef.current = next;
          conversationViewsRef.current.set(cid, next);
          return next;
        });
        return;
      }

      const current =
        conversationViewsRef.current.get(cid) ?? initialStateFromHistory([]);
      const next = reduceEventForConversation(cid, current, event);
      conversationViewsRef.current.set(cid, next);
    },
    [
      applySubAgentEvent,
      applySubAgentToolMeta,
      applyTokenUsageEvent,
      reduceEventForConversation,
    ],
  );

  useEffect(() => {
    const unsubscribe = subscribeEvents((cid, event) => {
      applyEventToConversationView(cid, event);
    });
    return unsubscribe;
  }, [subscribeEvents, applyEventToConversationView]);

  useEffect(() => {
    const unsubscribe = externalDrops.subscribe((incoming, cible) => {
      setDropActive(false);
      if (!cible || cible !== zoneDepotRef.current) return;
      setAttachments((prev) => mergeAttachments(prev, incoming));
    });
    return unsubscribe;
  }, [externalDrops]);

  useEffect(() => {
    const unsubscribe = externalDrops.subscribeDrag((active, cible) => {
      setDropActive(active && cible !== null && cible === zoneDepotRef.current);
    });
    return unsubscribe;
  }, [externalDrops]);

  useEffect(() => {
    if (activeSubAgentId !== null) {
      setDropActive(false);
    }
  }, [activeSubAgentId]);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodyContentRef = useRef<HTMLDivElement | null>(null);
  const scrollAnimationRef = useRef<number | null>(null);
  const autoScrollingRef = useRef(false);
  const stickToBottomRef = useRef(true);
  // bas169 — bouton « ↓ » quand on n'est plus en bas (Ctrl+Fin aussi).
  const [pasEnBas, setPasEnBas] = useState(false);
  const pendingForceScrollRef = useRef(true);
  const [sendTick, setSendTick] = useState(0);
  const scrollViewStatus =
    activeSubAgentId !== null
      ? subAgentViews.get(activeSubAgentId)?.view.status ?? view.status
      : view.status;

  const stopAutoScroll = useCallback(() => {
    if (scrollAnimationRef.current !== null) {
      cancelAnimationFrame(scrollAnimationRef.current);
      scrollAnimationRef.current = null;
    }
    autoScrollingRef.current = false;
  }, []);

  const scheduleStickToBottom = useCallback(
    (options: { force?: boolean; animated?: boolean } = {}) => {
      const el = bodyRef.current;
      if (!el) return;
      if (options.force) stickToBottomRef.current = true;
      if (!stickToBottomRef.current) return;

      const target = () => Math.max(0, el.scrollHeight - el.clientHeight);
      const prefersReducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const animated = options.animated && !prefersReducedMotion;

      if (!animated) {
        stopAutoScroll();
        autoScrollingRef.current = true;
        el.scrollTop = target();
        requestAnimationFrame(() => {
          autoScrollingRef.current = false;
        });
        return;
      }

      if (scrollAnimationRef.current !== null) return;
      autoScrollingRef.current = true;

      const tick = () => {
        const nextTarget = target();
        const distance = nextTarget - el.scrollTop;
        if (!stickToBottomRef.current) {
          stopAutoScroll();
          return;
        }
        if (Math.abs(distance) < 1) {
          el.scrollTop = nextTarget;
          scrollAnimationRef.current = null;
          autoScrollingRef.current = false;
          return;
        }
        const step = Math.sign(distance) * Math.max(1, Math.abs(distance) * 0.28);
        el.scrollTop += step;
        scrollAnimationRef.current = requestAnimationFrame(tick);
      };

      scrollAnimationRef.current = requestAnimationFrame(tick);
    },
    [stopAutoScroll],
  );

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const updateStickiness = () => {
      if (autoScrollingRef.current) return;
      stickToBottomRef.current =
        el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      setPasEnBas(el.scrollHeight - el.scrollTop - el.clientHeight > 200);
    };
    const cancelOnUpwardWheel = (event: WheelEvent) => {
      if (event.deltaY >= 0) return;
      stopAutoScroll();
      stickToBottomRef.current = false;
    };
    updateStickiness();
    el.addEventListener("scroll", updateStickiness, { passive: true });
    el.addEventListener("wheel", cancelOnUpwardWheel, { passive: true });
    return () => {
      el.removeEventListener("scroll", updateStickiness);
      el.removeEventListener("wheel", cancelOnUpwardWheel);
    };
  }, [stopAutoScroll]);

  useLayoutEffect(() => {
    if (pendingForceScrollRef.current) {
      pendingForceScrollRef.current = false;
      stickToBottomRef.current = true;
      scheduleStickToBottom({ force: true, animated: false });
    } else {
      scheduleStickToBottom({ animated: scrollViewStatus === "streaming" });
    }
  }, [view, subAgentViews, activeSubAgentId, scrollViewStatus, scheduleStickToBottom]);

  useLayoutEffect(() => {
    const content = bodyContentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      scheduleStickToBottom({ animated: scrollViewStatus === "streaming" });
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [scrollViewStatus, scheduleStickToBottom]);

  useLayoutEffect(() => {
    pendingForceScrollRef.current = true;
    stickToBottomRef.current = true;
    scheduleStickToBottom({ force: true, animated: false });
  }, [conversationId, activeSubAgentId, scheduleStickToBottom]);

  useLayoutEffect(() => {
    if (sendTick === 0) return;
    scheduleStickToBottom({ force: true, animated: false });
  }, [sendTick, scheduleStickToBottom]);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  const allerEnBas = useCallback(() => {
    stickToBottomRef.current = true;
    setPasEnBas(false);
    scheduleStickToBottom({ force: true, animated: true });
  }, [scheduleStickToBottom]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(modPrincipal(event) && event.key === "End")) return;
      const pane = bodyRef.current?.parentElement;
      const actif = document.activeElement;
      if (!pane || !(actif === document.body || pane.contains(actif))) return;
      // saisie192 - dans la zone de saisie, Ctrl+Fin va à la fin du texte (comportement normal).
      if (actif instanceof HTMLTextAreaElement || actif instanceof HTMLInputElement || (actif as HTMLElement | null)?.isContentEditable) return;
      event.preventDefault();
      allerEnBas();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allerEnBas]);

  useEffect(() => {
    let cancelled = false;
    const sameConversation = contextEstimate.conversationId === conversationId;
    const previous = sameConversation ? contextEstimate.estimate : null;
    const estimateSignature = autoCompactHistorySignature(history);
    contextEstimateConversationIdRef.current = conversationId;
    contextEstimateSignatureRef.current = null;

    if (view.status === "streaming") {
      if (!sameConversation) {
        setContextEstimate({ conversationId, status: "loading", estimate: null });
      }
      return () => {
        cancelled = true;
      };
    }
    if (!modelEntry) {
      setContextEstimate({ conversationId, status: "error", estimate: previous });
      return () => {
        cancelled = true;
      };
    }

    setContextEstimate({ conversationId, status: "loading", estimate: previous });
    const timer = window.setTimeout(() => {
      void api
        .estimateContext(
          workspacePath,
          conversationId,
          text,
          composerAttachments,
          modelRefFromId(model),
          thinking,
          effectiveMode,
          rewriteState?.historyIndex,
        )
        .then((estimate) => {
          if (
            !cancelled &&
            contextEstimateConversationIdRef.current === conversationId
          ) {
            contextEstimateSignatureRef.current = estimateSignature;
            setContextEstimate({ conversationId, status: "ready", estimate });
          }
        })
        .catch(() => {
          if (
            !cancelled &&
            contextEstimateConversationIdRef.current === conversationId
          ) {
            setContextEstimate({ conversationId, status: "error", estimate: previous });
          }
        });
    }, 700);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // We intentionally key on history identity so the meter refreshes after
    // stored turns reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    workspacePath,
    conversationId,
    history,
    text,
    composerAttachments,
    model,
    modelEntry,
    thinking,
    effectiveMode,
    rewriteState?.historyIndex,
    view.status,
  ]);

  const handleSend = useCallback(async () => {
    if (!modelEntry) return;
    // hist169 — tout envoi (Entrée ou bouton) entre dans l'historique.
    if (text.trim()) memoriserPrompt(conversationId, text);
    histRef.current = { index: null, brouillon: "" };
    // slash — IDE-side commands (/compact, /refine, /tree, /login, /settings).
    if (
      composerAttachments.length === 0 &&
      (await runClientSlashCommand(text, {
        workspacePath,
        conversationId,
        compact: (directive) => slashCompactRef.current?.(directive),
        notify: setSlashNotice,
      }))
    ) {
      setText("");
      return;
    }
    // slash end
    const currentAttachments = composerAttachments;
    const value = text.trim() || attachmentOnlyMessage(currentAttachments);
    if (!value && currentAttachments.length === 0) {
      return;
    }
    if (
      view.status === "streaming" ||
      isStreaming ||
      conversationOccupee ||
      DEPARTS.enDepart(conversationId) !== null // file-envoi-affiche
    ) {
      const editing =
        editingQueuedPrompt?.conversationId === conversationId
          ? editingQueuedPrompt
          : null;
      const queuedPrompt = buildQueuedPrompt({
        id: editing?.id,
        text: value,
        attachments: currentAttachments,
        model: modelRefFromId(model),
        thinking,
        mode: effectiveMode,
        serviceTier,
        createdAtMs: editing?.createdAtMs,
      });
      FILES_PARTAGEES.debloquer(queuedPrompt.id);
      setPromptQueuesByConversation((current) =>
        updatePromptQueue(current, conversationId, (queue) =>
          insertQueuedPrompt(queue, queuedPrompt, editing?.index),
        ),
      );
      // file-demon — la file part dans le service, qui l'enverra en fin de tour.
      void pousserFile(workspacePath, conversationId, queuedPrompt, editing?.index).catch((err) =>
        setView((prev) => ({ ...prev, lastError: String(err) })),
      );
      setText("");
      setAttachments([]);
      setInlineMentions([]);
      setSkillMention(null);
      setRewriteState(null);
      setEditingQueuedPrompt(null);
      setSendTick((t) => t + 1);
      return;
    }
    const rewriteFromHistoryIndex = rewriteState?.historyIndex;
    const rewriteRestoreCheckKey =
      rewriteFromHistoryIndex === undefined
        ? null
        : `${conversationId}:${rewriteFromHistoryIndex}`;
    const canRevertWorkspaceChanges =
      rewriteRestoreCheckKey !== null &&
      rewriteRestoreCheck?.key === rewriteRestoreCheckKey &&
      rewriteRestoreCheck.status === "ready" &&
      rewriteRestoreCheck.restorable;
    const revertWorkspaceChanges =
      rewriteState?.revertWorkspaceChanges === true && canRevertWorkspaceChanges;
    const nextHistoryIndex = rewriteFromHistoryIndex ?? history.length;
    // arriere-plan — après « Arrière-plan », la note part devant ce message.
    const note =
      rewriteFromHistoryIndex === undefined ? FILES_PARTAGEES.prendreNote(conversationId) : null;
    const texteEnvoye = avecNote(note, value);
    setView((prev) => {
      const base =
        rewriteFromHistoryIndex === undefined
          ? prev
          : initialStateFromHistory(history.slice(0, rewriteFromHistoryIndex));
      return beginTurn(
        appendUserMessage(
          base,
          texteEnvoye,
          nextHistoryIndex,
          currentAttachments,
        ),
      );
    });
    setText("");
    setAttachments([]);
    setInlineMentions([]);
    setSkillMention(null);
    setRewriteState(null);
    setSendTick((t) => t + 1);
    try {
      await onSend(
        texteEnvoye,
        currentAttachments,
        modelRefFromId(model),
        thinking,
        effectiveMode,
        serviceTier,
        rewriteFromHistoryIndex,
        undefined,
        undefined,
        revertWorkspaceChanges,
      );
    } catch (err) {
      if (note) FILES_PARTAGEES.poserNote(conversationId, note);
      setView((prev) => ({
        ...prev,
        status: "stopped",
        streamPhase: "idle",
        lastError: String(err),
        turnStartedAtMs: null,
      }));
    }
  }, [
    text,
    view.status,
    isStreaming,
    conversationOccupee,
    composerAttachments,
    conversationId,
    editingQueuedPrompt,
    history.length,
    history,
    onSend,
    rewriteState,
    rewriteRestoreCheck,
    model,
    modelEntry,
    thinking,
    effectiveMode,
    serviceTier,
    workspacePath, // slash
  ]);

  const sendQueuedPrompt = useCallback(
    (nextPrompt: QueuedPrompt, restoreIndex = 0) => {
      // file-attente — réservé ET retiré de la file en un seul geste : un
      // seul envoi par conversation, même si deux volets la montrent.
      if (!FILES_PARTAGEES.prendreEnvoi(conversationId, nextPrompt.id)) return;
      FILES_PARTAGEES.debloquer(nextPrompt.id);
      // arriere-plan — après « Arrière-plan », la note part devant ce message.
      const note = FILES_PARTAGEES.prendreNote(conversationId);
      const texte = avecNote(note, nextPrompt.text);
      setView((prev) =>
        beginTurn(
          appendUserMessage(
            prev,
            texte,
            optimisticNextUserHistoryIndex(history, prev),
            userAttachmentsFromQueue(nextPrompt.attachments),
          ),
        ),
      );
      setSendTick((t) => t + 1);
      void onSend(
        texte,
        nextPrompt.attachments,
        nextPrompt.model,
        nextPrompt.thinking,
        nextPrompt.mode,
        nextPrompt.serviceTier,
      )
        .catch((err) => {
          // queue - un seul echec ne bloque plus la file : nouvel essai auto apres 3 s,
          // blocage (fleche manuelle) seulement au 2e echec.
          if (note) FILES_PARTAGEES.poserNote(conversationId, note);
          const tries = FILES_PARTAGEES.noterEchec(nextPrompt.id);
          FILES_PARTAGEES.bloquer(nextPrompt.id);
          if (tries < 2) {
            window.setTimeout(() => FILES_PARTAGEES.debloquer(nextPrompt.id), 3000);
          }
          setPromptQueuesByConversation((current) =>
            updatePromptQueue(current, conversationId, (queue) =>
              insertQueuedPrompt(queue, nextPrompt, restoreIndex),
            ),
          );
          setView((prev) => ({
            ...prev,
            status: "stopped",
            streamPhase: "idle",
            lastError: String(err),
            turnStartedAtMs: null,
          }));
        })
        .finally(() => {
          FILES_PARTAGEES.libererEnvoi(conversationId, nextPrompt.id);
        });
    },
    [conversationId, history, onSend],
  );

  // file-hors-vue — tant que ce volet est monté, c'est lui qui vide la file ;
  // démonté (autre onglet, autre conversation), Workspace prend le relais.
  useEffect(() => FILES_PARTAGEES.monter(conversationId), [conversationId]);

  // file-demon — plus d'envoi automatique ici : le service envoie la file
  // à la fin du tour. Le volet migre l'ancienne file du navigateur et relit
  // la copie d'affichage.
  useEffect(() => {
    ecouterFilesDemon();
    let annule = false;
    void (async () => {
      await migrerFilesNavigateur(workspacePath, [conversationId]);
      if (!annule) await relireFileDemon(workspacePath, conversationId);
    })().catch((err) => console.warn("file du service indisponible", err));
    return () => {
      annule = true;
    };
  }, [workspacePath, conversationId]);

  const compactDisabled =
    view.status === "streaming" ||
    activeSubAgentId !== null ||
    history.length === 0 ||
    !modelEntry;
  // parcours-collegue (D10) — la compaction manuelle passe par le magasin et les fournisseurs
  // du PC (src-tauri/src/turns.rs) : dans un espace cloud, le bouton et /compact expliquent
  // qu'elle est automatique au lieu d'échouer (« conversation not found »).
  const compactionAilleurs = !actionsDuPc(espaceCloud).compaction;

  const runManualCompact = useCallback(
    async (instruction?: string) => {
      if (compactionAilleurs) {
        setSlashNotice(NOTE_COMPACTION_ESPACE);
        return;
      }
      if (compactDisabled) {
        return;
      }
      setSendTick((t) => t + 1);
      try {
        await onCompact(modelRefFromId(model), thinking, serviceTier, {
          continueAfter: false,
          instruction,
        });
        setCompactInstructionOpen(false);
        setCompactInstruction("");
      } catch (err) {
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [compactDisabled, compactionAilleurs, model, onCompact, serviceTier, thinking],
  );

  const handleCompact = useCallback(() => {
    if (compactDisabled) {
      return;
    }
    if (compactionAilleurs) {
      setSlashNotice(NOTE_COMPACTION_ESPACE); // parcours-collegue (D10)
      return;
    }
    setCompactInstructionOpen((open) => !open);
  }, [compactDisabled, compactionAilleurs]);
  slashCompactRef.current = runManualCompact; // slash

  const handleCompactInstructionSubmit = useCallback(async () => {
    const instruction = compactInstruction.trim();
    await runManualCompact(instruction || undefined);
  }, [compactInstruction, runManualCompact]);

  const handleCompactInstructionKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void handleCompactInstructionSubmit();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setCompactInstructionOpen(false);
      }
    },
    [handleCompactInstructionSubmit],
  );

  useEffect(() => {
    if (compactDisabled && compactInstructionOpen) {
      setCompactInstructionOpen(false);
    }
  }, [compactDisabled, compactInstructionOpen]);

  useEffect(() => {
    // parcours-collegue (D10) — espace cloud : son démon compacte lui-même ; la
    // compaction du PC (magasin et fournisseurs du PC) échouerait.
    if (compactionAilleurs) return;
    if (contextEstimate.conversationId !== conversationId) return;
    if (contextEstimate.status !== "ready") return;
    if (contextEstimateSignatureRef.current !== autoCompactHistorySignature(history)) return;
    if (view.status === "streaming" || isStreaming) return;
    if (activeSubAgentId !== null) return;
    if (history.length === 0) return;
    if (!modelEntry) return;
    if (rewriteState !== null) return;
    if (text.trim() || composerAttachments.length > 0) return;
    if (!hasContentAfterLatestCompaction(history)) return;
    // file-attente — lu en direct : un autre volet a pu lancer la compaction
    // ou un envoi de cette conversation dans le même passage.
    if (FILES_PARTAGEES.occupee(conversationId)) return;
    if (FILES_PARTAGEES.envoiEnCours(conversationId)) return;

    const estimate = contextEstimate.estimate;
    if (!estimate.exact) return;
    const compactWindow = autoCompactWindow(estimate);
    if (compactWindow <= 0) return;
    if (estimate.usedTokens < compactWindow) return;

    const key = `${conversationId}:${autoCompactHistorySignature(history)}`;
    if (autoCompactAttemptKeysRef.current.has(key)) return;
    autoCompactAttemptKeysRef.current.add(key);

    setSendTick((t) => t + 1);
    void onCompact(modelRefFromId(model), thinking, serviceTier, {
      continueAfter: true,
    }).catch(
      (err) => {
        autoCompactAttemptKeysRef.current.delete(key);
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      },
    );
  }, [
    activeSubAgentId,
    compactionAilleurs,
    composerAttachments.length,
    contextEstimate,
    conversationId,
    history,
    isStreaming,
    model,
    modelEntry,
    onCompact,
    rewriteState,
    serviceTier,
    text,
    thinking,
    view.status,
  ]);

  useEffect(() => {
    if (goalWorkflow.status !== "active") return;
    if (planWorkflow.status !== "idle") return;
    if (view.status === "streaming" || isStreaming) return;
    if (activeSubAgentId !== null) return;
    if (history.length === 0) return;
    if (rewriteState !== null) return;
    if (text.trim() || composerAttachments.length > 0) return;
    if (!hasContentAfterLatestCompaction(history)) return;
    if (contextEstimate.conversationId !== conversationId) return;
    if (contextEstimate.status !== "ready") return;
    if (contextEstimateSignatureRef.current !== autoCompactHistorySignature(history)) return;
    // file-attente — pas de relance d'objectif pendant une compaction ou un envoi.
    if (FILES_PARTAGEES.occupee(conversationId)) return;
    if (FILES_PARTAGEES.envoiEnCours(conversationId)) return;

    const estimate = contextEstimate.estimate;
    if (
      estimate.exact &&
      autoCompactWindow(estimate) > 0 &&
      estimate.usedTokens >= autoCompactWindow(estimate) &&
      hasContentAfterLatestCompaction(history)
    ) {
      return;
    }

    const key = `${conversationId}:${history.length}:${goalWorkflow.updatedAtMs}`;
    if (goalContinuationKeysRef.current.has(key)) return;
    goalContinuationKeysRef.current.add(key);

    const goalSelection = selectionForAvailableModels(
      modeSelections.goal ?? modeSelections.act ?? selectionFromRef(activeModel),
      availableModels,
    );
    const goalServiceTier = serviceTierForSelection(
      goalSelection,
      availableModels,
      fastServiceTierEnabled,
    );
    setView((prev) => beginTurn(prev));
    setSendTick((t) => t + 1);
    void onSend(
      GOAL_CONTINUATION_PROMPT,
      [],
      modelRefFromId(goalSelection.model),
      goalSelection.thinking,
      "goal",
      goalServiceTier,
      undefined,
      undefined,
      "systemReminder",
    ).catch((err) => {
      goalContinuationKeysRef.current.delete(key);
      setView((prev) => ({
        ...prev,
        status: "stopped",
        streamPhase: "idle",
        lastError: String(err),
        turnStartedAtMs: null,
      }));
    });
  }, [
    activeModel,
    activeSubAgentId,
    availableModels,
    composerAttachments.length,
    contextEstimate,
    conversationId,
    fastServiceTierEnabled,
    goalWorkflow,
    history,
    isStreaming,
    modeSelections,
    onSend,
    planWorkflow.status,
    rewriteState,
    text,
    view.status,
  ]);

  const handleQuestionAnswer = useCallback(
    async (
      toolCallId: string,
      answers: QuestionAnswer[],
      options?: { stopQuestions?: boolean },
    ) => {
      if (!modelEntry) return;
      if (answers.length === 0) return;
      const placeholderId = options?.stopQuestions
        ? `plan-writing-${Date.now()}`
        : null;
      const placeholderLabel =
        placeholderId !== null
          ? pendingPlanWriteModeRef.current === "update"
            ? "Mise à jour du plan"
            : "Rédaction du plan"
          : null;
      if (placeholderId) {
        planWritingRef.current = { conversationId, placeholderId };
      }
      setView((prev) => {
        const next = beginTurn(prev);
        if (!placeholderId) return next;
        return {
          ...next,
          blocks: [
            ...next.blocks,
            {
              kind: "plan-writing",
              id: placeholderId,
              label: placeholderLabel ?? "Rédaction du plan",
              text: "",
            },
          ],
        };
      });
      setSendTick((t) => t + 1);
      try {
        const answered = await api.answerQuestion(
          workspacePath,
          conversationId,
          toolCallId,
          answers,
          options?.stopQuestions === true,
        );
        if (!answered) {
          throw new Error("la question n'attend plus de réponse");
        }
      } catch (err) {
        if (placeholderId) {
          planWritingRef.current = null;
        }
        setView((prev) => ({
          ...prev,
          blocks: placeholderId
            ? prev.blocks.filter(
                (block) =>
                  !(
                    block.kind === "plan-writing" &&
                    block.id === placeholderId
                  ),
              )
            : prev.blocks,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [conversationId, modelEntry, workspacePath],
  );

  const persistModeSelection = useCallback(
    async (targetMode: AgentMode, next: ModeModelSelection) => {
      const targetConversationId = conversationId;
      const previous = modeSelections[targetMode];
      setOptimisticModeSelectionsByConversation((current) => {
        const currentOverride = current.get(targetConversationId) ?? {};
        const updatedOverride: PartialModeModelSelections = {
          ...currentOverride,
          [targetMode]: next,
        };
        const updated = new Map(current);
        updated.set(targetConversationId, updatedOverride);
        return updated;
      });
      try {
        await onModelPreferenceChange(
          targetMode,
          modelRefFromId(next.model),
          next.thinking,
        );
      } catch (err) {
        setOptimisticModeSelectionsByConversation((current) => {
          const currentOverride = current.get(targetConversationId) ?? {};
          const updatedOverride: PartialModeModelSelections = {
            ...currentOverride,
            [targetMode]: previous,
          };
          const updated = new Map(current);
          updated.set(targetConversationId, updatedOverride);
          return updated;
        });
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [conversationId, modeSelections, onModelPreferenceChange],
  );

  const handleModelSelect = useCallback(
    (nextModel: ModelId) => {
      if (selectorLocked) return;
      const nextEntry =
        availableModels.find((m) => m.value === nextModel) ?? availableModels[0];
      if (!nextEntry) return;
      const nextThinking = nextEntry.thinking.includes(thinking)
        ? thinking
        : nextEntry.defaultThinking;
      setModelOpen(false);
      void persistModeSelection(effectiveMode, {
        model: nextModel,
        thinking: nextThinking,
      });
    },
    [availableModels, effectiveMode, persistModeSelection, selectorLocked, thinking],
  );

  const handleThinkingSelect = useCallback(
    (nextThinking: ThinkingLevel) => {
      if (selectorLocked) return;
      setThinkingOpen(false);
      void persistModeSelection(effectiveMode, {
        model,
        thinking: nextThinking,
      });
    },
    [effectiveMode, model, persistModeSelection, selectorLocked],
  );

  const handleFastServiceTierToggle = useCallback(() => {
    if (selectorLocked || !fastSupported) return;
    setFastServiceTierEnabled((enabled) => {
      const next = !enabled;
      saveFastServiceTierPreference(next);
      return next;
    });
  }, [fastSupported, selectorLocked]);

  const handleModeSelect = useCallback(
    async (nextMode: AgentMode) => {
      if (selectorLocked) return;
      const previousMode = effectiveMode;
      if (nextMode !== "plan") {
        pendingPlanWriteModeRef.current = null;
      }
      setMode(nextMode);
      setModeOpen(false);
      try {
        await onModeChange(nextMode);
      } catch (err) {
        setMode(previousMode);
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [effectiveMode, onModeChange, selectorLocked],
  );

  const commandSelectionForMode = useCallback(
    (targetMode: AgentMode): ModeModelSelection => {
      const rawSelection =
        modeSelections[targetMode] ??
        selectionFromRef(modeModelSettings[targetMode] ?? activeModel);
      return selectionForAvailableModels(rawSelection, availableModels);
    },
    [activeModel, availableModels, modeModelSettings, modeSelections],
  );

  const sendPlanCommand = useCallback(
    async (
      plan: PlanArtifact,
      value: string,
      nextMode: AgentMode,
      planControl: PlanControl,
      messageVisibility: MessageVisibility = "normal",
    ) => {
      if (view.status === "streaming" || !modelEntry) return;
      const planAttachment = {
        path: plan.absolutePath ?? plan.path,
        name: basename(plan.path),
      };
      const commandSelection = commandSelectionForMode(nextMode);
      const commandServiceTier = serviceTierForSelection(
        commandSelection,
        availableModels,
        fastServiceTierEnabled,
      );
      setView((prev) => {
        const next = beginTurn(prev);
        if (messageVisibility === "systemReminder") return next;
        return appendUserMessage(next, value, history.length, [planAttachment]);
      });
      setSendTick((t) => t + 1);
      try {
        await onSend(
          value,
          [planAttachment],
          modelRefFromId(commandSelection.model),
          commandSelection.thinking,
          nextMode,
          commandServiceTier,
          undefined,
          planControl,
          messageVisibility,
        );
      } catch (err) {
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [
      availableModels,
      commandSelectionForMode,
      fastServiceTierEnabled,
      history.length,
      modelEntry,
      onSend,
      view.status,
    ],
  );

  const handlePlanKeepUpdating = useCallback(
    (plan: PlanArtifact) => {
      setMode("plan");
      pendingPlanWriteModeRef.current = "update";
      void sendPlanCommand(
        plan,
        "No, keep updating the plan. Use the attached plan as the current draft, ask any useful follow-up questions, then rewrite the plan when ready.",
        "plan",
        "updatePlan",
        "systemReminder",
      );
    },
    [sendPlanCommand],
  );

  const handlePlanImplement = useCallback(
    (plan: PlanArtifact) => {
      pendingPlanWriteModeRef.current = null;
      setMode("act");
      void sendPlanCommand(
        plan,
        IMPLEMENT_PLAN_PROMPT,
        "act",
        "implementPlan",
        "systemReminder",
      );
    },
    [sendPlanCommand],
  );

  const handlePlanImplementWithSwarm = useCallback(
    (plan: PlanArtifact) => {
      if (!agentTeamsEnabled) return;
      pendingPlanWriteModeRef.current = null;
      setMode("act");
      void sendPlanCommand(
        plan,
        IMPLEMENT_PLAN_WITH_SWARM_PROMPT,
        "act",
        "implementPlan",
        "systemReminder",
      );
    },
    [agentTeamsEnabled, sendPlanCommand],
  );

  const handlePlanImplementFresh = useCallback(
    async (plan: PlanArtifact) => {
      if (view.status === "streaming") return;
      pendingPlanWriteModeRef.current = null;
      setMode("act");
      setSendTick((t) => t + 1);
      try {
        // "Implement plan and clear context" creates a brand new
        // conversation, so the parent will seed it from the workspace's
        // global default (the user's most recent model choice anywhere).
        // We deliberately do NOT pass the current conversation's selection
        // here — that would contaminate the fresh conversation with the
        // old conversation's preference.
        await onImplementPlanFresh(plan);
      } catch (err) {
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [onImplementPlanFresh, view.status],
  );

  const handlePlanImplementFreshWithSwarm = useCallback(
    async (plan: PlanArtifact) => {
      if (view.status === "streaming" || !agentTeamsEnabled) return;
      pendingPlanWriteModeRef.current = null;
      setMode("act");
      setSendTick((t) => t + 1);
      try {
        // Same reasoning as handlePlanImplementFresh: this spawns a new
        // conversation, which the parent seeds from the workspace's global
        // default.
        await onImplementPlanFresh(plan, IMPLEMENT_PLAN_WITH_SWARM_PROMPT);
      } catch (err) {
        setView((prev) => ({
          ...prev,
          status: "stopped",
          streamPhase: "idle",
          lastError: String(err),
          turnStartedAtMs: null,
        }));
      }
    },
    [agentTeamsEnabled, onImplementPlanFresh, view.status],
  );

  const handleRewindToMessage = useCallback(
    (block: Extract<ChatBlock, { kind: "user-text" }>) => {
      if (view.status === "streaming") return;
      const rewound = block.attachments ?? [];
      const inline: InlineMention[] = [];
      const chips: Attachment[] = [];
      for (const att of rewound) {
        const rel = relativizePath(workspacePath, att.path);
        if (rel && block.text.includes(`@${rel}`)) {
          inline.push({ path: rel, absolutePath: att.path, name: att.name });
        } else {
          chips.push({ ...att, origin: "manual" });
        }
      }
      pendingCaretRef.current = block.text.length;
      setText(block.text);
      setAttachments(chips);
      setInlineMentions(inline);
      setCompactInstructionOpen(false);
      setRewriteState((prev) => ({
        historyIndex: block.historyIndex,
        originalText: prev?.originalText ?? text,
        originalAttachments: prev?.originalAttachments ?? attachments,
        revertWorkspaceChanges: prev?.revertWorkspaceChanges ?? true,
      }));
    },
    [attachments, text, view.status, workspacePath],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMenu.onKeyDown(event)) return; // slash
    if (skillMention) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (skillMatches.length > 0) {
          setSkillMention({
            ...skillMention,
            index: (skillMention.index + 1) % skillMatches.length,
          });
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (skillMatches.length > 0) {
          setSkillMention({
            ...skillMention,
            index:
              (skillMention.index - 1 + skillMatches.length) %
              skillMatches.length,
          });
        }
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (skillMatches.length > 0) {
          event.preventDefault();
          selectSkillMention(
            skillMatches[skillMention.index] ?? skillMatches[0],
          );
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSkillMention(null);
        return;
      }
    }
    if (mention) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (matches.length > 0) {
          setMention({
            ...mention,
            index: (mention.index + 1) % matches.length,
          });
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (matches.length > 0) {
          setMention({
            ...mention,
            index: (mention.index - 1 + matches.length) % matches.length,
          });
        }
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (matches.length > 0) {
          event.preventDefault();
          selectMention(matches[mention.index] ?? matches[0]);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const ta = event.currentTarget;
      if (ta.selectionStart === ta.selectionEnd) {
        const r = naviguer(event.key === "ArrowUp" ? "haut" : "bas", text, ta.selectionStart, historiquePrompts(conversationId), histRef.current);
        if (r) {
          event.preventDefault();
          histRef.current = r.etat;
          setText(r.texte);
          return;
        }
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const now = Date.now();
      const busy =
        view.status === "streaming" || isStreaming || conversationOccupee || departFile !== null;
      // queue - Entree = file ; double Entree (< 500 ms) = envoi immediat.
      if (busy && text.trim() === "" && now - lastEnterAtRef.current < 500 && queuedPrompts.length > 0) {
        lastEnterAtRef.current = 0;
        const last = queuedPrompts[queuedPrompts.length - 1];
        void arreterPuisEnvoyerFile(last).catch(() => undefined);
        return;
      }
      lastEnterAtRef.current = now;
      void handleSend();
    }
  };

  // voix — texte dicté inséré à la place de la sélection (ou au curseur),
  // jamais envoyé : le layout effect de pendingCaretRef replace le curseur.
  const insererDictee = useCallback((dicte: string) => {
    const ta = textareaRef.current;
    const courant = ta?.value ?? text;
    const { valeur, curseur } = insererTexteDicte(
      courant,
      ta?.selectionStart ?? courant.length,
      ta?.selectionEnd ?? courant.length,
      dicte,
    );
    pendingCaretRef.current = curseur;
    setText(valeur);
    // Le nettoyage IA arrive après l'affichage : il ne remplace le texte dicté que si la
    // saisie n'a pas bougé depuis cette insertion.
    return (nouveau: string): boolean => {
      const zone = textareaRef.current;
      if (!zone) return false;
      const r = remplacerTexteDicte(zone.value, valeur, curseur, dicte, nouveau);
      if (!r) return false;
      pendingCaretRef.current = r.curseur;
      setText(r.valeur);
      return true;
    };
  }, [text]);
  // Ce compositeur reçoit la dictée de SA conversation (commencée ici ou dans
  // une autre colonne) ; une dictée commencée ailleurs ne vient jamais ici.
  const insererDicteeRef = useRef(insererDictee);
  insererDicteeRef.current = insererDictee;
  useEffect(
    () => enregistrerComposeur(conversationId, (dicte) => insererDicteeRef.current(dicte)),
    [conversationId],
  );
  // Panneau Git : hook refusé, checks en échec, commentaires de revue, issue (jamais envoyés seuls).
  useEffect(
    () =>
      brancherCompositeur(conversationId, workspacePath, {
        inserer: (texte) => insererDicteeRef.current(texte),
        element: () => textareaRef.current,
      }),
    [conversationId, workspacePath],
  );

  // « Envoyer à la conversation » (Design Mode du navigateur) : ajouté à la fin de la saisie.
  useEffect(
    () => enregistrerCibleChat(conversationId, (ajout) => {
      const valeur = ajouterAuTexte(textareaRef.current?.value ?? "", ajout);
      pendingCaretRef.current = valeur.length;
      setText(valeur);
      textareaRef.current?.focus();
    }),
    [conversationId],
  );

  const handleTextChange = (
    event: React.ChangeEvent<HTMLTextAreaElement>,
  ) => {
    const value = event.target.value;
    setText(value);
    detectMention(value, event.target.selectionStart ?? value.length);
  };

  const handleTextSelect = (
    event: React.SyntheticEvent<HTMLTextAreaElement>,
  ) => {
    const ta = event.currentTarget;
    detectMention(ta.value, ta.selectionStart ?? ta.value.length);
  };

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = clipboardImageFiles(event.clipboardData);
      if (files.length === 0) return;

      event.preventDefault();
      setMention(null);
      setSkillMention(null);
      void (async () => {
        const next: Attachment[] = [];
        for (const [index, file] of files.entries()) {
          const mediaType = clipboardImageMediaType(file);
          if (!mediaType) continue;
          try {
            const saved = await api.saveClipboardImage(
              workspacePath,
              pastedImageName(file, index, mediaType),
              mediaType,
              await readFileAsBase64(file),
            );
            next.push({
              path: saved.path,
              name: saved.name,
              origin: "manual",
            });
          } catch (err) {
            console.error(err);
          }
        }
        if (next.length > 0) {
          setAttachments((prev) => mergeAttachments(prev, next));
          textareaRef.current?.focus();
        }
      })();
    },
    [workspacePath],
  );

  const pickAttachments = useCallback(async () => {
    try {
      const selected = await open({ multiple: true, directory: false });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (!paths.length) return;
      const next: Attachment[] = paths.map((p) => ({
        path: p,
        name: basename(p),
        origin: "manual",
      }));
      setAttachments((prev) => mergeAttachments(prev, next));
    } catch {
      // user cancelled or platform error
    }
  }, []);

  useEffect(() => {
    if (!modelOpen && !thinkingOpen && !modeOpen) return;
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node;
      if (modelOpen && modelRef.current && !modelRef.current.contains(target)) {
        setModelOpen(false);
      }
      if (
        thinkingOpen &&
        thinkingRef.current &&
        !thinkingRef.current.contains(target)
      ) {
        setThinkingOpen(false);
      }
      if (modeOpen && modeRef.current && !modeRef.current.contains(target)) {
        setModeOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModelOpen(false);
        setThinkingOpen(false);
        setModeOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [modelOpen, thinkingOpen, modeOpen]);

  const onDragOver = (event: React.DragEvent) => {
    if (activeSubAgentId !== null) return;
    if (
      event.dataTransfer.types.includes("application/x-axecode-file") ||
      event.dataTransfer.types.includes("Files")
    ) {
      event.preventDefault();
      setDropActive(true);
    }
  };
  const onDragLeave = () => setDropActive(false);
  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDropActive(false);
    if (activeSubAgentId !== null) return;
    const payload = event.dataTransfer.getData("application/x-axecode-file");
    if (payload) {
      try {
        const parsed = JSON.parse(payload) as {
          relativePath: string;
          absolutePath: string;
          name: string;
        };
        setAttachments((prev) =>
          mergeAttachments(prev, [
            {
              path: parsed.absolutePath || parsed.relativePath,
              name: parsed.name,
              origin: "sidebar",
            },
          ]),
        );
      } catch {
        // ignore
      }
    }
    if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      const files = Array.from(event.dataTransfer.files);
      const next: Attachment[] = [];
      for (const file of files) {
        const path = (file as File & { path?: string }).path;
        if (!path) continue;
        next.push({ path, name: file.name, origin: "finder" });
      }
      if (next.length) {
        setAttachments((prev) => mergeAttachments(prev, next));
      }
    }
  };

  const handleOpenSubAgent = useCallback((block: Extract<ChatBlock, { kind: "tool" }>) => {
    const subAgent = block.subAgent;
    const recordId = subAgentViewId(block.id, subAgent?.agentId);
    const initialMessage = subAgentInitialMessageFromToolBlock(block);
    const fallbackBaseView: ChatViewState = subAgent?.history
      ? initialSubAgentViewFromHistory(subAgent.history)
      : {
          blocks: [],
          status: block.status === "running" ? "streaming" : "idle",
          streamPhase: block.status === "running" ? "waiting" : "idle",
          lastError: null,
          turnStartedAtMs: null,
        };
    const name =
      subAgentNameFromSummary(block.summary) ||
      subAgent?.name ||
      "Sous-agent";
    const fallbackView = appendQueuedMessagesToView(
      seedInitialSubAgentMessage(fallbackBaseView, block.id, initialMessage),
      subAgent?.queuedMessages,
      name,
    );
    const title = subAgentToolTitle(block.summary, subAgent?.name);
    setSubAgentViewsForConversation(conversationId, (current) => {
      const existing = current.get(recordId);
      if (existing) {
        const seededView = seedInitialSubAgentMessage(
          appendQueuedMessagesToView(existing.view, subAgent?.queuedMessages, name),
          block.id,
          initialMessage,
        );
        const nextModel = existing.model ?? subAgent?.model;
        const nextHistory = existing.history ?? subAgent?.history;
        const nextAgentId = existing.agentId ?? subAgent?.agentId;
        const nextName = isGenericSubAgentName(existing.name) ? name : existing.name;
        const nextTitle =
          isGenericSubAgentName(existing.name) || /agent/i.test(existing.title)
            ? title
            : existing.title;
        if (
          seededView === existing.view &&
          nextAgentId === existing.agentId &&
          nextModel === existing.model &&
          nextHistory === existing.history &&
          nextName === existing.name &&
          nextTitle === existing.title
        ) {
          return current;
        }
        const next = new Map(current);
        next.set(recordId, {
          ...existing,
          name: nextName,
          title: nextTitle,
          agentId: nextAgentId,
          model: nextModel,
          history: nextHistory,
          view: seededView,
        });
        return next;
      }
      const next = new Map(current);
      next.set(recordId, {
        id: recordId,
        agentId: subAgent?.agentId,
        name,
        title,
        model: subAgent?.model,
        history: subAgent?.history,
        view: fallbackView,
      });
      return next;
    });
    setActiveSubAgentId(recordId);
    setAutoCloseSubAgentId(block.status === "running" ? recordId : null);
  }, [conversationId, setSubAgentViewsForConversation]);

  const handleOpenSubAgentRecord = useCallback((record: SubAgentViewRecord) => {
    setSubAgentViewsForConversation(conversationId, (current) => {
      const existing = current.get(record.id);
      if (existing) {
        const next = new Map(current);
        next.set(record.id, {
          ...existing,
          ...record,
          agentId: existing.agentId ?? record.agentId,
          model: existing.model ?? record.model,
          history: existing.history ?? record.history,
          view: existing.view.blocks.length > 0 ? existing.view : record.view,
        });
        return next;
      }
      const next = new Map(current);
      next.set(record.id, record);
      return next;
    });
    setActiveSubAgentId(record.id);
    setAutoCloseSubAgentId(record.view.status === "streaming" ? record.id : null);
  }, [conversationId, setSubAgentViewsForConversation]);

  const handleStopAgentSwarm = useCallback(
    async (teamName?: string) => {
      // cleanup — legacy swarm backend removed; only clear local views of old runs.
      setActiveTeamNamesByConversation((current) =>
        removeActiveTeamName(current, conversationId, teamName),
      );
      setSubAgentViewsForConversation(conversationId, (current) => {
        const next = new Map(current);
        for (const [id, record] of current) {
          const recordTeamName = teamNameFromAgentId(record.agentId);
          if (recordTeamName && (!teamName || recordTeamName === teamName)) {
            next.delete(id);
          }
        }
        return next;
      });
    },
    [conversationId, setSubAgentViewsForConversation, workspacePath],
  );

  // file-envoi-immediat — « envoyer maintenant » (flèche ou double Entrée)
  // pendant un tour : l'élément passe en tête de la file du service, le tour
  // s'arrête, puis la file reprend (un Stop la met en pause, voulu pour le
  // bouton Stop, pas ici) : le message part dès la fin du tour.
  // file-envoi-affiche — dès le clic, le message quitte la file affichée et sa bulle
  // « en cours d'envoi » entre dans la conversation, bouton Stop (tour en préparation) ;
  // si une étape échoue, il redevient un message en file, avec l'erreur.
  const arreterPuisEnvoyerFile = useCallback(
    async (item: QueuedPrompt) => {
      annoncerDepart(conversationId, item);
      setSendTick((t) => t + 1);
      const echouer = (err: unknown) => {
        if (annulerDepart(conversationId)) {
          setView((prev) => ({ ...prev, lastError: String(err) }));
        }
      };
      try {
        await deplacerFile(workspacePath, conversationId, item.id, 0);
      } catch (err) {
        echouer(err);
        return;
      }
      try {
        await onStop();
      } catch (err) {
        echouer(err);
      } finally {
        await reprendreFile(workspacePath, conversationId).catch(echouer);
      }
    },
    [workspacePath, conversationId, onStop],
  );

  // file-envoi-affiche — le service envoie un message de la file (envoyer maintenant
  // ou fin de tour) : sa bulle entre tout de suite dans la conversation, tour en
  // préparation (Stop). S'il le remet en file (échec), la bulle en sort avec l'erreur.
  useEffect(
    () =>
      abonnerMouvements((cid, mouvement) => {
        if (cid !== viewConversationIdRef.current) return;
        const blocId = `u-file-${mouvement.item.id}`;
        if (mouvement.type === "parti") {
          const item = mouvement.item;
          const prev = viewRef.current;
          if (prev.blocks.some((b) => b.id === blocId)) return;
          if (prev.status === "streaming") finAncienTourRef.current.add(cid);
          const avec = appendUserMessage(
            prev,
            item.text,
            optimisticNextUserHistoryIndex(historyRef.current, prev),
            userAttachmentsFromQueue(item.attachments as AttachmentInput[]),
          );
          const blocks = avec.blocks.slice();
          blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], id: blocId };
          const next = beginTurn({ ...avec, blocks });
          viewRef.current = next;
          conversationViewsRef.current.set(cid, next);
          setView(next);
          setSendTick((t) => t + 1);
          return;
        }
        finAncienTourRef.current.delete(cid);
        const prev = viewRef.current;
        const sansBulle = prev.blocks.some((b) => b.id === blocId);
        const next: ChatViewState = sansBulle
          ? {
              ...prev,
              blocks: prev.blocks.filter((b) => b.id !== blocId),
              status: "stopped",
              streamPhase: "idle",
              turnStartedAtMs: null,
              lastError: mouvement.erreur,
            }
          : { ...prev, lastError: mouvement.erreur };
        viewRef.current = next;
        conversationViewsRef.current.set(cid, next);
        setView(next);
      }),
    [],
  );

  // file-envoi-affiche — sans nouvelles du service (tour fini, rien parti) : le message
  // revient dans la file au lieu de laisser « Stop » indéfiniment.
  useEffect(() => {
    if (!departFile) return;
    const minuterie = window.setInterval(() => {
      if (viewRef.current.status === "streaming") return;
      if (!DEPARTS.expirer(conversationId, Date.now())) return;
      annulerDepart(conversationId);
      setView((prev) => ({ ...prev, lastError: ERREUR_DEPART }));
    }, 5_000);
    return () => window.clearInterval(minuterie);
  }, [departFile, conversationId]);

  const handleQueuedPromptSend = useCallback(
    (id: string) => {
      const itemIndex = queuedPrompts.findIndex((prompt) => prompt.id === id);
      if (itemIndex < 0) return;
      const item = queuedPrompts[itemIndex];
      FILES_PARTAGEES.debloquer(id);
      const streaming =
        view.status === "streaming" ||
        isStreaming ||
        activeSubAgentId !== null ||
        FILES_PARTAGEES.envoiEnCours(conversationId) ||
        conversationOccupee ||
        DEPARTS.enDepart(conversationId) !== null; // file-envoi-affiche
      if (streaming) {
        // The service sends it once the current turn has stopped; its bubble
        // shows right away (file-envoi-affiche).
        void arreterPuisEnvoyerFile(item).catch((err) => {
          setView((prev) => ({
            ...prev,
            lastError: String(err),
          }));
        });
        return;
      }
      void retirerFile(workspacePath, conversationId, id).catch(() => {});
      sendQueuedPrompt(item, itemIndex);
    },
    [
      activeSubAgentId,
      conversationOccupee,
      conversationId,
      isStreaming,
      arreterPuisEnvoyerFile,
      queuedPrompts,
      sendQueuedPrompt,
      view.status,
    ],
  );

  const handleQueuedPromptEdit = useCallback(
    (id: string) => {
      const item = queuedPrompts.find((prompt) => prompt.id === id);
      if (!item) return;
      const itemIndex = queuedPrompts.findIndex((prompt) => prompt.id === id);
      const currentAttachments = composerAttachments;
      const currentValue = text.trim() || attachmentOnlyMessage(currentAttachments);
      const editing =
        editingQueuedPrompt?.conversationId === conversationId
          ? editingQueuedPrompt
          : null;
      const stashedDraft =
        currentValue || currentAttachments.length > 0
          ? buildQueuedPrompt({
              id: editing?.id,
              text: currentValue,
              attachments: currentAttachments,
              model: modelRefFromId(model),
              thinking,
              mode: effectiveMode,
              serviceTier,
              createdAtMs: editing?.createdAtMs,
            })
          : null;

      if (stashedDraft) {
        FILES_PARTAGEES.debloquer(stashedDraft.id);
      }
      setPromptQueuesByConversation((current) =>
        updatePromptQueue(current, conversationId, (queue) => {
          const index = queue.findIndex((prompt) => prompt.id === id);
          if (index < 0) return queue;
          let next = queue.filter((prompt) => prompt.id !== id);
          if (stashedDraft) {
            const insertAtIndex = editing ? editing.index : index;
            next = insertQueuedPrompt(next, stashedDraft, insertAtIndex);
          }
          return next;
        }),
      );
      void retirerFile(workspacePath, conversationId, item.id).catch(() => {});
      if (stashedDraft) {
        const at = editing ? editing.index : itemIndex;
        void pousserFile(workspacePath, conversationId, stashedDraft, at).catch(() => {});
      }
      FILES_PARTAGEES.debloquer(item.id);
      setText(item.text);
      setAttachments(composerAttachmentsFromQueue(item.attachments));
      setInlineMentions([]);
      setRewriteState(null);
      setMention(null);
      setSkillMention(null);
      setEditingQueuedPrompt({
        conversationId,
        id: item.id,
        index: itemIndex >= 0 ? itemIndex : 0,
        createdAtMs: item.createdAtMs,
      });
      pendingCaretRef.current = item.text.length;
    },
    [
      composerAttachments,
      conversationId,
      editingQueuedPrompt,
      effectiveMode,
      model,
      queuedPrompts,
      serviceTier,
      text,
      thinking,
    ],
  );

  const handleQueuedPromptDelete = useCallback(
    (id: string) => {
      FILES_PARTAGEES.debloquer(id);
      FILES_PARTAGEES.libererEnvoi(conversationId, id);
      setPromptQueuesByConversation((current) =>
        updatePromptQueue(current, conversationId, (queue) =>
          queue.filter((prompt) => prompt.id !== id),
        ),
      );
      void retirerFile(workspacePath, conversationId, id).catch(() => {});
    },
    [conversationId, workspacePath],
  );

  const handleQueuedPromptMove = useCallback(
    (draggedId: string, targetId: string) => {
      setPromptQueuesByConversation((current) =>
        updatePromptQueue(current, conversationId, (queue) =>
          moveQueuedPrompt(queue, draggedId, targetId),
        ),
      );
      const index = queuedPrompts.findIndex((p) => p.id === targetId);
      if (index >= 0) void deplacerFile(workspacePath, conversationId, draggedId, index).catch(() => {});
    },
    [conversationId, workspacePath, queuedPrompts],
  );

  // arriere-plan — « Arrière-plan » (à côté de Stop) ou « Lancer maintenant
  // (travail en arrière-plan) » sur un message en file : le travail en cours
  // continue dans une session d'arrière-plan, enfant de la conversation ; la
  // conversation est libérée et son premier message en file part, précédé de
  // la note (voir arrierePlan.ts). Pendant l'opération, rien ne part.
  const [arrierePlanLance, setArrierePlanLance] = useState(false);
  const handleArrierePlan = useCallback(
    async (promptId?: string) => {
      if (!onBackground) return;
      if (FILES_PARTAGEES.occupee(conversationId)) return;
      if (promptId) {
        setPromptQueuesByConversation((current) =>
          updatePromptQueue(current, conversationId, (queue) => {
            const first = queue[0];
            if (!first || first.id === promptId) return queue;
            return moveQueuedPrompt(queue, promptId, first.id);
          }),
        );
        FILES_PARTAGEES.debloquer(promptId);
      }
      FILES_PARTAGEES.occuper(conversationId);
      setArrierePlanLance(true);
      try {
        const { nom } = await onBackground();
        FILES_PARTAGEES.poserNote(conversationId, noteConversation(nom));
      } catch (err) {
        setView((prev) => ({
          ...prev,
          lastError: `Arrière-plan impossible : ${String(err)}`,
        }));
      } finally {
        setArrierePlanLance(false);
        FILES_PARTAGEES.liberer(conversationId);
      }
    },
    [conversationId, onBackground],
  );

  const activeSubAgent =
    activeSubAgentId !== null ? subAgentViews.get(activeSubAgentId) ?? null : null;
  const viewingSubAgent = activeSubAgent !== null;
  const displayView = activeSubAgent?.view ?? view;
  const showRewindChangesPreview =
    !!rewriteState &&
    rewindFileChanges.length > 0 &&
    rewriteRestoreCheck?.key === `${conversationId}:${rewriteState.historyIndex}` &&
    rewriteRestoreCheck.status === "ready" &&
    rewriteRestoreCheck.restorable;

  const showPlanningNextMove = shouldShowPlanningNextMove(displayView);
  const teamAgentRoster = useMemo(
    () => buildTeamAgentRoster(view.blocks, subAgentViews),
    [view.blocks, subAgentViews],
  );
  const activeTeamNames =
    activeTeamNamesByConversation.get(conversationId) ??
    EMPTY_ACTIVE_TEAM_NAMES;
  const teamTaskBlocks = useMemo(() => {
    const blocks = view.blocks.slice();
    for (const record of subAgentViews.values()) {
      blocks.push(...record.view.blocks);
    }
    return blocks;
  }, [view.blocks, subAgentViews]);
  const activeTeamAgentRoster = useMemo(
    () =>
      markFinishedTeamAgents(
        filterActiveTeamAgentRoster(teamAgentRoster, activeTeamNames),
        teamTaskBlocks,
      ),
    [activeTeamNames, teamAgentRoster, teamTaskBlocks],
  );
  const teamAgentColors = useMemo(() => {
    const colors: Record<string, string> = {};
    for (const agent of activeTeamAgentRoster) {
      colors[agent.name.trim().toLowerCase()] = agent.color;
    }
    return colors;
  }, [activeTeamAgentRoster]);
  const teamCompletionByTeam = useMemo(
    () => buildTeamCompletionByTeam(teamTaskBlocks),
    [teamTaskBlocks],
  );
  // Frappe fluide : rappels de la liste des messages stables (la liste, mémoïsée, ne se
  // redessine plus à chaque touche de la saisie).
  const rien = () => {};
  const rappelsBlocs = useRappelsStables({
    onRewindMessage: viewingSubAgent ? rien : handleRewindToMessage,
    onAnswerQuestion: viewingSubAgent ? rien : handleQuestionAnswer,
    onPlanKeepUpdating: viewingSubAgent ? rien : handlePlanKeepUpdating,
    onPlanImplement: viewingSubAgent ? rien : handlePlanImplement,
    onPlanImplementWithSwarm: viewingSubAgent ? rien : handlePlanImplementWithSwarm,
    onPlanImplementFresh: viewingSubAgent ? rien : handlePlanImplementFresh,
    onPlanImplementFreshWithSwarm: viewingSubAgent ? rien : handlePlanImplementFreshWithSwarm,
    onOpenSubAgent: viewingSubAgent ? rien : handleOpenSubAgent,
    onStopAgentSwarm: viewingSubAgent ? rien : handleStopAgentSwarm,
  });

  useEffect(() => {
    let cancelled = false;
    if (!activeSubAgent) {
      subAgentContextEstimateIdRef.current = null;
      setSubAgentContextEstimate({ status: "loading", estimate: null });
      return () => {
        cancelled = true;
      };
    }

    const sameSubAgent =
      subAgentContextEstimateIdRef.current === activeSubAgent.id;
    subAgentContextEstimateIdRef.current = activeSubAgent.id;

    if (activeSubAgent.view.status === "streaming") {
      if (!sameSubAgent) {
        setSubAgentContextEstimate({ status: "loading", estimate: null });
      }
      return () => {
        cancelled = true;
      };
    }

    const estimateModel = activeSubAgent.model ?? activeModel;
    if (!activeSubAgent.agentId || !estimateModel || !activeSubAgent.history) {
      setSubAgentContextEstimate((previous) => ({
        status: "loading",
        estimate: sameSubAgent ? previous.estimate : null,
      }));
      return () => {
        cancelled = true;
      };
    }

    setSubAgentContextEstimate((previous) => ({
      status: "loading",
      estimate: sameSubAgent ? previous.estimate : null,
    }));
    const timer = window.setTimeout(() => {
      void api
        .estimateSubAgentContext(
          workspacePath,
          activeSubAgent.agentId!,
          activeSubAgent.name,
          activeSubAgent.history!,
          estimateModel,
          effectiveMode,
        )
        .then((estimate) => {
          if (
            !cancelled &&
            subAgentContextEstimateIdRef.current === activeSubAgent.id
          ) {
            setSubAgentContextEstimate({ status: "ready", estimate });
          }
        })
        .catch(() => {
          if (
            !cancelled &&
            subAgentContextEstimateIdRef.current === activeSubAgent.id
          ) {
            setSubAgentContextEstimate((previous) => ({
              status: "error",
              estimate: previous.estimate,
            }));
          }
        });
    }, 700);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    activeSubAgent,
    activeModel,
    effectiveMode,
    workspacePath,
  ]);

  const handleCloseSubAgent = useCallback(() => {
    setActiveSubAgentId(null);
    setAutoCloseSubAgentId(null);
  }, []);

  useEffect(() => {
    if (!activeSubAgent || activeSubAgent.id !== autoCloseSubAgentId) return;
    if (activeSubAgent.view.status === "streaming") return;
    if (activeSubAgent.view.blocks.length === 0 && !activeSubAgent.view.lastError) return;
    setActiveSubAgentId(null);
    setAutoCloseSubAgentId(null);
  }, [activeSubAgent, autoCloseSubAgentId]);

  return (
    <ActionsCheminChatContext.Provider value={actionsChemin}>
    <div
      className="chat-col"
      ref={refZoneDepot}
      data-drop={dropActive && !viewingSubAgent ? "true" : "false"}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {previewImage && (
        <div
          className="img-preview"
          onClick={() => setPreviewImage(null)}
          role="dialog"
          aria-modal="true"
        >
          <img
            src={convertFileSrc(previewImage)}
            alt={basename(previewImage)}
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
      {dropActive && !viewingSubAgent && (
        <div className="chat-drop-overlay" aria-hidden>
          <div className="chat-drop-overlay__card">
            <span className="chat-drop-overlay__mark">
              <Icon icon="solar:paperclip-bold" width={24} height={24} />
            </span>
            <div className="chat-drop-overlay__title">Déposez les fichiers à joindre</div>
            <div className="chat-drop-overlay__sub">
              Ils seront ajoutés au contexte de votre prochain message.
            </div>
          </div>
        </div>
      )}
      <div className="chat-head">
        {viewingSubAgent && (
          <button
            type="button"
            className="chat-head__back"
            onClick={handleCloseSubAgent}
            aria-label="Retour à la conversation principale"
            title="Retour"
          >
            <Icon icon="solar:alt-arrow-left-linear" width={16} height={16} />
          </button>
        )}
        <span className="chat-head__title">
          {viewingSubAgent ? (
            <span style={{ display: "inline-flex", color: "var(--text-3)" }}>
              <AiAgentGlyph />
            </span>
          ) : (
            <Icon
              icon="solar:chat-square-code-bold-duotone"
              width={16}
              height={16}
              style={{ color: "var(--text-3)" }}
            />
          )}
          <span>{activeSubAgent?.title ?? "Conversation"}</span>
        </span>
        <BarreLiens blocks={displayView.blocks} onOpenFile={ouvrirFichier} />
        {!viewingSubAgent && (
          <JaugeContexte
            workspacePath={workspacePath}
            conversationId={conversationId}
            fenetreModele={contextEstimate.estimate?.contextWindow}
            signal={view.status}
          />
        )}
        <span className="chat-head__dot" data-status={displayView.status} />
      </div>
      <div className="chat-body" ref={bodyRef}>
        <div className="chat-body__content" ref={bodyContentRef}>
          {displayView.blocks.length === 0 && !showPlanningNextMove ? (
            <div className="chat-empty">
              <span className="chat-empty__mark">
                {viewingSubAgent ? (
                  <span className="tool-card__spinner" />
                ) : (
                  <Icon
                    icon="solar:magic-stick-3-bold-duotone"
                    width={22}
                    height={22}
                  />
                )}
              </span>
              <span className="chat-empty__title">
                {viewingSubAgent ? "Démarrage du sous-agent" : "Écrivez quelque chose"}
              </span>
              {!viewingSubAgent && (
                <span className="chat-empty__sub">
                  Entrée : envoyer / mettre en file · Entrée x2 : envoi immédiat · Maj+Entrée : nouvelle ligne
                </span>
              )}
            </div>
          ) : (
            <>
              {displayView.blocks.length > 0 && (
                <SkillsActifsContext.Provider value={enabledSkillNames}>
                  <ChatBlocks
                    key={`${conversationId}:${activeSubAgentId ?? ""}`}
                    blocks={displayView.blocks}
                    loinDeLaFin={pasEnBas}
                    onPreviewImage={setPreviewImage}
                    onRewindMessage={rappelsBlocs.onRewindMessage}
                    rewindDisabled={viewingSubAgent || view.status === "streaming" || !actionsDuPc(espaceCloud).reecriture /* parcours-collegue (D10) */}
                    rewriteHistoryIndex={
                      viewingSubAgent ? null : rewriteState?.historyIndex ?? null
                    }
                    onOpenFile={ouvrirFichier}
                    onAnswerQuestion={rappelsBlocs.onAnswerQuestion}
                    answerQuestionDisabled={viewingSubAgent}
                    allowStopQuestions={!viewingSubAgent && effectiveMode === "plan"}
                    onPlanKeepUpdating={rappelsBlocs.onPlanKeepUpdating}
                    onPlanImplement={rappelsBlocs.onPlanImplement}
                    onPlanImplementWithSwarm={rappelsBlocs.onPlanImplementWithSwarm}
                    onPlanImplementFresh={rappelsBlocs.onPlanImplementFresh}
                    onPlanImplementFreshWithSwarm={rappelsBlocs.onPlanImplementFreshWithSwarm}
                    planActionDisabled={viewingSubAgent || view.status === "streaming"}
                    agentTeamsEnabled={!viewingSubAgent && agentTeamsEnabled}
                    onOpenSubAgent={rappelsBlocs.onOpenSubAgent}
                    onStopAgentSwarm={viewingSubAgent ? undefined : rappelsBlocs.onStopAgentSwarm}
                    teamAgents={activeTeamAgentRoster}
                    teamCompletionByTeam={teamCompletionByTeam}
                    activeTeamNames={activeTeamNames}
                    activeAgentName={viewingSubAgent ? activeSubAgent?.name : undefined}
                  />
                </SkillsActifsContext.Provider>
              )}
              {showPlanningNextMove && (
                <div className="msg" data-role="assistant">
                  <PlanningNextMoveBlock />
                </div>
              )}
            </>
          )}
          {departFile && !viewingSubAgent ? (
            // file-envoi-affiche — message de la file en cours d'envoi (le tour en cours s'arrête).
            <div className="msg" data-role="user" data-envoi="en-cours">
              <div
                className="msg__body user-text"
                title="Envoi en cours : le message part dès que le tour en cours est arrêté"
              >
                <TexteUtilisateur text={departFile.text} onOpenFile={ouvrirFichier} />
                <span className="msg__envoi">Envoi en cours…</span>
              </div>
            </div>
          ) : null}
          {displayView.lastError && (
            <div
              className="tool-card__pre"
              data-error="true"
              style={{ margin: 0 }}
              // parcours-collegue — le texte technique reste lisible au survol.
              title={expliquerErreurIA(displayView.lastError, espaceCloud) ? displayView.lastError : undefined}
            >
              {/* parcours-collegue — erreur du serveur d'un espace (401, 429, 503…) expliquée en français ;
                  sinon, traduction des erreurs du moteur (night-ui-fr). */}
              {expliquerErreurIA(displayView.lastError, espaceCloud) ?? erreurMoteurEnFrancais(displayView.lastError)}
            </div>
          )}
        </div>
      </div>
      {pasEnBas ? (
        <button
          type="button"
          className="chat-body__bas"
          data-testid="chat-aller-en-bas"
          title={formaterTexte("Aller en bas (Ctrl+Fin)")}
          aria-label="Aller en bas"
          onClick={allerEnBas}
        >
          ↓
        </button>
      ) : null}
      {!viewingSubAgent && <BandeauReprise conversationId={conversationId} />}
      {!viewingSubAgent && queuedPrompts.length > 0 && fileEnPause(conversationId) ? (
        <div className="chat-file-pause" data-testid="file-en-pause">
          <span title="File d'attente en pause après l'arrêt">File en pause</span>
          <button
            type="button"
            className="chat-file-pause__reprendre"
            data-testid="reprendre-file"
            onClick={() => void reprendreFile(workspacePath, conversationId).catch((e) => console.error("reprise de la file", e))}
          >
            Reprendre la file
          </button>
        </div>
      ) : null}
      <TodoStrip
        blocks={displayView.blocks}
        teamBlocks={teamTaskBlocks}
        queuedPrompts={viewingSubAgent ? [] : queuedPrompts}
        showTeamTasks={activeTeamNames.size > 0}
        teamAgentColors={teamAgentColors}
        teamMessageRecipient={viewingSubAgent ? activeSubAgent?.name : undefined}
        onOpenFile={ouvrirFichier}
        onQueuedPromptSend={viewingSubAgent ? undefined : handleQueuedPromptSend}
        onQueuedPromptEdit={viewingSubAgent ? undefined : handleQueuedPromptEdit}
        onQueuedPromptDelete={viewingSubAgent ? undefined : handleQueuedPromptDelete}
        onQueuedPromptMove={viewingSubAgent ? undefined : handleQueuedPromptMove}
        onQueuedPromptBackground={
          viewingSubAgent || !onBackground || !(view.status === "streaming" || isStreaming)
            ? undefined
            : (id) => void handleArrierePlan(id)
        }
      />
      {viewingSubAgent && activeSubAgent && (
        <SubAgentRuntimeCard
          subAgent={activeSubAgent}
          contextState={subAgentContextEstimate}
          fallbackModel={activeModel}
          allModels={allModels}
        />
      )}
      {!viewingSubAgent && agentsAuTravail > 0 && ( /* sub-n */
        <button
          type="button"
          className="axe-agents-bandeau"
          title="Ouvrir la conversation de l'agent"
          onClick={() => {
            // bg-c — comme la vue Agents : ouvre la conversation (journal) de l'agent.
            const a = agentRecentRef.current;
            window.dispatchEvent(new CustomEvent("axe:open-agents"));
            if (a) window.dispatchEvent(new CustomEvent("axe:open-agent-journal", { detail: { id: a.id, title: a.name || a.id.slice(0, 8), conn: a.conn } })); // journal-espace
          }}
        >
          ● {agentsAuTravail} agent(s) au travail
        </button>
      )}
      {!viewingSubAgent && (
        <>
          <div
            className={`composer${selectorLocked ? " composer--selector-locked" : ""}`}
            ref={composerRef}
          >
            {showRewindChangesPreview && rewriteState && (
              <RewindChangesPreview
                changes={rewindFileChanges}
                revertWorkspaceChanges={rewriteState.revertWorkspaceChanges}
                onRevertWorkspaceChangesChange={(revertWorkspaceChanges) => {
                  setRewriteState((current) =>
                    current ? { ...current, revertWorkspaceChanges } : current,
                  );
                }}
                onClose={() => {
                  setText(rewriteState.originalText);
                  setAttachments(rewriteState.originalAttachments);
                  setRewriteState(null);
                }}
              />
            )}
            {attachments.length > 0 && (
              <div className="chips">
                {attachments.map((att) => {
                  const image = isImagePath(att.name);
                  return (
                    <span
                      className="chip"
                      key={att.path}
                      data-image={image ? "true" : "false"}
                      onClick={
                        image ? () => setPreviewImage(att.path) : undefined
                      }
                      title={image ? "Cliquer pour l'aperçu" : att.path}
                    >
                      <span className="chip__icon">
                        <Icon
                          icon={fileIcon(att.name)}
                          width={14}
                          height={14}
                        />
                      </span>
                      <span className="chip__name">{att.name}</span>
                      <button
                        className="chip__close"
                        onClick={(event) => {
                          event.stopPropagation();
                          setAttachments((prev) =>
                            prev.filter((x) => x.path !== att.path),
                          );
                        }}
                        title="Retirer la pièce jointe"
                      >
                        <Icon
                          icon="solar:close-circle-linear"
                          width={12}
                          height={12}
                        />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
        {/* cleanup — swarm rail replaced by the Agents view (src/components/agents). */}
        <ValidationActions workspacePath={workspacePath} conversationId={conversationId} />
        <div
          className="composer__box"
          data-drop={dropActive ? "true" : "false"}
        >
          {/* slash */}
          {slashMenu.menu}
          {slashNotice ? (
            <div className="axe-slash-notice" role="status" onClick={() => setSlashNotice(null)}>
              {slashNotice}
            </div>
          ) : null}
          {/* slash end */}
          {skillMention && !slashMenu.active && (
            <div
              className="mention-popover"
              role="listbox"
              aria-label="Mentions de skills"
            >
              {skillMatches.length === 0 ? (
                <div className="mention-popover__empty">
                  {skillList === null
                    ? "Chargement des skills…"
                    : enabledSkills.length === 0
                      ? "Aucun skill activé"
                      : "Aucun résultat"}
                </div>
              ) : (
                skillMatches.map((skill, idx) => {
                  const selected = idx === skillMention.index;
                  return (
                    <button
                      key={skill.name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className="mention-popover__row"
                      data-selected={selected ? "true" : "false"}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectSkillMention(skill)}
                      onMouseEnter={() =>
                        setSkillMention((prev) =>
                          prev ? { ...prev, index: idx } : prev,
                        )
                      }
                    >
                      <span className="mention-popover__icon">
                        <Icon
                          icon="solar:magic-stick-3-linear"
                          width={14}
                          height={14}
                        />
                      </span>
                      <span className="mention-popover__name mention-popover__name--wide">
                        Skill : {skill.name}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
          {mention && (
            <div
              className="mention-popover"
              role="listbox"
              aria-label="Mentions de fichiers"
            >
              {matches.length === 0 ? (
                <div className="mention-popover__empty">
                  {mentionFiles === null ? "Chargement des fichiers…" : "Aucun résultat"}
                </div>
              ) : (
                matches.map((file, idx) => {
                  const selected = idx === mention.index;
                  return (
                    <button
                      key={file.relativePath}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className="mention-popover__row"
                      data-selected={selected ? "true" : "false"}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectMention(file)}
                      onMouseEnter={() =>
                        setMention((prev) =>
                          prev ? { ...prev, index: idx } : prev,
                        )
                      }
                    >
                      <span className="mention-popover__icon">
                        <Icon
                          icon={fileIcon(file.name)}
                          width={14}
                          height={14}
                        />
                      </span>
                      <span className="mention-popover__name">
                        {file.name}
                      </span>
                      <span className="mention-popover__path">
                        {file.relativePath}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
          <div
            className="composer__resize-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Redimensionner la zone de saisie (double-clic : taille d'origine)"
            onMouseDown={handleComposerResizeMouseDown}
            onDoubleClick={handleComposerResizeDoubleClick}
          />
          <div className="composer__input-wrap">
            <div
              className="composer__overlay"
              ref={overlayRef}
              aria-hidden="true"
            >
              <div
                className="composer__overlay-inner"
                ref={overlayInnerRef}
              >
                {renderMentionHighlights(text, inlineMentions, enabledSkillNames)}
              </div>
            </div>
            <textarea
              ref={textareaRef}
              className="composer__input"
              style={
                composerHeight !== null
                  ? { height: composerHeight, maxHeight: "none" }
                  : undefined
              }
              value={text}
              placeholder={
                view.status === "streaming" || isStreaming || conversationOccupee || departFile
                  ? "Mettre en file d'attente…"
                  : "Écrire à l'agent… (@ : fichier, / : skill)"
              }
              onChange={handleTextChange}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onSelect={(event) => {
                handleTextSelect(event);
                // Arrow keys / Home / End can scroll the textarea internally
                // without firing `onScroll`; resync here too.
                syncOverlayScroll();
              }}
              onClick={(event) => {
                handleTextSelect(event);
                syncOverlayScroll();
              }}
              onScroll={syncOverlayScroll}
              onFocus={syncOverlayScroll}
              onBlur={() => {
                window.setTimeout(() => {
                  if (
                    !composerRef.current?.contains(document.activeElement)
                  ) {
                    setMention(null);
                    setSkillMention(null);
                  }
                }, 80);
              }}
            />
          </div>
          <div
            className="composer__actions"
            data-compacting={compactInstructionOpen ? "true" : "false"}
          >
            {compactInstructionOpen ? (
              <div className="composer__compacting" ref={compactPopoverRef}>
                <div
                  className="compact-pill"
                  role="dialog"
                  aria-label="Consigne de compactage"
                >
                  <span className="compact-pill__icon" aria-hidden="true">
                    <Icon icon="solar:archive-linear" width={14} height={14} />
                  </span>
                  <input
                    ref={compactInstructionInputRef}
                    className="compact-pill__input"
                    value={compactInstruction}
                    onChange={(event) =>
                      setCompactInstruction(event.target.value)
                    }
                    onKeyDown={handleCompactInstructionKeyDown}
                    placeholder="Point à garder (facultatif), ex. : seulement X…"
                    aria-label="Consigne de compactage"
                  />
                  <button
                    type="button"
                    className="compact-pill__submit"
                    onClick={() => void handleCompactInstructionSubmit()}
                    aria-label="Compacter la conversation"
                  >
                    <Icon
                      icon="solar:arrow-right-linear"
                      width={13}
                      height={13}
                    />
                    <span
                      className="compact-pill__tip"
                      role="tooltip"
                      aria-hidden="true"
                    >
                      Compacter la conversation
                    </span>
                  </button>
                </div>
                <button
                  type="button"
                  className="composer__iconbtn composer__compact-cancel"
                  onClick={() => setCompactInstructionOpen(false)}
                  aria-label="Annuler le compactage"
                >
                  <Icon icon="solar:close-circle-linear" width={18} height={18} />
                </button>
              </div>
            ) : (
              <>
            <div className="composer__actions-left">
              <button
                type="button"
                className="composer__iconbtn"
                onClick={() => void pickAttachments()}
                title="Joindre des fichiers"
                aria-label="Joindre des fichiers"
              >
                <Icon icon="solar:add-circle-linear" width={18} height={18} />
              </button>
              <BoutonCommandesChat dossier={workspacePath} onInserer={insererDictee} />
              {noProvidersConfigured ? (
                <button
                  type="button"
                  className="composer__connect-cta"
                  onClick={() => onOpenSettings("providers")}
                >
                  <Icon icon="solar:plug-circle-linear" width={14} height={14} />
                  <span>Connecter un fournisseur</span>
                </button>
              ) : (
                <>
              {/* cleanup — Act/Plan/Goal mode picker removed: every turn is a REPL session. */}
              {/* commandes — icônes /heartbeat et /goal à côté du sélecteur de modèle. */}
              <IndicateursSession
                workspacePath={workspacePath}
                conversationId={conversationId}
                signal={view.status}
                dernierReveil={dernierReveilId(view.blocks)}
              />
              <div className="composer__picker" data-kind="model" ref={modelRef}>
                <button
                  type="button"
                  className="composer__picker-btn"
                  data-open={modelOpen ? "true" : "false"}
                  data-locked={selectorLocked ? "true" : "false"}
                  data-fournisseur={model.split(":")[0]}
                  disabled={selectorLocked || availableModels.length === 0}
                  onClick={() => {
                    if (selectorLocked) return;
                    setModelOpen((o) => !o);
                    setThinkingOpen(false);
                    setModeOpen(false);
                  }}
                  title={
                    selectorLocked
                      ? "Modèle verrouillé pendant la réponse"
                      : displayModelEntry?.accountLabel
                        ? `Modèle (compte ${displayModelEntry.accountLabel})`
                        : "Modèle"
                  }
                >
                  <span className="composer__picker-label">
                    {displayModelEntry?.label ?? "Aucun modèle"}
                  </span>
                  <Icon
                    icon="solar:alt-arrow-down-linear"
                    width={11}
                    height={11}
                  />
                </button>
                {modelOpen && !selectorLocked && (
                  <MenuModeles
                    modeles={modelesProposes(availableModels, model)}
                    choisi={model}
                    ancre={modelRef}
                    titreFournisseur={titreGroupeModele}
                    iconeFournisseur={modelEntryIcon}
                    onChoisir={handleModelSelect}
                  />
                )}
              </div>
              <div className="composer__picker" data-kind="thinking" ref={thinkingRef}>
                <button
                  type="button"
                  className="composer__picker-btn"
                  data-open={thinkingOpen ? "true" : "false"}
                  data-locked={selectorLocked ? "true" : "false"}
                  disabled={
                    selectorLocked ||
                    availableModels.length === 0 ||
                    availableThinking.length === 0
                  }
                  onClick={() => {
                    if (selectorLocked) return;
                    setThinkingOpen((o) => !o);
                    setModelOpen(false);
                    setModeOpen(false);
                  }}
                  title={selectorLocked ? "Réflexion verrouillée pendant la réponse" : "Réflexion"}
                >
                  <span className="composer__picker-label">{thinkingLabel}</span>
                  <Icon
                    icon="solar:alt-arrow-down-linear"
                    width={11}
                    height={11}
                  />
                </button>
                {thinkingOpen && !selectorLocked && (
                  <div
                    className="composer__popover"
                    role="menu"
                    aria-label="Réflexion"
                  >
                    {availableThinking.map((level) => {
                      const selected = level.value === thinking;
                      return (
                        <button
                          key={level.value}
                          type="button"
                          className="composer__popover-row"
                          data-selected={selected ? "true" : "false"}
                          onClick={() => {
                            handleThinkingSelect(level.value);
                          }}
                        >
                          <span>{thinkingLevelLabel(level, modelEntry)}</span>
                          {selected && (
                            <Icon
                              icon="solar:check-read-linear"
                              width={13}
                              height={13}
                              className="composer__popover-check"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {fastSupported && (
                <button
                  type="button"
                  className="composer__iconbtn composer__fast-btn"
                  data-active={serviceTier === "fast" ? "true" : "false"}
                  disabled={selectorLocked}
                  onClick={handleFastServiceTierToggle}
                  aria-label={
                    serviceTier === "fast" ? "Désactiver le mode rapide" : "Activer le mode rapide"
                  }
                  aria-pressed={serviceTier === "fast"}
                  title={
                    selectorLocked
                      ? "Mode rapide verrouillé pendant la réponse"
                      : serviceTier === "fast"
                        ? "Mode rapide activé (plus de jetons)"
                        : "Mode rapide (plus de jetons)"
                  }
                >
                  <Icon icon="solar:bolt-bold-duotone" width={15} height={15} />
                  <span
                    className="composer__iconbtn-tip"
                    role="tooltip"
                    aria-hidden="true"
                  >
                    {serviceTier === "fast" ? "Mode rapide activé (plus de jetons)" : "Mode rapide (plus de jetons)"}
                  </span>
                </button>
              )}
                </>
              )}
            </div>
            <div className="composer__actions-right">
              {/* voix — dictée « message vocal » : enregistrement, Whisper de la VM, texte
                  inséré et modifiable, jamais envoyé (Win+H reste en secours dans la bulle d'erreur) */}
              <DicteeBouton
                workspacePath={workspacePath}
                conversationId={conversationId}
                modele={modelRefFromId(model)}
                onTexte={insererDictee}
              />
              <BoutonValidation workspacePath={workspacePath} conversationId={conversationId} />
              <button
                type="button"
                className="composer__iconbtn"
                title="Lire la dernière réponse à voix haute"
                aria-label="Lire la réponse"
                onClick={() => {
                  const synth = window.speechSynthesis;
                  if (synth.speaking) { synth.cancel(); return; }
                  const zones = document.querySelectorAll('[data-role="assistant"], .assistant-message, .msg--assistant');
                  const dernier = zones[zones.length - 1]?.textContent?.trim();
                  if (!dernier) return;
                  const u = new SpeechSynthesisUtterance(dernier.slice(0, 4000)); u.lang = "fr-FR"; synth.speak(u);
                }}
              >
                🔊
              </button>
              <button
                type="button"
                className="composer__iconbtn composer__compact"
                onClick={handleCompact}
                disabled={compactDisabled}
                aria-label="Compacter le contexte"
                aria-expanded={compactInstructionOpen}
              >
                <Icon icon="solar:archive-linear" width={16} height={16} />
                <span className="composer__iconbtn-tip" role="tooltip" aria-hidden="true">
                  Compactage
                </span>
              </button>
              {/* slash — /refine and /tree buttons */}
              <button
                type="button"
                className="composer__iconbtn"
                aria-label="Affiner le harnais"
                onClick={() =>
                  void runClientSlashCommand("/refine", {
                    workspacePath,
                    conversationId,
                    compact: (directive) => slashCompactRef.current?.(directive),
                    notify: setSlashNotice,
                  })
                }
              >
                <Icon icon="solar:magic-stick-3-linear" width={16} height={16} />
                <span className="composer__iconbtn-tip" role="tooltip" aria-hidden="true">
                  /refine
                </span>
              </button>
              <button
                type="button"
                className="composer__iconbtn"
                aria-label="Arbre de la session"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent("axe:open-session-tree", { detail: { conversationId } }))
                }
              >
                <Icon icon="solar:branching-paths-up-linear" width={16} height={16} />
                <span className="composer__iconbtn-tip" role="tooltip" aria-hidden="true">
                  /tree
                </span>
              </button>
              {/* slash end */}
              <ContextMeter state={visibleContextEstimate} />
              {view.status === "streaming" && onBackground && !viewingSubAgent ? (
                // arriere-plan — à côté de Stop.
                <button
                  type="button"
                  className="composer__send"
                  data-variant="background"
                  disabled={conversationOccupee}
                  title="Le travail en cours continue dans une session d'arrière-plan (vue Agents) ; la conversation est libérée et son premier message en file part"
                  onClick={() => void handleArrierePlan()}
                >
                  <span className="composer__send-label">
                    {arrierePlanLance ? "Arrière-plan…" : "Arrière-plan"}
                  </span>
                </button>
              ) : null}
              {view.status === "streaming" || departFile ? (
                <button
                  className="composer__send"
                  data-variant="stop"
                  data-force={stopForce ? "true" : undefined}
                  title={
                    stopForce
                      ? "Le moteur n'a pas confirmé l'arrêt : il a été renvoyé, cliquer libère la conversation"
                      : undefined
                  }
                  onClick={() => {
                    // file-envoi-affiche — Stop pendant la préparation : le message reste en file.
                    annulerDepart(conversationId);
                    void onStop();
                  }}
                >
                  <span className="composer__send-label">{libelleStop(stopForce)}</span>
                </button>
              ) : (
                <button
                  className="composer__send"
                  onClick={() => void handleSend()}
                  disabled={
                    (!text.trim() && composerAttachments.length === 0) ||
                    !modelEntry
                  }
                >
                  <span className="composer__send-label">Envoyer</span>
                </button>
              )}
            </div>
              </>
            )}
          </div>
        </div>
      </div>
        </>
      )}
    </div>
    </ActionsCheminChatContext.Provider>
  );
}

function SubAgentRuntimeCard({
  subAgent,
  contextState,
  fallbackModel,
  allModels,
}: {
  subAgent: SubAgentViewRecord;
  contextState: ContextEstimateState;
  fallbackModel: ModelRef;
  allModels: readonly ModelEntry[];
}) {
  const model = subAgent.model ?? fallbackModel;
  const modelEntry = model ? modelEntryFromRef(model, allModels) : null;
  const thinkingLabel = model
    ? thinkingLevelLabel(
        THINKING_LEVELS.find((level) => level.value === thinkingFromRef(model)),
        modelEntry,
      ) ?? "Moyenne"
    : "Inconnu";
  const modelLabel = modelEntry?.label ?? model?.name ?? "Inconnu";
  return (
    <div className="composer composer--readonly">
      <div className="composer__actions">
        <div className="composer__actions-left">
          <div className="composer__picker" data-kind="model">
            <button type="button" className="composer__picker-btn" disabled tabIndex={-1}>
              <span className="composer__picker-label">{modelLabel}</span>
              <Icon icon="solar:alt-arrow-down-linear" width={11} height={11} />
            </button>
          </div>
          <div className="composer__picker" data-kind="thinking">
            <button type="button" className="composer__picker-btn" disabled tabIndex={-1}>
              <span className="composer__picker-label">{thinkingLabel}</span>
              <Icon icon="solar:alt-arrow-down-linear" width={11} height={11} />
            </button>
          </div>
        </div>
        <div className="composer__actions-right">
          <ContextMeter state={contextState} />
        </div>
      </div>
    </div>
  );
}

function ContextMeter({ state }: { state: ContextEstimateState }) {
  const estimate = state.estimate;
  const hasEstimate = estimate !== null;
  const ratio = estimate
    ? Math.min(1, estimate.usedTokens / Math.max(estimate.contextWindow, 1))
    : 0;
  const percent = Math.round(ratio * 100);
  const status =
    state.status === "loading"
      ? "loading"
      : state.status === "error" && hasEstimate
        ? "error"
        : !hasEstimate
          ? "loading"
          : ratio >= 0.95
          ? "danger"
          : ratio >= 0.8
            ? "warn"
            : "ok";
  const breakdown = estimate?.breakdown?.filter((item) => item.tokens > 0) ?? [];
  return (
    <div
      className="context-meter"
      data-status={status}
      style={
        {
          "--context-fill": `${Math.round(ratio * 360)}deg`,
        } as CSSProperties
      }
      tabIndex={hasEstimate ? 0 : -1}
      aria-hidden={hasEstimate ? undefined : true}
      aria-label={estimate ? `Contexte ${percent} %` : undefined}
    >
      <span className="context-meter__ring" aria-hidden="true" />
      {estimate ? (
        <div className="context-meter__popover" role="tooltip">
          <div className="context-meter__head">
            <span className="context-meter__title">Contexte</span>
            <span className="context-meter__token-total">
              {estimate.exact ? "" : "~"}
              {formatFullTokenCount(estimate.usedTokens)} /{" "}
              {formatFullTokenCount(estimate.contextWindow)}
            </span>
          </div>
          <div className="context-meter__summary">
            <span>{percent} % utilisés</span>
          </div>
          {breakdown.length > 0 && (
            <>
              <div className="context-meter__segments" aria-hidden="true">
                {breakdown.map((item) => (
                  <span
                    key={item.key}
                    className="context-meter__segment"
                    style={
                      {
                        "--segment-color": contextBreakdownColor(item.key),
                        "--segment-width": `${Math.max(
                          1,
                          (item.tokens / Math.max(estimate.contextWindow, 1)) *
                            100,
                        )}%`,
                      } as CSSProperties
                    }
                  />
                ))}
              </div>
              <div className="context-meter__rows">
                {breakdown.map((item) => (
                  <div className="context-meter__row" key={item.key}>
                    <span className="context-meter__legend">
                      <span
                        className="context-meter__swatch"
                        style={
                          {
                            "--swatch-color": contextBreakdownColor(item.key),
                          } as CSSProperties
                        }
                        aria-hidden="true"
                      />
                      <span className="context-meter__label">{item.label}</span>
                    </span>
                    <span className="context-meter__value">
                      {formatCompactTokenCount(item.tokens)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function autoCompactWindow(estimate: ContextEstimate): number {
  if (estimate.contextWindow <= 0) return 0;
  const reservedOutput =
    estimate.maxOutputTokens > 0
      ? Math.min(estimate.maxOutputTokens, AUTO_COMPACT_OUTPUT_TOKEN_MAX)
      : AUTO_COMPACT_OUTPUT_TOKEN_MAX;
  return Math.max(0, estimate.contextWindow - reservedOutput);
}

type TokenUsageEvent = Extract<AgentEvent, { type: "token_usage" }>;

function contextEstimateFromTokenUsageEvent(
  event: TokenUsageEvent,
): ContextEstimate {
  const usage = event.usage;
  const inputTokens = safeTokenCount(usage.input_tokens);
  const outputTokens = safeTokenCount(usage.output_tokens);
  const reasoningTokens = safeTokenCount(usage.reasoning_tokens);
  const cacheReadTokens = safeTokenCount(usage.cache_read_tokens);
  const cacheCreationTokens = safeTokenCount(usage.cache_creation_tokens);
  const explicitTotal = safeTokenCount(usage.total_tokens);
  const summedTotal =
    inputTokens +
    outputTokens +
    reasoningTokens +
    cacheReadTokens +
    cacheCreationTokens;
  const usedTokens = explicitTotal > 0 ? explicitTotal : summedTotal;

  return {
    usedTokens,
    contextWindow: safeTokenCount(event.context_window),
    preferredWindow: safeTokenCount(event.preferred_window),
    maxOutputTokens: safeTokenCount(event.max_output_tokens),
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheCreationTokens,
    exact: true,
    error: null,
    breakdown: contextBreakdownFromTokenUsage(usage),
  };
}

function contextBreakdownFromTokenUsage(
  usage: StreamTokenUsage,
): ContextEstimate["breakdown"] {
  const items: ContextEstimate["breakdown"] = [];
  pushTokenBreakdown(items, "input", "Entrée", usage.input_tokens);
  pushTokenBreakdown(items, "output", "Sortie", usage.output_tokens);
  pushTokenBreakdown(items, "reasoning", "Raisonnement", usage.reasoning_tokens);
  pushTokenBreakdown(items, "cache", "Cache lu", usage.cache_read_tokens);
  pushTokenBreakdown(
    items,
    "cache_write",
    "Cache écrit",
    usage.cache_creation_tokens,
  );
  return items;
}

function pushTokenBreakdown(
  items: ContextEstimate["breakdown"],
  key: string,
  label: string,
  rawTokens: number,
) {
  const tokens = safeTokenCount(rawTokens);
  if (tokens > 0) items.push({ key, label, tokens });
}

function safeTokenCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
}

function hasContentAfterLatestCompaction(history: ChatMessage[]): boolean {
  let latestBoundary = -1;
  for (let i = 0; i < history.length; i++) {
    if (history[i].parts.some(isAutoCompactBoundaryPart)) {
      latestBoundary = i;
    }
  }
  return history
    .slice(latestBoundary + 1)
    .some((message) => message.parts.some(isAutoCompactMeaningfulPart));
}

function autoCompactHistorySignature(history: ChatMessage[]): string {
  const last = history[history.length - 1];
  if (!last) return "empty";
  const parts = last.parts.map(autoCompactPartSignature).join("|");
  return `${history.length}:${last.role}:${hashString(parts)}`;
}

function autoCompactPartSignature(part: Part): string {
  switch (part.type) {
    case "text":
    case "thinking":
      return `${part.type}:${part.text.length}:${part.text.slice(0, 32)}:${part.text.slice(-32)}`;
    case "tool_call":
      return `tool_call:${part.id}:${part.name}:${hashString(JSON.stringify(part.input ?? null))}`;
    case "tool_result":
      return `tool_result:${part.tool_call_id}:${part.content.length}:${part.is_error ? "1" : "0"}`;
    case "image":
      return `image:${part.media_type}:${part.data.length}`;
  }
}

function isAutoCompactBoundaryPart(part: Part): boolean {
  if (part.type !== "text") return false;
  const meta = part.meta;
  if (!meta || typeof meta !== "object") return false;
  const record = meta as Record<string, unknown>;
  return record.compaction_summary === true || record.compaction_marker === true;
}

function isAutoCompactMeaningfulPart(part: Part): boolean {
  if (part.type !== "text") return true;
  if (!part.text.trim()) return false;
  const meta = part.meta;
  if (!meta || typeof meta !== "object") return true;
  const record = meta as Record<string, unknown>;
  return !(
    record.attachment_context === true ||
    record.compaction_marker === true ||
    record.compaction_retained_user === true ||
    record.compaction_summary === true ||
    record.plan_control === "stop_questions" ||
    record.system_reminder === true ||
    record.ui_only === true
  );
}

function hashString(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function shouldShowPlanningNextMove(view: ChatViewState): boolean {
  return (
    view.status === "streaming" &&
    view.streamPhase === "waiting" &&
    !view.blocks.some(
      (block) =>
        block.kind === "tool" &&
        isToolName(block.name, "question") &&
        block.status === "running",
    ) &&
    !view.blocks.some((block) => block.kind === "plan-writing")
  );
}

const REWIND_DIFF_LINE_LIMIT = 220;

function RewindChangesPreview({
  changes,
  revertWorkspaceChanges,
  onRevertWorkspaceChangesChange,
  onClose,
}: {
  changes: FileChange[];
  revertWorkspaceChanges: boolean;
  onRevertWorkspaceChangesChange: (value: boolean) => void;
  onClose: () => void;
}) {
  const fileLabel =
    changes.length === 1
      ? "1 fichier sera restauré"
      : `${changes.length} fichiers seront restaurés`;
  const detail = revertWorkspaceChanges
    ? fileLabel
    : changes.length === 1
      ? "1 fichier restera tel quel"
      : `${changes.length} fichiers resteront tels quels`;
  return (
    <div className="rewind-preview">
      <div className="rewind-preview__head">
        <Icon icon="solar:rewind-back-bold-duotone" width={15} height={15} />
        <span className="rewind-preview__title">Retour en arrière</span>
        <button
          type="button"
          className="rewind-preview__toggle"
          data-on={revertWorkspaceChanges ? "true" : "false"}
          role="switch"
          aria-checked={revertWorkspaceChanges}
          aria-label="Annuler aussi les modifications des fichiers"
          title={
            revertWorkspaceChanges
              ? "Les modifications des fichiers seront annulées"
              : "Les modifications des fichiers seront conservées"
          }
          onClick={() =>
            onRevertWorkspaceChangesChange(!revertWorkspaceChanges)
          }
        >
          <span className="rewind-preview__toggle-thumb" />
        </button>
        <span className="rewind-preview__detail">{detail}</span>
        <button
          type="button"
          className="rewind-preview__close"
          onClick={onClose}
          aria-label="Annuler le retour en arrière"
          title="Annuler"
        >
          <Icon icon="solar:close-circle-linear" width={14} height={14} />
        </button>
      </div>
      <div className="rewind-preview__changes">
        {changes.map((change) => (
          <FileChangeBlock key={change.relativePath} change={change} />
        ))}
      </div>
    </div>
  );
}

function fileChangesAfterHistoryIndex(
  history: ChatMessage[],
  historyIndex: number,
): FileChange[] {
  const changes: FileChange[] = [];
  for (const message of history.slice(historyIndex)) {
    for (const part of message.parts) {
      if (part.type !== "tool_result") continue;
      const raw = part.meta?.file_changes;
      if (!Array.isArray(raw)) continue;
      for (const change of raw) {
        if (isFileChange(change)) changes.push(change);
      }
    }
  }
  return changes;
}

function aggregateFileChanges(changes: FileChange[]): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const change of changes) {
    const existing = byPath.get(change.relativePath);
    const added = change.addedLines ?? countDiffLines(change, "added");
    const removed = change.removedLines ?? countDiffLines(change, "removed");
    if (!existing) {
      byPath.set(change.relativePath, {
        ...change,
        addedLines: added,
        removedLines: removed,
        lines: change.lines.slice(0, REWIND_DIFF_LINE_LIMIT),
        truncated:
          change.truncated || change.lines.length > REWIND_DIFF_LINE_LIMIT,
      });
      continue;
    }

    const nextLines = existing.lines.concat(
      change.lines.slice(
        0,
        Math.max(0, REWIND_DIFF_LINE_LIMIT - existing.lines.length),
      ),
    );
    byPath.set(change.relativePath, {
      ...existing,
      kind: existing.kind === change.kind ? existing.kind : "modified",
      binary: existing.binary || change.binary,
      addedLines: (existing.addedLines ?? 0) + added,
      removedLines: (existing.removedLines ?? 0) + removed,
      truncated:
        existing.truncated ||
        change.truncated ||
        existing.lines.length + change.lines.length > REWIND_DIFF_LINE_LIMIT,
      lines: nextLines,
    });
  }
  return Array.from(byPath.values());
}

function countDiffLines(change: FileChange, kind: "added" | "removed"): number {
  return change.lines.reduce(
    (count, line) => count + (line.kind === kind ? 1 : 0),
    0,
  );
}

function isFileChange(value: unknown): value is FileChange {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<FileChange>;
  return (
    typeof record.relativePath === "string" &&
    (record.kind === "added" ||
      record.kind === "modified" ||
      record.kind === "deleted") &&
    typeof record.binary === "boolean" &&
    Array.isArray(record.lines)
  );
}

type TeamTaskCompletionSnapshot = {
  status: string;
  updatedAtMs?: number;
  sourceOrder: number;
};

function buildTeamCompletionByTeam(blocks: ChatBlock[]): Record<string, boolean> {
  const byTeam = new Map<string, Map<string, TeamTaskCompletionSnapshot>>();
  for (const [sourceOrder, block] of blocks.entries()) {
    if (block.kind !== "tool" || block.status === "error") continue;
    const team = block.meta?.team;
    if (!team || typeof team !== "object" || Array.isArray(team)) continue;
    const record = team as Record<string, unknown>;
    const teamName = typeof record.name === "string" ? record.name.trim() : "";
    const rawTasks = Array.isArray(record.tasks) ? record.tasks : [];
    if (!teamName || rawTasks.length === 0) continue;
    const tasks = byTeam.get(teamName) ?? new Map<string, TeamTaskCompletionSnapshot>();
    byTeam.set(teamName, tasks);
    for (const raw of rawTasks) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const task = raw as Record<string, unknown>;
      const id =
        typeof task.id === "number" || typeof task.id === "string"
          ? String(task.id)
          : "";
      const status = typeof task.status === "string" ? task.status.trim() : "";
      if (!id || !status) continue;
      const incoming = {
        status,
        updatedAtMs: numberFromUnknown(task.updatedAtMs),
        sourceOrder,
      };
      const current = tasks.get(id);
      if (!current || shouldReplaceCompletionSnapshot(current, incoming)) {
        tasks.set(id, incoming);
      }
    }
  }
  return Object.fromEntries(
    Array.from(byTeam.entries()).map(([teamName, tasks]) => [
      teamName,
      tasks.size > 0 &&
        Array.from(tasks.values()).every((task) => task.status === "completed"),
    ]),
  );
}

function shouldReplaceCompletionSnapshot(
  current: TeamTaskCompletionSnapshot,
  incoming: TeamTaskCompletionSnapshot,
): boolean {
  if (incoming.updatedAtMs !== undefined && current.updatedAtMs !== undefined) {
    return incoming.updatedAtMs >= current.updatedAtMs;
  }
  if (incoming.updatedAtMs !== undefined) return true;
  if (current.updatedAtMs !== undefined) return false;
  return incoming.sourceOrder >= current.sourceOrder;
}

function numberFromUnknown(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function buildTeamAgentRoster(
  blocks: ChatBlock[],
  subAgentViews: Map<string, SubAgentViewRecord>,
): TeamAgentRosterItem[] {
  const byAgent = new Map<string, TeamAgentRosterItem>();

  const put = (record: SubAgentViewRecord, task?: string, status?: TeamAgentRosterItem["status"]) => {
    const key = subAgentRosterKey(record);
    const existing = byAgent.get(key);
    const nextStatus = status ?? statusFromSubAgentView(record.view);
    const color = fallbackAgentColor(record.agentId ?? record.name ?? record.id);
    const next: TeamAgentRosterItem = {
      ...record,
      color,
      task: task || existing?.task,
      status: mergeAgentStatus(existing?.status, nextStatus),
    };
    if (!existing) {
      byAgent.set(key, { ...next, title: next.title || subAgentToolTitle(undefined, next.name) });
      return;
    }
    const shouldReplace =
      nextStatus === "running" ||
      existing.status !== "running" ||
      record.view.blocks.length >= existing.view.blocks.length;
    byAgent.set(key, {
      ...(shouldReplace ? next : existing),
      id: shouldReplace ? next.id : existing.id,
      agentId: existing.agentId ?? next.agentId,
      model: next.model ?? existing.model,
      history: next.history ?? existing.history,
      task: next.task ?? existing.task,
      color,
      status: mergeAgentStatus(existing.status, nextStatus),
      title: next.title || existing.title,
    });
  };

  for (const record of subAgentViews.values()) {
    put(record);
  }

  for (const block of blocks) {
    if (block.kind !== "tool" || !isSubAgentToolName(block.name)) continue;
    const record = recordFromSubAgentToolBlock(block);
    if (!record) continue;
    put(record, subAgentTaskFromToolBlock(block), statusFromToolBlock(block));
  }

  const sorted = Array.from(byAgent.values()).sort((left, right) => {
    if (left.status === "running" && right.status !== "running") return -1;
    if (right.status === "running" && left.status !== "running") return 1;
    return orderKey(left).localeCompare(orderKey(right));
  });
  return assignUniqueTeamAgentColors(sorted);
}

function filterActiveTeamAgentRoster(
  agents: TeamAgentRosterItem[],
  activeTeamNames: ReadonlySet<string>,
): TeamAgentRosterItem[] {
  if (activeTeamNames.size === 0) return [];
  return agents.filter((agent) => {
    const teamName = teamNameFromAgentId(agent.agentId);
    return teamName ? activeTeamNames.has(teamName) : false;
  });
}

type OwnedTaskState = {
  owned: number;
  open: number;
};

type LatestOwnedTaskSnapshot = TeamTaskCompletionSnapshot & {
  owner?: string;
  teamName: string;
};

function markFinishedTeamAgents(
  agents: TeamAgentRosterItem[],
  blocks: ChatBlock[],
): TeamAgentRosterItem[] {
  const taskStateByAgent = buildOwnedTaskStateByAgent(blocks);
  return agents.map((agent) => {
    if (agent.status !== "idle") return agent;
    const teamName = teamNameFromAgentId(agent.agentId);
    if (!teamName) return agent;
    const taskState = taskStateByAgent.get(teamAgentTaskStateKey(teamName, agent.name));
    if (!taskState || taskState.owned === 0 || taskState.open > 0) return agent;
    return { ...agent, status: "finished" };
  });
}

function buildOwnedTaskStateByAgent(blocks: ChatBlock[]): Map<string, OwnedTaskState> {
  const latestByTask = new Map<string, LatestOwnedTaskSnapshot>();
  for (const [sourceOrder, block] of blocks.entries()) {
    if (block.kind !== "tool" || block.status === "error") continue;
    const team = block.meta?.team;
    if (!team || typeof team !== "object" || Array.isArray(team)) continue;
    const record = team as Record<string, unknown>;
    const teamName = typeof record.name === "string" ? record.name.trim() : "";
    const rawTasks = Array.isArray(record.tasks) ? record.tasks : [];
    if (!teamName || rawTasks.length === 0) continue;
    for (const raw of rawTasks) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const task = raw as Record<string, unknown>;
      const id =
        typeof task.id === "number" || typeof task.id === "string"
          ? String(task.id)
          : "";
      const status = typeof task.status === "string" ? task.status.trim() : "";
      if (!id || !status) continue;
      const incoming: LatestOwnedTaskSnapshot = {
        teamName,
        owner: typeof task.owner === "string" ? task.owner.trim() : undefined,
        status,
        updatedAtMs: numberFromUnknown(task.updatedAtMs),
        sourceOrder,
      };
      const key = `${teamName}:${id}`;
      const current = latestByTask.get(key);
      if (!current || shouldReplaceCompletionSnapshot(current, incoming)) {
        latestByTask.set(key, incoming);
      }
    }
  }

  const stateByAgent = new Map<string, OwnedTaskState>();
  for (const task of latestByTask.values()) {
    if (!task.owner) continue;
    const key = teamAgentTaskStateKey(task.teamName, task.owner);
    const state = stateByAgent.get(key) ?? { owned: 0, open: 0 };
    state.owned += 1;
    if (task.status !== "completed") state.open += 1;
    stateByAgent.set(key, state);
  }
  return stateByAgent;
}

function teamAgentTaskStateKey(teamName: string, agentName: string): string {
  return `${teamName.trim().toLowerCase()}:${agentName
    .trim()
    .replace(/^@/, "")
    .toLowerCase()}`;
}

function teamNameFromAgentId(agentId?: string): string | undefined {
  const at = agentId?.lastIndexOf("@") ?? -1;
  if (at < 0) return undefined;
  return agentId?.slice(at + 1).trim() || undefined;
}

function recordFromSubAgentToolBlock(
  block: Extract<ChatBlock, { kind: "tool" }>,
): SubAgentViewRecord | null {
  const subAgent = block.subAgent;
  const name = subAgentNameFromToolBlock(block);
  if (!name) return null;
  const initialMessage = subAgentInitialMessageFromToolBlock(block);
  const baseView: ChatViewState = subAgent?.history
    ? initialSubAgentViewFromHistory(subAgent.history)
    : {
        blocks: [],
        status: block.status === "running" ? "streaming" : "idle",
        streamPhase: block.status === "running" ? "waiting" : "idle",
        lastError: block.status === "error" ? block.output ?? "Erreur de l'agent" : null,
        turnStartedAtMs: null,
      };
  return {
    id: subAgentViewId(block.id, subAgent?.agentId),
    agentId: subAgent?.agentId,
    name,
    title: subAgentToolTitle(block.summary, name),
    model: subAgent?.model,
    history: subAgent?.history,
    view: appendQueuedMessagesToView(
      seedInitialSubAgentMessage(baseView, block.id, initialMessage),
      subAgent?.queuedMessages,
      name,
    ),
  };
}

function subAgentNameFromToolBlock(
  block: Extract<ChatBlock, { kind: "tool" }>,
): string | null {
  const input = parseJsonRecord(block.argsPretty) ?? parseJsonRecord(block.argsRaw);
  if (isToolName(block.name, "agent")) {
    const fromArgs = typeof input?.name === "string" ? input.name.trim() : "";
    if (fromArgs) return fromArgs;
  }
  return (
    subAgentNameFromSummary(block.summary) ||
    block.subAgent?.name ||
    (block.name.startsWith("subagent_") ? "Sous-agent" : null)
  );
}

function subAgentTaskFromToolBlock(
  block: Extract<ChatBlock, { kind: "tool" }>,
): string | undefined {
  const input = parseJsonRecord(block.argsPretty) ?? parseJsonRecord(block.argsRaw);
  const value =
    typeof input?.description === "string" && input.description.trim()
      ? input.description
      : typeof input?.prompt === "string" && input.prompt.trim()
        ? input.prompt
        : typeof input?.task === "string"
          ? input.task
          : "";
  return value.trim() || undefined;
}

function subAgentRosterKey(record: SubAgentViewRecord): string {
  if (record.agentId) return `id:${record.agentId}`;
  return `name:${record.name.trim().toLowerCase() || record.id}`;
}

function orderKey(record: SubAgentViewRecord): string {
  return `${record.name.toLowerCase()}-${record.id}`;
}

function statusFromToolBlock(
  block: Extract<ChatBlock, { kind: "tool" }>,
): TeamAgentRosterItem["status"] {
  if (block.status === "running") return "running";
  if (block.status === "error") return "error";
  return "idle";
}

function statusFromSubAgentView(view: ChatViewState): TeamAgentRosterItem["status"] {
  if (view.status === "streaming") return "running";
  if (view.status === "stopped") return view.lastError ? "error" : "stopped";
  if (view.lastError) return "error";
  return "idle";
}

function mergeAgentStatus(
  current: TeamAgentRosterItem["status"] | undefined,
  next: TeamAgentRosterItem["status"],
): TeamAgentRosterItem["status"] {
  if (current === "running" || next === "running") return "running";
  if (current === "error" || next === "error") return "error";
  if (current === "stopped" || next === "stopped") return "stopped";
  if (current === "finished" || next === "finished") return "finished";
  return "idle";
}

function isSubAgentToolName(name: string): boolean {
  return name.startsWith("subagent_") || isToolName(name, "agent");
}

function isGenericSubAgentName(value: string): boolean {
  return /^(agent|sub-agent|sous-agent|teammate|équipier)$/i.test(value.trim());
}

const TEAM_AGENT_COLORS = [
  "#f72585",
  "#a3e635",
  "#60a5fa",
  "#5eead4",
  "#7bd88f",
  "#ffd166",
  "#b388ff",
  "#ff8a5b",
  "#f472b6",
  "#4cc9f0",
];

function assignUniqueTeamAgentColors(
  agents: TeamAgentRosterItem[],
): TeamAgentRosterItem[] {
  const byTeam = new Map<string, TeamAgentRosterItem[]>();
  for (const agent of agents) {
    const teamName = teamNameFromAgentId(agent.agentId);
    if (!teamName) continue;
    const teamAgents = byTeam.get(teamName) ?? [];
    teamAgents.push(agent);
    byTeam.set(teamName, teamAgents);
  }
  if (byTeam.size === 0) return agents;

  const colorByAgent = new Map<string, string>();
  for (const teamAgents of byTeam.values()) {
    const ordered = [...teamAgents].sort((left, right) =>
      teamColorOrderKey(left).localeCompare(teamColorOrderKey(right)),
    );
    ordered.forEach((agent, index) => {
      colorByAgent.set(subAgentRosterKey(agent), teamAgentColorAt(index));
    });
  }
  return agents.map((agent) => {
    const color = colorByAgent.get(subAgentRosterKey(agent));
    return color ? { ...agent, color } : agent;
  });
}

function teamColorOrderKey(agent: SubAgentViewRecord): string {
  return `${agent.name.trim().toLowerCase() || "agent"}-${
    agent.agentId ?? agent.id
  }`;
}

function teamAgentColorAt(index: number): string {
  if (index < TEAM_AGENT_COLORS.length) return TEAM_AGENT_COLORS[index];
  const hue = Math.round((index * 137.508) % 360);
  return `hsl(${hue} 82% 68%)`;
}

function fallbackAgentColor(value: string): string {
  let hash = 0;
  for (const char of value) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return TEAM_AGENT_COLORS[hash % TEAM_AGENT_COLORS.length];
}

function agentStatusLabel(status: TeamAgentRosterItem["status"]): string {
  switch (status) {
    case "running":
      return "En cours";
    case "error":
      return "Erreur";
    case "stopped":
      return "Arrêté";
    case "finished":
      return "Terminé";
    case "idle":
      return "En veille";
  }
}

function compactModelLabel(
  model: ModelRef,
  allModels: readonly ModelEntry[] = MODELS,
): string {
  const entry = modelEntryFromRef(model, allModels);
  return entry?.label ?? model.name;
}

function isTeamAgentId(agentId?: string): boolean {
  return !!agentId && agentId.includes("@");
}

function subAgentViewId(turnId: string, agentId?: string): string {
  return isTeamAgentId(agentId) ? `agent:${agentId}` : turnId;
}

function modelEntryFromRef(
  model: ModelRef,
  allModels: readonly ModelEntry[] = MODELS,
) {
  return (
    allModels.find((entry) => {
      const ref = modelRefFromId(entry.value);
      return ref.provider === model.provider && ref.name === model.name;
    }) ?? null
  );
}

function initialSubAgentViewFromHistory(history: ChatMessage[]): ChatViewState {
  return cleanSwarmUserMessages(initialStateFromHistory(history));
}

function cleanSwarmUserMessages(view: ChatViewState): ChatViewState {
  let changed = false;
  const blocks = view.blocks.map((block) => {
    if (block.kind !== "user-text") return block;
    const text = cleanSwarmInitialMessage(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? { ...view, blocks } : view;
}

function cleanSwarmInitialMessage(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(
    /^<agent_team_(kickoff|restart)\b[^>]*>\s*([\s\S]*?)\s*<\/agent_team_\1>$/,
  );
  if (!match) return text;
  return decodeXmlEntities(match[2] ?? "").trim();
}

function seedInitialSubAgentMessage(
  view: ChatViewState,
  id: string,
  initialMessage?: string,
): ChatViewState {
  const text = cleanSwarmInitialMessage(initialMessage ?? "").trim();
  if (!text) return view;
  if (hasTeamMessages(text)) {
    return appendTeamMessageTextToView(view, `subagent-message-${id}`, text);
  }
  const blockId = `subagent-task-${id}`;
  if (
    view.blocks.some(
      (block) =>
        block.kind === "user-text" &&
        (block.id === blockId || block.text.trim() === text),
    )
  ) {
    return view;
  }
  return {
    ...view,
    blocks: [
      ...view.blocks,
      {
        kind: "user-text",
        id: blockId,
        text,
        historyIndex: 0,
      },
    ],
  };
}

function applySubAgentEventToViews(
  current: Map<string, SubAgentViewRecord>,
  event: Extract<AgentEvent, { type: "sub_agent_event" }>,
): Map<string, SubAgentViewRecord> {
  const next = new Map(current);
  const recordId = subAgentViewId(event.id, event.agent_id);
  const existing = next.get(recordId);
  const baseView =
    existing?.view ??
    ({
      blocks: [],
      status: "idle",
      streamPhase: "idle",
      lastError: null,
      turnStartedAtMs: null,
    } satisfies ChatViewState);
  const name = event.agent_name || existing?.name || "Sous-agent";
  const title =
    event.agent_name || !existing || isGenericSubAgentName(existing.name)
      ? subAgentToolTitle(undefined, name)
      : existing.title;
  const baseViewWithTask = seedInitialSubAgentMessage(
    baseView,
    event.id,
    event.initial_message,
  );
  const view =
    event.event.type === "peer_message_received"
      ? appendPeerMessageToView(baseViewWithTask, event.event)
      : appendAgentSleptToView(
          applyEvent(baseViewWithTask, event.event),
          event.event,
          name,
          event.team_name ?? undefined,
        );
  next.set(recordId, {
    id: recordId,
    agentId: event.agent_id || existing?.agentId,
    name,
    title,
    model: event.model ?? existing?.model,
    history: existing?.history,
    view,
  });
  return next;
}

function subAgentEventMatchesActiveView(
  event: Extract<AgentEvent, { type: "sub_agent_event" }>,
  activeSubAgentId: string | null,
): boolean {
  if (!activeSubAgentId) return false;
  return activeSubAgentId === subAgentViewId(event.id, event.agent_id);
}

function subAgentInitialMessageFromToolBlock(
  block: Extract<ChatBlock, { kind: "tool" }>,
): string | undefined {
  const input = parseJsonRecord(block.argsPretty) ?? parseJsonRecord(block.argsRaw);
  if (isToolName(block.name, "agent")) {
    const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
    const description =
      typeof input?.description === "string" ? input.description.trim() : "";
    if (prompt && description) return `${description}\n\n${prompt}`;
    return prompt || description || undefined;
  }
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  if (prompt) return prompt;
  const legacyTask = typeof input?.task === "string" ? input.task.trim() : "";
  return legacyTask || undefined;
}

function parseJsonRecord(value?: string): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function updateActiveTeamNamesForEvent(
  current: Map<string, Set<string>>,
  conversationId: string,
  event: AgentEvent,
  viewBeforeEvent: ChatViewState,
): Map<string, Set<string>> {
  const change = activeTeamNameChange(event, viewBeforeEvent);
  if (!change) return current;
  return change.action === "add"
    ? addActiveTeamName(current, conversationId, change.teamName)
    : removeActiveTeamName(current, conversationId, change.teamName);
}

function activeTeamNameChange(
  event: AgentEvent,
  viewBeforeEvent: ChatViewState,
): { action: "add" | "remove"; teamName: string } | null {
  if (event.type !== "tool_finished") return null;
  const block = viewBeforeEvent.blocks.find(
    (candidate): candidate is Extract<ChatBlock, { kind: "tool" }> =>
      candidate.kind === "tool" && candidate.id === event.id,
  );
  const teamRunStatus = teamRunStatusFromMeta(event.meta);
  const isTeamStop = block ? isToolName(block.name, "team_stop") : false;
  const isTeamRunSpawn =
    !!block && isToolName(block.name, "team_run") && !teamRunAgentFromArgs(block.argsPretty ?? block.argsRaw);
  const teamName =
    teamNameFromMeta(event.meta) ??
    (isTeamRunSpawn || isTeamStop
      ? teamNameFromTeamRunArgs(block?.argsPretty ?? block?.argsRaw)
      : undefined);
  if (!teamName) return null;
  if (isTeamStop && !event.is_error) {
    return { action: "remove", teamName };
  }
  if (teamRunStatus && teamRunStatus !== "running") {
    return { action: "remove", teamName };
  }
  if (event.is_error && isTeamRunSpawn) {
    return { action: "remove", teamName };
  }
  if (teamRunStatus === "running" || (isTeamRunSpawn && !event.is_error)) {
    return { action: "add", teamName };
  }
  return null;
}

function addActiveTeamName(
  current: Map<string, Set<string>>,
  conversationId: string,
  teamName: string,
): Map<string, Set<string>> {
  const existing = current.get(conversationId);
  if (existing?.has(teamName)) return current;
  const next = new Map(current);
  const names = new Set(existing ?? []);
  names.add(teamName);
  next.set(conversationId, names);
  return next;
}

function removeActiveTeamName(
  current: Map<string, Set<string>>,
  conversationId: string,
  teamName?: string,
): Map<string, Set<string>> {
  const existing = current.get(conversationId);
  if (!existing) return current;
  const next = new Map(current);
  if (!teamName) {
    next.delete(conversationId);
    return next;
  }
  if (!existing.has(teamName)) return current;
  const names = new Set(existing);
  names.delete(teamName);
  if (names.size > 0) {
    next.set(conversationId, names);
  } else {
    next.delete(conversationId);
  }
  return next;
}

function teamRunStatusFromMeta(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const status = (meta as Record<string, unknown>).teamRunStatus;
  return typeof status === "string" ? status.trim() || undefined : undefined;
}

function teamNameFromMeta(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const team = (meta as Record<string, unknown>).team;
  if (!team || typeof team !== "object" || Array.isArray(team)) return undefined;
  const name = (team as Record<string, unknown>).name;
  return typeof name === "string" ? name.trim() || undefined : undefined;
}

function teamNameFromTeamRunArgs(args?: string): string | undefined {
  const input = parseJsonRecord(args);
  const teamName = input?.team_name;
  return typeof teamName === "string" ? teamName.trim() || undefined : undefined;
}

function teamRunAgentFromArgs(args?: string): string | undefined {
  const input = parseJsonRecord(args);
  const agent = input?.agent;
  return typeof agent === "string"
    ? agent.replace(/^@/, "").trim() || undefined
    : undefined;
}

function subAgentViewsFromHistory(
  history: ChatMessage[],
): Map<string, SubAgentViewRecord> {
  const next = new Map<string, SubAgentViewRecord>();
  for (const message of history) {
    if (message.role !== "user") continue;
    for (const part of message.parts) {
      if (part.type !== "tool_result") continue;
      for (const [id, record] of subAgentViewsFromToolMeta(
        part.tool_call_id,
        part.meta,
      )) {
        next.set(id, record);
      }
    }
  }
  return next;
}

function subAgentViewsFromToolMeta(
  id: string,
  meta: unknown,
): Map<string, SubAgentViewRecord> {
  const next = new Map<string, SubAgentViewRecord>();
  for (const subAgent of subAgentsFromMeta(id, meta)) {
    const baseView: ChatViewState = subAgent.history
      ? initialSubAgentViewFromHistory(subAgent.history)
      : {
          blocks: [],
          status: "idle",
          streamPhase: "idle",
          lastError: null,
          turnStartedAtMs: null,
        };
    next.set(subAgent.id, {
      id: subAgent.id,
      agentId: subAgent.agentId,
      name: subAgent.name,
      title: subAgentToolTitle(undefined, subAgent.name),
      model: subAgent.model,
      history: subAgent.history,
      view: appendQueuedMessagesToView(baseView, subAgent.queuedMessages, subAgent.name),
    });
  }
  return next;
}

function subAgentsFromMeta(
  id: string,
  meta: unknown,
): SubAgentBlock[] {
  const out: SubAgentBlock[] = [];
  const single = subAgentFromMeta(id, meta);
  if (single) out.push(single);
  if (meta && typeof meta === "object") {
    const rawList = (meta as Record<string, unknown>).subagents;
    if (Array.isArray(rawList)) {
      for (const raw of rawList) {
        if (!raw || typeof raw !== "object") continue;
        const record = raw as Record<string, unknown>;
        const agentId = typeof record.id === "string" ? record.id : undefined;
        const name = typeof record.name === "string" ? record.name : "Sous-agent";
        out.push({
          id: subAgentViewId(`${id}:${agentId ?? name}`, agentId),
          agentId,
          name,
          model:
            record.model && typeof record.model === "object"
              ? (record.model as ModelRef)
              : undefined,
          history: Array.isArray(record.history)
            ? (record.history as ChatMessage[])
            : undefined,
          queuedMessages: queuedMessagesFromRecord(record),
        });
      }
    }
  }
  const seen = new Set<string>();
  return out.filter((agent) => {
    const key = agent.agentId ?? agent.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeSubAgentViews(
  current: Map<string, SubAgentViewRecord>,
  stored: Map<string, SubAgentViewRecord>,
): Map<string, SubAgentViewRecord> {
  if (stored.size === 0) return current;
  const next = new Map(current);
  for (const [id, record] of stored) {
    const existing = next.get(id);
    next.set(id, existing ? mergeSubAgentView(existing, record) : record);
  }
  return next;
}

function mergeSubAgentView(
  existing: SubAgentViewRecord,
  stored: SubAgentViewRecord,
): SubAgentViewRecord {
  const useStoredView = shouldUseStoredSubAgentView(existing, stored);
  const primary = useStoredView ? stored : existing;
  const secondary = useStoredView ? existing : stored;
  return {
    ...primary,
    agentId: primary.agentId ?? secondary.agentId,
    model: primary.model ?? secondary.model,
    history: longerSubAgentHistory(primary.history, secondary.history),
    name: isGenericSubAgentName(primary.name) ? secondary.name : primary.name,
    title:
      isGenericSubAgentName(primary.name) || isGenericSubAgentTitle(primary.title)
        ? secondary.title || primary.title
        : primary.title,
  };
}

function shouldUseStoredSubAgentView(
  existing: SubAgentViewRecord,
  stored: SubAgentViewRecord,
): boolean {
  if (existing.view.status === "streaming" && stored.view.status !== "streaming") {
    return false;
  }

  const existingHistoryLength = existing.history?.length ?? 0;
  const storedHistoryLength = stored.history?.length ?? 0;
  if (storedHistoryLength !== existingHistoryLength) {
    return storedHistoryLength > existingHistoryLength;
  }

  const existingHasContent = hasRenderableSubAgentContent(existing.view);
  const storedHasContent = hasRenderableSubAgentContent(stored.view);
  if (storedHasContent !== existingHasContent) {
    return storedHasContent;
  }

  const existingBlockCount = existing.view.blocks.length;
  const storedBlockCount = stored.view.blocks.length;
  if (storedBlockCount !== existingBlockCount) {
    return storedBlockCount > existingBlockCount;
  }

  return existing.view.status !== "streaming";
}

function hasRenderableSubAgentContent(view: ChatViewState): boolean {
  return view.blocks.length > 0 || !!view.lastError;
}

function longerSubAgentHistory(
  left?: ChatMessage[],
  right?: ChatMessage[],
): ChatMessage[] | undefined {
  if (!left?.length) return right?.length ? right : left;
  if (!right?.length) return left;
  return right.length > left.length ? right : left;
}

function isGenericSubAgentTitle(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "agent" ||
    normalized === "sub-agent" ||
    normalized === "sous-agent" ||
    normalized === "agent · agent" ||
    normalized === "agent · sub-agent" ||
    normalized === "agent · sous-agent"
  );
}

function subAgentFromMeta(
  id: string,
  meta: unknown,
): SubAgentBlock | null {
  if (!meta || typeof meta !== "object") return null;
  const raw = (meta as Record<string, unknown>).subagent;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const agentId = typeof record.id === "string" ? record.id : undefined;
  return {
    id: subAgentViewId(id, agentId),
    agentId,
    name: typeof record.name === "string" ? record.name : "Sous-agent",
    model:
      record.model && typeof record.model === "object"
        ? (record.model as ModelRef)
        : undefined,
    history: Array.isArray(record.history)
      ? (record.history as ChatMessage[])
      : undefined,
    queuedMessages: queuedMessagesFromRecord(record),
  };
}

function subAgentNameFromSummary(summary?: string): string | null {
  if (!summary) return null;
  const parts = summary.split("·").map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2 && /^(sub|sous)-agent$/i.test(parts[0])) {
    return parts.slice(1).join(" · ");
  }
  if (parts.length >= 2 && /^agent$/i.test(parts[0])) {
    return parts[1]?.replace(/^@/, "") ?? null;
  }
  return null;
}

type TeamMessageItem = {
  id?: string;
  from?: string;
  to?: string;
  message: string;
};

function appendPeerMessageToView(
  view: ChatViewState,
  event: Extract<AgentEvent, { type: "peer_message_received" }>,
): ChatViewState {
  return appendTeamMessageTextToView(view, `peer-message-${event.id}`, formatTeamMessageXml({
    id: event.id,
    from: event.from,
    to: event.to ?? undefined,
    message: event.message,
  }));
}

function appendAgentSleptToView(
  view: ChatViewState,
  event: AgentEvent,
  agentName: string,
  teamName?: string,
): ChatViewState {
  if (event.type !== "agent_slept") return view;
  if (!teamName) return view;
  const trimmedName = agentName.trim() || "agent";
  const previous = view.blocks[view.blocks.length - 1];
  if (
    previous?.kind === "agent-status" &&
    previous.agentName === trimmedName &&
    previous.status === "slept"
  ) {
    return view;
  }
  return {
    ...view,
    blocks: [
      ...view.blocks,
      {
        kind: "agent-status",
        id: `agent-slept-${trimmedName}-${Date.now()}`,
        agentName: trimmedName,
        status: "slept",
        teamName,
      },
    ],
  };
}

function appendQueuedMessagesToView(
  view: ChatViewState,
  queuedMessages?: SubAgentBlock["queuedMessages"],
  recipient?: string,
): ChatViewState {
  if (!queuedMessages?.length) return view;
  return appendTeamMessageTextToView(
    view,
    "queued-peer-messages",
    queuedMessages
      .map((message) =>
        formatTeamMessageXml({
          ...message,
          to: message.to ?? recipient,
        }),
      )
      .join("\n\n"),
  );
}

function appendTeamMessageTextToView(
  view: ChatViewState,
  id: string,
  text: string,
): ChatViewState {
  const incoming = teamMessagesFromText(text);
  if (!incoming?.length) return view;

  const known = new Set<string>();
  for (const block of view.blocks) {
    if (block.kind !== "user-text") continue;
    for (const message of teamMessagesFromText(block.text) ?? []) {
      for (const key of teamMessageKeys(message)) known.add(key);
    }
  }

  const fresh: TeamMessageItem[] = [];
  for (const message of incoming) {
    const keys = teamMessageKeys(message);
    if (keys.some((key) => known.has(key))) continue;
    fresh.push(message);
    for (const key of keys) known.add(key);
  }
  if (fresh.length === 0) return view;

  return {
    ...view,
    blocks: [
      ...view.blocks,
      {
        kind: "user-text",
        id: fresh.length === 1 && fresh[0].id ? `${id}-${fresh[0].id}` : `${id}-${view.blocks.length}`,
        text: fresh.map(formatTeamMessageXml).join("\n\n"),
        historyIndex: 0,
      },
    ],
  };
}

function teamMessageFromSendMessageTool(
  block: Extract<ChatBlock, { kind: "tool" }>,
  activeAgentName?: string,
): TeamMessageItem | null {
  if (!isToolName(block.name, "send_message") || !activeAgentName?.trim()) return null;
  const input = parseJsonRecord(block.argsPretty) ?? parseJsonRecord(block.argsRaw);
  const message =
    typeof input?.message === "string" ? input.message.trim() : "";
  if (!message) return null;
  const to = typeof input?.to === "string" ? input.to.trim() : "";
  return {
    id: block.id,
    from: activeAgentName.trim(),
    to: to || undefined,
    message,
  };
}

function filterTeamMessagesForAgent(
  messages: TeamMessageItem[] | null,
  agentName?: string,
): TeamMessageItem[] {
  if (!messages?.length) return [];
  const agentKey = normalizedAgentName(agentName);
  if (!agentKey) return messages;
  return messages.filter((message) => teamMessageSentByAgent(message, agentKey));
}

function teamMessageSentByAgent(
  message: TeamMessageItem,
  agentKey: string,
): boolean {
  return normalizedAgentName(message.from) === agentKey;
}

function normalizedAgentName(value?: string): string {
  return value?.trim().replace(/^@/, "").toLowerCase() ?? "";
}

function TeamMessageStack({
  messages,
  onOpenFile,
}: {
  messages: TeamMessageItem[];
  onOpenFile: (path: string) => void;
}) {
  return (
    <div className="team-message-stack">
      {messages.map((message, index) => (
        <div className="team-message" key={message.id ?? `${message.from ?? "peer"}-${index}`}>
          <span className="team-message__icon">
            <Icon icon="solar:chat-round-dots-linear" width={14} height={14} />
          </span>
          <div className="team-message__body">
            <span className="team-message__meta">
              {teamMessageMeta(message)}
            </span>
            <div className="team-message__text">
              <Markdown text={message.message} onOpenFile={onOpenFile} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function teamMessageMeta(message: TeamMessageItem): string {
  const from = message.from?.trim();
  const to = message.to?.trim();
  const fromLabel = from ? `@${from.replace(/^@/, "")}` : "équipier";
  if (!to) return `Message de ${fromLabel}`;
  const toLabel =
    to === "*" ? "tous les agents" : `@${to.replace(/^@/, "")}`;
  return `Message ${fromLabel} -> ${toLabel}`;
}

function teamMessagesFromText(text: string): TeamMessageItem[] | null {
  if (!hasTeamMessages(text)) return null;
  const messages: TeamMessageItem[] = [];
  for (const match of text.matchAll(/<team_message\b([^>]*)>([\s\S]*?)<\/team_message>/g)) {
    const attrs = match[1] ?? "";
    const message = decodeXmlEntities(match[2].trim());
    if (!message) continue;
    messages.push({
      id: attrValue(attrs, "id"),
      from: attrValue(attrs, "from"),
      to: attrValue(attrs, "to"),
      message,
    });
  }
  for (const match of text.matchAll(/<teammate-message\b([^>]*)>([\s\S]*?)<\/teammate-message>/g)) {
    const attrs = match[1] ?? "";
    const message = decodeXmlEntities(match[2].trim());
    if (!message) continue;
    messages.push({
      id: attrValue(attrs, "id"),
      from: attrValue(attrs, "teammate_id") ?? attrValue(attrs, "from"),
      to: attrValue(attrs, "to"),
      message,
    });
  }
  return messages.length > 0 ? messages : null;
}

function hasTeamMessages(text: string): boolean {
  return text.includes("<team_message") || text.includes("<teammate-message");
}

function queuedMessagesFromRecord(
  record: Record<string, unknown>,
): SubAgentBlock["queuedMessages"] | undefined {
  const raw = record.queuedMessages;
  if (!Array.isArray(raw)) return undefined;
  const messages = raw
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const message = item as Record<string, unknown>;
      const text = typeof message.message === "string" ? message.message.trim() : "";
      if (!text) return null;
      return {
        id:
          typeof message.id === "string" || typeof message.id === "number"
            ? String(message.id)
            : undefined,
        from: typeof message.from === "string" ? message.from : undefined,
        to: typeof message.to === "string" ? message.to : undefined,
        message: text,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  return messages.length > 0 ? messages : undefined;
}

function attrValue(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`${name}="([^"]*)"`));
  return match ? decodeXmlEntities(match[1]).trim() : undefined;
}

function formatTeamMessageXml(message: TeamMessageItem): string {
  const from = message.from?.trim() || "teammate";
  const id = message.id?.trim();
  const to = message.to?.trim();
  const idAttr = id ? ` id="${escapeXmlAttr(id)}"` : "";
  const toAttr = to ? ` to="${escapeXmlAttr(to)}"` : "";
  return `<teammate-message${idAttr} teammate_id="${escapeXmlAttr(from)}"${toAttr}>\n${escapeXmlText(message.message)}\n</teammate-message>`;
}

function teamMessageKeys(message: TeamMessageItem): string[] {
  const fallback = [
    "team-msg",
    message.from?.trim().toLowerCase() ?? "",
    message.to?.trim().toLowerCase() ?? "",
    message.message.trim(),
  ].join(":");
  return message.id ? [`id:${message.id}`, fallback] : [fallback];
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlAttr(value: string): string {
  return escapeXmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function basename(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function isImagePath(name: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif)$/i.test(name);
}

function clipboardImageFiles(dataTransfer: DataTransfer): File[] {
  const fromItems: File[] = [];
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== "file") continue;
    if (item.type && !item.type.toLowerCase().startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file && clipboardImageMediaType(file)) fromItems.push(file);
  }
  if (fromItems.length > 0) return fromItems;

  return Array.from(dataTransfer.files).filter((file) =>
    Boolean(clipboardImageMediaType(file)),
  );
}

function clipboardImageMediaType(file: File): string | null {
  const normalized = file.type.split(";")[0]?.trim().toLowerCase();
  if (
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/gif" ||
    normalized === "image/webp"
  ) {
    return normalized;
  }
  if (normalized === "image/jpg") return "image/jpeg";

  if (/\.png$/i.test(file.name)) return "image/png";
  if (/\.jpe?g$/i.test(file.name)) return "image/jpeg";
  if (/\.gif$/i.test(file.name)) return "image/gif";
  if (/\.webp$/i.test(file.name)) return "image/webp";
  return null;
}

function pastedImageName(file: File, index: number, mediaType: string): string {
  if (file.name.trim()) return file.name;
  const suffix = index === 0 ? "" : `-${index + 1}`;
  return `pasted-image${suffix}.${extensionForImageMediaType(mediaType)}`;
}

function extensionForImageMediaType(mediaType: string): string {
  if (mediaType === "image/jpeg") return "jpg";
  if (mediaType === "image/gif") return "gif";
  if (mediaType === "image/webp") return "webp";
  return "png";
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error("Impossible de lire l'image collée"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

function attachmentOnlyMessage(attachments: AttachmentInput[]): string {
  if (attachments.length === 0) return "";
  const onlyImages = attachments.every((att) =>
    isImagePath(att.name ?? basename(att.path)),
  );
  if (attachments.length === 1) {
    return onlyImages
      ? "Please inspect the attached image."
      : "Please inspect the attached file.";
  }
  return onlyImages
    ? "Please inspect the attached images."
    : "Please inspect the attached files.";
}

function buildQueuedPrompt({
  id,
  text,
  attachments,
  model,
  thinking,
  mode,
  serviceTier,
  createdAtMs,
}: {
  id?: string;
  text: string;
  attachments: AttachmentInput[];
  model: ModelRef;
  thinking: ThinkingLevel;
  mode: AgentMode;
  serviceTier: ServiceTier | null;
  createdAtMs?: number;
}): QueuedPrompt {
  return {
    id: id ?? nextQueuedPromptId(),
    text,
    attachments: cloneAttachmentInputs(attachments),
    model: cloneModelRef(model),
    thinking,
    mode,
    serviceTier,
    createdAtMs: createdAtMs ?? Date.now(),
  };
}

function buildComposerDraft(
  text: string,
  attachments: Attachment[],
  inlineMentions: InlineMention[],
  editingQueuedPrompt: EditingQueuedPrompt | null,
): ComposerDraft {
  return {
    text,
    attachments: cloneComposerAttachments(attachments),
    inlineMentions: cloneInlineMentions(inlineMentions),
    editingQueuedPrompt,
  };
}

function cloneComposerAttachments(attachments: Attachment[]): Attachment[] {
  return attachments.map((attachment) => ({
    path: attachment.path,
    name: attachment.name,
    origin: attachment.origin,
  }));
}

function cloneInlineMentions(mentions: InlineMention[]): InlineMention[] {
  return mentions.map((mention) => ({
    path: mention.path,
    absolutePath: mention.absolutePath,
    name: mention.name,
  }));
}

function nextQueuedPromptId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `queue-${crypto.randomUUID()}`;
  }
  return `queue-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function updatePromptQueue(
  current: Map<string, QueuedPrompt[]>,
  conversationId: string,
  updater: (queue: QueuedPrompt[]) => QueuedPrompt[],
): Map<string, QueuedPrompt[]> {
  const existing = current.get(conversationId) ?? EMPTY_QUEUED_PROMPTS;
  const updated = updater(existing);
  const next = new Map(current);
  if (updated.length === 0) {
    next.delete(conversationId);
  } else {
    next.set(conversationId, updated);
  }
  return next;
}

function insertQueuedPrompt(
  queue: QueuedPrompt[],
  prompt: QueuedPrompt,
  index?: number,
): QueuedPrompt[] {
  const withoutExisting = queue.filter((item) => item.id !== prompt.id);
  const targetIndex =
    index === undefined
      ? withoutExisting.length
      : Math.min(Math.max(index, 0), withoutExisting.length);
  return [
    ...withoutExisting.slice(0, targetIndex),
    prompt,
    ...withoutExisting.slice(targetIndex),
  ];
}

function moveQueuedPrompt(
  queue: QueuedPrompt[],
  draggedId: string,
  targetId: string,
): QueuedPrompt[] {
  if (draggedId === targetId) return queue;
  const fromIndex = queue.findIndex((prompt) => prompt.id === draggedId);
  const targetIndex = queue.findIndex((prompt) => prompt.id === targetId);
  if (fromIndex < 0 || targetIndex < 0) return queue;
  const next = queue.slice();
  const [dragged] = next.splice(fromIndex, 1);
  if (!dragged) return queue;
  const targetAfterRemoval = next.findIndex((prompt) => prompt.id === targetId);
  const insertIndex =
    fromIndex < targetIndex ? targetAfterRemoval + 1 : targetAfterRemoval;
  next.splice(Math.max(0, insertIndex), 0, dragged);
  return next;
}

function cloneAttachmentInputs(
  attachments: AttachmentInput[],
): AttachmentInput[] {
  return attachments.map((attachment) => ({
    path: attachment.path,
    name: attachment.name,
  }));
}

function cloneModelRef(model: ModelRef): ModelRef {
  return {
    provider: model.provider,
    name: model.name,
    effort: model.effort,
  };
}

function composerAttachmentsFromQueue(
  attachments: AttachmentInput[],
): Attachment[] {
  return attachments.map((attachment) => ({
    path: attachment.path,
    name: attachment.name ?? basename(attachment.path),
    origin: "manual",
  }));
}

function userAttachmentsFromQueue(
  attachments: AttachmentInput[],
): { path: string; name: string }[] {
  return attachments.map((attachment) => ({
    path: attachment.path,
    name: attachment.name ?? basename(attachment.path),
  }));
}

type QuestionToolBlock = Extract<ChatBlock, { kind: "tool" }>;

type RenderItem =
  | { kind: "block"; block: ChatBlock }
  | { kind: "questionnaire"; id: string; question: QuestionToolBlock };

function renderItemsFromBlocks(blocks: ChatBlock[]): RenderItem[] {
  return blocks.flatMap((block): RenderItem[] => {
    if (block.kind === "tool" && block.hidden) return [];
    if (
      block.kind === "tool" &&
      isToolName(block.name, "question") &&
      (block.status === "running" || block.status === "done")
    ) {
      return [{
        kind: "questionnaire",
        id: `qs-${block.id}`,
        question: block,
      }];
    }
    return [{ kind: "block", block }];
  });
}

function toQuestionItem(block: QuestionToolBlock): QuestionItem {
  return {
    id: block.id,
    argsPretty: block.argsPretty,
    status: block.status,
    isError: block.isError,
    answered: block.answered,
    answer: block.answer,
    summary: block.summary,
  };
}

// Liste des messages : mémoïsée (la frappe ne la redessine pas) et limitée aux derniers
// messages montés ; « Afficher les messages précédents » en ajoute TRANCHE_MESSAGES.
const ChatBlocks = memo(function ChatBlocks({
  blocks,
  loinDeLaFin,
  onPreviewImage,
  onRewindMessage,
  rewindDisabled,
  rewriteHistoryIndex,
  onOpenFile,
  onAnswerQuestion,
  answerQuestionDisabled,
  allowStopQuestions,
  onPlanKeepUpdating,
  onPlanImplement,
  onPlanImplementWithSwarm,
  onPlanImplementFresh,
  onPlanImplementFreshWithSwarm,
  planActionDisabled,
  agentTeamsEnabled,
  onOpenSubAgent,
  onStopAgentSwarm,
  teamAgents,
  teamCompletionByTeam,
  activeTeamNames,
  activeAgentName,
}: {
  blocks: ChatBlock[];
  /** L'utilisateur lit plus haut : le début est gelé (rien ne disparaît au-dessus). */
  loinDeLaFin: boolean;
  onPreviewImage: (path: string) => void;
  onRewindMessage: (block: Extract<ChatBlock, { kind: "user-text" }>) => void;
  rewindDisabled: boolean;
  rewriteHistoryIndex: number | null;
  onOpenFile: (path: string) => void;
  onAnswerQuestion: (
    toolCallId: string,
    answers: QuestionAnswer[],
    options?: { stopQuestions?: boolean },
  ) => void | Promise<void>;
  answerQuestionDisabled: boolean;
  allowStopQuestions: boolean;
  onPlanKeepUpdating: (plan: PlanArtifact) => void;
  onPlanImplement: (plan: PlanArtifact) => void;
  onPlanImplementWithSwarm: (plan: PlanArtifact) => void;
  onPlanImplementFresh: (plan: PlanArtifact) => void;
  onPlanImplementFreshWithSwarm: (plan: PlanArtifact) => void;
  planActionDisabled: boolean;
  agentTeamsEnabled: boolean;
  onOpenSubAgent: (block: Extract<ChatBlock, { kind: "tool" }>) => void;
  onStopAgentSwarm?: (teamName?: string) => void | Promise<void>;
  teamAgents?: ToolCardTeamAgent[];
  teamCompletionByTeam?: Record<string, boolean>;
  activeTeamNames?: ReadonlySet<string>;
  activeAgentName?: string;
}) {
  const deferred = useDeferredValue(blocks);
  const items = useMemo(() => renderItemsFromBlocks(deferred), [deferred]);
  // null : on suit la fin (les TRANCHE_MESSAGES derniers) ; sinon premier élément monté.
  const [depuis, setDepuis] = useState<number | null>(null);
  const debut = debutAffiche(items.length, depuis);
  const debutRef = useRef(debut);
  debutRef.current = debut;
  useEffect(() => {
    setDepuis(loinDeLaFin ? (d) => d ?? debutRef.current : null);
  }, [loinDeLaFin]);
  const boutonRef = useRef<HTMLButtonElement | null>(null);
  const ancreRef = useRef<{ el: Element; haut: number } | null>(null);
  const afficherPrecedents = useCallback(() => {
    const premier = boutonRef.current?.nextElementSibling;
    ancreRef.current = premier ? { el: premier, haut: premier.getBoundingClientRect().top } : null;
    setDepuis(Math.max(0, debutRef.current - TRANCHE_MESSAGES));
  }, []);
  // Messages ajoutés au-dessus : le message qui était en haut reste à sa place à l'écran.
  useLayoutEffect(() => {
    const ancre = ancreRef.current;
    ancreRef.current = null;
    if (!ancre || !ancre.el.isConnected) return;
    const corps = ancre.el.closest(".chat-body");
    const ecart = ancre.el.getBoundingClientRect().top - ancre.haut;
    if (corps && ecart) corps.scrollTop += ecart;
  }, [debut]);
  return (
    <>
      {debut > 0 ? (
        <button
          ref={boutonRef}
          type="button"
          className="chat-precedents"
          data-testid="chat-messages-precedents"
          onClick={afficherPrecedents}
          title={`${debut} élément${debut > 1 ? "s" : ""} plus ancien${debut > 1 ? "s" : ""} dans cette conversation`}
        >
          <Icon icon="solar:alt-arrow-up-linear" width={13} height={13} />
          <span>Afficher les messages précédents</span>
        </button>
      ) : null}
      {items.slice(debut).map((item, position) => {
        const index = debut + position;
        if (item.kind === "questionnaire") {
          return (
            <div
              className="msg"
              data-role="assistant"
              key={item.id + ":" + index}
            >
              <Questionnaire
                questions={[toQuestionItem(item.question)]}
                onAnswerQuestion={onAnswerQuestion}
                disabled={answerQuestionDisabled}
                allowStopQuestions={allowStopQuestions}
              />
            </div>
          );
        }
        return (
          <BlockView
            key={item.block.id + ":" + index}
            block={item.block}
            onPreviewImage={onPreviewImage}
            onRewindMessage={onRewindMessage}
            rewindDisabled={rewindDisabled}
            rewriteHistoryIndex={rewriteHistoryIndex}
            onOpenFile={onOpenFile}
            onPlanKeepUpdating={onPlanKeepUpdating}
            onPlanImplement={onPlanImplement}
            onPlanImplementWithSwarm={onPlanImplementWithSwarm}
            onPlanImplementFresh={onPlanImplementFresh}
            onPlanImplementFreshWithSwarm={onPlanImplementFreshWithSwarm}
            planActionDisabled={planActionDisabled}
            agentTeamsEnabled={agentTeamsEnabled}
            onOpenSubAgent={onOpenSubAgent}
            onStopAgentSwarm={onStopAgentSwarm}
            teamAgents={teamAgents}
            teamCompletionByTeam={teamCompletionByTeam}
            activeTeamNames={activeTeamNames}
            activeAgentName={activeAgentName}
          />
        );
      })}
    </>
  );
});

// Message mémoïsé : seuls les messages modifiés (bloc en cours d'écriture) sont redessinés.
const BlockView = memo(function BlockView({
  block,
  onPreviewImage,
  onRewindMessage,
  rewindDisabled,
  rewriteHistoryIndex,
  onOpenFile,
  onPlanKeepUpdating,
  onPlanImplement,
  onPlanImplementWithSwarm,
  onPlanImplementFresh,
  onPlanImplementFreshWithSwarm,
  planActionDisabled,
  agentTeamsEnabled,
  onOpenSubAgent,
  onStopAgentSwarm,
  teamAgents,
  teamCompletionByTeam,
  activeTeamNames,
  activeAgentName,
}: {
  block: ChatBlock;
  onPreviewImage: (path: string) => void;
  onRewindMessage: (block: Extract<ChatBlock, { kind: "user-text" }>) => void;
  rewindDisabled: boolean;
  rewriteHistoryIndex: number | null;
  onOpenFile: (path: string) => void;
  onPlanKeepUpdating: (plan: PlanArtifact) => void;
  onPlanImplement: (plan: PlanArtifact) => void;
  onPlanImplementWithSwarm: (plan: PlanArtifact) => void;
  onPlanImplementFresh: (plan: PlanArtifact) => void;
  onPlanImplementFreshWithSwarm: (plan: PlanArtifact) => void;
  planActionDisabled: boolean;
  agentTeamsEnabled: boolean;
  onOpenSubAgent: (block: Extract<ChatBlock, { kind: "tool" }>) => void;
  onStopAgentSwarm?: (teamName?: string) => void | Promise<void>;
  teamAgents?: ToolCardTeamAgent[];
  teamCompletionByTeam?: Record<string, boolean>;
  activeTeamNames?: ReadonlySet<string>;
  activeAgentName?: string;
}) {
  switch (block.kind) {
    case "user-text":
      const teamMessages = teamMessagesFromText(block.text);
      const visibleTeamMessages = filterTeamMessagesForAgent(
        teamMessages,
        activeAgentName,
      );
      if (teamMessages && visibleTeamMessages.length === 0) return null;
      return (
        <div className="msg" data-role="user">
          <div
            className="msg__body user-text"
            data-rewindable={rewindDisabled ? "false" : "true"}
            data-rewriting={
              rewriteHistoryIndex !== null &&
              rewriteHistoryIndex === block.historyIndex
                ? "true"
                : "false"
            }
            role={rewindDisabled ? undefined : "button"}
            tabIndex={rewindDisabled ? undefined : 0}
            title={rewindDisabled ? undefined : "Cliquer pour modifier à partir d'ici"}
            aria-label={rewindDisabled ? undefined : "Modifier à partir de ce message"}
            onClick={rewindDisabled ? undefined : () => onRewindMessage(block)}
            onKeyDown={
              rewindDisabled
                ? undefined
                : (event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onRewindMessage(block);
                  }
            }
          >
            {teamMessages ? (
              <TeamMessageStack
                messages={visibleTeamMessages}
                onOpenFile={onOpenFile}
              />
            ) : (
              <TexteUtilisateur text={block.text} onOpenFile={onOpenFile} />
            )}
          </div>
          {block.attachments && block.attachments.length > 0 && (
            <div className="msg-attachments">
              {block.attachments.map((att) => {
                const image = isImagePath(att.name);
                return image ? (
                  <button
                    key={att.path}
                    type="button"
                    className="msg-attachment-img"
                    onClick={() => onPreviewImage(att.path)}
                    title={att.name}
                  >
                    <img src={convertFileSrc(att.path)} alt={att.name} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="msg-attachment-file"
                    key={att.path}
                    title={att.path}
                    onClick={() => onOpenFile(att.path)}
                  >
                    <Icon
                      icon={fileIcon(att.name)}
                      width={14}
                      height={14}
                    />
                    <span>{att.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    case "assistant-text":
      return (
        <div className="msg" data-role="assistant">
          <div className="msg__body">
            <Markdown text={block.text} onOpenFile={onOpenFile} />
          </div>
        </div>
      );
    case "compaction-summary":
      return (
        <div className="msg" data-role="user">
          <CompactionSummaryBlock
            text={block.text}
            streaming={block.streaming}
            onOpenFile={onOpenFile}
          />
        </div>
      );
    case "compaction-marker":
      return (
        <div className="msg" data-role="assistant">
          <div className="compaction-marker">
            <Icon icon="solar:archive-check-linear" width={13} height={13} />
            <span>Conversation compactée</span>
            {formatCompactionMarkerTime(block.compactedAtMs) ? (
              <span className="compaction-marker__time">
                {formatCompactionMarkerTime(block.compactedAtMs)}
              </span>
            ) : null}
          </div>
        </div>
      );
    case "plan":
      return (
        <div className="msg" data-role="assistant">
          <PlanCard
            artifact={block.artifact}
            disabled={planActionDisabled}
            agentTeamsEnabled={agentTeamsEnabled}
            onOpenFile={onOpenFile}
            onKeepUpdating={onPlanKeepUpdating}
            onImplement={onPlanImplement}
            onImplementWithSwarm={onPlanImplementWithSwarm}
            onImplementFresh={onPlanImplementFresh}
            onImplementFreshWithSwarm={onPlanImplementFreshWithSwarm}
          />
        </div>
      );
    case "plan-writing":
      return (
        <div className="msg" data-role="assistant">
          <div className="plan-writing-card">
            <div className="plan-writing-card__head">
              <span className="tool-card__spinner" />
              <span className="plan-writing-card__title">{block.label}</span>
            </div>
            {block.text.trim() ? (
              <div className="plan-writing-card__body">
                <Markdown text={block.text} onOpenFile={onOpenFile} />
              </div>
            ) : null}
          </div>
        </div>
      );
    case "thinking":
      return (
        <div className="msg" data-role="assistant">
          <AIThinkingBlock
            content={block.text}
            isStreaming={block.streaming}
            durationMs={block.durationMs}
            onOpenFile={onOpenFile}
          />
        </div>
      );
    case "tool":
      if (
        !block.isError &&
        ["todo_list", "task_create", "task_list", "task_update"].includes(
          canonicalToolName(block.name),
        )
      ) {
        return null;
      }
      const preparingQuestion =
        isToolName(block.name, "question") && block.status === "running";
      const sentTeamMessage = teamMessageFromSendMessageTool(
        block,
        activeAgentName,
      );
      if (sentTeamMessage && !block.isError && block.status !== "running") {
        return (
          <div className="msg" data-role="assistant">
            <div className="msg__body user-text">
              <TeamMessageStack
                messages={[sentTeamMessage]}
                onOpenFile={onOpenFile}
              />
            </div>
          </div>
        );
      }
      return (
        <div className="msg" data-role="assistant">
          <ToolCard
            name={block.name}
            status={block.status}
            summary={preparingQuestion ? "Préparation de la question" : block.summary}
            argsPretty={preparingQuestion ? undefined : block.argsPretty}
            output={preparingQuestion ? undefined : block.output}
            isError={block.isError}
            cleaned={block.cleaned}
            fileChanges={block.fileChanges}
            liveFileChange={block.liveFileChange}
            images={block.images}
            meta={block.meta}
            onOpenFile={onOpenFile}
            onStopTeam={
              isToolName(block.name, "team_run") ? onStopAgentSwarm : undefined
            }
            teamAgents={teamAgents}
            teamCompletionByTeam={teamCompletionByTeam}
            activeTeamNames={activeTeamNames}
            onOpenSubAgent={
              isSubAgentToolName(block.name)
                ? () => onOpenSubAgent(block)
                : undefined
            }
            subAgentName={block.subAgent?.name}
          />
        </div>
      );
    case "turn-duration":
      return (
        <div className="msg" data-role="assistant">
          <div className="turn-duration">
            <Icon icon="solar:clock-circle-linear" width={13} height={13} />
            <span>Travail : {formatTurnDuration(block.durationMs)}</span>
          </div>
        </div>
      );
    // bascule — fournisseur en panne, suite chez un secours : bulle discrète.
    case "bascule":
      return (
        <div className="msg" data-role="assistant">
          <div className="axe-reveil" data-kind="bascule" title="Bascule de fournisseur (Réglages > Fournisseurs)">
            <Icon icon="solar:transfer-horizontal-linear" width={12} height={12} />
            <span>{texteBascule(block.de, block.vers)}</span>
          </div>
        </div>
      );
    // commandes — réveil /heartbeat : bulle discrète avec l'heure.
    case "wake":
      return (
        <div className="msg" data-role="assistant">
          <div
            className="axe-reveil"
            data-kind={estReveilGuet(block.message) ? "guet" : undefined}
            title={estReveilGuet(block.message) ? "Réveil d'un guet : la tâche guettée est finie" : "Message du réveil périodique injecté dans la session"}
          >
            <Icon icon={estReveilGuet(block.message) ? "solar:eye-scan-linear" : "solar:heart-pulse-linear"} width={12} height={12} />
            <span>{texteReveil(block.message, block.atMs)}</span>
          </div>
        </div>
      );
    // goal165 — relance automatique de l'objectif : bulle discrète avec l'heure.
    case "goal-continue":
      return (
        <div className="msg" data-role="assistant">
          <div className="axe-reveil" data-kind="goal" title={block.message}>
            <Icon icon="solar:target-linear" width={12} height={12} />
            <span>{`objectif\u00a0: poursuite automatique${block.atMs ? ` · ${formatHeure(block.atMs)}` : ""}`}</span>
          </div>
        </div>
      );
    // Mode sans fin : relance automatique, bulle discrète avec son numéro et l'heure.
    case "nonstop-continue":
      return (
        <div className="msg" data-role="assistant">
          <div className="axe-reveil" data-kind="sans-fin" title={block.message}>
            <Icon icon="solar:infinity-linear" width={12} height={12} />
            <span>{texteRelanceSansFin(block.n, block.atMs)}</span>
          </div>
        </div>
      );
    case "agent-status":
      return (
        <div className="msg" data-role="assistant">
          <div className="agent-status-line">
            <span className="agent-status-line__name">@{block.agentName}</span>
            <span className="agent-status-line__text">{block.status}</span>
          </div>
        </div>
      );
  }
});

// commandes — identifiant du dernier réveil affiché (fait clignoter l'icône heartbeat).
function dernierReveilId(blocks: ChatBlock[]): string | null {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].kind === "wake") return blocks[i].id;
  }
  return null;
}

type PlanImplementMode = "continue" | "fresh";

function PlanSwarmGlyph() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx="5" cy="5" r="2" />
      <circle cx="12" cy="5" r="2" />
      <circle cx="19" cy="5" r="2" />
      <circle cx="12" cy="19" r="2" />
      <path d="M5 7 L5 12 L19 12 L19 7" />
      <path d="M12 7 L12 17" />
    </svg>
  );
}

function PlanCard({
  artifact,
  disabled,
  agentTeamsEnabled,
  onOpenFile,
  onKeepUpdating,
  onImplement,
  onImplementWithSwarm,
  onImplementFresh,
  onImplementFreshWithSwarm,
}: {
  artifact: PlanArtifact;
  disabled: boolean;
  agentTeamsEnabled: boolean;
  onOpenFile: (path: string) => void;
  onKeepUpdating: (plan: PlanArtifact) => void;
  onImplement: (plan: PlanArtifact) => void;
  onImplementWithSwarm: (plan: PlanArtifact) => void;
  onImplementFresh: (plan: PlanArtifact) => void;
  onImplementFreshWithSwarm: (plan: PlanArtifact) => void;
}) {
  const [step, setStep] = useState<"choose" | "runner">("choose");
  const [implementMode, setImplementMode] =
    useState<PlanImplementMode>("continue");

  const startImplement = (mode: PlanImplementMode) => {
    if (disabled) return;
    setImplementMode(mode);
    setStep("runner");
  };

  const launchNormal = () => {
    if (disabled) return;
    if (implementMode === "continue") onImplement(artifact);
    else onImplementFresh(artifact);
  };

  const launchSwarm = () => {
    if (disabled || !agentTeamsEnabled) return;
    if (implementMode === "continue") onImplementWithSwarm(artifact);
    else onImplementFreshWithSwarm(artifact);
  };

  return (
    <div className="plan-card" data-step={step}>
      <div className="plan-card__head">
        <span className="plan-card__title">
          <Icon
            icon="solar:clipboard-list-bold-duotone"
            width={15}
            height={15}
          />
          <span>{artifact.title ?? "Plan créé"}</span>
        </span>
        <button
          type="button"
          className="plan-card__view"
          onClick={() => onOpenFile(artifact.path)}
        >
          Voir
        </button>
      </div>

      {step === "choose" ? (
        <div className="plan-card__actions">
          <button
            type="button"
            className="plan-card__button"
            onClick={() => onKeepUpdating(artifact)}
            disabled={disabled}
          >
            <span>Continuer le plan</span>
          </button>
          <button
            type="button"
            className="plan-card__button"
            data-primary="true"
            onClick={() => startImplement("continue")}
            disabled={disabled}
          >
            <span>Exécuter le plan</span>
          </button>
          <button
            type="button"
            className="plan-card__button"
            data-primary="true"
            onClick={() => startImplement("fresh")}
            disabled={disabled}
          >
            <span>Exécuter le plan et vider le contexte</span>
          </button>
        </div>
      ) : (
        <div className="plan-card__runner">
          <div className="plan-card__runner-head">
            <button
              type="button"
              className="plan-card__back"
              onClick={() => setStep("choose")}
              aria-label="Retour"
              title="Retour"
            >
              <Icon icon="solar:alt-arrow-left-linear" width={13} height={13} />
            </button>
            <span className="plan-card__runner-label">
              {implementMode === "continue"
                ? "Exécuter le plan · choisir l'exécutant"
                : "Exécuter le plan et vider le contexte · choisir l'exécutant"}
            </span>
          </div>
          <div className="plan-card__tiles">
            <button
              type="button"
              className="plan-card__tile"
              onClick={launchNormal}
              disabled={disabled}
            >
              <span className="plan-card__tile-icon">
                <Icon
                  icon="solar:bolt-circle-bold-duotone"
                  width={20}
                  height={20}
                />
              </span>
              <span className="plan-card__tile-text">
                <span className="plan-card__tile-title">Normal</span>
                <span className="plan-card__tile-sub">
                  Un seul agent exécute le plan.
                </span>
              </span>
            </button>
            <span
              className="plan-card__tile-wrap"
              title={
                agentTeamsEnabled
                  ? undefined
                  : AGENT_TEAMS_DISABLED_TITLE
              }
            >
              <button
                type="button"
                className="plan-card__tile"
                data-variant="swarm"
                onClick={launchSwarm}
                disabled={disabled || !agentTeamsEnabled}
              >
                <span className="plan-card__tile-icon">
                  <PlanSwarmGlyph />
                </span>
                <span className="plan-card__tile-text">
                  <span className="plan-card__tile-title">Essaim d'agents</span>
                  <span className="plan-card__tile-sub">
                    Plusieurs équipiers se partagent le travail en parallèle.
                  </span>
                </span>
              </button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function CompactionSummaryBlock({
  text,
  streaming,
  onOpenFile,
}: {
  text: string;
  streaming?: boolean;
  onOpenFile: (path: string) => void;
}) {
  const [open, setOpen] = useState(streaming ?? false);
  const wasStreamingRef = useRef(streaming ?? false);
  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    const isStreamingNow = streaming ?? false;
    wasStreamingRef.current = isStreamingNow;
    if (isStreamingNow && !wasStreaming) {
      setOpen(true);
      return;
    }
    if (wasStreaming && !isStreamingNow && text.trim()) setOpen(false);
  }, [streaming, text]);
  return (
    <div className="tool-card">
      <div
        className="tool-card__head"
        data-cleaned="false"
        data-clickable="true"
        onClick={() => setOpen((value) => !value)}
      >
        {streaming ? (
          <span className="tool-card__spinner" />
        ) : (
          <span className="tool-card__glyph">
            <Icon icon="solar:archive-linear" width={13} height={13} />
          </span>
        )}
        <span className="tool-card__title">Contexte compacté</span>
        <span className="tool-card__caret" data-open={open ? "true" : "false"}>
          <Icon
            icon={
              open
                ? "solar:alt-arrow-down-linear"
                : "solar:alt-arrow-right-linear"
            }
            width={12}
            height={12}
          />
        </span>
      </div>
      {open && (
        <div className="tool-card__body">
          <div className="compaction-summary__body">
            {text.trim() ? (
              <Markdown text={text} onOpenFile={onOpenFile} />
            ) : (
              <span>Compactage du contexte…</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function formatTurnDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 1) return "< 1 s";
  if (totalSeconds < 60) return `${totalSeconds} s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds === 0 ? `${totalMinutes} min` : `${totalMinutes} min ${seconds} s`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

function formatCompactionMarkerTime(value?: number): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return date.toLocaleString("fr-FR", {
    month: sameDay ? undefined : "short",
    day: sameDay ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatFullTokenCount(value: number): string {
  const digits = String(Math.max(0, Math.round(value)));
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function formatCompactTokenCount(value: number): string {
  const rounded = Math.max(0, Math.round(value));
  if (rounded < 1_000) return rounded.toLocaleString("fr-FR");
  const compact = rounded / 1_000;
  const digits = compact < 10 ? 1 : 0;
  return `${compact.toFixed(digits).replace(/\.0$/, "").replace(".", ",")} k`;
}

function contextBreakdownColor(key: string): string {
  return CONTEXT_BREAKDOWN_COLORS[key] ?? "#85888f";
}

function collectComposerAttachments(
  attachments: Attachment[],
  inlineMentions: InlineMention[],
): { path: string; name: string }[] {
  const seenPaths = new Set<string>();
  const currentAttachments: { path: string; name: string }[] = [];
  for (const att of attachments) {
    if (seenPaths.has(att.path)) continue;
    seenPaths.add(att.path);
    currentAttachments.push({ path: att.path, name: att.name });
  }
  for (const mention of inlineMentions) {
    if (seenPaths.has(mention.absolutePath)) continue;
    seenPaths.add(mention.absolutePath);
    currentAttachments.push({
      path: mention.absolutePath,
      name: mention.name,
    });
  }
  return currentAttachments;
}

function mergeAttachments(
  prev: Attachment[],
  incoming: Attachment[],
): Attachment[] {
  const byPath = new Map(prev.map((a) => [a.path, a]));
  for (const item of incoming) {
    byPath.set(item.path, item);
  }
  return Array.from(byPath.values());
}

function relativizePath(workspacePath: string, candidate: string): string | null {
  if (!workspacePath || !candidate) return null;
  const root = workspacePath.replace(/[\\/]+$/, "");
  const norm = candidate.replace(/\\/g, "/");
  const rootSlash = root.replace(/\\/g, "/");
  if (norm === rootSlash) return "";
  if (norm.startsWith(rootSlash + "/")) {
    return norm.slice(rootSlash.length + 1);
  }
  return null;
}

// couleurs — calque du compositeur : commande slash en tête (accent), skills
// (violet), fichiers mentionnés. Couleur seulement : aucune largeur ne change.
const NOMS_COMMANDES_SLASH = SLASH_COMMANDS.map((c) => c.name);

function renderMentionHighlights(
  text: string,
  mentions: { path: string }[],
  skillNames: string[] = [],
): ReactNode {
  const segments = decouperJetons(
    text,
    NOMS_COMMANDES_SLASH,
    skillNames,
    mentions.map((m) => m.path),
  );
  const parts: ReactNode[] = [];
  let position = 0;
  for (const s of segments) {
    const classe = classeJeton(s.genre);
    parts.push(
      classe ? (
        <span className={classe} data-jeton={s.genre} key={`m-${position}`}>
          {s.texte}
        </span>
      ) : (
        s.texte
      ),
    );
    position += s.texte.length;
  }
  parts.push("\u200B");
  return parts;
}

/** Skills activés de l'espace, pour colorer les bulles des messages envoyés. */
const SkillsActifsContext = createContext<string[]>([]);

/** couleurs — texte d'une bulle utilisateur : commande et skills colorés, le
 *  reste garde les liens de fichiers (FileLinkedText). */
function TexteUtilisateur({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile: (path: string) => void;
}) {
  const skills = useContext(SkillsActifsContext);
  const segments = decouperJetons(text, NOMS_COMMANDES_SLASH, skills);
  if (!segments.some((s) => s.genre !== "texte")) {
    return <FileLinkedText text={text} onOpenFile={onOpenFile} />;
  }
  return (
    <>
      {segments.map((s, i) => {
        const classe = classeJeton(s.genre);
        return classe ? (
          <span key={i} className={classe} data-jeton={s.genre}>
            {s.texte}
          </span>
        ) : (
          <FileLinkedText key={i} text={s.texte} onOpenFile={onOpenFile} />
        );
      })}
    </>
  );
}
