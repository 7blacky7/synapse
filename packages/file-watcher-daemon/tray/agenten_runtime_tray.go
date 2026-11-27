package main

// P24-T23 (User 26.11.2026): Haken "Agenten-Runtime" im GPU-Helfer-Bereich. Standard AUS. Schreibt agenten_runtime in
// gpu-helfer.json; der Knoten-Agent startet dann mit SYNAPSE_RUNTIME_KNOTEN=1 neu und betreibt auf Auftrag der API EINEN
// Agenten-Runtime-Container (claude/codex) ueber die vorhandene Adresskette (LAN/Tunnel), kein Steuerweg vom Server zu
// diesem Rechner. Haken AUS: der Knoten-Agent startet ohne Env neu und stoppt einen laufenden eigenen Runtime-Container
// (System schonen). Die API muss zusaetzlich den Produkt-Schalter runtime_knoten haben. Eigene Datei wie pruefknoten_tray.go.

import (
	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/widget"
)

func agentenRuntimeCheck(status *widget.Label) *widget.Check {
	c := widget.NewCheck("Agenten-Runtime: Claude/Codex-Container der API auf diesem Rechner betreiben (Docker nötig, max. 1,5 GB / 4 Kerne)", nil)
	c.SetChecked(ladeGPUHelferEinstellungen().AgentenRuntime)
	c.OnChanged = func(an bool) {
		if an == ladeGPUHelferEinstellungen().AgentenRuntime {
			return
		}
		go func() {
			var wert interface{}
			if an {
				wert = true
			}
			if err := setzeGPUHelferEinstellung("agenten_runtime", wert); err != nil {
				fyne.Do(func() { status.SetText("Agenten-Runtime nicht gespeichert: " + err.Error()) })
				return
			}
			neu, err := gpuHelferBeiAenderungNeustarten()
			fyne.Do(func() {
				switch {
				case err != nil:
					status.SetText("Agenten-Runtime gespeichert, Neustart des GPU-Helfers fehlgeschlagen: " + err.Error())
				case neu && an:
					status.SetText("Agenten-Runtime an; GPU-Helfer startet neu.")
				case neu:
					status.SetText("Agenten-Runtime aus; GPU-Helfer startet neu und stoppt einen laufenden Runtime-Container.")
				default:
					status.SetText("Agenten-Runtime gespeichert; gilt beim nächsten Start des GPU-Helfers.")
				}
			})
		}()
	}
	return c
}
