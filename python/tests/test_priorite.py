import os
import subprocess
import sys

import pytest

from axecode_kernel import _priorite, shell


def test_drapeaux_windows():
    if sys.platform == "win32":
        assert _priorite.drapeaux_windows() == _priorite.BELOW_NORMAL_PRIORITY_CLASS
        assert shell._creationflags() & _priorite.BELOW_NORMAL_PRIORITY_CLASS
    else:
        assert _priorite.drapeaux_windows() == 0


def test_desactivable(monkeypatch):
    monkeypatch.setenv("AXECODE_PRIORITE_NORMALE", "1")
    assert _priorite.drapeaux_windows() == 0
    assert _priorite.baisser_processus_courant() is False


@pytest.mark.skipif(sys.platform == "win32", reason="gentillesse POSIX")
def test_commandes_du_noyau_en_gentillesse_10(tmp_path):
    # Dans un processus à part : la priorité baissée ne se remonte pas sans droits.
    code = (
        "from axecode_kernel import _priorite, shell\n"
        "assert _priorite.baisser_processus_courant()\n"
        "print('RUN', shell.run('ps -o ni= -p $$')['output'].strip())\n"
        "import time\n"
        "c = shell.start('ps -o ni= -p $$; sleep 0.2')\n"
        "sortie = ''\n"
        "for _ in range(300):\n"
        "    r = shell.poll(c)\n"
        "    sortie += r.get('output', '')\n"
        "    if not r.get('alive'):\n"
        "        break\n"
        "    time.sleep(0.05)\n"
        "print('START', sortie.strip().split()[0])\n"
    )
    env = {**os.environ, "AXECODE_WORKSPACE": str(tmp_path)}
    env.pop("AXECODE_PRIORITE_NORMALE", None)
    sortie = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, env=env,
                            cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert sortie.returncode == 0, sortie.stderr
    lignes = dict(l.split(" ", 1) for l in sortie.stdout.splitlines() if " " in l)
    assert int(lignes["RUN"]) >= 10
    assert int(lignes["START"]) >= 10


@pytest.mark.skipif(sys.platform != "win32", reason="classe de priorité Windows")
def test_commande_de_fond_en_below_normal(workspace):
    psutil = pytest.importorskip("psutil")
    c = shell.start("Start-Sleep -Seconds 5")
    try:
        assert psutil.Process(c.proc.pid).nice() == psutil.BELOW_NORMAL_PRIORITY_CLASS
    finally:
        shell.stop(c)
