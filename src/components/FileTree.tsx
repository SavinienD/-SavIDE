import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  forwardRef,
} from "react";
import { Icon } from "@iconify/react";
import { api } from "../lib/ipc";
import { fileIcon, folderIcon } from "../lib/fileIcon";
import type { WorkspaceDeletedEntry, WorkspaceEntry } from "../types";
import {
  TOUCHES_NAVIGATION,
  TRI_PAR_DEFAUT,
  actionClavier,
  cheminAffiche,
  cheminRelatifSysteme,
  libelleRaccourci,
  raccourciCopieChemin,
  trierEntrees,
  type CleTri,
  type TriExplorateur,
} from "../lib/arbreFichiers";
import { estMac, estWindows } from "../lib/plateforme";
import { useEtatGit } from "./palette/useEtatGit"; // couleurs git de l'explorateur
import { useJetonArbre } from "../lib/rafraichirArbre"; // 0.1.91 : rafraîchissement sans redessiner Workspace
import { etatDe, LIBELLES_GIT, type CarteGit } from "./palette/etatGit";
import { demanderRechercheDossier } from "./palette/rechercheDossier"; // « Rechercher dans ce dossier »
import "./palette/explorateur.css";
import { editeursDetectes, ouvrableLocalement, ouvrirDansEditeur, positionCurseur, type Editeur } from "./palette/ouvrirAvec"; // « Ouvrir dans… »

// explorateur — système du poste (raccourcis Cmd sur macOS, séparateur « \ » sous Windows).
const EST_MAC = estMac();
const EST_WINDOWS = estWindows();
const LIBELLE_REVELER = EST_MAC
  ? "Afficher dans le Finder"
  : EST_WINDOWS
    ? "Ouvrir dans l'explorateur"
    : "Ouvrir dans l'explorateur de fichiers";

type NodeState = {
  entry: WorkspaceEntry;
  expanded: boolean;
  loading: boolean;
  error?: string;
  children?: WorkspaceEntry[];
};

type ClipboardState = {
  mode: "copy" | "cut";
  entries: WorkspaceEntry[];
};

type DeletedEntryBatch = WorkspaceDeletedEntry[];

// v2-l6 — affiche le message des erreurs applicatives (ex. hors ligne)
// sans le prefixe « Error: » de String(err).
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type EditState =
  | {
      mode: "create";
      kind: WorkspaceEntry["kind"];
      parentRelativePath: string | null;
      draft: string;
    }
  | {
      mode: "rename";
      entry: WorkspaceEntry;
      draft: string;
    };

type ContextMenuState = {
  x: number;
  y: number;
  entry: WorkspaceEntry | null;
};

type InternalDragPayload = {
  entries?: WorkspaceEntry[];
};

type PointerDragState = {
  pointerId: number;
  startX: number;
  startY: number;
  entry: WorkspaceEntry;
  entries: WorkspaceEntry[];
  active: boolean;
};

type DropPointTarget = {
  targetRelativePath: string | null;
  hoverRelativePath: string | null;
};

type DragPreviewState = {
  x: number;
  y: number;
  entries: WorkspaceEntry[];
};

const INTERNAL_DRAG_MIME = "application/x-axecode-files";
const POINTER_DRAG_THRESHOLD_PX = 4;

type Props = {
  workspacePath: string;
  activeFile: string | null;
  onOpenFile: (entry: WorkspaceEntry) => void;
  onDragFile: (entry: WorkspaceEntry, event: React.DragEvent) => void;
  onEntryCreated?: (entry: WorkspaceEntry) => void;
  onEntryRenamed?: (oldRelativePath: string, entry: WorkspaceEntry) => void;
  onEntryDeleted?: (entry: WorkspaceEntry) => void;
  onEntriesMoved?: (
    moves: { from: WorkspaceEntry; to: WorkspaceEntry }[],
  ) => void;
  refreshToken?: number;
  dropActive?: boolean;
  dropTargetRelative?: string | null;
  /** explorateur — tri choisi dans l'en-tête de l'explorateur. */
  tri?: TriExplorateur;
};

export type FileTreeHandle = {
  startCreateRoot: (kind: WorkspaceEntry["kind"]) => void;
  /** Déplie les dossiers parents puis sélectionne l'entrée (vrai si trouvée). */
  revealPath: (relativePath: string) => Promise<boolean>;
};

export const FileTree = forwardRef<FileTreeHandle, Props>(function FileTree(
  {
    workspacePath,
    activeFile,
    onOpenFile,
    onDragFile,
    onEntryCreated,
    onEntryRenamed,
    onEntryDeleted,
    onEntriesMoved,
    refreshToken: jetonParent,
    dropActive,
    dropTargetRelative,
    tri = TRI_PAR_DEFAUT,
  },
  ref,
) {
  // 0.1.91 : jeton de rafraîchissement tenu hors de Workspace (src/lib/rafraichirArbre.ts).
  const refreshToken = (jetonParent ?? 0) + useJetonArbre();
  // 0.1.91 : par défaut, seul le dossier de travail est montré, replié, sans aucune lecture du
  // disque ; son contenu est lu au clic, un niveau à la fois.
  const [racineOuverte, setRacineOuverte] = useState(false);
  const racineOuverteRef = useRef(false);
  racineOuverteRef.current = racineOuverte;
  /** Racine déjà lue par « révéler le fichier » : l'ouverture qui suit ne la relit pas. */
  const racineDejaLueRef = useRef(false);
  const [roots, setRoots] = useState<WorkspaceEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, NodeState>>({});
  const [rootError, setRootError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<WorkspaceEntry | null>(null);
  const [selectedEntries, setSelectedEntries] = useState<
    Record<string, WorkspaceEntry>
  >({});
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [localRefreshToken, setLocalRefreshToken] = useState(0);
  const [internalDragActive, setInternalDragActive] = useState(false);
  const [internalDropTargetRelative, setInternalDropTargetRelative] =
    useState<string | null>(null);
  const [internalDropHoverRelative, setInternalDropHoverRelative] =
    useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const carteGit = useEtatGit(racineOuverte ? workspacePath : "", refreshToken, localRefreshToken); // 0.1.91 : arbre ouvert seulement
  // « Ouvrir dans VS Code / Cursor / Zed… » (éditeurs trouvés sur le poste).
  const [editeurs, setEditeurs] = useState<Editeur[]>([]);
  useEffect(() => {
    let vivant = true;
    if (ouvrableLocalement(workspacePath)) void editeursDetectes().then((e) => vivant && setEditeurs(e));
    return () => {
      vivant = false;
    };
  }, [workspacePath]);
  const expandedRef = useRef(expanded);
  const workspacePathRef = useRef(workspacePath);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const submittingEditRef = useRef(false);
  const draggedEntriesRef = useRef<WorkspaceEntry[] | null>(null);
  const hoverExpandTimerRef = useRef<number | null>(null);
  const hoverExpandPathRef = useRef<string | null>(null);
  const pointerDragRef = useRef<PointerDragState | null>(null);
  const suppressNextClickRef = useRef(false);
  const deletedEntryBatchesRef = useRef<DeletedEntryBatch[]>([]);
  const restoringDeletedEntriesRef = useRef(false);

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  useEffect(() => {
    const workspaceChanged = workspacePathRef.current !== workspacePath;
    workspacePathRef.current = workspacePath;
    const expandedSnapshot = workspaceChanged ? {} : expandedRef.current;
    // 0.1.91 : seuls les dossiers dépliés sont relus ; un dossier replié oublie son contenu
    // (relu quand on le rouvre).
    const expandedNodes = Object.values(expandedSnapshot).filter((state) => state.expanded);
    if (!workspaceChanged && Object.values(expandedSnapshot).some((s) => !s.expanded && s.children)) {
      const sansReplies: Record<string, NodeState> = {};
      for (const [k, s] of Object.entries(expandedSnapshot)) sansReplies[k] = s.expanded ? s : { ...s, children: undefined };
      expandedRef.current = sansReplies;
      setExpanded(sansReplies);
    }

    if (workspaceChanged) {
      racineOuverteRef.current = false;
      racineDejaLueRef.current = false;
      setRacineOuverte(false);
      expandedRef.current = {};
      setExpanded({});
      setRoots([]);
      setSelectedEntry(null);
      setSelectedEntries({});
      setMenu(null);
      setEditState(null);
      setClipboard(null);
      setInternalDragActive(false);
      setInternalDropTargetRelative(null);
      setInternalDropHoverRelative(null);
      setDragPreview(null);
      draggedEntriesRef.current = null;
      pointerDragRef.current = null;
      suppressNextClickRef.current = false;
      deletedEntryBatchesRef.current = [];
      restoringDeletedEntriesRef.current = false;
      if (hoverExpandTimerRef.current !== null) {
        window.clearTimeout(hoverExpandTimerRef.current);
        hoverExpandTimerRef.current = null;
      }
      hoverExpandPathRef.current = null;
    }

    // 0.1.91 : dossier de travail replié = aucune lecture.
    if (workspaceChanged || !racineOuverteRef.current) return;
    // Ouverture faite par « révéler le fichier » : racine et parents viennent d'être lus.
    if (racineDejaLueRef.current) {
      racineDejaLueRef.current = false;
      return;
    }
    let cancelled = false;
    setRootError(null);
    (async () => {
      try {
        const [rootEntries, childResults] = await Promise.all([
          api.listEntries(workspacePath),
          Promise.all(
            expandedNodes.map(async (state) => {
              try {
                return {
                  state,
                  children: await api.listEntries(
                    workspacePath,
                    state.entry.relativePath,
                  ),
                  error: undefined,
                };
              } catch (err) {
                return {
                  state,
                  children: undefined,
                  error: String(err),
                };
              }
            }),
          ),
        ]);
        if (cancelled) return;
        setRoots(rootEntries);
        if (childResults.length) {
          setExpanded((prev) => {
            const next = { ...prev };
            for (const result of childResults) {
              const current =
                next[result.state.entry.relativePath] ?? result.state;
              next[result.state.entry.relativePath] = {
                ...current,
                loading: false,
                children: result.children,
                error: result.error,
              };
            }
            return next;
          });
        }
      } catch (err) {
        if (cancelled) return;
        setRootError(String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspacePath, refreshToken, localRefreshToken, racineOuverte]);

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current !== null) {
        window.clearTimeout(hoverExpandTimerRef.current);
      }
    };
  }, []);

  const refresh = useCallback(() => {
    setLocalRefreshToken((value) => value + 1);
  }, []);

  const visibleEntries = useMemo(
    () => flattenVisibleEntries(roots, expanded, tri),
    [expanded, roots, tri],
  );

  const sortedRoots = useMemo(() => trierEntrees(roots, tri), [roots, tri]);

  // explorateur — le défilement suit la ligne sélectionnée (clavier compris).
  useEffect(() => {
    const path = selectedEntry?.relativePath;
    const body = bodyRef.current;
    if (!path || !body) return;
    const row = Array.from(
      body.querySelectorAll<HTMLElement>(".tree-row[data-entry-path]"),
    ).find((el) => el.dataset.entryPath === path);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selectedEntry]);

  const selectedRelativePaths = useMemo(
    () => new Set(Object.keys(selectedEntries)),
    [selectedEntries],
  );

  const visibleEntryByPath = useMemo(() => {
    const byPath = new Map<string, WorkspaceEntry>();
    for (const entry of visibleEntries) byPath.set(entry.relativePath, entry);
    return byPath;
  }, [visibleEntries]);

  const selectOnly = useCallback((entry: WorkspaceEntry | null) => {
    setSelectedEntry(entry);
    setSelectedEntries(entry ? { [entry.relativePath]: entry } : {});
  }, []);

  const selectEntry = useCallback(
    (entry: WorkspaceEntry, event?: React.MouseEvent) => {
      bodyRef.current?.focus();
      const addRange = Boolean(event?.shiftKey && selectedEntry);
      const toggleEntry = Boolean(event?.metaKey || event?.ctrlKey);

      if (addRange && selectedEntry) {
        const entries = entriesInVisibleRange(
          visibleEntries,
          selectedEntry.relativePath,
          entry.relativePath,
        );
        setSelectedEntries(selectionMap(entries));
        setSelectedEntry(entry);
        return;
      }

      if (toggleEntry) {
        setSelectedEntries((prev) => {
          const next = { ...prev };
          if (next[entry.relativePath]) {
            delete next[entry.relativePath];
          } else {
            next[entry.relativePath] = entry;
          }
          return next;
        });
        setSelectedEntry(entry);
        return;
      }

      selectOnly(entry);
    },
    [selectOnly, selectedEntry, visibleEntries],
  );

  const toggleKeyboardSelection = useCallback((entry: WorkspaceEntry) => {
    setSelectedEntries((prev) => {
      const next = { ...prev };
      if (next[entry.relativePath] && Object.keys(next).length > 1) {
        delete next[entry.relativePath];
      } else {
        next[entry.relativePath] = entry;
      }
      return next;
    });
    setSelectedEntry(entry);
  }, []);

  const selectedScopeFor = useCallback(
    (entry: WorkspaceEntry | null) => {
      if (entry && selectedEntries[entry.relativePath]) {
        return compactSelection(Object.values(selectedEntries));
      }
      if (entry) return [entry];
      return compactSelection(Object.values(selectedEntries));
    },
    [selectedEntries],
  );

  const expandDirectory = useCallback(
    async (entry: WorkspaceEntry) => {
      if (entry.kind !== "directory") return;
      const key = entry.relativePath;
      const current = expandedRef.current[key];
      if (current?.expanded && current.children) return;

      setExpanded((prev) => ({
        ...prev,
        [key]: {
          entry,
          expanded: true,
          loading: !current?.children,
          children: current?.children,
          error: undefined,
        },
      }));

      if (current?.children) return;
      try {
        const children = await api.listEntries(workspacePath, key);
        setExpanded((prev) => ({
          ...prev,
          [key]: {
            entry,
            expanded: true,
            loading: false,
            children,
          },
        }));
      } catch (err) {
        setExpanded((prev) => ({
          ...prev,
          [key]: {
            entry,
            expanded: true,
            loading: false,
            error: String(err),
          },
        }));
      }
    },
    [workspacePath],
  );

  const toggle = useCallback(
    async (entry: WorkspaceEntry) => {
      const key = entry.relativePath;
      const current = expandedRef.current[key];
      if (current?.expanded) {
        setExpanded((prev) => ({
          ...prev,
          [key]: { ...current, expanded: false },
        }));
        return;
      }
      if (current?.children) {
        setExpanded((prev) => ({
          ...prev,
          [key]: { ...current, expanded: true },
        }));
        return;
      }
      await expandDirectory(entry);
    },
    [expandDirectory],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = () => closeMenu();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menu, closeMenu]);

  const openContextMenu = useCallback(
    (event: React.MouseEvent, entry: WorkspaceEntry | null) => {
      event.preventDefault();
      event.stopPropagation();
      if (entry && selectedEntries[entry.relativePath]) {
        setSelectedEntry(entry);
      } else {
        selectOnly(entry);
      }
      setActionError(null);
      const width = 196;
      const height = entry ? 540 : 170;
      const x =
        typeof window === "undefined"
          ? event.clientX
          : Math.min(event.clientX, window.innerWidth - width - 8);
      const y =
        typeof window === "undefined"
          ? event.clientY
          : Math.min(event.clientY, window.innerHeight - height - 8);
      setMenu({
        x: Math.max(8, x),
        y: Math.max(8, y),
        entry,
      });
      bodyRef.current?.focus();
    },
    [selectOnly, selectedEntries],
  );

  const startCreate = useCallback(
    async (kind: WorkspaceEntry["kind"], entry: WorkspaceEntry | null) => {
      closeMenu();
      setActionError(null);
      const parentRelativePath = targetDirectoryFor(entry);
      if (entry?.kind === "directory") {
        await expandDirectory(entry);
      }
      setEditState({
        mode: "create",
        kind,
        parentRelativePath,
        draft: kind === "file" ? "untitled.txt" : "new-folder",
      });
    },
    [closeMenu, expandDirectory],
  );

  // « Afficher dans l'explorateur » (clic droit sur un chemin du chat) :
  // chaque dossier parent est listé puis déplié, et l'entrée trouvée est sélectionnée (la
  // ligne défile dans l'arbre). Si le fichier manque, le dernier dossier trouvé est choisi.
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const revealPath = useCallback(
    async (relativePath: string) => {
      const parts = relativePath.split("/").filter(Boolean);
      if (!parts.length) return false;
      const meme = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase();
      let liste = rootsRef.current.length && racineOuverteRef.current
        ? rootsRef.current
        : await api.listEntries(workspacePath).catch(() => [] as WorkspaceEntry[]);
      // 0.1.91 : dossier de travail replié : il s'ouvre avec la racine lue ici (pas de relecture),
      // puis seule la chaîne des dossiers parents est lue.
      if (!racineOuverteRef.current) {
        racineDejaLueRef.current = true;
        racineOuverteRef.current = true;
        rootsRef.current = liste;
        setRoots(liste);
        setRacineOuverte(true);
      }
      let trouve: WorkspaceEntry | null = null;
      for (let i = 0; i < parts.length; i += 1) {
        const chemin = parts.slice(0, i + 1).join("/");
        const entree =
          liste.find((e) => e.relativePath === chemin) ??
          liste.find((e) => meme(e.relativePath, chemin));
        if (!entree) break;
        trouve = entree;
        if (i === parts.length - 1 || entree.kind !== "directory") break;
        const key = entree.relativePath;
        const courant = expandedRef.current[key];
        let enfants = courant?.children;
        if (!enfants) {
          try {
            enfants = await api.listEntries(workspacePath, key);
          } catch {
            break;
          }
        }
        const etat: NodeState = { ...(courant ?? {}), entry: entree, expanded: true, loading: false, children: enfants, error: undefined };
        expandedRef.current = { ...expandedRef.current, [key]: etat };
        setExpanded((prev) => ({ ...prev, [key]: etat }));
        liste = enfants;
      }
      if (!trouve) return false;
      setMenu(null);
      selectOnly(trouve);
      return meme(trouve.relativePath, parts.join("/"));
    },
    [selectOnly, workspacePath],
  );

  useImperativeHandle(
    ref,
    () => ({
      startCreateRoot: (kind: WorkspaceEntry["kind"]) => {
        setRacineOuverte(true); // 0.1.91 : la création à la racine ouvre le dossier de travail
        void startCreate(kind, null);
      },
      revealPath,
    }),
    [startCreate, revealPath],
  );

  const startRename = useCallback(
    (entry: WorkspaceEntry | null) => {
      if (!entry) return;
      closeMenu();
      setActionError(null);
      setSelectedEntry(entry);
      setEditState({ mode: "rename", entry, draft: entry.name });
    },
    [closeMenu],
  );

  const cancelEdit = useCallback(() => {
    submittingEditRef.current = false;
    setEditState(null);
  }, []);

  const updateDraft = useCallback((draft: string) => {
    setEditState((prev) => (prev ? { ...prev, draft } : prev));
  }, []);

  const submitEdit = useCallback(async () => {
    if (!editState) return;
    if (submittingEditRef.current) return;
    const name = editState.draft.trim();
    if (!name) {
      setEditState(null);
      return;
    }

    submittingEditRef.current = true;
    try {
      setActionError(null);
      if (editState.mode === "create") {
        const entry =
          editState.kind === "file"
            ? await api.createFile(
                workspacePath,
                editState.parentRelativePath,
                name,
              )
            : await api.createDirectory(
                workspacePath,
                editState.parentRelativePath,
                name,
              );
        setEditState(null);
        setSelectedEntry(entry);
        setSelectedEntries({ [entry.relativePath]: entry });
        refresh();
        onEntryCreated?.(entry);
        if (entry.kind === "file") onOpenFile(entry);
        return;
      }

      const oldRelativePath = editState.entry.relativePath;
      const entry = await api.renameEntry(workspacePath, oldRelativePath, name);
      setEditState(null);
      setSelectedEntry(entry);
      setSelectedEntries({ [entry.relativePath]: entry });
      refresh();
      onEntryRenamed?.(oldRelativePath, entry);
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      submittingEditRef.current = false;
    }
  }, [
    editState,
    onEntryCreated,
    onEntryRenamed,
    onOpenFile,
    refresh,
    workspacePath,
  ]);

  const copySelection = useCallback(
    (entry: WorkspaceEntry | null, cut: boolean) => {
      const entries = selectedScopeFor(entry);
      if (!entries.length) return;
      setClipboard({ mode: cut ? "cut" : "copy", entries });
      setSelectedEntry(entry ?? entries[0] ?? null);
      setSelectedEntries(selectionMap(entries));
      closeMenu();
      void navigator.clipboard
        ?.writeText(entries.map((item) => cheminAffiche(item.absolutePath)).join("\n"))
        .catch(() => {});
    },
    [closeMenu, selectedScopeFor],
  );

  const rememberDeletedEntries = useCallback((entries: DeletedEntryBatch) => {
    if (!entries.length) return;
    deletedEntryBatchesRef.current = [
      ...deletedEntryBatchesRef.current.slice(-19),
      entries,
    ];
  }, []);

  const restoreLastDeletedEntries = useCallback(async () => {
    if (restoringDeletedEntriesRef.current) return;
    const batch = deletedEntryBatchesRef.current.pop();
    if (!batch?.length) return;

    restoringDeletedEntriesRef.current = true;
    closeMenu();
    try {
      setActionError(null);
      const restored = await api.restoreDeletedEntries(workspacePath, batch);
      setSelectedEntry(restored[0] ?? null);
      setSelectedEntries(selectionMap(restored));
      refresh();
      window.setTimeout(() => bodyRef.current?.focus(), 0);
    } catch (err) {
      deletedEntryBatchesRef.current.push(batch);
      setActionError(errorText(err));
    } finally {
      restoringDeletedEntriesRef.current = false;
    }
  }, [closeMenu, refresh, workspacePath]);

  const deleteEntries = useCallback(
    async (entry: WorkspaceEntry | null) => {
      const entries = selectedScopeFor(entry);
      if (!entries.length) return;
      closeMenu();
      const confirmed = window.confirm(deleteConfirmationText(entries));
      if (!confirmed) return;
      const deleted: DeletedEntryBatch = [];
      try {
        setActionError(null);
        for (const item of entries) {
          const trashed = await api.trashEntry(workspacePath, item.relativePath);
          deleted.push(trashed);
          onEntryDeleted?.(item);
        }
        rememberDeletedEntries(deleted);
        setSelectedEntry(null);
        setSelectedEntries((prev) => {
          const next = { ...prev };
          for (const item of entries) {
            delete next[item.relativePath];
          }
          return next;
        });
        refresh();
        window.setTimeout(() => bodyRef.current?.focus(), 0);
      } catch (err) {
        rememberDeletedEntries(deleted);
        refresh();
        setActionError(errorText(err));
      }
    },
    [
      closeMenu,
      onEntryDeleted,
      refresh,
      rememberDeletedEntries,
      selectedScopeFor,
      workspacePath,
    ],
  );

  const revealEntry = useCallback(
    async (entry: WorkspaceEntry | null) => {
      if (!entry) return;
      closeMenu();
      try {
        setActionError(null);
        await api.revealEntry(workspacePath, entry.relativePath);
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [closeMenu, workspacePath],
  );

  const openEntryWith = useCallback(
    async (entry: WorkspaceEntry | null) => {
      if (!entry) return;
      closeMenu();
      try {
        setActionError(null);
        await api.openEntryWith(workspacePath, entry.relativePath);
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [closeMenu, workspacePath],
  );

  const copyEntryPaths = useCallback(
    async (entry: WorkspaceEntry | null, mode: "absolute" | "relative") => {
      const entries = selectedScopeFor(entry);
      if (!entries.length) return;
      closeMenu();
      setSelectedEntry(entry ?? entries[0] ?? null);
      setSelectedEntries(selectionMap(entries));
      try {
        setActionError(null);
        if (!navigator.clipboard) {
          throw new Error("Le presse-papiers est indisponible.");
        }
        const text = entries
          .map((item) =>
            mode === "absolute"
              ? cheminAffiche(item.absolutePath)
              : cheminRelatifSysteme(item.relativePath, EST_WINDOWS),
          )
          .join("\n");
        await navigator.clipboard.writeText(text);
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [closeMenu, selectedScopeFor],
  );

  const pasteInto = useCallback(
    async (entry: WorkspaceEntry | null) => {
      closeMenu();
      const targetRelativePath = targetDirectoryFor(entry);
      try {
        setActionError(null);
        if (clipboard?.entries.length) {
          const sources = clipboard.entries.map((item) => item.relativePath);
          const pasted = await api.copyEntries(
            workspacePath,
            sources,
            targetRelativePath,
            clipboard.mode === "cut",
          );
          if (clipboard.mode === "cut") {
            onEntriesMoved?.(
              clipboard.entries.map((from, index) => ({
                from,
                to: pasted[index] ?? from,
              })),
            );
            setClipboard(null);
          }
          setSelectedEntry(pasted[0] ?? entry);
          setSelectedEntries(selectionMap(pasted));
          refresh();
          return;
        }

        const paths = await readExternalClipboardPaths();
        if (!paths.length) {
          setActionError("Le presse-papiers ne contient aucun fichier à coller.");
          return;
        }
        await api.importPaths(
          workspacePath,
          paths,
          targetRelativePath ?? undefined,
        );
        refresh();
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [clipboard, closeMenu, onEntriesMoved, refresh, workspacePath],
  );

  const clearInternalDragState = useCallback(() => {
    draggedEntriesRef.current = null;
    setInternalDragActive(false);
    setInternalDropTargetRelative(null);
    setInternalDropHoverRelative(null);
    setDragPreview(null);
    if (hoverExpandTimerRef.current !== null) {
      window.clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
    hoverExpandPathRef.current = null;
  }, []);

  const dropTargetAtPoint = useCallback(
    (
      x: number,
      y: number,
      dragged: WorkspaceEntry[],
    ): DropPointTarget | null => {
      const body = bodyRef.current;
      const element = document.elementFromPoint(x, y);
      if (!body || !element || !body.contains(element)) return null;

      const row = (element as Element).closest(
        ".tree-row[data-entry-path]",
      ) as HTMLElement | null;
      if (row && body.contains(row)) {
        const relativePath = row.dataset.entryPath;
        const kind = row.dataset.entryKind;
        if (!relativePath || (kind !== "file" && kind !== "directory")) {
          return null;
        }
        const entry = visibleEntryByPath.get(relativePath);
        if (!entry) return null;
        const target = dropTargetForEntry(entry, dragged);
        if (target === undefined) return null;
        return {
          targetRelativePath: target,
          hoverRelativePath: relativePath,
        };
      }

      if (!canMoveEntriesToTarget(dragged, null)) return null;
      return { targetRelativePath: null, hoverRelativePath: null };
    },
    [visibleEntryByPath],
  );

  const moveEntriesInto = useCallback(
    async (entries: WorkspaceEntry[], targetRelativePath: string | null) => {
      const movable = compactSelection(entries);
      if (!movable.length) return;
      if (!canMoveEntriesToTarget(movable, targetRelativePath)) return;

      try {
        setActionError(null);
        const moved = await api.copyEntries(
          workspacePath,
          movable.map((entry) => entry.relativePath),
          targetRelativePath,
          true,
        );
        onEntriesMoved?.(
          movable.map((from, index) => ({
            from,
            to: moved[index] ?? from,
          })),
        );
        setSelectedEntry(moved[0] ?? null);
        setSelectedEntries(selectionMap(moved));
        refresh();
      } catch (err) {
        setActionError(errorText(err));
      }
    },
    [onEntriesMoved, refresh, workspacePath],
  );

  const draggedEntriesFromEvent = useCallback(
    (event: React.DragEvent): WorkspaceEntry[] => {
      const parsed = parseInternalDragEntries(event.dataTransfer);
      return parsed.length ? parsed : draggedEntriesRef.current ?? [];
    },
    [],
  );

  const hasActiveInternalDrag = useCallback((event: React.DragEvent) => {
    return (
      Boolean(draggedEntriesRef.current?.length) ||
      hasInternalDragPayload(event.dataTransfer)
    );
  }, []);

  const queueHoverExpand = useCallback(
    (entry: WorkspaceEntry) => {
      if (entry.kind !== "directory") return;
      const current = expandedRef.current[entry.relativePath];
      if (current?.expanded) return;
      if (hoverExpandPathRef.current === entry.relativePath) return;

      if (hoverExpandTimerRef.current !== null) {
        window.clearTimeout(hoverExpandTimerRef.current);
      }
      hoverExpandPathRef.current = entry.relativePath;
      hoverExpandTimerRef.current = window.setTimeout(() => {
        hoverExpandTimerRef.current = null;
        hoverExpandPathRef.current = null;
        void expandDirectory(entry);
      }, 650);
    },
    [expandDirectory],
  );

  const updatePointerDropTarget = useCallback(
    (x: number, y: number, dragged: WorkspaceEntry[]) => {
      const target = dropTargetAtPoint(x, y, dragged);
      if (!target) {
        setInternalDropTargetRelative(null);
        setInternalDropHoverRelative(null);
        return null;
      }

      setInternalDropTargetRelative(target.targetRelativePath);
      setInternalDropHoverRelative(target.hoverRelativePath);

      if (target.hoverRelativePath && target.targetRelativePath === target.hoverRelativePath) {
        const hovered = visibleEntryByPath.get(target.hoverRelativePath);
        if (hovered?.kind === "directory") queueHoverExpand(hovered);
      }

      return target;
    },
    [dropTargetAtPoint, queueHoverExpand, visibleEntryByPath],
  );

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const state = pointerDragRef.current;
      if (!state || event.pointerId !== state.pointerId) return;

      const distance = Math.hypot(
        event.clientX - state.startX,
        event.clientY - state.startY,
      );
      if (!state.active && distance < POINTER_DRAG_THRESHOLD_PX) return;

      if (!state.active) {
        state.active = true;
        suppressNextClickRef.current = true;
        draggedEntriesRef.current = state.entries;
        setSelectedEntry(state.entry);
        setSelectedEntries(selectionMap(state.entries));
        setInternalDragActive(true);
      }

      event.preventDefault();
      setDragPreview({ x: event.clientX, y: event.clientY, entries: state.entries });
      updatePointerDropTarget(event.clientX, event.clientY, state.entries);
    };

    const onPointerUp = (event: PointerEvent) => {
      const state = pointerDragRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      pointerDragRef.current = null;

      if (!state.active) return;
      event.preventDefault();
      suppressNextClickRef.current = true;
      const target = dropTargetAtPoint(event.clientX, event.clientY, state.entries);
      clearInternalDragState();
      if (!target) return;
      void moveEntriesInto(state.entries, target.targetRelativePath);
    };

    const onPointerCancel = (event: PointerEvent) => {
      const state = pointerDragRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      pointerDragRef.current = null;
      clearInternalDragState();
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [
    clearInternalDragState,
    dropTargetAtPoint,
    moveEntriesInto,
    updatePointerDropTarget,
  ]);

  const handleEntryPointerDown = useCallback(
    (entry: WorkspaceEntry, event: React.PointerEvent) => {
      if (event.button !== 0) return;
      if (editState) return;
      const entries = selectedScopeFor(entry);
      pointerDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        entry,
        entries: entries.length ? entries : [entry],
        active: false,
      };
    },
    [editState, selectedScopeFor],
  );

  const suppressClickAfterDrag = useCallback((event: React.MouseEvent) => {
    if (!suppressNextClickRef.current) return false;
    suppressNextClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }, []);

  const handleEntryDragStart = useCallback(
    (entry: WorkspaceEntry, event: React.DragEvent) => {
      bodyRef.current?.focus();
      closeMenu();

      const entries = selectedScopeFor(entry);
      const dragged = entries.length ? entries : [entry];
      draggedEntriesRef.current = dragged;
      setInternalDragActive(true);
      setInternalDropTargetRelative(null);
      setSelectedEntry(entry);
      setSelectedEntries(selectionMap(dragged));

      if (entry.kind === "file" && dragged.length === 1) {
        onDragFile(entry, event);
      }

      event.dataTransfer.setData(
        INTERNAL_DRAG_MIME,
        JSON.stringify({ entries: dragged } satisfies InternalDragPayload),
      );
      event.dataTransfer.setData(
        "text/plain",
        dragged.map((item) => item.relativePath).join("\n"),
      );
      event.dataTransfer.effectAllowed = "copyMove";
    },
    [closeMenu, onDragFile, selectedScopeFor],
  );

  const handleEntryDragEnd = useCallback(() => {
    clearInternalDragState();
  }, [clearInternalDragState]);

  const handleEntryDragOver = useCallback(
    (entry: WorkspaceEntry, event: React.DragEvent) => {
      if (!hasActiveInternalDrag(event)) return;
      const dragged = draggedEntriesFromEvent(event);
      if (!dragged.length) return;
      const target = dropTargetForEntry(entry, dragged);
      if (target === undefined) return;

      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      setInternalDragActive(true);
      setInternalDropTargetRelative(target);
      setInternalDropHoverRelative(entry.relativePath);
      if (target === entry.relativePath) queueHoverExpand(entry);
    },
    [draggedEntriesFromEvent, hasActiveInternalDrag, queueHoverExpand],
  );

  const handleEntryDrop = useCallback(
    async (entry: WorkspaceEntry, event: React.DragEvent) => {
      if (!hasActiveInternalDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const dragged = draggedEntriesFromEvent(event);
      const target = dropTargetForEntry(entry, dragged);
      clearInternalDragState();
      if (target === undefined) return;
      await moveEntriesInto(dragged, target);
    },
    [clearInternalDragState, draggedEntriesFromEvent, hasActiveInternalDrag, moveEntriesInto],
  );

  const handleRootDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasActiveInternalDrag(event)) return;
      if ((event.target as Element).closest(".tree-row")) return;
      const dragged = draggedEntriesFromEvent(event);
      if (!dragged.length) return;
      if (!canMoveEntriesToTarget(dragged, null)) return;

      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setInternalDragActive(true);
      setInternalDropTargetRelative(null);
      setInternalDropHoverRelative(null);
    },
    [draggedEntriesFromEvent, hasActiveInternalDrag],
  );

  const handleRootDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasActiveInternalDrag(event)) return;
      if ((event.target as Element).closest(".tree-row")) return;
      event.preventDefault();
      const dragged = draggedEntriesFromEvent(event);
      clearInternalDragState();
      await moveEntriesInto(dragged, null);
    },
    [clearInternalDragState, draggedEntriesFromEvent, hasActiveInternalDrag, moveEntriesInto],
  );

  const handleRootDragLeave = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (next instanceof Node && bodyRef.current?.contains(next)) return;
      setInternalDragActive(false);
      setInternalDropTargetRelative(null);
      setInternalDropHoverRelative(null);
    },
    [],
  );

  const handleBodyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (editState) return;
      const entry = selectedEntry;
      const command = event.metaKey || event.ctrlKey;

      if (
        command &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "z"
      ) {
        event.preventDefault();
        void restoreLastDeletedEntries();
        return;
      }
      // explorateur — Ctrl+C (Cmd+C) : copie l'élément ET son chemin absolu ;
      // Ctrl+Maj+C (Cmd+Maj+C) : chemin relatif au dossier ouvert.
      const copieChemin = raccourciCopieChemin(event, EST_MAC);
      if (copieChemin && entry) {
        event.preventDefault();
        if (copieChemin === "absolu") {
          // copySelection écrit aussi le chemin absolu (nettoyé) dans le presse-papiers.
          copySelection(entry, false);
        } else {
          void copyEntryPaths(entry, "relative");
        }
        return;
      }
      if (command && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copySelection(entry, false);
        return;
      }
      if (command && event.key.toLowerCase() === "x") {
        event.preventDefault();
        copySelection(entry, true);
        return;
      }
      if (command && event.key.toLowerCase() === "v") {
        event.preventDefault();
        void pasteInto(entry);
        return;
      }
      if (event.shiftKey && event.key === "Tab") {
        event.preventDefault();
        if (entry) toggleKeyboardSelection(entry);
        return;
      }
      if (event.key === "F2") {
        event.preventDefault();
        startRename(entry);
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        void deleteEntries(entry);
        return;
      }
      // explorateur — navigation clavier (flèches, Début/Fin, Entrée).
      if (
        !command &&
        !event.altKey &&
        TOUCHES_NAVIGATION.includes(event.key)
      ) {
        const action = actionClavier(
          visibleEntries,
          entry?.relativePath ?? null,
          event.key,
          (path) => Boolean(expandedRef.current[path]?.expanded),
        );
        event.preventDefault();
        if (!action) return;
        const cible = visibleEntryByPath.get(action.relativePath);
        if (!cible) return;
        if (action.type === "selectionner") {
          if (event.shiftKey && entry) {
            setSelectedEntries(
              selectionMap(
                entriesInVisibleRange(visibleEntries, entry.relativePath, cible.relativePath),
              ),
            );
            setSelectedEntry(cible);
          } else {
            selectOnly(cible);
          }
        } else if (action.type === "deplier") {
          void expandDirectory(cible);
        } else if (action.type === "replier") {
          void toggle(cible);
        }
        return;
      }
      if (event.key === "Enter" && entry) {
        event.preventDefault();
        if (entry.kind === "directory") void toggle(entry);
        else onOpenFile(entry);
      }
    },
    [
      copyEntryPaths,
      expandDirectory,
      selectOnly,
      visibleEntries,
      visibleEntryByPath,
      copySelection,
      deleteEntries,
      editState,
      onOpenFile,
      pasteInto,
      restoreLastDeletedEntries,
      selectedEntry,
      startRename,
      toggle,
      toggleKeyboardSelection,
    ],
  );

  const cutRelativePaths = useMemo(() => {
    if (clipboard?.mode !== "cut") return new Set<string>();
    return new Set(clipboard.entries.map((entry) => entry.relativePath));
  }, [clipboard]);

  const effectiveDropActive = Boolean(dropActive || internalDragActive);
  const effectiveDropTargetRelative = internalDragActive
    ? internalDropTargetRelative
    : dropActive
      ? dropTargetRelative ?? null
      : null;
  const rootTarget =
    effectiveDropActive &&
    (effectiveDropTargetRelative === null || effectiveDropTargetRelative === "");
  const rootCreate =
    editState?.mode === "create" && editState.parentRelativePath === null
      ? editState
      : null;

  return (
    <div
      ref={bodyRef}
      className="sidebar__body"
      data-drop-active={effectiveDropActive ? "true" : "false"}
      data-drop-root={rootTarget ? "true" : "false"}
      tabIndex={0}
      onKeyDown={handleBodyKeyDown}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={(event) => void handleRootDrop(event)}
      onContextMenu={(event) => {
        if ((event.target as Element).closest(".tree-row")) return;
        // clavier (touche Menu, Maj+F10) : menu de la ligne sélectionnée.
        if (event.button !== 2 && selectedEntry) {
          const ligne = Array.from(bodyRef.current?.querySelectorAll<HTMLElement>(".tree-row[data-entry-path]") ?? []).find(
            (el) => el.dataset.entryPath === selectedEntry.relativePath,
          );
          const r = ligne?.getBoundingClientRect();
          if (r) {
            event.preventDefault();
            setMenu({ x: Math.max(8, Math.min(r.left + 24, window.innerWidth - 204)), y: Math.max(8, Math.min(r.bottom, window.innerHeight - 548)), entry: selectedEntry });
            return;
          }
        }
        openContextMenu(event, null);
      }}
      onMouseDown={() => bodyRef.current?.focus()}
    >
      {(rootError || actionError) && (
        <div className="tree-error" onClick={() => setActionError(null)}>
          {actionError ?? rootError}
        </div>
      )}
      {rootCreate && (
        <InlineEditRow
          depth={0}
          kind={rootCreate.kind}
          value={rootCreate.draft}
          onChange={updateDraft}
          onSubmit={submitEdit}
          onCancel={cancelEdit}
        />
      )}
      {/* 0.1.91 : le dossier de travail, replié par défaut (contenu lu au clic). */}
      <div
        className="tree-row tree-row--racine"
        data-testid="arbre-racine"
        role="treeitem"
        aria-expanded={racineOuverte}
        style={{ paddingLeft: 6 }}
        onClick={() => setRacineOuverte((v) => !v)}
        title={workspacePath}
      >
        <Icon icon={racineOuverte ? "codicon:chevron-down" : "codicon:chevron-right"} width={14} />
        <span className="tree-row__name">{nomRacine(workspacePath)}</span>
      </div>
      {racineOuverte && sortedRoots.map((entry) => (
        <TreeNode
          tri={tri}
          key={entry.relativePath}
          entry={entry}
          depth={0}
          expanded={expanded}
          editState={editState}
          selectedRelativePaths={selectedRelativePaths}
          cutRelativePaths={cutRelativePaths}
          toggle={toggle}
          activeFile={activeFile}
          onOpenFile={onOpenFile}
          onDragStart={handleEntryDragStart}
          onDragEnd={handleEntryDragEnd}
          onPointerDown={handleEntryPointerDown}
          suppressClick={suppressClickAfterDrag}
          onEntryDragOver={handleEntryDragOver}
          onEntryDrop={(entry, event) => void handleEntryDrop(entry, event)}
          onSelect={selectEntry}
          onContextMenu={openContextMenu}
          onChangeDraft={updateDraft}
          onSubmitEdit={submitEdit}
          onCancelEdit={cancelEdit}
          dropTargetRelative={
            effectiveDropActive ? effectiveDropTargetRelative : null
          }
          dropHoverRelative={
            effectiveDropActive ? internalDropHoverRelative : null
          }
          git={carteGit}
        />
      ))}
      {racineOuverte && !roots.length && !rootCreate && !rootError && (
        <div className="tree-empty">Aucun fichier</div>
      )}
      {menu && (
        <TreeContextMenu
          menu={menu}
          hasClipboard={Boolean(clipboard?.entries.length)}
          onNewFile={() => void startCreate("file", menu.entry)}
          onNewFolder={() => void startCreate("directory", menu.entry)}
          onOpen={() => {
            if (!menu.entry) return;
            closeMenu();
            if (menu.entry.kind === "directory") void toggle(menu.entry);
            else onOpenFile(menu.entry);
          }}
          onRename={() => startRename(menu.entry)}
          onReveal={() => void revealEntry(menu.entry)}
          onOpenWith={() => void openEntryWith(menu.entry)}
          onCopy={() => copySelection(menu.entry, false)}
          onCut={() => copySelection(menu.entry, true)}
          onCopyPath={() => void copyEntryPaths(menu.entry, "absolute")}
          onCopyRelativePath={() => void copyEntryPaths(menu.entry, "relative")}
          onPaste={() => void pasteInto(menu.entry)}
          onDelete={() => void deleteEntries(menu.entry)}
          onSearchFolder={menu.entry?.kind === "directory" ? () => { const e = menu.entry; closeMenu(); if (e) demanderRechercheDossier(e.relativePath); } : undefined}
          editeurs={editeurs.filter((ed) => ed.dossier || menu.entry?.kind === "file").slice(0, 3)}
          onOpenIn={(id) => {
            const e = menu.entry;
            closeMenu();
            // Fichier ouvert dans l'éditeur : à la ligne du curseur.
            const p = e?.kind === "file" ? positionCurseur(e.relativePath) : null;
            void ouvrirDansEditeur(id, workspacePath, e?.relativePath, p?.ligne, p?.colonne).catch((err) => setActionError(errorText(err)));
          }}
          onRefresh={() => {
            closeMenu();
            refresh();
          }}
        />
      )}
      {dragPreview && <DragPreview preview={dragPreview} />}
    </div>
  );
});

function DragPreview({ preview }: { preview: DragPreviewState }) {
  const first = preview.entries[0];
  if (!first) return null;
  const count = preview.entries.length;
  return (
    <div
      className="tree-drag-preview"
      style={{
        transform: `translate3d(${preview.x + 12}px, ${preview.y + 12}px, 0)`,
      }}
    >
      <span className="tree-drag-preview__icon">
        <EntryIcon entry={first} open={false} />
      </span>
      <span className="tree-drag-preview__name">{first.name}</span>
      {count > 1 && <span className="tree-drag-preview__count">{count}</span>}
    </div>
  );
}

type NodeProps = {
  entry: WorkspaceEntry;
  depth: number;
  expanded: Record<string, NodeState>;
  editState: EditState | null;
  selectedRelativePaths: Set<string>;
  cutRelativePaths: Set<string>;
  toggle: (entry: WorkspaceEntry) => void;
  activeFile: string | null;
  onOpenFile: (entry: WorkspaceEntry) => void;
  onDragStart: (entry: WorkspaceEntry, event: React.DragEvent) => void;
  onDragEnd: () => void;
  onPointerDown: (entry: WorkspaceEntry, event: React.PointerEvent) => void;
  suppressClick: (event: React.MouseEvent) => boolean;
  onEntryDragOver: (entry: WorkspaceEntry, event: React.DragEvent) => void;
  onEntryDrop: (entry: WorkspaceEntry, event: React.DragEvent) => void;
  onSelect: (entry: WorkspaceEntry, event?: React.MouseEvent) => void;
  onContextMenu: (event: React.MouseEvent, entry: WorkspaceEntry) => void;
  onChangeDraft: (draft: string) => void;
  onSubmitEdit: () => void;
  onCancelEdit: () => void;
  dropTargetRelative: string | null;
  dropHoverRelative: string | null;
  tri: TriExplorateur;
  /** état git du dossier (couleurs). */
  git: CarteGit | null;
};

const TreeNode = memo(function TreeNode({
  entry,
  depth,
  expanded,
  editState,
  selectedRelativePaths,
  cutRelativePaths,
  toggle,
  activeFile,
  onOpenFile,
  onDragStart,
  onDragEnd,
  onPointerDown,
  suppressClick,
  onEntryDragOver,
  onEntryDrop,
  onSelect,
  onContextMenu,
  onChangeDraft,
  onSubmitEdit,
  onCancelEdit,
  dropTargetRelative,
  dropHoverRelative,
  tri,
  git,
}: NodeProps) {
  const isDir = entry.kind === "directory";
  const etatGit = etatDe(git, entry.relativePath, isDir);
  const state = expanded[entry.relativePath];
  const open = Boolean(state?.expanded);
  const childCreate =
    editState?.mode === "create" &&
    editState.parentRelativePath === entry.relativePath
      ? editState
      : null;
  const rename =
    editState?.mode === "rename" &&
    editState.entry.relativePath === entry.relativePath
      ? editState
      : null;

  const handleClick = (event: React.MouseEvent) => {
    if (suppressClick(event)) return;
    onSelect(entry, event);
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    if (isDir) toggle(entry);
    else onOpenFile(entry);
  };

  const iconName = isDir ? folderIcon(entry.name, open) : fileIcon(entry.name);
  const showCaret =
    isDir && (entry.hasChildren || state?.children?.length || open || childCreate);
  const dropTarget =
    dropHoverRelative !== null
      ? dropHoverRelative === entry.relativePath
      : isDir &&
        dropTargetRelative !== null &&
        dropTargetRelative === entry.relativePath;

  return (
    <>
      {rename ? (
        <InlineEditRow
          depth={depth}
          kind={entry.kind}
          iconName={iconName}
          value={rename.draft}
          onChange={onChangeDraft}
          onSubmit={onSubmitEdit}
          onCancel={onCancelEdit}
        />
      ) : (
        <div
          className="tree-row"
          data-kind={entry.kind}
          data-active={
            !isDir && activeFile === entry.relativePath ? "true" : "false"
          }
          data-selected={
            selectedRelativePaths.has(entry.relativePath) ? "true" : "false"
          }
          data-cut={cutRelativePaths.has(entry.relativePath) ? "true" : "false"}
          data-drop-target={dropTarget ? "true" : "false"}
          data-drop-path={isDir ? entry.relativePath : undefined}
          data-entry-path={entry.relativePath}
          data-entry-kind={entry.kind}
          data-git={etatGit ?? undefined}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={handleClick}
          onContextMenu={(event) => onContextMenu(event, entry)}
          draggable={false}
          onPointerDown={(event) => onPointerDown(entry, event)}
          onDragStart={(event) => onDragStart(entry, event)}
          onDragEnd={onDragEnd}
          onDragOver={(event) => onEntryDragOver(entry, event)}
          onDrop={(event) => onEntryDrop(entry, event)}
        >
          <span
            className="tree-row__caret"
            data-empty={!isDir || !showCaret ? "true" : "false"}
          >
            {isDir && showCaret ? (
              <Icon
                icon={
                  open
                    ? "solar:alt-arrow-down-linear"
                    : "solar:alt-arrow-right-linear"
                }
                width={12}
                height={12}
              />
            ) : null}
          </span>
          <span className="tree-row__icon">
            <EntryIcon entry={entry} open={open} iconName={iconName} />
          </span>
          <span className="tree-row__name">{entry.name}</span>
          {etatGit && LIBELLES_GIT[etatGit].lettre ? (
            <span className="tree-row__git" title={LIBELLES_GIT[etatGit].titre} aria-label={LIBELLES_GIT[etatGit].titre}>
              {isDir ? "•" : LIBELLES_GIT[etatGit].lettre}
            </span>
          ) : null}
        </div>
      )}
      {isDir && open && (
        <>
          {childCreate && (
            <InlineEditRow
              depth={depth + 1}
              kind={childCreate.kind}
              value={childCreate.draft}
              onChange={onChangeDraft}
              onSubmit={onSubmitEdit}
              onCancel={onCancelEdit}
            />
          )}
          {state.loading && (
            <div
              className="tree-row tree-row--sub"
              style={{ paddingLeft: 8 + (depth + 1) * 14 }}
            >
              <span className="tree-row__caret" data-empty="true" />
              <span className="tree-row__icon">
                <Icon icon="solar:refresh-linear" width={14} height={14} />
              </span>
              <span className="tree-row__name" style={{ color: "var(--text-3)" }}>
                chargement…
              </span>
            </div>
          )}
          {state.error && !state.loading && (
            <div
              className="tree-row tree-row--sub"
              style={{ paddingLeft: 8 + (depth + 1) * 14 }}
            >
              <span className="tree-row__caret" data-empty="true" />
              <span className="tree-row__icon">
                <Icon icon="solar:danger-triangle-linear" width={14} height={14} />
              </span>
              <span className="tree-row__name" style={{ color: "var(--danger)" }}>
                {state.error}
              </span>
            </div>
          )}
          {state.children && trierEntrees(state.children, tri).map((child) => (
            <TreeNode
              tri={tri}
              key={child.relativePath}
              entry={child}
              depth={depth + 1}
              expanded={expanded}
              editState={editState}
              selectedRelativePaths={selectedRelativePaths}
              cutRelativePaths={cutRelativePaths}
              toggle={toggle}
              activeFile={activeFile}
              onOpenFile={onOpenFile}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onPointerDown={onPointerDown}
              suppressClick={suppressClick}
              onEntryDragOver={onEntryDragOver}
              onEntryDrop={onEntryDrop}
              onSelect={onSelect}
              onContextMenu={onContextMenu}
              onChangeDraft={onChangeDraft}
              onSubmitEdit={onSubmitEdit}
              onCancelEdit={onCancelEdit}
              dropTargetRelative={dropTargetRelative}
              dropHoverRelative={dropHoverRelative}
              git={git}
            />
          ))}
        </>
      )}
    </>
  );
});

function InlineEditRow({
  depth,
  kind,
  iconName,
  value,
  onChange,
  onSubmit,
  onCancel,
}: {
  depth: number;
  kind: WorkspaceEntry["kind"];
  iconName?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const ignoreNextBlurRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div
      className="tree-row tree-row--editing"
      data-kind={kind}
      style={{ paddingLeft: 8 + depth * 14 }}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="tree-row__caret" data-empty="true" />
      <span className="tree-row__icon">
        <Icon
          icon={
            iconName ??
            (kind === "directory"
              ? "vscode-icons:default-folder"
              : "vscode-icons:default-file")
          }
          width={16}
          height={16}
        />
      </span>
      <input
        ref={inputRef}
        className="tree-row__input"
        value={value}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          if (ignoreNextBlurRef.current) {
            ignoreNextBlurRef.current = false;
            return;
          }
          onSubmit();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmit();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            ignoreNextBlurRef.current = true;
            onCancel();
          }
        }}
      />
    </div>
  );
}

function EntryIcon({
  entry,
  open,
  iconName,
}: {
  entry: WorkspaceEntry;
  open: boolean;
  iconName?: string;
}) {
  if (entry.kind === "file" && isDesignMarkdown(entry.name)) {
    return <DesignMarkdownIcon />;
  }
  if (entry.kind === "file" && isAgentsMarkdown(entry.name)) {
    return <AgentsMarkdownIcon />;
  }
  if (entry.kind === "file" && isClaudeMarkdown(entry.name)) {
    return <ClaudeMarkdownIcon />;
  }
  return (
    <Icon
      icon={iconName ?? (entry.kind === "directory" ? folderIcon(entry.name, open) : fileIcon(entry.name))}
      width={16}
      height={16}
    />
  );
}

function DesignMarkdownIcon() {
  return (
    <svg
      className="design-file-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="14" height="14" rx="3" fill="#18181b" />
      <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.2" fill="#fff7ed" />
      <path
        d="M4.1 11.7 5 8.5l4.9-4.9a1.2 1.2 0 0 1 1.7 0l.8.8a1.2 1.2 0 0 1 0 1.7L7.5 11l-3.4.7Z"
        fill="#2563eb"
      />
      <path
        d="m9.6 3.9 2.5 2.5M5 8.5 7.5 11"
        stroke="#f8fafc"
        strokeWidth="1"
        strokeLinecap="round"
      />
      <circle cx="5" cy="4.7" r="1.2" fill="#ec4899" />
      <rect x="9.4" y="10.2" width="2.8" height="2.1" rx=".6" fill="#22c55e" />
    </svg>
  );
}

function isDesignMarkdown(name: string): boolean {
  return name.toLowerCase() === "design.md";
}

function AgentsMarkdownIcon() {
  // Terminal prompt mark (`>_` inside a circle) used for AGENTS.md files,
  // mirroring the dedicated DesignMarkdownIcon treatment for design.md.
  return (
    <svg
      className="agents-file-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="8"
        cy="8"
        r="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M5.6 5.4 7.7 8l-2.1 2.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.6 10.6h2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function isAgentsMarkdown(name: string): boolean {
  return name.toLowerCase() === "agents.md";
}

function ClaudeMarkdownIcon() {
  // Anthropic-style terracotta sunburst used for CLAUDE.md files.
  // 12 irregular rays radiating from a small central core.
  return (
    <svg
      className="claude-file-icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <polygon
        fill="#D97757"
        points="8,1 8.5,6.1 10.8,2.7 9.4,6.6 13.8,4.4 9.9,7.5 14.2,8 9.9,8.5 13.9,11.7 9.4,9.4 10.7,13.1 8.5,9.9 8,14.5 7.5,9.9 5,13.2 6.6,9.4 2.1,11.4 6.1,8.5 1.8,8 6.1,7.5 2.1,4.3 6.6,6.6 5.1,3 7.5,6.1"
      />
    </svg>
  );
}

function isClaudeMarkdown(name: string): boolean {
  return name.toLowerCase() === "claude.md";
}

function TreeContextMenu({
  menu,
  hasClipboard,
  onNewFile,
  onNewFolder,
  onOpen,
  onRename,
  onReveal,
  onOpenWith,
  onCopy,
  onCut,
  onCopyPath,
  onCopyRelativePath,
  onPaste,
  onDelete,
  onRefresh,
  onSearchFolder,
  editeurs = [],
  onOpenIn,
}: {
  menu: ContextMenuState;
  hasClipboard: boolean;
  onNewFile: () => void;
  onNewFolder: () => void;
  onOpen: () => void;
  onRename: () => void;
  onReveal: () => void;
  onOpenWith: () => void;
  onCopy: () => void;
  onCut: () => void;
  onCopyPath: () => void;
  onCopyRelativePath: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onRefresh: () => void;
  /** volet de recherche limité à ce dossier. */
  onSearchFolder?: () => void;
  /** éditeurs du poste proposés (« Ouvrir dans … »). */
  editeurs?: Editeur[];
  onOpenIn?: (editeur: string) => void;
}) {
  const entry = menu.entry;

  return (
    <div
      className="tree-menu"
      role="menu"
      style={{ left: menu.x, top: menu.y }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {entry && (
        <MenuItem
          icon={entry.kind === "directory" ? "solar:folder-open-linear" : "solar:file-text-linear"}
          label={entry.kind === "directory" ? "Ouvrir le dossier" : "Ouvrir"}
          onClick={onOpen}
        />
      )}
      {entry && entry.kind === "file" && (
        <MenuItem
          icon="solar:widget-add-linear"
          label="Ouvrir avec…"
          onClick={onOpenWith}
        />
      )}
      {onSearchFolder && (
        <MenuItem icon="solar:magnifer-linear" label="Rechercher dans ce dossier" onClick={onSearchFolder} />
      )}
      {onOpenIn &&
        editeurs.map((ed) => (
          <MenuItem key={ed.id} icon="solar:code-square-linear" label={`Ouvrir dans ${ed.nom}`} onClick={() => onOpenIn(ed.id)} />
        ))}
      <MenuItem icon="solar:document-add-linear" label="Nouveau fichier" onClick={onNewFile} />
      <MenuItem
        icon="solar:add-folder-linear"
        label="Nouveau dossier"
        onClick={onNewFolder}
      />
      <MenuSeparator />
      {entry && (
        <>
          <MenuItem icon="solar:copy-linear" label="Copier" onClick={onCopy} />
          <MenuItem icon="solar:scissors-linear" label="Couper" onClick={onCut} />
          <MenuSeparator />
          <MenuItem
            icon="solar:link-linear"
            label="Copier le chemin"
            hint={libelleRaccourci(false, EST_MAC)}
            onClick={onCopyPath}
          />
          <MenuItem
            icon="solar:branching-paths-down-linear"
            label="Copier le chemin relatif"
            hint={libelleRaccourci(true, EST_MAC)}
            onClick={onCopyRelativePath}
          />
        </>
      )}
      <MenuItem
        icon="solar:clipboard-list-linear"
        label={hasClipboard ? "Coller" : "Coller depuis le presse-papiers"}
        onClick={onPaste}
      />
      {entry && (
        <>
          <MenuSeparator />
          <MenuItem icon="solar:pen-linear" label="Renommer" onClick={onRename} />
          <MenuItem
            icon="solar:folder-open-linear"
            label={LIBELLE_REVELER}
            onClick={onReveal}
          />
          <MenuItem
            icon="solar:trash-bin-trash-linear"
            label="Supprimer"
            danger
            onClick={onDelete}
          />
        </>
      )}
      <MenuSeparator />
      <MenuItem icon="solar:refresh-linear" label="Actualiser" onClick={onRefresh} />
    </div>
  );
}

function MenuItem({
  icon,
  label,
  hint,
  danger,
  onClick,
}: {
  icon: string;
  label: string;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="tree-menu__item"
      data-danger={danger ? "true" : "false"}
      role="menuitem"
      onClick={onClick}
    >
      <Icon icon={icon} width={14} height={14} />
      <span>{label}</span>
      {hint && <span className="tree-menu__hint">{hint}</span>}
    </button>
  );
}

function MenuSeparator() {
  return <div className="tree-menu__separator" role="separator" />;
}

function flattenVisibleEntries(
  entries: WorkspaceEntry[],
  expanded: Record<string, NodeState>,
  tri: TriExplorateur,
): WorkspaceEntry[] {
  const visible: WorkspaceEntry[] = [];
  const visit = (items: WorkspaceEntry[]) => {
    for (const entry of trierEntrees(items, tri)) {
      visible.push(entry);
      const state = expanded[entry.relativePath];
      if (entry.kind === "directory" && state?.expanded && state.children) {
        visit(state.children);
      }
    }
  };
  visit(entries);
  return visible;
}

function entriesInVisibleRange(
  entries: WorkspaceEntry[],
  fromRelativePath: string,
  toRelativePath: string,
): WorkspaceEntry[] {
  const from = entries.findIndex(
    (entry) => entry.relativePath === fromRelativePath,
  );
  const to = entries.findIndex((entry) => entry.relativePath === toRelativePath);
  if (from < 0 || to < 0) {
    const entry = entries[to] ?? entries[from];
    return entry ? [entry] : [];
  }

  const start = Math.min(from, to);
  const end = Math.max(from, to);
  return entries.slice(start, end + 1);
}

function selectionMap(
  entries: WorkspaceEntry[],
): Record<string, WorkspaceEntry> {
  return entries.reduce<Record<string, WorkspaceEntry>>((acc, entry) => {
    acc[entry.relativePath] = entry;
    return acc;
  }, {});
}

function compactSelection(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.filter(
    (entry) =>
      !entries.some(
        (other) =>
          other.relativePath !== entry.relativePath &&
          other.kind === "directory" &&
          entry.relativePath.startsWith(`${other.relativePath}/`),
      ),
  );
}

function hasInternalDragPayload(dataTransfer: DataTransfer): boolean {
  const types = Array.from(dataTransfer.types);
  return (
    types.includes(INTERNAL_DRAG_MIME) ||
    types.includes("application/x-axecode-file")
  );
}

function parseInternalDragEntries(dataTransfer: DataTransfer): WorkspaceEntry[] {
  const raw = dataTransfer.getData(INTERNAL_DRAG_MIME);
  if (raw) {
    try {
      const payload = JSON.parse(raw) as InternalDragPayload;
      if (Array.isArray(payload.entries)) {
        return payload.entries.filter(isWorkspaceEntry);
      }
    } catch {
      // Ignore malformed drag payloads from older app versions.
    }
  }

  const legacy = dataTransfer.getData("application/x-axecode-file");
  if (!legacy) return [];
  try {
    const parsed = JSON.parse(legacy) as Partial<WorkspaceEntry>;
    if (
      typeof parsed.relativePath !== "string" ||
      typeof parsed.absolutePath !== "string" ||
      typeof parsed.name !== "string"
    ) {
      return [];
    }
    return [
      {
        name: parsed.name,
        relativePath: parsed.relativePath,
        absolutePath: parsed.absolutePath,
        kind: "file",
        hasChildren: false,
      },
    ];
  } catch {
    return [];
  }
}

function isWorkspaceEntry(value: unknown): value is WorkspaceEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const entry = value as Partial<WorkspaceEntry>;
  return (
    typeof entry.name === "string" &&
    typeof entry.relativePath === "string" &&
    typeof entry.absolutePath === "string" &&
    (entry.kind === "file" || entry.kind === "directory") &&
    typeof entry.hasChildren === "boolean"
  );
}

function canMoveEntriesToTarget(
  entries: WorkspaceEntry[],
  targetRelativePath: string | null,
): boolean {
  if (!entries.length) return false;
  const target = targetRelativePath || null;
  return compactSelection(entries).every((entry) => {
    if (!target) return true;
    if (target === entry.relativePath) return false;
    if (entry.kind === "directory" && target.startsWith(`${entry.relativePath}/`)) {
      return false;
    }
    return true;
  });
}

function dropTargetForEntry(
  entry: WorkspaceEntry,
  dragged: WorkspaceEntry[],
): string | null | undefined {
  const preferred =
    entry.kind === "directory"
      ? entry.relativePath
      : parentRelativePath(entry.relativePath);
  if (canMoveEntriesToTarget(dragged, preferred)) return preferred;

  const fallback = parentRelativePath(entry.relativePath);
  if (fallback !== preferred && canMoveEntriesToTarget(dragged, fallback)) {
    return fallback;
  }

  return undefined;
}

function deleteConfirmationText(entries: WorkspaceEntry[]): string {
  if (entries.length === 1) return `Supprimer « ${entries[0].name} » ?`;
  return `Supprimer les ${entries.length} éléments sélectionnés ?`;
}

function targetDirectoryFor(entry: WorkspaceEntry | null): string | null {
  if (!entry) return null;
  if (entry.kind === "directory") return entry.relativePath;
  return parentRelativePath(entry.relativePath);
}

function parentRelativePath(relativePath: string): string | null {
  const idx = relativePath.lastIndexOf("/");
  if (idx <= 0) return null;
  return relativePath.slice(0, idx);
}

async function readExternalClipboardPaths(): Promise<string[]> {
  const nativePaths = await api.readClipboardFilePaths().catch(() => []);
  if (nativePaths.length) return nativePaths;

  const text = await navigator.clipboard?.readText().catch(() => "");
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^file:\/\//, ""))
    .filter((line) => line.startsWith("/") || /^[A-Za-z]:[\\/]/.test(line));
}

// explorateur — menu de tri de l'en-tête de l'explorateur (nom, date, taille, sens, dossiers d'abord).
const LIBELLES_TRI: { cle: CleTri; libelle: string }[] = [
  { cle: "nom", libelle: "Nom" },
  { cle: "date", libelle: "Date de modification" },
  { cle: "taille", libelle: "Taille" },
];

export function MenuTriExplorateur({
  tri,
  onChange,
  classeBouton,
}: {
  tri: TriExplorateur;
  onChange: (tri: TriExplorateur) => void;
  classeBouton: string;
}) {
  const [ouvert, setOuvert] = useState(false);
  const [position, setPosition] = useState<{ x: number; y: number }>({ x: 8, y: 8 });
  const racineRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!ouvert) return;
    const fermer = (event: PointerEvent) => {
      if (racineRef.current?.contains(event.target as Node)) return;
      setOuvert(false);
    };
    const echap = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOuvert(false);
    };
    window.addEventListener("pointerdown", fermer);
    window.addEventListener("keydown", echap);
    return () => {
      window.removeEventListener("pointerdown", fermer);
      window.removeEventListener("keydown", echap);
    };
  }, [ouvert]);

  const coche = (actif: boolean) =>
    actif ? "solar:check-read-linear" : "solar:minus-circle-linear";

  return (
    <span className="tree-sort" ref={racineRef}>
      <button
        type="button"
        className={classeBouton}
        data-action="trier"
        data-active={ouvert ? "true" : "false"}
        title="Trier les fichiers"
        aria-haspopup="menu"
        aria-expanded={ouvert}
        onClick={(event) => {
          // Menu en position fixe sous le bouton (l'en-tête rogne ce qui déborde).
          const r = event.currentTarget.getBoundingClientRect();
          const largeur = 210;
          setPosition({
            x: Math.max(8, Math.min(r.right - largeur, window.innerWidth - largeur - 8)),
            y: r.bottom + 4,
          });
          setOuvert((v) => !v);
        }}
      >
        <Icon icon="solar:sort-vertical-linear" width={15} height={15} />
      </button>
      {ouvert && (
        <div
          className="tree-menu tree-sort__menu"
          role="menu"
          style={{ left: position.x, top: position.y }}
        >
          <div className="tree-sort__titre">Trier par</div>
          {LIBELLES_TRI.map(({ cle, libelle }) => (
            <button
              key={cle}
              type="button"
              className="tree-menu__item"
              role="menuitemradio"
              aria-checked={tri.cle === cle}
              data-tri={cle}
              data-active={tri.cle === cle ? "true" : "false"}
              onClick={() => onChange({ ...tri, cle })}
            >
              <Icon icon={coche(tri.cle === cle)} width={14} height={14} />
              <span>{libelle}</span>
            </button>
          ))}
          <MenuSeparator />
          {(["croissant", "decroissant"] as const).map((sens) => (
            <button
              key={sens}
              type="button"
              className="tree-menu__item"
              role="menuitemradio"
              aria-checked={tri.sens === sens}
              data-sens={sens}
              data-active={tri.sens === sens ? "true" : "false"}
              onClick={() => onChange({ ...tri, sens })}
            >
              <Icon icon={coche(tri.sens === sens)} width={14} height={14} />
              <span>{sens === "croissant" ? "Croissant" : "Décroissant"}</span>
            </button>
          ))}
          <MenuSeparator />
          <button
            type="button"
            className="tree-menu__item"
            role="menuitemcheckbox"
            aria-checked={tri.dossiersDabord}
            data-dossiers-dabord={tri.dossiersDabord ? "true" : "false"}
            onClick={() => onChange({ ...tri, dossiersDabord: !tri.dossiersDabord })}
          >
            <Icon icon={coche(tri.dossiersDabord)} width={14} height={14} />
            <span>Dossiers d'abord</span>
          </button>
        </div>
      )}
    </span>
  );
}

/** 0.1.91 : nom du dossier de travail affiché en tête de l'arbre. */
function nomRacine(chemin: string): string {
  return chemin.replace(/^axe-cloud:\/\/[^/]+/, "").split(/[\\/]/).filter(Boolean).pop() ?? chemin;
}
