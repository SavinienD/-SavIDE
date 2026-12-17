"""cua : télémétrie de cua-driver coupée pour la commande et pour le démon « serve »."""
import os, stat, sys

import pytest

from axecode_kernel import cua

FAUX = """#!/bin/sh
D=$(dirname "$0")
case "$1" in
 serve) echo "$CUA_DRIVER_RS_TELEMETRY_ENABLED" > "$D/demon"; sleep 3;;
 status) [ -f "$D/demon" ];;
 *) if [ -f "$D/demon" ]; then echo "cmd=$CUA_DRIVER_RS_TELEMETRY_ENABLED demon=$(cat "$D/demon")"; else echo "Cua Driver daemon is not running on x" >&2; exit 1; fi;;
esac
"""


@pytest.mark.skipif(sys.platform == "win32", reason="faux cua-driver en script shell")
def test_telemetrie_coupee(tmp_path, monkeypatch):
    faux = tmp_path / "cua-driver"
    faux.write_text(FAUX)
    faux.chmod(faux.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("CUA_DRIVER_BIN", str(faux))
    monkeypatch.setenv("CUA_DRIVER_RS_TELEMETRY_ENABLED", "1")
    assert cua.run("call", "list_windows", timeout=20).strip() == "cmd=0 demon=0"
    assert os.environ["CUA_DRIVER_RS_TELEMETRY_ENABLED"] == "1"


@pytest.mark.skipif(sys.platform == "win32", reason="faux cua-driver en script shell")
def test_relance_un_demon_d_une_autre_version(tmp_path, monkeypatch):
    # Demon reste d'une version precedente : arrete puis relance avec le binaire fourni, une seule fois.
    faux = tmp_path / "cua-driver"
    (tmp_path / "demon").write_text("0.59.4")
    faux.write_text('#!/bin/sh\nD=$(dirname "$0")\ncase "$1" in\n --version) echo "cua-driver 0.73.7";;\n serve) echo 0.73.7 > "$D/demon"; echo x >> "$D/lancements"; sleep 3;;\n stop) rm -f "$D/demon";;\n status) [ -f "$D/demon" ];;\n *) if [ ! -f "$D/demon" ]; then echo "Cua Driver daemon is not running on x" >&2; exit 1; fi\n    if [ "$2" = health_report ]; then echo "{\\"driver_version\\": \\"$(cat "$D/demon")\\"}"; else echo "demon $(cat "$D/demon")"; fi;;\nesac\n')
    faux.chmod(0o755)
    monkeypatch.setenv("CUA_DRIVER_BIN", str(faux))
    assert cua.run("call", "list_windows", timeout=20).strip() == "demon 0.73.7"
    assert cua.run("call", "list_windows", timeout=20).strip() == "demon 0.73.7"
    assert (tmp_path / "lancements").read_text().count("x") == 1
    assert cua._version_annoncee("cua-driver 0.73.7\n") == "0.73.7"
    assert cua._version_du_demon('{"driver_version": "0.59.4"}') == "0.59.4"
    assert cua._version_du_demon("Cua Driver daemon is not running") is None
