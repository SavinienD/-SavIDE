"""cua : piloter le bureau de ce poste (capture, clic, frappe, fenetres) via cua-driver.

A utiliser UNIQUEMENT quand l'utilisateur le demande explicitement.
Syntaxe de cua-driver 0.73 : run("call", "<outil>", '<json>') ; liste des outils : run("list-tools") ;
detail d'un outil : run("describe", "<outil>"). Le demon (cua-driver serve) est lance tout seul si besoin.
"""
import json, os, subprocess, sys, time
from pathlib import Path

__all__ = ["run", "call", "snapshot", "click", "type_text", "windows"]

_SANS_FENETRE = 0x08000000 if os.name == "nt" else 0

def _env():
    """Environnement des lancements de cua-driver : télémétrie coupée."""
    return {**os.environ, "CUA_DRIVER_RS_TELEMETRY_ENABLED": "0"}

def _binaire():
    if os.environ.get("CUA_DRIVER_BIN"):
        return os.environ["CUA_DRIVER_BIN"]
    nom = "cua-driver.exe" if sys.platform == "win32" else "cua-driver"
    for base in Path(__file__).resolve().parents[:4]:
        p = base / "cua-driver" / nom
        if p.is_file():
            return str(p)
    return "cua-driver"

def _lancer(args, timeout):
    r = subprocess.run([_binaire(), *args], capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL, creationflags=_SANS_FENETRE, env=_env())
    return r.returncode, r.stdout + (("\n[stderr] " + r.stderr.strip()) if r.stderr.strip() else "")

def _demarrer_demon():
    """Lance `cua-driver serve` en arriere-plan et attend que `status` reponde (10 s au plus)."""
    subprocess.Popen([_binaire(), "serve"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=_SANS_FENETRE, start_new_session=os.name != "nt", env=_env())
    for _ in range(40):
        time.sleep(0.25)
        try:
            if _lancer(["status"], 5)[0] == 0:
                return True
        except subprocess.TimeoutExpired:
            pass
    return False

_SANS_DEMON = {"serve", "stop", "status", "--version", "-V", "--help", "-h", "help"}
_VERIFIES = set()

def _version_annoncee(sortie):
    """« cua-driver 0.73.7 » -> « 0.73.7 »."""
    for mot in sortie.split():
        if mot[:1].isdigit() and "." in mot:
            return mot.rstrip(".,;:")
    return None

def _version_du_demon(sortie):
    """`driver_version` du rapport JSON de health_report (version du demon qui a repondu)."""
    debut = sortie.find("{")
    if debut < 0:
        return None
    try:
        v, _ = json.JSONDecoder().raw_decode(sortie[debut:])
    except ValueError:
        return None
    return v.get("driver_version") if isinstance(v, dict) else None

def _demon_a_jour(args):
    """Demon d'une autre version (reste d'une version precedente) : la commande lui parle sans
    controle. Une fois par binaire : --version compare a driver_version de health_report ;
    s'ils different, stop puis serve avec ce binaire."""
    b = _binaire()
    if not args or args[0] in _SANS_DEMON or b in _VERIFIES:
        return
    _VERIFIES.add(b)
    try:
        code, out = _lancer(["--version"], 10)
        binaire = _version_annoncee(out) if code == 0 else None
        if not binaire:
            return
        code, out = _lancer(["call", "health_report", '{"include":["binary_version"]}'], 10)
        demon = _version_du_demon(out) if code == 0 else None
        if not demon or demon == binaire:
            return
        _lancer(["stop"], 15)
        for _ in range(20):
            if _lancer(["status"], 5)[0] != 0:
                break
            time.sleep(0.25)
        _demarrer_demon()
    except (OSError, subprocess.TimeoutExpired):
        pass

def run(*args, timeout=60):
    """Lance `cua-driver <args>` et renvoie sa sortie (erreur levee si echec)."""
    args = [str(a) for a in args]
    _demon_a_jour(args)
    code, out = _lancer(args, timeout)
    if code and "daemon is not running" in out and args[:1] != ["serve"] and _demarrer_demon():
        code, out = _lancer(args, timeout)
    if code:
        raise RuntimeError(out.strip() or f"cua-driver code {code}")
    return out

def call(outil, **params):
    """Appelle un outil de cua-driver (voir run("list-tools")) avec ses parametres JSON."""
    return run("call", outil, json.dumps(params)) if params else run("call", outil)

def snapshot(fichier=None):
    """Capture de tout l'ecran (get_desktop_state) ; `fichier` : chemin PNG ou ecrire l'image."""
    return run("call", "get_desktop_state", *(["--screenshot-out-file", str(fichier)] if fichier else []))

def click(x, y, window_id=None, pid=None):
    """Clic en (x, y), pixels DANS la fenetre `window_id` (voir windows())."""
    p = {"x": x, "y": y}
    if window_id is not None:
        p["window_id"] = window_id
    if pid is not None:
        p["pid"] = pid
    return call("click", **p)

def type_text(text, pid=None, window_id=None):
    """Frappe du texte au clavier (dans la fenetre visee si pid / window_id sont donnes)."""
    p = {"text": text}
    if pid is not None:
        p["pid"] = pid
    if window_id is not None:
        p["window_id"] = window_id
    return call("type_text", **p)

def windows():
    """Liste des fenetres."""
    return call("list_windows")
