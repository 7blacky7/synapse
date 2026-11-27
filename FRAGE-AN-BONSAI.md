# Frage an Bonsai

Bitte beantworte die folgenden vier Punkte anhand des Codes im Projekt `synapse`.
Nutze code_intel. Schicke bei jedem Aufruf eine gleichbleibende `agent_id` mit.

Es geht um den globalen Auth-Hook der REST-API.

1. In welcher Datei sitzt der Hook, der eingehende Requests auf einen
   Bearer-Token prueft? Nenne den Pfad.

2. Es gibt drei Arten von Token-"kind". Welche davon duerfen `/mcp/*`
   benutzen, und welche zusaetzliche Art darf `/api/*` benutzen?

3. Warum genau diese Unterscheidung? Die Begruendung steht als Kommentar
   im Code — gib sie in eigenen Worten wieder.

4. Es gibt einen Sonderweg fuer Requests, die ueberhaupt keinen
   Authorization-Header setzen koennen. Welche Art von Route ist das,
   und welche zwei Alternativen zum Bearer-Header akzeptiert der Hook
   dort stattdessen?

Wenn du etwas nicht im Code findest, schreibe "nicht gefunden" —
rate nicht.
