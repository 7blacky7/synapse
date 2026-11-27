# Testmaterial fuer ungetestete Parser — Repo-Funde (spaghetti-luecken)

Auftrag: fuer ~35 Synapse-Sprachparser ohne jeden Testbestand mindestens ein oeffentlich
klonbares Repo finden, an dem sich der Parser bewaehren muss. Ausdruecklich NICHT gesucht:
moo, moos (eigene Sprache des Users, dafuer gibt es oeffentlich nichts).

METHODE: KI-Browser (REST, http://192.168.50.65:9222) gegen echte GitHub-Repo-Seiten, plus
WebSearch fuer Kandidatenfindung bei den drei schwaechsten Faellen (cobol, ada, fortran).
Live gesehen wurde bei JEDEM Eintrag: Repo-Existenz + Sterne-Zahl (aus dem GitHub-eigenen
Zaehler). Lizenz wurde per Scraper aus der Sidebar gezogen — hat bei rund einem Drittel der
Repos nichts geliefert, dort steht "vermutet" statt einer erfundenen Angabe.

**WICHTIGSTE EINSCHRAENKUNG, gilt fuer die GESAMTE Tabelle:** Keine einzige Datei wurde
geoeffnet, keine Zeilenzahl und keine Dateigroesse selbst nachgemessen. Die Spalte
"Groesste Datei / Zeilen" ist deshalb durchgehend "nicht gemessen" — das ist Absicht, keine
Luecke: eine erfundene Zahl waere schlimmer als keine. "Gepruft/Behauptet" ist deshalb bei
allen Zeilen identisch: **Existenz + Sterne live gesehen, Groessen ungemessen.**

**ERGEBNIS: 0 Sprachen ohne Fund.** Fuer alle 42 angefragten Sprachen (komplette Liste minus
moo/moos) wurde mindestens ein Kandidat gefunden und verifiziert. Es gibt daher keine Zeile
"nichts gefunden" in dieser Tabelle — das ist selbst das Ergebnis fuer die naechste Runde:
hier muss nicht nochmal grundsaetzlich gesucht werden, wohl aber koennen die vier unten
gesondert benannten Schwachstellen (cobol, llvmir, meson, zig) vertieft werden.

Quell-Thoughts in Synapse: `1634aaa8-6e8c-45ce-91ca-488da2029afd` (Haupttabelle),
`ac008607-b700-4577-9ab9-dd88be8288af` (Nachrecherche cobol/ada/fortran).

## Sehr verbreitet (Luecke besonders peinlich)

| Sprache | Repo | Groesste Datei/Zeilen | Lizenz | Geprueft/Behauptet | Warum fordernd |
|---|---|---|---|---|---|
| csharp | https://github.com/dotnet/roslyn | nicht gemessen | MIT (gesehen) | Existenz+20.570★ live gesehen | C#-Compiler selbst, riesiger Produktivcode |
| php | https://github.com/WordPress/WordPress | nicht gemessen | GPL (gesehen) | Existenz+21.295★ live gesehen, 64.8% PHP gesehen | Legacy-Produktivcode, haessliche grosse Dateien in wp-includes/ |
| ruby | https://github.com/rails/rails | nicht gemessen | MIT (gesehen) | Existenz+58.645★ live gesehen, 97.2% Ruby gesehen | Rails-Framework selbst, massive Metaprogrammierung/DSLs |
| scala | https://github.com/scala/scala | nicht gemessen | Apache-2.0 (gesehen) | Existenz+14.551★ live gesehen, 97.6% Scala gesehen | Scala-2-Compiler selbst (self-hosted), Pattern Matching/Implicits/Makros |
| lua | https://github.com/Kong/kong | nicht gemessen | Apache-2.0 (gesehen) | Existenz+43.872★ live gesehen | API-Gateway auf OpenResty/Lua, echter Produktivcode |
| perl | https://github.com/bugzilla/bugzilla | nicht gemessen | MPL-2.0 (gesehen) | Existenz+847★ live gesehen | Bugtracker seit 1998, klassischer haesslicher Legacy-Perl |
| elixir | https://github.com/elixir-lang/elixir | nicht gemessen | Apache-2.0 (gesehen) | Existenz+26.577★ live gesehen | Elixir-Compiler selbst, extrem makrolastig |
| erlang | https://github.com/rabbitmq/rabbitmq-server | nicht gemessen | vermutet MPL-2.0, nicht verifiziert | Existenz+13.766★ live gesehen | Messagebroker in Produktion bei tausenden Firmen |
| haskell | https://github.com/purescript/purescript | nicht gemessen | vermutet BSD-3-Clause, nicht verifiziert | Existenz+8.888★ live gesehen | ACHTUNG: Zielsprache ist Haskell — der PureScript-Compiler selbst ist in Haskell geschrieben |
| r | https://github.com/Rdatatable/data.table | nicht gemessen | MPL-2.0 (gesehen) | Existenz+3.906★ live gesehen | Kern-Package von R, dicht verschachtelter hochoptimierter R/C-Code |
| clojure | https://github.com/metabase/metabase | nicht gemessen | vermutet AGPL-3.0 Kern + MIT Teile, nicht verifiziert | Existenz+48.407★ live gesehen | Grosse BI-Produktivanwendung, viel echte Clojure-Businesslogik |

## Weniger verbreitet, aber Parser existiert

| Sprache | Repo | Groesste Datei/Zeilen | Lizenz | Geprueft/Behauptet | Warum fordernd |
|---|---|---|---|---|---|
| ada | https://github.com/alire-project/alire (+ Ergaenzung https://github.com/AdaCore/Ada_Drivers_Library) | nicht gemessen | alire: GPL-3.0 (gesehen); Ada_Drivers_Library: BSD-3-Clause (gesehen) | Existenz+406★ bzw. 282★ live gesehen | alire: Paketmanager, echter Anwendungscode; Ada_Drivers_Library: echter Embedded-Treibercode |
| cobol | https://github.com/OCamlPro/gnucobol4 (Pfad tests/cobol85/) — Ersatz fuer den urspruenglichen Fund https://github.com/uwol/proleap-cobol-parser | nicht gemessen | gnucobol4: LGPL-3.0 (gesehen); proleap: MIT (gesehen) | Existenz+1★ (gnucobol4) bzw. 205★ (proleap) live gesehen, Ordnerstruktur von tests/cobol85 live bestaetigt | NIST-COBOL-85-Konformitaetstestsuite — Industriestandard, mit dem praktisch jeder COBOL-Compiler getestet wird. Kein echter Enterprise-Produktivcode auf GitHub auffindbar (liegt auf Mainframes, nicht GitHub — strukturell bedingt) |
| crystal | https://github.com/crystal-lang/crystal | nicht gemessen | Apache-2.0 (gesehen) | Existenz+20.352★ live gesehen | Crystal-Compiler selbst (self-hosted) |
| fortran | https://github.com/E3SM-Project/E3SM (+ Alternative https://github.com/Reference-LAPACK/lapack) | nicht gemessen | E3SM: nicht extrahiert; LAPACK: vermutet BSD-artig, nicht verifiziert | Existenz+435★ (E3SM) bzw. 1.881★ (LAPACK) live gesehen | E3SM: DOE-Klimamodell, laut Websuche (nicht selbst gezaehlt) ~2.200 Fortran-Dateien, gewachsene F77/F90-Legacy; LAPACK: dichter, aber sauberer numerischer Referenzcode |
| fsharp | https://github.com/dotnet/fsharp | nicht gemessen | MIT (gesehen) | Existenz+4.321★ live gesehen | F#-Compiler selbst |
| julia | https://github.com/JuliaLang/julia | nicht gemessen | MIT (gesehen) | Existenz+48.941★ live gesehen | Julia-Compiler+Basisbibliothek, self-hosted |
| nim | https://github.com/nim-lang/Nim | nicht gemessen | vermutet MIT, nicht verifiziert | Existenz+18.137★ live gesehen | Nim-Compiler selbst, self-hosted |
| ocaml | https://github.com/facebook/infer | nicht gemessen | MIT (gesehen) | Existenz+15.665★ live gesehen | Statischer Analyzer von Meta, Kern in OCaml; Sprachanteil NICHT prozentual verifiziert (auch C++/Java-Anteile) |
| racket | https://github.com/racket/racket | nicht gemessen | vermutet Apache-2.0/MIT dual, nicht verifiziert | Existenz+5.187★ live gesehen | Racket-Interpreter/-Compiler selbst |
| tcl | https://github.com/tcltk/tcl | nicht gemessen | nicht extrahiert, nicht verifiziert | Existenz+817★ live gesehen | Tcl-Core-Interpreter (Mirror des offiziellen Fossil-Repos) |
| zig | https://github.com/ziglang/zig | nicht gemessen | MIT (gesehen) | Existenz+43.283★ live gesehen | Zig-Compiler selbst, self-hosted. ACHTUNG: GitHub-Titel meldet "Moved to Codeberg" — Hauptentwicklung umgezogen, Mirror-Aktualitaet nicht weiter geprueft |
| vala | https://github.com/GNOME/vala | nicht gemessen | LGPL-2.1 (gesehen) | Existenz+889★ live gesehen | Vala-Compiler-Quellcode, Read-only-Mirror des GNOME-GitLab |
| vlang | https://github.com/vlang/v | nicht gemessen | MIT (gesehen) | Existenz+37.763★ live gesehen | V-Compiler selbst, self-hosted, kompiliert sich laut Eigenbeschreibung in <1s |
| dhall | https://github.com/dhall-lang/dhall-lang | nicht gemessen | BSD-3-Clause (gesehen) | Existenz+4.465★ live gesehen | Referenzspezifikation + umfangreiche Testsuite echter .dhall-Dateien |
| jsonnet | https://github.com/google/jsonnet | nicht gemessen | Apache-2.0 (gesehen) | Existenz+7.548★ live gesehen | Referenzimplementierung, Testsuite mit echten .jsonnet-Dateien |
| lean | https://github.com/leanprover-community/mathlib4 | nicht gemessen | Apache-2.0 (gesehen) | Existenz+3.709★ live gesehen | Riesige Mathe-Bibliothek fuer Lean 4, massive Taktik-/Makro-Nutzung, tief verschachtelte Beweise |
| llvmir | https://github.com/llvm/llvm-project | nicht gemessen | vermutet Apache-2.0-mit-LLVM-Exception, nicht verifiziert | Existenz+39.519★ live gesehen | ACHTUNG: Repo selbst primaer C++; tausende reale .ll-Dateien liegen im Testbaum llvm/test/**, nicht im Hauptcode |
| meson | https://github.com/mesonbuild/meson | nicht gemessen | Apache-2.0 (gesehen) | Existenz+6.577★ live gesehen | ACHTUNG: Repo-Kern ist Python (das Tool selbst); test-cases/ hat hunderte echte meson.build-Dateien — viele kleine statt einer riesigen |
| puppet | https://github.com/puppetlabs/puppetlabs-apache | nicht gemessen | Apache-2.0 (gesehen) | Existenz+358★ live gesehen | Offizielles Puppet-Modul, echter Produktivcode; Nische, wenig Sterne ist normal |
| smithy | https://github.com/smithy-lang/smithy | nicht gemessen | Apache-2.0 (gesehen) | Existenz+2.315★ live gesehen | Referenzimplementierung von AWS' IDL, Testsuite mit echten .smithy-Modellen |
| solidity | https://github.com/OpenZeppelin/openzeppelin-contracts | nicht gemessen | MIT (gesehen) | Existenz+27.202★ live gesehen | Meistgenutzte Solidity-Bibliothek, komplexe Vererbung/Modifier, hochauditiert |
| starlark | https://github.com/bazelbuild/bazel | nicht gemessen | Apache-2.0 (gesehen) | Existenz+25.653★ live gesehen | Bazel-Build-System selbst, tausende reale .bzl/BUILD-Dateien |
| graphql | https://github.com/octokit/graphql-schema | nicht gemessen | MIT (gesehen) | Existenz+202★ live gesehen | Automatisch generiertes, oeffentliches GraphQL-Schema von GitHub selbst — eine einzige, sehr grosse, tief verschachtelte schema.graphql-Datei |
| protobuf | https://github.com/googleapis/googleapis | nicht gemessen | Apache-2.0 (gesehen) | Existenz+8.659★ live gesehen | Oeffentliche .proto-Definitionen saemtlicher Google-APIs, riesige reale Sammlung |
| hcl | https://github.com/terraform-aws-modules/terraform-aws-eks | nicht gemessen | Apache-2.0 (gesehen) | Existenz+4.988★ live gesehen | Weit verbreitetes Terraform-Modul, komplexe reale HCL-Modullogik |

## Knapp bestueckt, mehr waere gut

| Sprache | Repo | Groesste Datei/Zeilen | Lizenz | Geprueft/Behauptet | Warum fordernd |
|---|---|---|---|---|---|
| groovy | https://github.com/apache/groovy (Alternative: https://github.com/grails/grails-core) | nicht gemessen | apache/groovy: Apache-2.0 (gesehen); grails-core: Apache-2.0 (gesehen) | Existenz+5.454★ bzw. 2.924★ live gesehen | Groovy-Compiler selbst, schwere Metaprogrammierung; Grails: echte Produktiv-Webapp |
| powershell | https://github.com/Azure/azure-powershell | nicht gemessen | vermutet MIT, nicht verifiziert | Existenz+4.755★ live gesehen | Riesige Sammlung echter, teils generierter Produktiv-Cmdlets |
| objc | https://github.com/AFNetworking/AFNetworking | nicht gemessen | MIT (gesehen) | Existenz+33.415★ live gesehen | Klassisches, weit verbreitetes ObjC-Framework, Kategorien/Blocks-lastig |
| makefile | https://github.com/torvalds/linux | nicht gemessen | vermutet GPL-2.0, nicht extra verifiziert | Existenz+240.868★ live gesehen | Linux-Kernel-Build-System, extrem komplexe verschachtelte Makefiles |
| linker | https://github.com/u-boot/u-boot | nicht gemessen | vermutet GPL-2.0, nicht extra verifiziert | Existenz+5.150★ live gesehen | Bootloader mit echten Linker-Skripten (.lds) fuer diverse Architekturen |
| dlang | https://github.com/dlang/dmd | nicht gemessen | BSL-1.0 (gesehen) | Existenz+3.292★ live gesehen | D-Compiler selbst, self-hosted, heftige Templates/Mixins |

## Ausdruecklich nicht gesucht

- **moo, moos** — eigene Sprache des Users, dafuer gibt es oeffentlich nichts.

## Sprachen ohne Fund

Keine. Fuer alle 42 angefragten Sprachen wurde mindestens ein Kandidat gefunden und live
verifiziert (Existenz + Sterne, teilweise Lizenz). Das ist selbst ein Ergebnis fuer die
naechste Runde: hier muss nicht erneut grundsaetzlich gesucht werden.

## Vier ehrlich benannte Schwachstellen (wertvoller als zehn weitere Repos)

1. **cobol**: Kein echter kommerzieller Enterprise-COBOL-Produktivcode auf GitHub auffindbar
   — strukturell bedingt, Enterprise-COBOL liegt auf Mainframes, nicht auf GitHub. Ersatz war
   eine offizielle Compiler-Konformitaetstestsuite (NIST cobol85), keine Produktivanwendung.
2. **llvmir**: Das gewaehlte Repo (llvm/llvm-project) ist selbst primaer C++. Die
   .ll-Dateien liegen in Masse nur im Testbaum (llvm/test/**), nicht im Hauptcode.
3. **meson**: Das gewaehlte Repo (mesonbuild/meson) ist im Kern Python (das Tool selbst).
   Echte meson.build-Dateien liegen als viele kleine Testfaelle vor, nicht als eine riesige
   Datei — das "grosse Einzeldatei"-Kriterium ist hier nicht erfuellt.
4. **zig**: Der GitHub-Titel von ziglang/zig meldet explizit "Moved to Codeberg" — die
   Hauptentwicklung ist umgezogen. Ob/wie aktuell dieser GitHub-Mirror noch gepflegt wird,
   wurde nicht weiter verifiziert.

## Technische Hinweise fuer die naechste Suchrunde (von den anderen beiden Agenten erhalten)

- Das GitHub-REST-Limit (60/h) ist ueber alle drei Suchagenten geteilt und war zeitweise
  erschoepft. `git clone --depth 1` laeuft ueber das Git-Protokoll und ist davon unabhaengig
  — damit laesst sich lokal exakt mit `wc -l` messen. Fuer reine Existenzpruefungen reicht ein
  HTTP-Status auf github.com/<repo> statt api.github.com.
- `/evaluate` mit komplexem JavaScript scheitert auf github.com an deren Content Security
  Policy (unsafe-eval verboten) — das ist eine technische Grenze, keine Bot-Schranke, ein
  Reload hilft nicht dagegen. Einfache Scripts wie `document.body.innerText` laufen durch.
