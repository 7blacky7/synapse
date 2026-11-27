# Testmaterial: Repos ueber Autoren mit markantem Stil

Recherche fuer Parser-Haertung, agent_id spaghetti-github, Stand 2026-07-29.
Quell-Thought: 21bee55a-c89b-4901-885b-deac58ae7769.

Nicht "schlechter Code" - es geht um Stilmerkmale, die Parser fordern: extreme Dichte,
Einzelautoren-Megaprojekte ohne Team-Konventionen, eigene Spracherweiterungen, bewusstes
Ausreizen der Sprachgrenzen. Alle Zeilenzahlen exakt per wc -l verifiziert, Ausnahmen
sind als "geschaetzt" markiert.

## METHODE (Ergaenzung zu repos-github.md)

- glibc, sqlite/sqlite, mackyle/sqlite, farbrausch/fr_public sind alle ueber dem
  jsdelivr-50-MB-Paketlimit gescheitert - fuer diese Groessenklasse sofort auf
  git clone --depth 1 umsteigen statt jsdelivr mehrfach zu probieren.
- Fuer die SQLite-Amalgamation gibt es KEINE Git-Quelle - sie ist ein Build-Artefakt,
  das nur als Zip von sqlite.org/download.html herunterladbar ist. Aktuelle Versionsnummer
  steht auf der Downloadseite, per curl+grep herausziehbar (Muster: JAHR/sqlite-amalgamation-NUMMER.zip).
- jsdelivr Data-API braucht bei Repos ohne Branch-Tags manchmal den Tag-Namen statt
  "master"/"main" als @-Suffix (z.B. TempleOS-Mirror nutzt den Tag "final", nicht "master") -
  erst ueber data.jsdelivr.com/v1/package/gh/USER/REPO (ohne @-Suffix) die verfuegbaren
  Tags/Versionen abfragen, dann den passenden verwenden.
- HTTP-Statuscheck auf github.com/USER/REPO (200 vs. 404) ist der schnellste Weg, um
  mehrere vermutete Mirror-Namen parallel durchzuprobieren, ohne API-Kontingent zu
  verbrauchen - bei TempleOS waren 5 von 6 vermuteten Mirror-Namen tot, nur einer lebte.

## Fabrice Bellard

Repo: github.com/bellard/quickjs
Sprache: C. Stars 10.866, Groesse 12.760 KB, Lizenz auf GitHub NOASSERTION (kein
maschinenlesbares LICENSE-File erkannt), aktiv (Push 2026-06-16).
Groesste Datei: quickjs.c mit 61.424 Zeilen EXAKT in einer einzigen Datei - kompletter
JS-Interpreter, Compiler und Garbage Collector. Bellards Markenzeichen: minimale
Abstraktion, goto-basierte Fehlerbehandlung, dichte Bytecode-Switch-Schleifen.
Ergaenzend quickjs-libc.c mit 4.403 Zeilen.
Verwechslungsgefahr: bellard/quickjs-ng existiert NICHT (404). Der aktive Community-Fork
heisst quickjs-ng/quickjs.

Repo: github.com/TinyCC/tinycc (Branch "mob")
Sprache: C. Stars 2.979, Groesse 6.451 KB, Lizenz LGPL-2.1, sehr aktiv (Push 2026-07-28).
Groesste relevante Datei: tccgen.c mit 8.988 Zeilen - der Codegenerator, beruechtigt
dafuer, Lexer, Parser und Codegen ohne AST in einer einzigen Pass-Funktionskette zu
verschmelzen. Urspruenglich von Bellard geschrieben, der "mob"-Branch ist heute
Community-fortgefuehrt, die Kernarchitektur stammt aber von ihm.

## Terry A. Davis (TempleOS)

Repo: github.com/cia-foundation/TempleOS (Tag "final")
Sprache: HolyC (eigene, von Davis entworfene Sprache, .HC-Dateien). 520 Code-Dateien
im Repo. Lizenz nicht ermittelt (kein LICENSE-File im HTML sichtbar) - Davis nannte
TempleOS oeffentlich Public Domain, das ist Kontextwissen und kein API-Beleg.
Zwei unterschiedliche Stresstest-Typen gefunden:
- Demo/Snd/WaterFowl.HC: nur 155 Zeilen bei 302 KB Dateigroesse - im Schnitt etwa
  1.950 Byte pro Zeile. Vermutlich eingebettete numerische/binaere Daten-Literale in
  extrem langen Einzelzeilen. Anderer Stresstest als reine Zeilenzahl: Parser/Lexer mit
  zeilenbasierten Puffergroessen koennen hier scheitern.
- Apps/Titanium/Titanium.HC: 1.275 Zeilen, ca. 83 Byte pro Zeile - normal dichter
  Anwendungscode in der bespoke Sprache ohne Header-System, mit JIT-Compile-Direktiven
  und eigenen Keywords (U0-Typsystem).
Andere vermutete Mirrors alle 404: minexew/HolyC, TempleOS-Archive/TempleOS,
codebrainz/TempleOS, tenox7/templeos, JuliaOS/TempleOS.

## D. Richard Hipp (SQLite)

Quelle: sqlite.org/2026/sqlite-amalgamation-3530400.zip (NICHT der Git-Quellcode-Repo
sqlite/sqlite - siehe METHODE oben)
Sprache: C. sqlite3.c: 269.649 Zeilen EXAKT (heruntergeladen und per wc -l gezaehlt),
sqlite3.h: 14.349 Zeilen. Reiner Durchsatz-Stresstest: eine einzelne Datei mit einer
Viertelmillion Zeilen.
WICHTIG: das ist ein generiertes Build-Artefakt (automatisches Zusammenfuehren aller
rund 230 internen .c-Dateien durch das offizielle Build-Tool), NICHT per git clone
erreichbar - nur als Zip-Download. Ob das als "oeffentlich klonbar" im Sinne des
Auftrags zaehlt, ist eine bewusste Abwaegung wert.
Der reine Quellcode-Baum sqlite/sqlite (10.122 Stars, 549 MB, GitHub-Lizenzfeld
NOASSERTION) enthaelt die Amalgamation NICHT - das konnte wegen erschoepftem
GitHub-API-Limit nicht am Tree verifiziert werden, nur der Zip-Download wurde geprueft.

## Rob Landley (toybox)

Repo: github.com/landley/toybox
Sprache: C. Stars 3.127, Groesse 13.665 KB, Lizenz 0BSD (sehr permissiv), aktiv
(Push 2026-06-23).
toys/pending/sh.c: 5.183 Zeilen, toys/pending/awk.c: 4.579 Zeilen,
toys/pending/bc.c: 5.953 Zeilen - jeweils komplette Neuimplementierung von Shell, AWK
und bc in einer Datei, bewusst minimalistischer Stil (keine Abstraktionsschichten,
Designziel: kleinstmoegliche Binaries). Keine der Dateien knackt 10.000 Zeilen - das
Stressmerkmal ist die Dichte pro Zeile (viele Anweisungen, extrem kurze Bezeichner),
nicht die reine Groesse.

## Ulrich Drepper / glibc-Kollektiv

Repo: github.com/bminor/glibc
Sprache: C. Stars 1.896, Groesse 312.663 KB, Lizenz LGPL-2.1, Push 2026-01-21.
stdio-common/vfprintf-internal.c: 1.571 Zeilen - die printf-Kernimplementierung mit
tief verschachtelter Praeprozessor-Logik (mehrstufige process_arg-Makros, die zu
riesigen expandierten switch-Bloecken fuehren).
Einschraenkung: GitHub-API-Rate-Limit hat eine tiefere Suche in dieser Session
verhindert (z.B. die dbl-64-FDLIBM-Mathdateien mit dichten Fliesskomma-Konstanten
waeren ein weiterer vielversprechender Kandidat) - nur dieser eine Fund ist verifiziert,
offen fuer eine Folgerunde.

## Demoszene: farbrausch (Gruppenwerk, gleiches Stilmerkmal: Dichte als Designziel)

Repo: github.com/farbrausch/fr_public
Sprache: C++. Stars 3.754, 171 MB lokal geklont (inkl. Git-Metadaten), KEINE
Lizenzangabe (License: None laut Search-API), inaktiv seit 2019-07-28
(Public-Domain-Release der aufgeloesten Gruppe).
Per flachem git clone lokal vermessen (jsdelivr scheiterte am 50-MB-Paketlimit):
werkkzeug3/werkkzeug.cpp: 10.607 Zeilen (handgeschriebener GUI-Editor fuer
64k-Intros, 5.432 Semikolons entsprechen etwa 0,51 Anweisungen pro Zeile, laengste
Zeile 227 Zeichen - riesige monolithische Datei ohne modulare Trennung). Weitere
handgeschriebene Grossdateien: lekktor/_start.cpp 9.654 Zeilen, werkkzeug3/_gui.cpp
8.616 Zeilen, werkkzeug3_kkrieger/werkkzeug.cpp 8.583 Zeilen.
Abgrenzung: die zwei groessten Dateien im gesamten Repo (Altona2 GraphicsGlew.hpp mit
18.498 Zeilen, altona_wz4 glprocs.c mit 17.860 Zeilen) sind GENERIERTE
OpenGL-Funktionsbindings, kein Autorenstil - aber ein gutes Beispiel fuer "generierter
Code direkt neben handgeschriebenem" aus dem urspruenglichen Auftrag. Generat testet
Durchsatz, Handschrift testet Korrektheit - diese Trennung wurde bei jedem Fund in
dieser Liste beachtet.

## NICHT VERWENDBAR / NICHT VERTIEFT

- bellard/quickjs-ng existiert nicht (404) - Namensverwechslung, richtiger Name ist
  quickjs-ng/quickjs.
- TempleOS-Mirrors minexew/HolyC, TempleOS-Archive/TempleOS, codebrainz/TempleOS,
  tenox7/templeos, JuliaOS/TempleOS - alle 404, nur cia-foundation/TempleOS lebt.
- IOCCC-Themenrepos (topic:ioccc, 27 Treffer, groesster ilyakurdyukov/ioccc mit
  90 Stars): typisches Stilmerkmal ist Dichte AUF DATEIEBENE (bewusste Unlesbarkeit),
  aber Einzeldateien sind meist nur wenige KB gross - keine der Kandidaten wurde
  individuell vermessen, daher nicht in der Hauptliste.
- Bram Moolenaar / vim: bewusst ausgelassen, ein anderer Agent prueft laut Koordinator
  bereits eval.c - keine Dopplung.
- glibc, sqlite/sqlite, mackyle/sqlite, farbrausch/fr_public: alle ueber dem
  jsdelivr-50-MB-Limit gescheitert, mussten per git clone --depth 1 umgangen werden
  (bei glibc wurde dieser Umweg aus Zeitgruenden nicht mehr genutzt - offen fuer die
  naechste Runde).
