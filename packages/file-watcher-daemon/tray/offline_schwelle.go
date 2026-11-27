package main

// P22-T343: Zahl der Fehlproben in Folge, ab der der Tray den lokalen Daemon als OFFLINE zeigt.
// Einstellbar ueber SYNAPSE_TRAY_OFFLINE_SCHWELLE (1 = altes Verhalten: jede Fehlprobe sofort OFFLINE).

import (
	"os"
	"strconv"
)

var offlineSchwelle = leseOfflineSchwelle()

func leseOfflineSchwelle() int {
	if v, err := strconv.Atoi(os.Getenv("SYNAPSE_TRAY_OFFLINE_SCHWELLE")); err == nil && v >= 1 && v <= 30 {
		return v
	}
	return 3
}
