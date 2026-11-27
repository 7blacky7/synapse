# Kontextübergabe-Helfer

[Synapse](../../README.md) › [Skripte](../README.md) › Kontextübergabe-Helfer

## Zweck

Die Shell-Dateien in diesem Ordner sind lokale Einstiegspunkte für Kontextübergaben der Agentenumgebung. Sie enthalten Verweise auf die außerhalb dieses Projektordners verwalteten Hilfsskripte; die ausführbare Implementierung liegt deshalb nicht hier.

## Inhalt

| Datei | Aufgabe |
|---|---|
| [`claude-session.sh`](claude-session.sh) | Einstiegspunkt für sitzungsbezogene Übergaben. |
| [`context-counter.sh`](context-counter.sh) | Einstiegspunkt für die Kontextstand-Anzeige. |
| ~~`context-handoff.sh`~~ | Entfernt (P22-T344), ebenso die Implementierung im Synapse-Nutzungs-Skill. Ersatz: Selbst-Clear per cc-send (Skill synapse-nutzung, Section context-handoff). |

## Schnittstellen nach außen

Die Einträge verweisen auf die lokale Agentenumgebung. Die Kontextübergabe läuft seit P22-T344 über den Selbst-Clear per cc-send; `context-handoff.sh` ist entfernt.

## Abhängigkeiten

Die Einstiegspunkte setzen die lokale Agentenumgebung voraus. Die versionierte Skill-Implementierung verwendet die Synapse-Agentenregeln.

## Siehe auch

- [Skripte](../README.md)
- [Synapse-Nutzung](../../skills/synapse-nutzung/README.md)
- [Zusammenhang und Betriebsvarianten](../../docs/README.md)
