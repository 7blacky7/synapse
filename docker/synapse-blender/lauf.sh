#!/bin/sh
# P32-T4 (Probe C2): FESTER Einstieg im Blender-Container. Nur der Runner startet ihn (docker run -i), nie ein Agent.
#  stdin  = Tar mit dem Eingabebaum UNTER SEINEN PROJEKTPFADEN (C3) plus .auftrag.json (nur geprueftes JSON, kein Agententext)
#  stdout = Tar mit dem Inhalt von /ausgabe (immer, auch bei Blender-Fehler; ergebnis.json steht darin)
#  stderr = Blender-Log (Blender-Ausgabe wird nach stderr umgeleitet, damit stdout nur das Ergebnis-Tar enthaelt)
# Der Exit-Code ist der von Blender; Tar-Fehler haben eigene Codes (64 Eingabe, 65 Auftrag fehlt, 66 Ausgabe).
# Threads (ahorn C5): Blender startet sonst so viele Threads wie der Host Kerne hat, auch mit --cpus. BLENDER_THREADS setzt der Runner passend zum CPU-Limit.
set -u
THREADS="${BLENDER_THREADS:-2}"
case "$THREADS" in ''|*[!0-9]*) THREADS=2 ;; esac
[ "$THREADS" -ge 1 ] || THREADS=1
tar -x --no-same-owner --no-same-permissions -C /arbeit -f - || { echo 'lauf.sh: Eingabe-Tar nicht lesbar' >&2; exit 64; }
[ -f /arbeit/.auftrag.json ] || { echo 'lauf.sh: .auftrag.json fehlt' >&2; exit 65; }
nice -n 10 blender -b --factory-startup --disable-autoexec --threads "$THREADS" --python-exit-code 3 --python /opt/synapse/blender_lauf.py -- /arbeit/.auftrag.json >&2
RC=$?
tar -c -C /ausgabe -f - . || exit 66
exit "$RC"
