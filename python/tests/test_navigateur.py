"""navigateur : module du noyau qui passe par l'hôte (« navigateur.* »), vers l'onglet de l'IDE."""
import pytest

from axecode_kernel import bridge, navigateur
from axecode_kernel.__main__ import MODULES


@pytest.fixture()
def hote(monkeypatch):
    vus = []
    reponses = {}

    def faux(method, params=None, timeout=None):
        vus.append((method, params))
        r = reponses.get(method)
        if callable(r):
            return r(params)
        if isinstance(r, list):
            return r.pop(0)
        return r if r is not None else {}

    monkeypatch.setattr(bridge, "call", faux)
    navigateur._derniers.clear()
    return vus, reponses


def test_dans_les_modules():
    assert "navigateur" in MODULES
    assert navigateur.__all__ == [
        "ouvrir", "lire", "cliquer", "remplir", "touche", "attendre", "etapes", "capture",
        "onglets", "nouvel_onglet", "changer_onglet", "fermer_onglet",
    ]
    assert "onglets" in navigateur.__doc__.splitlines()[0]


def test_ouvrir(hote):
    vus, rep = hote
    rep["navigateur.ouvrir"] = {"ok": True, "url": "http://localhost:5173/", "titre": "Démo", "chargement": False}
    assert navigateur.ouvrir("localhost:5173") == "Page : Démo — http://localhost:5173/"
    assert vus == [("navigateur.ouvrir", {"url": "localhost:5173"})]


def test_lire_puis_delta(hote):
    vus, rep = hote
    page = {"url": "http://a/", "titre": "A", "lignes": ["# Accueil", "[e1] bouton « Envoyer »"], "tronque": False}
    rep["navigateur.lire"] = [page, dict(page, lignes=["# Accueil", "[e1] bouton « Envoyer » (désactivé)", "Merci"]), dict(page), dict(page, url="http://a/b")]
    assert navigateur.lire() == "Page : A — http://a/\n# Accueil\n[e1] bouton « Envoyer »"
    assert vus[0] == ("navigateur.lire", {"options": {"max_elements": 150}})
    delta = navigateur.lire(delta=True)
    assert delta.splitlines() == [
        "Page : A — http://a/ (changements)",
        "- [e1] bouton « Envoyer »",
        "+ [e1] bouton « Envoyer » (désactivé)",
        "+ Merci",
    ]
    navigateur.lire()
    assert navigateur.lire(delta=True).startswith("Page : A — http://a/b (nouvelle adresse)")


def test_delta_sans_changement_et_partie(hote):
    vus, rep = hote
    page = {"url": "http://a/", "titre": "", "lignes": ["x"], "tronque": True}
    rep["navigateur.lire"] = lambda p: page
    premier = navigateur.lire(selecteur="main", max_elements=20)
    assert premier.endswith("… (page tronquée : lire(selecteur=...) pour une partie)")
    assert vus[0][1] == {"options": {"max_elements": 20, "selecteur": "main"}}
    assert navigateur.lire(delta=True) == "Page : http://a/\n(aucun changement)"


def test_actions(hote):
    vus, rep = hote
    rep["navigateur.cliquer"] = {"ok": True, "element": "bouton « Envoyer »", "url": "http://a/fin", "titre": "Fin"}
    rep["navigateur.remplir"] = {"ok": True, "element": "champ e-mail « E-mail »"}
    rep["navigateur.touche"] = {"ok": True, "focus": "champ « Nom »", "url": "http://a/", "titre": "A"}
    assert navigateur.cliquer("e3") == "Clic : bouton « Envoyer » · Page : Fin — http://a/fin"
    assert navigateur.cliquer("[e4]").startswith("Clic")
    assert navigateur.cliquer(5).startswith("Clic")
    assert navigateur.remplir("e2", "a@b.fr") == "Rempli : champ e-mail « E-mail »"
    assert navigateur.touche("Tab") == "Touche : Tab · Page : A — http://a/ · focus : champ « Nom »"
    assert [v[1] for v in vus] == [{"ref": "e3"}, {"ref": "e4"}, {"ref": "e5"}, {"ref": "e2", "texte": "a@b.fr"}, {"nom": "Tab"}]


def test_attendre_dans_l_appli(hote):
    vus, rep = hote
    rep["navigateur.attendre"] = [{"trouve": True, "par": "texte"}, {"trouve": False}]
    assert navigateur.attendre("Bienvenue", timeout=5) is True
    assert navigateur.attendre("#absent", timeout=999, onglet="o2") is False
    assert vus == [
        ("navigateur.attendre", {"cible": "Bienvenue", "timeout": 5.0}),
        ("navigateur.attendre", {"cible": "#absent", "timeout": 120.0, "onglet": "o2"}),
    ]


def test_attendre(hote, monkeypatch):
    vus, rep = hote
    monkeypatch.setattr(navigateur.time, "sleep", lambda s: None)

    def ancienne(p):
        raise bridge.HostError("navigateur.attendre : méthode inconnue du navigateur intégré : attendre")

    rep["navigateur.attendre"] = ancienne
    rep["navigateur.trouver"] = [{"trouve": False}, {"trouve": False}, {"trouve": True}]
    assert navigateur.attendre("Bienvenue", timeout=5) is True
    assert len(vus) == 4 and vus[1] == ("navigateur.trouver", {"cible": "Bienvenue"})
    rep["navigateur.trouver"] = lambda p: {"trouve": False}
    assert navigateur.attendre("#absent", timeout=0) is False

    def ferme(p):
        raise bridge.HostError("navigateur.trouver : le navigateur intégré n'est pas ouvert : appelez d'abord navigateur.ouvrir(url)")

    rep["navigateur.trouver"] = ferme
    with pytest.raises(bridge.HostError):
        navigateur.attendre("x", timeout=5)


def test_capture(hote, tmp_path, monkeypatch):
    vus, rep = hote
    monkeypatch.setenv("AXECODE_WORKSPACE", str(tmp_path))
    rep["navigateur.capture"] = lambda p: {"chemin": p["chemin"], "octets": 10}
    assert navigateur.capture("sorties/page.png") == str(tmp_path / "sorties" / "page.png")
    assert vus[-1] == ("navigateur.capture", {"chemin": str(tmp_path / "sorties" / "page.png")})


def test_onglets_liste_et_gestion(hote):
    vus, rep = hote
    rep["navigateur.onglets"] = [
        {"onglets": [], "actif": None},
        {"onglets": [
            {"id": "o1", "titre": "Démo", "url": "http://localhost:5173/", "actif": False},
            {"id": "o2", "titre": "", "url": "", "actif": True},
        ], "actif": "o2"},
    ]
    assert navigateur.onglets().startswith("(aucun onglet")
    assert navigateur.onglets().splitlines() == [
        "  o1 · Démo — http://localhost:5173/",
        "* o2 · (sans titre) — (vide)",
    ]
    rep["navigateur.nouvel_onglet"] = [
        {"ok": True, "onglet": "o3", "url": "", "titre": "", "chargement": False},
        {"ok": True, "onglet": "o4", "url": "https://docs.rs/", "titre": "Docs.rs", "chargement": True},
    ]
    assert navigateur.nouvel_onglet() == "Nouvel onglet o3 (vide)"
    assert navigateur.nouvel_onglet("docs.rs") == "Onglet o4 · Page : Docs.rs — https://docs.rs/ (chargement encore en cours)"
    rep["navigateur.changer_onglet"] = {"ok": True, "onglet": "o1", "url": "http://localhost:5173/", "titre": "Démo"}
    assert navigateur.changer_onglet(" o1 ") == "Onglet o1 · Page : Démo — http://localhost:5173/"
    rep["navigateur.fermer_onglet"] = {"onglets": [{"id": "o1", "titre": "Démo", "url": "http://localhost:5173/", "actif": True}], "actif": "o1"}
    assert navigateur.fermer_onglet("o4") == "Onglet o4 fermé.\n* o1 · Démo — http://localhost:5173/"
    assert [v for v in vus if v[0] != "navigateur.onglets"] == [
        ("navigateur.nouvel_onglet", {}),
        ("navigateur.nouvel_onglet", {"url": "docs.rs"}),
        ("navigateur.changer_onglet", {"id": "o1"}),
        ("navigateur.fermer_onglet", {"id": "o4"}),
    ]


def test_onglet_vise_sans_le_changer(hote, tmp_path, monkeypatch):
    vus, rep = hote
    monkeypatch.setenv("AXECODE_WORKSPACE", str(tmp_path))
    rep["navigateur.ouvrir"] = {"ok": True, "onglet": "o2", "url": "http://b/", "titre": "B"}
    rep["navigateur.lire"] = lambda p: {"onglet": p.get("onglet", "o1"), "url": "http://b/", "titre": "B", "lignes": ["x"]}
    rep["navigateur.cliquer"] = {"ok": True, "element": "lien", "onglet": "o2", "url": "http://b/", "titre": "B"}
    rep["navigateur.attendre"] = {"trouve": True}
    rep["navigateur.capture"] = lambda p: {"chemin": p["chemin"], "octets": 1, "onglet": p.get("onglet")}
    navigateur.ouvrir("http://b/", onglet="o2")
    navigateur.lire(onglet="o2")
    navigateur.cliquer("e1", onglet="o2")
    navigateur.remplir("e2", "x", onglet="o2")
    navigateur.touche("Entrée", onglet="o2")
    assert navigateur.attendre("x", onglet="o2") is True
    navigateur.capture("p.png", onglet="o2")
    navigateur.lire(onglet="")
    assert [v[1].get("onglet") for v in vus] == ["o2"] * 7 + [None], "onglet vide = onglet actif"


def test_delta_par_onglet(hote):
    vus, rep = hote
    pages = {"o1": ["a"], "o2": ["b"]}
    rep["navigateur.lire"] = lambda p: {"onglet": p.get("onglet", "o1"), "url": "http://x/", "titre": "", "lignes": pages[p.get("onglet", "o1")]}
    navigateur.lire()
    navigateur.lire(onglet="o2")
    assert navigateur.lire(delta=True) == "Page : http://x/\n(aucun changement)", "o2 lu entre-temps n'efface pas o1"
    pages["o2"] = ["b", "c"]
    assert navigateur.lire(delta=True, onglet="o2").splitlines()[-1] == "+ c"


def test_attendre_onglet_ferme(hote):
    vus, rep = hote

    def absent(p):
        raise bridge.HostError("navigateur.attendre : onglet « o9 » introuvable : voir navigateur.onglets()")

    rep["navigateur.attendre"] = absent
    with pytest.raises(bridge.HostError):
        navigateur.attendre("x", timeout=5, onglet="o9")


def test_cibles_ref_selecteur_ou_nom(hote):
    vus, rep = hote
    rep["navigateur.cliquer"] = {"ok": True, "element": "bouton « Envoyer »"}
    for cible in ("e3", "[e3]", 3, " 3 "):
        navigateur.cliquer(cible)
    navigateur.cliquer("Envoyer")
    navigateur.cliquer("[name=q]")
    navigateur.cliquer("button.ok")
    assert [v[1]["ref"] for v in vus] == ["e3", "e3", "e3", "e3", "Envoyer", "[name=q]", "button.ok"]


def test_etapes_un_seul_appel(hote):
    vus, rep = hote
    rep["navigateur.etapes"] = {
        "etapes": [
            {"action": "ouvrir", "ok": True, "ms": 120, "resultat": {"onglet": "o1", "url": "http://a/", "titre": "Essai"}},
            {"action": "remplir", "ok": True, "ms": 4, "resultat": {"element": "champ « Nom »"}},
            {"action": "cliquer", "ok": True, "ms": 95, "resultat": {"element": "bouton « Envoyer »", "url": "http://a/merci", "titre": "Merci"}},
            {"action": "attendre", "ok": True, "ms": 3, "resultat": {"trouve": True}},
        ],
        "total": 4,
        "page": {"onglet": "o1", "url": "http://a/merci", "titre": "Merci", "lignes": ["# Bienvenue"]},
        "ms": 230,
    }
    sortie = navigateur.etapes([
        ("ouvrir", "http://a/"),
        ("remplir", "#nom", "Dupont"),
        ["clic", "Envoyer"],
        {"action": "attendre", "cible": "Bienvenue", "timeout": 5},
    ])
    assert len(vus) == 1
    methode, params = vus[0]
    assert methode == "navigateur.etapes"
    assert params == {
        "etapes": [
            {"action": "ouvrir", "url": "http://a/"},
            {"action": "remplir", "ref": "#nom", "texte": "Dupont"},
            {"action": "cliquer", "ref": "Envoyer"},
            {"action": "attendre", "cible": "Bienvenue", "timeout": 5.0},
        ],
        "continuer": False,
        "lire": {"max_elements": 150},
    }
    assert sortie.splitlines() == [
        "4/4 étapes en 230 ms",
        "1. ouvrir · Page : Essai — http://a/ (120 ms)",
        "2. remplir · Rempli : champ « Nom » (4 ms)",
        "3. cliquer · Clic : bouton « Envoyer » · Page : Merci — http://a/merci (95 ms)",
        "4. attendre · trouvé (3 ms)",
        "",
        "Page : Merci — http://a/merci",
        "# Bienvenue",
    ]
    # La page lue à la fin sert de base à lire(delta=True).
    rep["navigateur.lire"] = {"onglet": "o1", "url": "http://a/merci", "titre": "Merci", "lignes": ["# Bienvenue"]}
    assert navigateur.lire(delta=True).endswith("(aucun changement)")


def test_etapes_arret_sur_erreur_et_options(hote):
    vus, rep = hote
    rep["navigateur.etapes"] = {
        "etapes": [
            {"action": "lire", "ok": True, "ms": 5, "resultat": {"url": "http://a/", "titre": "", "lignes": ["[e1] lien « Suite »"]}},
            {"action": "cliquer", "ok": False, "ms": 2, "erreur": "élément « Envoyer » introuvable"},
        ],
        "total": 3,
        "erreur_lecture": "le navigateur intégré n'est pas ouvert",
    }
    sortie = navigateur.etapes(["lire", ("cliquer", "Envoyer"), ("touche", "Entrée")], lire=False, onglet="o2")
    assert vus[0][1] == {
        "etapes": [
            {"action": "lire", "options": {"max_elements": 150}},
            {"action": "cliquer", "ref": "Envoyer"},
            {"action": "touche", "nom": "Entrée"},
        ],
        "continuer": False,
        "onglet": "o2",
    }
    assert sortie.splitlines() == [
        "1. lire · Page : http://a/",
        "[e1] lien « Suite » (5 ms)",
        "2. cliquer · ERREUR : élément « Envoyer » introuvable (2 ms)",
        "(arrêt : étapes 3 à 3 non faites)",
        "(page non lue : le navigateur intégré n'est pas ouvert)",
    ]
    navigateur.etapes([("lire", "main"), ("touche", "Tab")], continuer=True, max_elements=40)
    assert vus[1][1]["etapes"][0] == {"action": "lire", "options": {"max_elements": 150, "selecteur": "main"}}
    assert vus[1][1]["continuer"] is True and vus[1][1]["lire"] == {"max_elements": 40}


def test_etapes_refusees_avant_l_appel(hote):
    vus, _ = hote
    for mauvaise, message in [
        ([("voler", "x")], "action inconnue"),
        ([("cliquer",)], "« ref » manquant"),
        ([("ouvrir", "a", "b")], "trop d'arguments"),
        ([42], "étape illisible"),
    ]:
        with pytest.raises(ValueError, match=message):
            navigateur.etapes(mauvaise)
    with pytest.raises(TypeError):
        navigateur.etapes("ouvrir")
    assert vus == []
