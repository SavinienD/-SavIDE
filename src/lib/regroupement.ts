// 0.1.91 — « la fenêtre ne répond plus pendant que l'agent travaille ».
// Les écouteurs du flux du service (axe://daemon) relançaient une lecture (appel IPC) à CHAQUE
// événement : des dizaines par seconde pendant un tour avec sous-agents. `regrouper` réunit les
// demandes : la première part au plus tard après `ms`, les suivantes arrivées entre-temps sont
// fondues dans le même appel (jamais plus d'un appel par `ms`, jamais d'appel perdu).

export type Minuterie = {
  setTimeout: (f: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

const MINUTERIE: Minuterie = {
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** Délai par défaut entre deux relectures déclenchées par le flux du service. */
export const DELAI_RELECTURE_MS = 1000;

export type Regroupe = {
  /** Demande un appel (fondu avec les autres demandes de la fenêtre en cours). */
  (): void;
  /** Annule l'appel en attente (démontage). */
  annuler: () => void;
};

export function regrouper(f: () => void, ms: number = DELAI_RELECTURE_MS, minuterie: Minuterie = MINUTERIE): Regroupe {
  let attente: unknown = null;
  const demander = (() => {
    if (attente !== null) return;
    attente = minuterie.setTimeout(() => {
      attente = null;
      f();
    }, ms);
  }) as Regroupe;
  demander.annuler = () => {
    if (attente !== null) minuterie.clearTimeout(attente);
    attente = null;
  };
  return demander;
}

/** Événement du service qui change la liste des sessions (et donc ce que montrent les listes). */
export function changeLesSessions(ev: { event?: string } | null | undefined): boolean {
  return ev?.event === "status" || ev?.event === "daemon" || ev?.event === "hello" || ev?.event === "connection";
}
