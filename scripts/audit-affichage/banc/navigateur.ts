// navigateur intégré simulé pour le banc (la vue native n'existe pas ici) :
// onglets et état de leurs pages, serveurs du dossier (ports), Design Mode qui
// choisit un élément. Sans pilote (capture firefox) : « demande » ouvre l'onglet Navigateur
// comme le ferait l'agent.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { emit } from "@tauri-apps/api/event";
import type { Scene } from "./simulation";

type PageScene = { url?: string; titre?: string; icone?: string };
type SceneNavigateur = PageScene & { ports?: boolean; choix?: boolean; onglets?: PageScene[]; actif?: number; demande?: boolean };

const PORTS = [
  { port: 3000, adresse: "127.0.0.1", pid: 4120, processus: "node", url: "http://localhost:3000/" },
  { port: 5173, adresse: "::1", pid: 4188, processus: "node", url: "http://localhost:5173/" },
  { port: 8000, adresse: "0.0.0.0", pid: 5210, processus: "python3", url: "http://localhost:8000/" },
];

const ELEMENT = {
  url: "http://localhost:5173/",
  titre: "Tableau de bord — démo",
  balise: "button",
  selecteur: "main > section.cartes > button.btn-principal:nth-of-type(2)",
  html: '<button class="btn-principal" type="submit">Enregistrer les modifications</button>',
  texte: "Enregistrer les modifications",
  largeur: 212,
  hauteur: 40,
  x: 548,
  y: 316,
  styles: {
    display: "inline-flex", position: "relative", width: "212px", height: "40px", margin: "0px 8px",
    padding: "10px 18px", color: "rgb(255, 255, 255)", "background-color": "rgb(37, 99, 235)",
    "border-radius": "10px", "font-family": "Inter, system-ui, sans-serif", "font-size": "15px", "font-weight": "600",
  },
  attributs: { class: "btn-principal", type: "submit" },
};

type Page = {
  fenetre: string; onglet: string; ouvert: boolean; url: string; titre: string; icone: string;
  chargement: boolean; pret: boolean; design: boolean; refus: string | null;
};

export function simulationNavigateur(scene: Scene): Record<string, (a: any, brut: any) => unknown> {
  const nav = (scene.navigateur ?? {}) as SceneNavigateur;
  let n = 0;
  const pages: Page[] = [];
  let actif: string | null = null;
  const ajouter = (p: PageScene = {}): Page => {
    const page: Page = {
      fenetre: "main", onglet: `o${++n}`, ouvert: !!p.url, url: p.url ?? "", titre: p.titre ?? "", icone: p.icone ?? "",
      chargement: false, pret: !!p.url, design: false, refus: null,
    };
    pages.push(page);
    actif = page.onglet;
    return page;
  };
  const depart = nav.onglets ?? (nav.url ? [{ url: nav.url, titre: nav.titre, icone: nav.icone }] : []);
  for (const p of depart) ajouter(p);
  if (pages.length) actif = pages[Math.min(nav.actif ?? 0, pages.length - 1)].onglet;
  const courante = (a?: any): Page | undefined => pages.find((p) => p.onglet === (a?.onglet ?? actif));
  const vide = (): Page => ({ fenetre: "main", onglet: "", ouvert: false, url: "", titre: "", icone: "", chargement: false, pret: false, design: false, refus: null });
  const liste = () => ({ fenetre: "main", actif, onglets: pages.map((p) => ({ ...p })) });
  const diffuser = () => void emit("navigateur://onglets", liste());
  const fermer = (id: string) => {
    const i = pages.findIndex((p) => p.onglet === id);
    if (i < 0) return;
    pages.splice(i, 1);
    if (actif === id) actif = (pages[i] ?? pages[pages.length - 1])?.onglet ?? null;
  };
  if (nav.demande) {
    // Comme l'agent (navigateur.ouvrir) : l'onglet Navigateur s'ouvre dès que le dossier est affiché.
    const debut = Date.now();
    const essai = () => {
      if (document.querySelector(".nav")) return;
      if (document.querySelector(".workspace")) void emit("navigateur://demande", { fenetre: "main" });
      if (Date.now() - debut < 15000) window.setTimeout(essai, 300);
    };
    window.setTimeout(essai, 300);
  }
  return {
    navigateur_enregistrer: () => liste(),
    navigateur_restaurer: () => liste(),
    navigateur_onglets: () => liste(),
    navigateur_nouvel_onglet: (a) => {
      ajouter(a?.adresse ? { url: String(a.adresse), titre: "" } : {});
      return liste();
    },
    navigateur_changer_onglet: (a) => {
      if (pages.some((p) => p.onglet === a?.onglet)) actif = a.onglet;
      return liste();
    },
    navigateur_fermer_onglet: (a) => {
      fermer(String(a?.onglet ?? ""));
      return liste();
    },
    navigateur_etat: (a) => ({ ...(courante(a) ?? vide()) }),
    navigateur_placer: (a) => ({ ...(courante(a) ?? vide()) }),
    navigateur_aller: (a) => {
      const p = courante(a) ?? ajouter();
      Object.assign(p, { ouvert: true, url: String(a?.adresse ?? ""), pret: true, chargement: false });
      window.setTimeout(diffuser, 30);
      return p.url;
    },
    navigateur_action: () => null,
    navigateur_zoom: (a) => a?.facteur ?? 1,
    navigateur_fermer: () => {
      for (const p of pages) p.ouvert = false;
      return liste();
    },
    navigateur_design: (a) => {
      const p = courante(a) ?? vide();
      p.design = !!a?.actif;
      if (p.design && nav.choix) {
        window.setTimeout(() => {
          void emit("navigateur://choix", { fenetre: "main", onglet: p.onglet, element: ELEMENT });
          p.design = false;
          diffuser();
        }, 150);
      }
      return { ...p };
    },
    navigateur_ports: () => (nav.ports === false ? [] : PORTS),
  };
}
