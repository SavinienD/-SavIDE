"""Priorité basse des commandes des agents.

Le noyau et tout ce qu'il lance (``shell.run`` / ``session`` / ``start``, ``!cmd``,
``subprocess``, pip…) passent après l'interface et le service : sous Windows,
classe BELOW_NORMAL_PRIORITY_CLASS (les processus enfants en héritent) ; sous
Linux et macOS, gentillesse (nice) 10. Une longue suite de tests lancée par un
agent n'empêche plus l'interface de répondre.
``AXECODE_PRIORITE_NORMALE=1`` dans l'environnement garde la priorité normale.
"""

from __future__ import annotations

import os
import sys

BELOW_NORMAL_PRIORITY_CLASS = 0x0000_4000
GENTILLESSE = 10


def active() -> bool:
    return os.environ.get("AXECODE_PRIORITE_NORMALE", "").strip().lower() not in ("1", "true", "oui", "yes")


def drapeaux_windows() -> int:
    """Drapeau de priorité à ajouter aux ``creationflags`` d'un processus lancé sous Windows."""
    return BELOW_NORMAL_PRIORITY_CLASS if sys.platform == "win32" and active() else 0


def baisser_processus_courant() -> bool:
    """Met le processus courant (le noyau) en priorité basse ; rend True si c'est fait."""
    if not active():
        return False
    try:
        if sys.platform == "win32":
            import ctypes

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.GetCurrentProcess.restype = ctypes.c_void_p
            k32.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            return bool(k32.SetPriorityClass(k32.GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS))
        actuelle = os.getpriority(os.PRIO_PROCESS, 0)
        if actuelle < GENTILLESSE:
            os.setpriority(os.PRIO_PROCESS, 0, GENTILLESSE)
        return True
    except Exception:
        return False
