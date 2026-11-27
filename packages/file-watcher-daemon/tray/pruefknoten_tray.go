package main

// P24-T17 (User 26.11.2026): Haken "Pruefknoten" im GPU-Helfer-Bereich. Standard AUS. Schreibt pruefknoten in
// gpu-helfer.json; der Knoten-Agent startet dann mit SYNAPSE_PRUEFKNOTEN=1 neu und holt Pruefauftraege der API per
// Claim (vorhandene Adresskette LAN/Tunnel). Kein Steuerweg vom Server zu diesem Rechner; die API muss zusaetzlich den
// Produkt-Schalter pruefknoten haben. Eigene Datei, damit tray.go (P22-T343) nur eine Zeile Layout bekommt.

import (
	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/widget"
)

func pruefknotenCheck(status *widget.Label) *widget.Check {
	c := widget.NewCheck("Prüfknoten: Prüfaufträge der API im lokalen Prüfcontainer ausführen (Docker nötig)", nil)
	c.SetChecked(ladeGPUHelferEinstellungen().Pruefknoten)
	c.OnChanged = func(an bool) {
		if an == ladeGPUHelferEinstellungen().Pruefknoten {
			return
		}
		go func() {
			var wert interface{}
			if an {
				wert = true
			}
			if err := setzeGPUHelferEinstellung("pruefknoten", wert); err != nil {
				fyne.Do(func() { status.SetText("Prüfknoten nicht gespeichert: " + err.Error()) })
				return
			}
			neu, err := gpuHelferBeiAenderungNeustarten()
			fyne.Do(func() {
				switch {
				case err != nil:
					status.SetText("Prüfknoten gespeichert, Neustart des GPU-Helfers fehlgeschlagen: " + err.Error())
				case neu:
					status.SetText("Prüfknoten gespeichert; GPU-Helfer startet neu.")
				default:
					status.SetText("Prüfknoten gespeichert; gilt beim nächsten Start des GPU-Helfers.")
				}
			})
		}()
	}
	return c
}
