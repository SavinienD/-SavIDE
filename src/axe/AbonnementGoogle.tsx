// Sous la carte Google de Réglages > Fournisseurs : ce que l'abonnement
// Google offre à ce compte, lu chez Google (quotas restants et reprise, modèles par usage).
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type QuotaGoogle = {
  label: string;
  detail?: string | null;
  remainingFraction?: number | null;
  resetTime?: string | null;
  window?: string | null;
};

export type ModeleGoogle = {
  id: string;
  label: string;
  thinking: boolean;
  vision: boolean;
  remainingFraction?: number | null;
  resetTime?: string | null;
};

export type AbonnementGoogle = {
  plan?: string | null;
  quotas: QuotaGoogle[];
  chatModels: ModeleGoogle[];
  imageModels: ModeleGoogle[];
  searchModels: string[];
  errors: string[];
};

/** « 96 % restant · reprise le 15/12 vers 21h51 » */
export function texteQuota(fraction: number | null | undefined, reprise: string | null | undefined, maintenant = new Date()): string {
  const morceaux: string[] = [];
  if (typeof fraction === "number") morceaux.push(`${Math.round(fraction * 100)} % restant`);
  if (reprise) {
    const d = new Date(reprise);
    if (!Number.isNaN(d.getTime())) {
      const heure = `${String(d.getHours()).padStart(2, "0")}h${String(d.getMinutes()).padStart(2, "0")}`;
      const memeJour = d.toDateString() === maintenant.toDateString();
      const jour = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
      morceaux.push(memeJour ? `reprise vers ${heure}` : `reprise le ${jour} vers ${heure}`);
    }
  }
  return morceaux.join(" · ");
}

export function lignesAbonnement(a: AbonnementGoogle, maintenant = new Date()): { cle: string; texte: string }[] {
  const lignes: { cle: string; texte: string }[] = [];
  for (const q of a.quotas) {
    const quota = texteQuota(q.remainingFraction, q.resetTime, maintenant);
    lignes.push({ cle: `quota-${q.label}-${q.detail ?? ""}`, texte: [`Quota ${q.label}`, q.detail, quota].filter(Boolean).join(" · ") });
  }
  if (a.chatModels.length) {
    const vision = a.chatModels.some((m) => m.vision);
    lignes.push({
      cle: "conversation",
      texte: `Conversation : ${a.chatModels.length} modèle${a.chatModels.length > 1 ? "s" : ""} (réflexion${vision ? ", images en entrée" : ""})`,
    });
  }
  if (a.imageModels.length) {
    lignes.push({ cle: "images", texte: `Images : ${a.imageModels.map((m) => m.label).join(", ")}` });
  }
  if (a.searchModels.length) {
    lignes.push({ cle: "recherche", texte: "Recherche Google : oui (web.search)" });
  }
  return lignes;
}

export function AbonnementGoogleDetails({ connecte }: { connecte: boolean }) {
  const [abonnement, setAbonnement] = useState<AbonnementGoogle | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (!connecte) {
      setAbonnement(null);
      return;
    }
    let vivant = true;
    invoke<AbonnementGoogle>("google_abonnement")
      .then((a) => {
        if (!vivant) return;
        setAbonnement(a);
        setErreur(a.errors.length ? a.errors.join(" ; ") : null);
      })
      .catch((e) => vivant && setErreur(String(e)));
    return () => {
      vivant = false;
    };
  }, [connecte]);

  if (!connecte || (!abonnement && !erreur)) return null;
  return (
    <div className="settings-pane__provider-meta" data-abonnement="google">
      {abonnement && lignesAbonnement(abonnement).map((l) => <span key={l.cle}>{l.texte}</span>)}
      {erreur && <span className="settings-pane__provider-error">{erreur}</span>}
    </div>
  );
}
