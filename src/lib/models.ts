import type {
  AgentMode,
  ModeModelSettings,
  ModelRef,
  OpenRouterModel,
  ThinkingLevel,
} from "../types";

export type ModelId = string;
// providers — configurable instances use their own (dynamic) ids.
export type ProviderId =
  | "anthropic"
  | "openai"
  | "google"
  | "kimi"
  | "openrouter"
  | (string & {});
export type ModeModelSelection = { model: ModelId; thinking: ThinkingLevel };
export type ModeModelSelections = Record<AgentMode, ModeModelSelection>;

export type ModelEntry = {
  value: ModelId;
  provider: ProviderId;
  label: string;
  thinking: readonly ThinkingLevel[];
  defaultThinking: ThinkingLevel;
  supportsFast?: boolean;
  // providers
  providerLabel?: string;
  icon?: string;
  /** e-mail du compte (plusieurs abonnements au même fournisseur). */
  accountLabel?: string;
  /** Ancien modèle : hors du choix, gardé pour les conversations qui le portent. */
  masque?: boolean;
};

export const PROVIDERS: {
  value: ProviderId;
  label: string;
  icon: string;
}[] = [
  {
    value: "anthropic",
    label: "Anthropic",
    icon: "simple-icons:anthropic",
  },
  {
    value: "openai",
    label: "OpenAI",
    icon: "simple-icons:openai",
  },
  {
    value: "google",
    label: "Google",
    icon: "simple-icons:google",
  },
  {
    value: "kimi",
    label: "Kimi",
    icon: "local:kimi",
  },
  {
    value: "openrouter",
    label: "OpenRouter",
    icon: "simple-icons:openrouter",
  },
];

export const THINKING_LEVELS: { value: ThinkingLevel; label: string }[] = [
  { value: "off", label: "Désactivée" },
  { value: "minimal", label: "Minimale" },
  { value: "low", label: "Faible" },
  { value: "medium", label: "Moyenne" },
  { value: "high", label: "Élevée" },
  { value: "xhigh", label: "Très élevée" },
  { value: "max", label: "Maximale" },
];

// Petite liste de REPLI seulement : le choix du modèle affiche la liste que le
// fournisseur annonce pour le compte connecté (commande `catalogue_modeles`, src-tauri/src/catalogue.rs,
// qui remplace ces entrées fournisseur par fournisseur). Elle sert tant que l'API n'a jamais été lue.
const TOUS: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "xhigh", "max"];
const SANS_ARRET: readonly ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];

export const MODELS: ModelEntry[] = [
  // Opus 5.6 et Sonnet 5.6 (22/12/2026), réglages de la génération 5.5.
  { value: "anthropic:claude-opus-5-6", provider: "anthropic", label: "Opus 5.6", thinking: SANS_ARRET, defaultThinking: "medium" },
  { value: "anthropic:claude-sonnet-5-6", provider: "anthropic", label: "Sonnet 5.6", thinking: SANS_ARRET, defaultThinking: "high" },
  { value: "anthropic:claude-fable-5-2", provider: "anthropic", label: "Fable 5.2", thinking: SANS_ARRET, defaultThinking: "high" },
  { value: "anthropic:claude-opus-5-5", provider: "anthropic", label: "Opus 5.5", thinking: SANS_ARRET, defaultThinking: "medium" },
  { value: "anthropic:claude-sonnet-5-5", provider: "anthropic", label: "Sonnet 5.5", thinking: SANS_ARRET, defaultThinking: "high" },
  { value: "anthropic:claude-haiku-5-5", provider: "anthropic", label: "Haiku 5.5", thinking: TOUS, defaultThinking: "medium" },
  { value: "openai:gpt-6.2-sol", provider: "openai", label: "GPT-6.2 Sol", thinking: SANS_ARRET, defaultThinking: "medium", supportsFast: true },
  { value: "openai:gpt-6.2-astra", provider: "openai", label: "GPT-6.2 Astra", thinking: SANS_ARRET, defaultThinking: "medium", supportsFast: true },
  { value: "openai:gpt-6.1-terra", provider: "openai", label: "GPT-6.1 Terra", thinking: SANS_ARRET, defaultThinking: "medium", supportsFast: true },
  { value: "openai:gpt-6-luna", provider: "openai", label: "GPT-6 Luna", thinking: SANS_ARRET, defaultThinking: "medium", supportsFast: true },
  // Google (abonnement Antigravity) : identifiants tels que l'API du compte les
  // annonce (vérifié le 01/12/2026) ; Antigravity refuse xhigh, et minimal sauf sur Flash-Lite.
  { value: "google:gemini-4-hydrogen-sonar", provider: "google", label: "Gemini 4 Hydrogen", thinking: ["low", "medium", "high"], defaultThinking: "high" },
  { value: "google:gemini-3.8-flash-tiered", provider: "google", label: "Gemini 3.8 Flash", thinking: ["low", "medium", "high"], defaultThinking: "high" },
  { value: "google:gemini-3.5-flash-lite", provider: "google", label: "Gemini 3.5 Flash-Lite", thinking: ["minimal", "low", "medium", "high"], defaultThinking: "medium" },
  // Kimi Code : reasoning_effort low / high / max ; K3.1 Pro toujours avec réflexion.
  { value: "kimi:k3.1-pro", provider: "kimi", label: "Kimi K3.1 Pro", thinking: ["low", "high", "max"], defaultThinking: "high" },
  { value: "kimi:k3.1-pro-highspeed", provider: "kimi", label: "Kimi K3.1 Pro Highspeed", thinking: ["low", "high", "max"], defaultThinking: "high" },
  { value: "kimi:kimi-for-coding", provider: "kimi", label: "Kimi K2.8", thinking: ["off", "low", "high", "max"], defaultThinking: "high" },
];

const OPENROUTER_THINKING: readonly ThinkingLevel[] = ["off", "low", "medium", "high", "xhigh"];
const OPENROUTER_NO_THINKING: readonly ThinkingLevel[] = ["off"];

export function sanitizeOpenRouterName(name: string | null | undefined): string {
  const raw = (name ?? "").trim();
  if (!raw) return "";
  // OpenRouter prefixes most names with the underlying provider, e.g. "OpenAI: GPT-4o".
  // The provider icon already conveys that information in SavIDE, so drop the prefix.
  const colon = raw.indexOf(":");
  if (colon <= 0) return raw;
  const tail = raw.slice(colon + 1).trim();
  return tail || raw;
}

export function modelsWithOpenRouter(
  openRouterModels: readonly OpenRouterModel[] = [],
  customModels: readonly ModelEntry[] = [], // providers
  catalogue: readonly ModelEntry[] = MODELS, // MODELS complété par l'API
): ModelEntry[] {
  return [...catalogue, ...openRouterModelEntries(openRouterModels), ...customModels];
}

export function availableModelsForProviders(
  configuredProviders: readonly string[],
  openRouterModels: readonly OpenRouterModel[] = [],
  customModels: readonly ModelEntry[] = [], // providers
  catalogue: readonly ModelEntry[] = MODELS, // MODELS complété par l'API
): ModelEntry[] {
  const configured = new Set(configuredProviders);
  return [
    ...catalogue.filter((model) => configured.has(model.provider)),
    ...(configured.has("openrouter") ? openRouterModelEntries(openRouterModels) : []),
    ...customModels.filter((model) => configured.has(model.provider)),
  ];
}

/** fournisseur intégré d'un identifiant de compte (« anthropic~2 » → « anthropic »). */
export function fournisseurDeBase(provider: string): string {
  const i = provider.indexOf("~");
  return i < 0 ? provider : provider.slice(0, i);
}

/** providers — icon for a model entry (native provider icon or entry icon). */
export function modelEntryIcon(entry: ModelEntry): string | undefined {
  return PROVIDERS.find((p) => p.value === fournisseurDeBase(entry.provider))?.icon ?? entry.icon;
}

/** titre du groupe d'un modèle dans le choix du modèle. */
export function titreGroupeModele(provider: string, entry?: ModelEntry): string {
  return PROVIDERS.find((p) => p.value === fournisseurDeBase(provider))?.label ?? entry?.providerLabel ?? provider;
}

function openRouterModelEntries(
  openRouterModels: readonly OpenRouterModel[],
): ModelEntry[] {
  return openRouterModels.map((model) => ({
    value: modelId("openrouter", model.id),
    provider: "openrouter",
    label: sanitizeOpenRouterName(model.name) || model.id,
    thinking: model.supportsThinking ? OPENROUTER_THINKING : OPENROUTER_NO_THINKING,
    defaultThinking: model.supportsThinking ? "medium" : "off",
  }));
}

// « Gemini (app web) » est retiré : ses conversations passent sur le modèle
// équivalent de l'abonnement Google (même réglage de réflexion).
const ALIAS_GEMINI_WEB: Record<string, string> = {
  "gemini-argon": "gemini-4-hydrogen-sonar",
  "gemini-pro": "gemini-4-hydrogen-sonar",
  "gemini-flash": "gemini-3.8-flash-tiered",
};

/** Référence d'un fournisseur retiré → fournisseur qui la sert aujourd'hui. */
export function modelRefActuel<T extends ModelRef | null | undefined>(model: T): T {
  if (!model || model.provider !== "gemini-web") return model;
  return { ...model, provider: "google", name: ALIAS_GEMINI_WEB[model.name] ?? "gemini-4-hydrogen-sonar" };
}

export function modelIdFromRef(raw: ModelRef | null | undefined): ModelId {
  const model = modelRefActuel(raw);
  if (model?.provider && model.name) {
    return modelId(model.provider, normalizedModelName(model.provider, model.name));
  }
  return MODELS[0].value;
}

export function modelRefFromId(model: ModelId): ModelRef {
  const separator = model.indexOf(":");
  if (separator < 0) return { provider: "anthropic", name: model };
  const provider = model.slice(0, separator);
  const name = model.slice(separator + 1);
  return { provider, name };
}

export function thinkingFromRef(
  raw: ModelRef | null | undefined,
): ThinkingLevel {
  const model = modelRefActuel(raw);
  if (model?.provider === "google") {
    if (model.name.endsWith("-low")) return "low";
    if (model.name.endsWith("-medium")) return "medium";
    if (model.name.endsWith("-high")) return "high";
    if (model.effort === "low" || model.effort === "medium" || model.effort === "high") {
      return model.effort;
    }
    if (model.effort === "none") {
      // Pro variants don't support `minimal`; clamp to low so we never send
      // an invalid thinking level for those models.
      return model.name.includes("-pro") ? "low" : "minimal";
    }
    return "high";
  }
  if (model?.provider === "kimi") {
    // Kimi Code : low / high / max (medium → high, xhigh → max).
    if (model.effort === "none") return "off";
    if (model.effort === "low") return "low";
    if (model.effort === "max" || model.effort === "xhigh") return "max";
    return "high";
  }
  if (model?.provider === "openrouter") {
    if (model.effort === "none") return "off";
    if (
      model.effort === "low" ||
      model.effort === "medium" ||
      model.effort === "high" ||
      model.effort === "xhigh"
    ) {
      return model.effort;
    }
    if (model.effort === "max") {
      return "xhigh";
    }
    return "medium";
  }
  if (model?.effort === "none") return "off";
  if (model?.effort === "xhigh") return "xhigh";
  if (
    !!model &&
    fournisseurDeBase(model.provider) === "openai" && // openai~2 aussi
    model.effort === "max" &&
    !supportsOpenAiMaxEffort(model.name)
  ) {
    return "xhigh";
  }
  if (
    model?.effort === "low" ||
    model?.effort === "medium" ||
    model?.effort === "high" ||
    model?.effort === "max"
  ) {
    return model.effort;
  }
  return "medium";
}

export function modelRefWithThinking(
  model: ModelRef,
  thinking: ThinkingLevel,
): ModelRef {
  if (model.provider === "google") {
    const name = normalizedGoogleModelName(model.name);
    if (thinking === "off") return { ...model, name, effort: "low" };
    if (thinking === "minimal") {
      // Pro variants reject `minimal` server-side; clamp to low.
      return name.includes("-pro")
        ? { ...model, name, effort: "low" }
        : { ...model, name, effort: "none" };
    }
    if (thinking === "xhigh" || thinking === "max") return { ...model, name, effort: "high" };
    return { ...model, name, effort: thinking };
  }
  if (thinking === "off") return { ...model, effort: "none" };
  if (model.provider === "kimi") {
    // Kimi Code : low / high / max.
    if (thinking === "minimal" || thinking === "low") return { ...model, effort: "low" };
    if (thinking === "xhigh" || thinking === "max") return { ...model, effort: "max" };
    return { ...model, effort: "high" };
  }
  if (model.provider === "openrouter" && thinking === "max") {
    return { ...model, effort: "xhigh" };
  }
  // `minimal` is Gemini-only on the backend. The Google branch above already
  // handled it; for any other provider that ever surfaces it, clamp to low.
  if (thinking === "minimal") return { ...model, effort: "low" };
  return { ...model, effort: thinking };
}

export function selectionFromRef(
  model: ModelRef | null | undefined,
): ModeModelSelection {
  return {
    model: modelIdFromRef(model),
    thinking: thinkingFromRef(model),
  };
}

function modelId(provider: string, name: string): ModelId {
  return `${provider}:${name}`;
}

/** `max` à partir de GPT-5.6, versions numérotées comprises (gpt-6.2-astra). */
export function supportsOpenAiMaxEffort(modelName: string): boolean {
  const v = /^gpt-(\d+)(?:\.(\d+))?/.exec(modelName);
  if (!v) return false;
  const major = Number(v[1]);
  const minor = Number(v[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

function normalizedModelName(provider: string, name: string): string {
  if (provider === "google") return normalizedGoogleModelName(name);
  if (provider === "kimi") return ALIAS_KIMI[name] ?? name;
  return name;
}

// Identifiants retirés (une conversation qui les porte s'ouvre sur le remplaçant).
const ALIAS_GOOGLE: Record<string, string> = {
  "gemini-3.8-flash": "gemini-3.8-flash-tiered",
  "gemini-3.8-flash-preview": "gemini-3.8-flash-tiered",
  "gemini-3.8-flash-low": "gemini-3.8-flash-tiered",
  "gemini-3.8-flash-medium": "gemini-3.8-flash-tiered",
  "gemini-3.8-flash-high": "gemini-3.8-flash-tiered",
  "gemini-3-flash-agent": "gemini-3.8-flash-tiered",
  "claude-opus-4-6-thinking": "gemini-4-hydrogen-sonar",
  "claude-sonnet-4-6": "gemini-4-hydrogen-sonar",
  "gpt-oss-120b-medium": "gemini-4-hydrogen-sonar",
};
const ALIAS_KIMI: Record<string, string> = { "kimi-k2.7-code": "k3.1-pro" };

function normalizedGoogleModelName(name: string): string {
  return ALIAS_GOOGLE[name] ?? name;
}

export function selectionsFromSettings(
  settings: ModeModelSettings | null | undefined,
  fallback: ModelRef,
): ModeModelSelections {
  return {
    act: selectionFromRef(settings?.act ?? fallback),
    plan: selectionFromRef(settings?.plan ?? fallback),
    goal: selectionFromRef(settings?.goal ?? settings?.act ?? fallback),
  };
}
