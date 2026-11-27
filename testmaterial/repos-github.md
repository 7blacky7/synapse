# Testmaterial: GitHub-Repos nach Sprache/Merkmal

Recherche fuer Parser-Haertung, agent_id spaghetti-github, Stand 2026-07-29.
Quell-Thoughts: dd783a7a-b508-45aa-b27e-e51239dd07e6 (Erstrunde) und
e5f320bb-82c1-4c84-b1d2-2abc079cb7a8 (Nachtrag COBOL/Perl/PHP, priorisiert weil
diese Parser mit 0 Dateien im Index standen).

## METHODE (wichtiger als die Repo-Liste selbst)

- GitHub Code-Search (type=code) verlangt Login. Umgangen durch Repository-Suche
  (type=repositories) + Git-Tree-API statt Volltextsuche im Code.
- CSP-Grenze beim KI-Browser: /evaluate mit komplexen Scripts
  (JSON.stringify + querySelectorAll + new URL(...)) scheitert auf github.com an
  GitHubs eigener Content-Security-Policy (verletzt script-src, unsafe-eval nicht erlaubt).
  Das ist KEIN Bot-Check und KEIN Consent-Banner - Reload/Klick-Workarounds helfen hier
  nicht. Abhilfe: einfache Scripts (document.body.innerText, document.title) laufen
  durch. Besser noch: fuer GitHub-Metadaten den Browser meist ganz umgehen (naechster
  Punkt).
- curl gegen api.github.com ist meist schneller und praeziser als Browser-Scraping.
  Unauthentifiziert: 60 Requests/h fuer den core-Bereich (Repo-Metadaten, Git-Trees),
  SEPARAT 10 Requests/h fuer search/repositories - beide Kontingente sind unabhaengig,
  wenn core leer ist, bleibt search oft noch nutzbar. /git/trees/BRANCH?recursive=1
  liefert die komplette Dateiliste inkl. exakter Byte-Groessen in einem Call.
- Wenn core-Rate-Limit auf 0 ist (Reset kann ueber 50 Minuten dauern), drei Umwege:
  1. data.jsdelivr.com/v1/package/gh/USER/REPO@TAG-ODER-BRANCH/flat - Datei-Liste
     mit exakten Byte-Groessen, KEIN GitHub-Rate-Limit. Hartes Limit: Pakete ueber 50 MB
     werden abgelehnt (schlug fehl bei glibc, sqlite/sqlite, mackyle/sqlite,
     fr_public, phpmyadmin/phpmyadmin, prestashop/PrestaShop, Foswiki/distro).
  2. git clone --depth 1 URL - laeuft ueber das Git-Protokoll, nicht REST, also
     voellig unabhaengig vom API-Limit. Funktioniert auch fuer Repos ueber dem
     jsdelivr-50-MB-Limit. Bester Umweg fuer grosse Repos.
  3. HTTP-Statuscheck auf github.com/USER/REPO (statt api.github.com) fuer reine
     Existenzpruefungen - zaehlt nicht gegen das API-Limit.
  4. search/repositories?q=repo:USER/REPO als Metadaten-Ersatz fuer den
     core-Endpoint repos/USER/REPO, wenn nur core leer ist, search aber noch was hat.
- Exakte Zeilenzahlen: curl -s raw.githubusercontent.com/USER/REPO/BRANCH/PFAD | wc -l
  - kein Rate-Limit, immer exakt statt geschaetzt.
- Build-Artefakte von echtem Autorencode trennen: grosse generierte Dateien
  (PHPStan-Baselines, OpenGL-Bindings, .pdb/.res/.tlb) tauchen oft als "groesste Datei"
  in einer Byte-sortierten Liste auf, sind aber kein Test fuer Parser-Korrektheit,
  sondern hoechstens fuer Durchsatz. Immer nach Dateipfad/-endung filtern und stichprobenartig
  reinschauen, bevor eine Zahl gemeldet wird.

## COBOL (hoechste Prioritaet - Parser hat 0 Dateien im Index)

| Repo | Sprache | groesste Datei / Zeilen | Lizenz | warum es fordert |
|---|---|---|---|---|
| github.com/Spantree/tree-sitter-cobol-enterprise | COBOL | test/projects/nist85/NC105A.CBL: 3.119 Zeilen - 596 .CBL-Dateien im Repo | NOASSERTION | Offizielles NIST-COBOL85-Testsuite-Korpus, gezielt gebaut um COBOL85-Grenzfaelle durchzuexerzieren (COPY REPLACING, verschachtelte PERFORM, exotische PICTURE-Klauseln). Selbst schon zum Testen einer tree-sitter-COBOL-Grammatik benutzt - wichtigster Einzelfund wegen Breite statt Groesse. |
| github.com/aws-samples/aws-mainframe-modernization-carddemo | COBOL + JCL + Copybooks + BMS | app/cbl/COACTUPC.cbl: 4.236 Zeilen - 182 Code-Dateien gesamt | Apache-2.0 | Von AWS gezielt als realistisches Mainframe-Modernisierungs-Testobjekt gebaut (Kreditkarten-Verarbeitung). Kein 10k-Zeilen-Monster, aber echte COBOL-Fixed-Format-Struktur plus JCL/BMS als Begleitformate. |

Weitere COBOL-Repos geprueft, aber zu klein fuer die Liste (Einzeldateien im
KB-Bereich, nicht einzeln vermessen): cicsdev/cics-async-api-credit-card-application-example,
IBMStockTrader/cash-account-cobol (groesste Datei 8,4 KB), zosconnect/zosconnect-sample-cobol-apirequester,
cicsdev/cics-java-recgen. Fazit COBOL: ausser den zwei obigen liefert GitHub kaum
COBOL ueber 3-4k Zeilen - echte Mainframe-Bestaende sind selten oeffentlich.

## Perl (Prioritaet - 0 Dateien im Index)

| Repo | Sprache | groesste Datei / Zeilen | Lizenz | warum es fordert |
|---|---|---|---|---|
| github.com/bestpractical/rt | Perl | lib/RT/Interface/Web.pm: 7.377 Zeilen | GPL-2.0 | Request Tracker, Enterprise-Perl seit 1996. Mehrere weitere .pm zwischen 3.000-3.800 Zeilen (Handle.pm, Config.pm, Tickets.pm) - grosse Packages statt kleiner Module. |
| github.com/bugzilla/bugzilla | Perl | Bugzilla/Bug.pm: 5.273 Zeilen | MPL-2.0 | Zentrales Objektmodell seit 1998 gewachsen. Bugzilla/Install/DB.pm: 4.338 Zeilen - Datenbank-Migrationslogik mit jahrzehntelanger Versionshistorie in einer Datei. |
| github.com/apache/spamassassin | Perl | lib/Mail/SpamAssassin/Conf.pm: 5.887 Zeilen | Apache-2.0 | Konfigurations-Parser mit riesiger Regelgrammatik. |
| github.com/eprints/eprints | Perl | (keine Einzeldatei vermessen) | GPL-3.0 | Akademisches Repository-System, Repo-Beschreibung traegt explizit "Legacy". Kleiner als die anderen, aber authentisches altes Perl-CGI-Erbe. Eingeschlafen (Push 2023-07-31). |

## PHP (Prioritaet - 0 Dateien im Index)

| Repo | Sprache | groesste Datei / Zeilen | Lizenz | warum es fordert |
|---|---|---|---|---|
| github.com/mybb/mybb | PHP | inc/functions.php: 6.691 Zeilen | LGPL-3.0 | Eine Datei mit praktisch allen globalen Utility-Funktionen des gesamten Forums - kein Namespace, klassisches PHP-Forensoftware-Muster. admin/modules/user/users.php: 4.119 Zeilen Admin-Controller. |
| github.com/OpenMage/magento-lts | PHP | lib/Varien/Db/Adapter/Pdo/Mysql.php: 4.222 Zeilen | OSL-3.0 | Community-Fortsetzung von Magento 1. Handgeschriebene DB-Abstraktion als God-Object. app/code/core/Mage/Sales/sql/sales_setup/install-1.6.0.0.php: 4.149 Zeilen (SQL-Install-Skript als PHP-Array-Literale). Order.php: 2.607 Zeilen (EAV-Pattern, Magic-Getter/Setter). ACHTUNG: .phpstan.dist.baselines/ im selben Repo enthaelt GENERIERTE Dateien bis 1,5 MB - kein echter Code, aus der Auswertung ausgeschlossen. |
| github.com/roundcube/roundcubemail | PHP | program/lib/Roundcube/rcube_imap.php: 4.671 Zeilen | GitHub zeigt "None" (Projekt nutzt GPL-3.0, kein maschinenlesbares LICENSE-Feld erkannt - pruefen) | Komplette IMAP-Client-Implementierung in einer Klasse. |
| github.com/osCommerce/oscommerce2 | PHP (98,8%) | catalog/includes/modules/header_tags/ht_mailchimp_360/MCAPI.class.php: ca. 2.555 Zeilen; catalog/install/oscommerce.sql: ca. 2.968 Zeilen (geschaetzt aus Byte-Groesse) | MIT | Klassischer PHP4-Aera-E-Commerce-Monolith, PHP mit stark eingebettetem HTML+SQL, keine Trennung Praesentation/Logik. Eingeschlafen (Push 2023-02-19). |
| github.com/zencart/zencart | PHP | includes/modules/payment/paypalwpp.php: ca. 3.498 Zeilen; zc_install/sql/install/mysql_zencart.sql: ca. 12.541 Zeilen (geschaetzt) | GitHub zeigt NOASSERTION (historisch GPL-2.0, pruefen) | Gemeinsame Wurzel mit osCommerce, aehnlicher Charakter. Riesige generierte SQL-Installationsskripte direkt neben PHP-Code. Sehr aktiv. |

Nicht vertieft (jsdelivr-50-MB-Limit gerissen, core-API war 0/60, daher keine
Groessendaten ermittelbar): phpmyadmin/phpmyadmin, prestashop/PrestaShop,
Foswiki/distro (Perl-Wiki, aehnlich TWiki) - Kandidaten fuer die naechste Runde,
am besten per git clone --depth 1 vermessen.

## Delphi/Pascal, VB6, ColdFusion, Classic ASP

Hinweis vom Koordinator: fuer diese Sprachen existiert aktuell KEIN Synapse-Parser -
Testmaterial hier ist eine Portfolio-Frage, keine Index-Luecke. Trotzdem gesammelt:

| Repo | Sprache | groesste Datei / Zeilen | Lizenz | warum es fordert |
|---|---|---|---|---|
| github.com/HeidiSQL/HeidiSQL | Pascal/Delphi | source/main.pas: 16.061 Zeilen; components/virtualtreeview/Source/VirtualTrees.BaseTree.pas: 22.658 Zeilen (gebuendelte Drittkomponente) | GPL-2.0 | Klassisches Delphi-"God Unit"-Antipattern: komplette Hauptform inkl. aller Event-Handler in einer Unit. |
| github.com/doublecmd/doublecmd | Pascal (Free Pascal/Lazarus) | plugins/wlx/wmp/src/wmplib_1_0_tlb.pas: 11.201 Zeilen (GENERIERTE COM-Type-Library-Bindings) neben src/fmain.pas: ca. 6.699 Zeilen (handgeschrieben, geschaetzt) | GPL-2.0 | Deckt "generierter Code neben handgeschriebenem" ab. |
| github.com/dragokas/hijackthis | Visual Basic 6.0 | src/modMain.bas: 18.304 Zeilen; src/frmStartupList2.frm: 8.907 Zeilen | GPL-2.0 | Der beruehmte VB6-Malware-Removal-Tool-Monolith. .frm mischt UI-Beschreibung und Code im selben Dateiformat. |
| github.com/razuna/razuna-legacy | ColdFusion (CFML) | global/host/dam/controller/circuit.xml.cfm: 10.804 Zeilen; global/cfc/folders.cfc: 8.839 Zeilen | AGPL-3.0 (Redistribution pruefen) | CFML eingebettet in XML - echte Mehrsprachigkeit in einer Datei. Repo-Name traegt explizit "-legacy". |
| github.com/koolshare/ledesoft | Classic ASP | Keine Einzeldatei ueber 2k Zeilen (groesste: Module_fullcone.asp 125 KB), aber tausende ASP-Dateien | KEINE Lizenz angegeben | Router-Firmware-WebUI (chinesischer Custom-Firmware-Kontext), ASP mit eingebettetem VBScript das direkt Shell-Befehle fuer eingebettetes Linux aufruft. Guter Fall fuer "viele unstrukturierte Dateien in der Breite" statt eine Riesendatei. |
| github.com/koolshare/rogsoft | Classic ASP | fullcone/fullcone/webs/Module_fullcone.asp: 125 KB | KEINE Lizenz angegeben | Gleiche Firmware-Familie wie ledesoft. |

## NICHT VERWENDBAR (damit niemand dieselbe Sackgasse zweimal laeuft)

- Repos existieren nicht mehr / 404: SlashCode/Slash (Slashdot-Engine, vermutlich
  umbenannt oder geloescht), phpbb/phpbb2, SimpleMachines/SMF2.1 (umgezogen, neuer
  Name nicht verifiziert), muraCMS/Mura, bellard/quickjs-ng (richtiger Name:
  quickjs-ng/quickjs), movabletype/mt, vanilla/vanilla (vermutlich umbenannt).
- Ohne Lizenzangabe - vor Nutzung/Redistribution pruefen: koolshare/ledesoft,
  koolshare/rogsoft (beide kein LICENSE-File), roundcube/roundcubemail (GitHub zeigt
  "None" obwohl das Projekt GPL-3.0 nutzt - Feld einfach nicht erkannt),
  zencart/zencart (NOASSERTION), HeidiSQL-Bundlekomponenten teils fremdlizenziert.
- Zu klein / nicht ergiebig trotz vielversprechendem Namen: IBMStockTrader/cash-account-cobol
  (groesste Datei nur 8,4 KB), diverse kleine COBOL-Tutorial-Repos unter topic:mainframe
  (phanikiran99/myMainframe, DieGit0/Bank-Account - beide unter 50 KB Repo-Groesse).
- API-Limit-Falle: data.jsdelivr.com verweigert Pakete ueber 50 MB komplett (keine
  Teilauswertung moeglich) - betraf glibc, sqlite/sqlite, mackyle/sqlite,
  farbrausch/fr_public, phpmyadmin/phpmyadmin, prestashop/PrestaShop,
  Foswiki/distro. Bei diesen Groessenklassen sofort auf git clone --depth 1
  umsteigen statt jsdelivr zu wiederholen.
