"""navigateur — piloter le navigateur intégré de l'IDE et ses onglets (l'utilisateur voit tout bouger).

``ouvrir(url)`` charge l'adresse dans l'onglet actif du Navigateur et attend la fin du chargement ;
``lire()`` rend la page en texte compact, avec les éléments interactifs numérotés
(``[e3] bouton « Envoyer »``) ; ``lire(delta=True)`` ne rend que les lignes changées depuis
la lecture précédente (moins long). ``cliquer("e3")``, ``remplir("e2", "texte")`` et
``touche("Entrée")`` agissent sur la page ; ``attendre("Bienvenue", timeout=10)`` attend un
texte ou un sélecteur CSS ; ``capture("page.png", voir=True)`` enregistre l'image de la
partie visible (Windows et Linux) et peut la joindre au résultat. Les références ``eN``
viennent de la dernière lecture : relisez la page après un changement d'adresse.

Onglets : ``onglets()`` les liste (id, titre, adresse, actif) ; ``nouvel_onglet(url)``,
``changer_onglet("o2")`` et ``fermer_onglet("o2")`` les gèrent à l'écran. Les fonctions de page
visent l'onglet actif, ou ``onglet="o2"`` pour en lire ou piloter un autre sans l'afficher.
"""

from __future__ import annotations

import difflib
import os
import time
from typing import Any, Optional

from axecode_kernel import bridge

__all__ = [
    "ouvrir",
    "lire",
    "cliquer",
    "remplir",
    "touche",
    "attendre",
    "capture",
    "onglets",
    "nouvel_onglet",
    "changer_onglet",
    "fermer_onglet",
]

# Dernière lecture de chaque onglet (pour lire(delta=True)) : id → adresse et lignes.
_derniers: dict[str, dict[str, Any]] = {}


def _appel(methode: str, params: Optional[dict] = None, timeout: Optional[float] = 60) -> Any:
    resultat = bridge.call(f"navigateur.{methode}", params or {}, timeout=timeout)
    return resultat if isinstance(resultat, dict) else {}


def _vise(params: dict, onglet: Optional[str]) -> dict:
    """Ajoute ``onglet`` aux paramètres s'il est donné (sinon : l'onglet actif)."""
    if onglet is not None and str(onglet).strip():
        params["onglet"] = str(onglet).strip()
    return params


def _ligne_onglet(o: dict) -> str:
    marque = "*" if o.get("actif") else " "
    titre = str(o.get("titre") or "").strip() or "(sans titre)"
    url = str(o.get("url") or "") or "(vide)"
    return f"{marque} {o.get('id')} · {titre} — {url}"


def _entete(page: dict) -> str:
    titre = str(page.get("titre") or "").strip()
    url = str(page.get("url") or "")
    return f"Page : {titre} — {url}" if titre else f"Page : {url}"


def _ref(ref: Any) -> str:
    valeur = str(ref).strip().strip("[]")
    return valeur if valeur.startswith("e") else f"e{valeur}"


def _apres(action: str, reponse: dict) -> str:
    morceaux = [action, _entete(reponse)]
    if reponse.get("chargement"):
        morceaux.append("(chargement en cours)")
    if reponse.get("focus"):
        morceaux.append(f"focus : {reponse['focus']}")
    return " · ".join(morceaux)


def ouvrir(url: str, onglet: Optional[str] = None) -> str:
    """Ouvre ``url`` dans l'onglet Navigateur de l'IDE et attend le chargement ; rend le titre et l'adresse."""
    reponse = _appel("ouvrir", _vise({"url": str(url)}, onglet), timeout=90)
    _derniers.pop(str(reponse.get("onglet") or onglet or ""), None)
    suite = " (chargement encore en cours)" if reponse.get("chargement") else ""
    return _entete(reponse) + suite


def onglets() -> str:
    """Liste les onglets du navigateur : ``* o2 · Titre — adresse`` (``*`` = onglet affiché)."""
    reponse = _appel("onglets")
    liste = [o for o in reponse.get("onglets") or [] if isinstance(o, dict)]
    if not liste:
        return "(aucun onglet : navigateur.ouvrir(url) ou navigateur.nouvel_onglet(url))"
    return "\n".join(_ligne_onglet(o) for o in liste)


def nouvel_onglet(url: Optional[str] = None) -> str:
    """Ouvre un nouvel onglet (affiché), vide ou chargé sur ``url`` ; rend son id, son titre et son adresse."""
    params = {"url": str(url)} if url else {}
    reponse = _appel("nouvel_onglet", params, timeout=90)
    ident = str(reponse.get("onglet") or "")
    _derniers.pop(ident, None)
    if not url:
        return f"Nouvel onglet {ident} (vide)"
    suite = " (chargement encore en cours)" if reponse.get("chargement") else ""
    return f"Onglet {ident} · {_entete(reponse)}{suite}"


def changer_onglet(id: str) -> str:
    """Affiche l'onglet ``id`` (« o2 », voir ``onglets()``) ; rend son titre et son adresse."""
    reponse = _appel("changer_onglet", {"id": str(id).strip()})
    return f"Onglet {reponse.get('onglet') or id} · {_entete(reponse)}"


def fermer_onglet(id: str) -> str:
    """Ferme l'onglet ``id`` ; rend la liste des onglets restants."""
    reponse = _appel("fermer_onglet", {"id": str(id).strip()})
    _derniers.pop(str(id).strip(), None)
    liste = [o for o in reponse.get("onglets") or [] if isinstance(o, dict)]
    reste = "\n".join(_ligne_onglet(o) for o in liste) or "(plus aucun onglet)"
    return f"Onglet {id} fermé.\n{reste}"


def lire(delta: bool = False, selecteur: Optional[str] = None, max_elements: int = 150, onglet: Optional[str] = None) -> str:
    """Rend la page : titres, textes et éléments interactifs numérotés (``e1``, ``e2``…).

    ``delta=True`` : seulement les lignes ajoutées (``+``) ou retirées (``-``) depuis la
    lecture précédente de cet onglet. ``selecteur`` : une partie de la page (sélecteur CSS).
    ``onglet`` : un autre onglet que l'actif (sans l'afficher).
    """
    options: dict[str, Any] = {"max_elements": int(max_elements)}
    if selecteur:
        options["selecteur"] = str(selecteur)
    page = _appel("lire", _vise({"options": options}, onglet))
    lignes = [str(ligne) for ligne in page.get("lignes") or []]
    entete = _entete(page)
    pied = ["… (page tronquée : lire(selecteur=...) pour une partie)"] if page.get("tronque") else []
    cle = str(page.get("onglet") or onglet or "")
    avant = _derniers.get(cle) or {"url": None, "lignes": []}
    avant_url, avant_lignes = avant["url"], list(avant["lignes"])
    _derniers[cle] = {"url": page.get("url"), "lignes": lignes}
    if delta and avant_url is not None:
        if avant_url != page.get("url"):
            return "\n".join([entete + " (nouvelle adresse)"] + lignes + pied)
        changees = [ligne for ligne in difflib.ndiff(avant_lignes, lignes) if ligne[:2] in ("+ ", "- ")]
        if not changees:
            return entete + "\n(aucun changement)"
        return "\n".join([entete + " (changements)"] + changees + pied)
    if not lignes:
        lignes = ["(page vide)"]
    return "\n".join([entete] + lignes + pied)


def cliquer(ref: str, onglet: Optional[str] = None) -> str:
    """Clique l'élément ``ref`` (« e3 ») de la dernière lecture ; rend l'élément et la page après le clic."""
    reponse = _appel("cliquer", _vise({"ref": _ref(ref)}, onglet))
    return _apres(f"Clic : {reponse.get('element') or ref}", reponse)


def remplir(ref: str, texte: str, onglet: Optional[str] = None) -> str:
    """Remplit le champ ``ref`` avec ``texte`` (liste : valeur ou libellé ; case à cocher : « oui » ou « non »)."""
    reponse = _appel("remplir", _vise({"ref": _ref(ref), "texte": str(texte)}, onglet))
    return f"Rempli : {reponse.get('element') or ref}"


def touche(nom: str, onglet: Optional[str] = None) -> str:
    """Appuie sur une touche dans la page : « Entrée », « Tab », « Échap », « Flèche bas », « Maj+Tab » ou un caractère."""
    reponse = _appel("touche", _vise({"nom": str(nom)}, onglet))
    return _apres(f"Touche : {nom}", reponse)


def attendre(texte_ou_selecteur: str, timeout: float = 10, onglet: Optional[str] = None) -> bool:
    """Attend qu'un texte (ou un sélecteur CSS) soit dans la page, ``timeout`` secondes au plus ; rend True ou False."""
    fin = time.monotonic() + max(0.0, float(timeout))
    while True:
        try:
            if _appel("trouver", _vise({"cible": str(texte_ou_selecteur)}, onglet), timeout=30).get("trouve"):
                return True
        except bridge.HostError as erreur:
            message = str(erreur)
            # Navigateur fermé ou appli absente : inutile d'attendre.
            if "pas ouvert" in message or "il faut l'appli" in message or "introuvable" in message:
                raise
        if time.monotonic() >= fin:
            return False
        time.sleep(0.3)


def capture(chemin: str = "capture-navigateur.png", voir: bool = False, onglet: Optional[str] = None) -> str:
    """Enregistre l'image PNG de la partie visible de la page ; ``voir=True`` la joint au résultat ; rend le chemin."""
    chemin = os.path.expanduser(str(chemin))
    absolu = chemin if os.path.isabs(chemin) else os.path.join(bridge.workspace_root(), chemin)
    reponse = _appel("capture", _vise({"chemin": absolu}, onglet), timeout=60)
    ecrit = str(reponse.get("chemin") or absolu)
    if voir:
        from axecode_kernel import images

        images.read(ecrit)
    return ecrit
