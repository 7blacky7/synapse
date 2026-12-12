#!/usr/bin/env bash
# Synapse Onboarding Hook
# PreToolUse:Read → Koordinator-Regeln
# SubagentStart → Agent-Regeln mit automatischer ID

set -euo pipefail

INPUT=$(cat)
if [ -z "$INPUT" ]; then exit 0; fi
if ! command -v jq &>/dev/null; then exit 0; fi

HOOK_EVENT=$(echo "$INPUT" | jq -r '.hook_event_name // empty')
case "$HOOK_EVENT" in
    PreToolUse|PostToolUse|SubagentStart) ;;
    *) exit 0 ;;
esac

if [ "$HOOK_EVENT" = "PostToolUse" ]; then
    if [ "${1:-}" = "--anmeldung-merken" ] && command -v node &>/dev/null; then
        HOOK_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
        node "$HOOK_DIR/claude-tool-pfade.cjs" --anmeldung-merken <<< "$INPUT"
    fi
    exit 0
fi

# Projekt-Hook fuer native Tools. Der API-Zugang kommt aus dem Starttransport
# oder der lokalen Konfiguration, der Ausweis aus der laufenden Claude-Sitzung.
if [ "$HOOK_EVENT" = "PreToolUse" ] && [ "${1:-}" = "--werkzeug-regeln" ]; then
    melde_inaktiv() {
        local sitzung marker
        sitzung=$(jq -r '.session_id // empty' <<< "$INPUT")
        sitzung=${sitzung:-${CLAUDE_WRAPPER_PID:-$PPID}}
        sitzung=$(printf '%.128s' "$sitzung" | tr -c '[:alnum:]_.-' '_')
        marker="${TMPDIR:-/tmp}/synapse-regel-hook-$UID-$sitzung.marker"
        if (umask 077; set -o noclobber; : > "$marker") 2>/dev/null; then
            jq -nc --arg grund "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: ("Regel-Hook inaktiv: " + $grund)}}'
        fi
    }

    normalisiere_api() {
        local url="${1%/}"
        case "$url" in
            */mcp/sse) url="${url%/mcp/sse}" ;;
            */mcp/messages) url="${url%/mcp/messages}" ;;
            */mcp) url="${url%/mcp}" ;;
        esac
        printf '%s' "$url"
    }

    API_BASIS=$(normalisiere_api "${SYNAPSE_AGENT_MCP_URL:-${SYNAPSE_API_URL:-}}")
    API_ZUGANG="${SYNAPSE_AGENT_MCP_TOKEN:-${SYNAPSE_API_TOKEN:-}}"
    HOOK_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
    SITZUNGS_AUSWEIS=''
    if command -v node &>/dev/null; then
        SITZUNGS_AUSWEIS=$(node "$HOOK_DIR/claude-tool-pfade.cjs" --anmeldung-lesen <<< "$INPUT") || SITZUNGS_AUSWEIS=''
    fi
    AUSWEIS="${SITZUNGS_AUSWEIS:-${SYNAPSE_AGENT_KENNUNG:-${SYNAPSE_AGENT_TOKEN:-}}}"
    if [ -z "$API_BASIS" ] || [ -z "$API_ZUGANG" ]; then
        KONFIG="${SYNAPSE_KONFIG_DIR:-$HOME/.synapse}"
        for DATEI in "$KONFIG/config.json" "$KONFIG/file-watcher/config.json"; do
            [ -r "$DATEI" ] || continue
            LOKAL_URL=$(jq -r '.synapse_api_url // .api_url // empty | strings' "$DATEI" 2>/dev/null) || continue
            LOKAL_TOKEN=$(jq -r '.synapse_api_token // .api_token // empty | strings' "$DATEI" 2>/dev/null) || continue
            LOKAL_URL=$(normalisiere_api "$LOKAL_URL")
            if [ -z "$API_BASIS" ]; then API_BASIS="$LOKAL_URL"; fi
            if [ -z "$API_ZUGANG" ] && [ -n "$LOKAL_URL" ] && [ "${API_BASIS%/}" = "${LOKAL_URL%/}" ]; then API_ZUGANG="$LOKAL_TOKEN"; fi
        done
    fi
    if [ -z "$API_BASIS" ] || [ -z "$API_ZUGANG" ] || [[ "$AUSWEIS" != sai_* ]]; then
        melde_inaktiv 'API-URL, API-Zugang oder Agentenkennung fehlen.'
        exit 0
    fi
    if [[ "$API_ZUGANG$AUSWEIS" == *$'\n'* || "$API_ZUGANG$AUSWEIS" == *$'\r'* ]]; then
        melde_inaktiv 'API-Zugang oder Agentenkennung haben ein ungültiges Format.'
        exit 0
    fi
    if ! command -v node &>/dev/null || ! command -v curl &>/dev/null; then
        melde_inaktiv 'Node.js oder curl ist in dieser Sitzung nicht verfügbar.'
        exit 0
    fi

    START_PATH=$(jq -r '.cwd // empty' <<< "$INPUT")
    ROOT="${START_PATH:-${CLAUDE_PROJECT_DIR:-$PWD}}"
    case "$ROOT" in /*) ;; *) exit 0 ;; esac
    while [ "$ROOT" != "/" ] && [ ! -f "$ROOT/.synapse/status.json" ]; do
        ROOT=$(dirname -- "$ROOT")
    done
    if [ ! -f "$ROOT/.synapse/status.json" ]; then exit 0; fi
    PROJEKT=$(jq -r '.project // empty' "$ROOT/.synapse/status.json")
    if [ -z "$PROJEKT" ]; then exit 0; fi
    DATEN=$(node "$HOOK_DIR/claude-tool-pfade.cjs" "$ROOT" <<< "$INPUT") || exit 0
    if [ -z "$DATEN" ]; then exit 0; fi
    ANFRAGE=$(jq -c --arg project "$PROJEKT" '. + {project: $project}' <<< "$DATEN")
    if ! ANTWORT=$(printf 'Authorization: Bearer %s\nX-Synapse-Agent-Token: %s\n' "$API_ZUGANG" "$AUSWEIS" |
        curl -fsS --max-time 8 -H @- -H 'Content-Type: application/json' --data-binary "$ANFRAGE" \
            "${API_BASIS%/}/api/claude/pre-tool-use" 2>/dev/null); then
        melde_inaktiv 'Synapse konnte Regeln und Sperren für diesen Werkzeugaufruf nicht prüfen.'
        exit 0
    fi
    BUILD_SPERRE=''
    if jq -e '.shell_build_lokal != null' <<< "$ANTWORT" >/dev/null; then
        BUILD_SPERRE=$(printf '%s\0%s' "$INPUT" "$ANTWORT" | node "$HOOK_DIR/claude-tool-pfade.cjs" --build-sperre) || {
            melde_inaktiv 'Die lokale Build-Sperre konnte nicht ausgewertet werden.'
            exit 0
        }
    fi
    jq -c --arg build "$BUILD_SPERRE" '
        select(.success == true)
        | ([.werkzeug_regeln[]? | .name + "\n" + .content] + (.hinweise // []) | join("\n\n")) as $kontext
        | (if $build != "" then $build else (.sperre.message // "") end) as $sperre
        | select($kontext != "" or $sperre != "")
        | {hookSpecificOutput: ({hookEventName: "PreToolUse"}
            + (if $kontext == "" then {} else {additionalContext: $kontext} end)
            + (if $sperre == "" then {} else {permissionDecision: "deny", permissionDecisionReason: $sperre} end))}
    ' <<< "$ANTWORT"
    exit 0
fi

# Der globale Claude-Hook wird auch in den Spezialisten-Wrapper-Prozessen
# ausgefuehrt. Deren System-Prompt enthaelt bereits das richtige Onboarding.
if [ "$HOOK_EVENT" = "PreToolUse" ] && {
    [ -n "${SYNAPSE_AGENT_NAME:-}" ] || [ "${SYNAPSE_WRAPPER_MODE:-}" = "1" ];
}; then
    exit 0
fi

# ============================================
# Projektverzeichnis ermitteln
# ============================================
START_PATH=""
if [ "$HOOK_EVENT" = "SubagentStart" ]; then
    START_PATH=$(echo "$INPUT" | jq -r '.cwd // empty')
    if [ -z "$START_PATH" ]; then
        START_PATH="${CLAUDE_PROJECT_DIR:-$(pwd)}"
    fi
else
    START_PATH=$(echo "$INPUT" | jq -r '.tool_input.file_path // .tool_input.path // empty')
fi
if [ -z "$START_PATH" ]; then exit 0; fi

# ============================================
# Projekt-Root finden
# ============================================
find_synapse_project() {
    local dir="$1"
    if [ -f "$dir" ]; then dir=$(dirname "$dir"); fi
    while [ "$dir" != "/" ] && [ -n "$dir" ]; do
        if [ -f "$dir/.synapse/status.json" ]; then
            echo "$dir"
            return 0
        fi
        dir=$(dirname "$dir")
    done
    return 1
}

PROJECT_ROOT=$(find_synapse_project "$START_PATH") || exit 0
STATUS_FILE="$PROJECT_ROOT/.synapse/status.json"
if [ ! -f "$STATUS_FILE" ]; then exit 0; fi

PROJECT_NAME=$(jq -r '.project // empty' "$STATUS_FILE")
PROJECT_STATUS=$(jq -r '.status // "unknown"' "$STATUS_FILE")
if [ -z "$PROJECT_NAME" ]; then exit 0; fi

QDRANT_URL="${QDRANT_URL:-http://192.168.50.65:6333}"

# ============================================
# KOORDINATOR (PreToolUse:Read)
# ============================================
if [ "$HOOK_EVENT" != "SubagentStart" ]; then
    # Marker pro Claude-Session; PID-Kette ist der Rueckfall fuer alte Hook-Payloads.
    SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // empty')
    SESSION_KEY="${SESSION_ID:-${SYNAPSE_SESSION_ID:-${CLAUDE_WRAPPER_PID:-$PPID}}}"
    SESSION_KEY=$(printf '%s' "$SESSION_KEY" | tr -c '[:alnum:]_.-' '_')
    PROJECT_KEY=$(printf '%s' "$PROJECT_NAME" | tr -c '[:alnum:]_.-' '_')
    MARKER="/tmp/synapse-onboarded-${PROJECT_KEY}-koordinator-${SESSION_KEY}.marker"
    if [ -f "$MARKER" ]; then
        exit 0
    fi

    MSG="Synapse MCP aktiv | Projekt: ${PROJECT_NAME} | Status: ${PROJECT_STATUS}\n"
    MSG+="Du bist der KOORDINATOR.\n"
    MSG+="Session-Start (PFLICHT — einmal zu Beginn):\n"
    MSG+="1. admin(action: \"index_stats\", project: \"${PROJECT_NAME}\", agent_id: \"koordinator\", role: \"koordinator\")\n"
    MSG+="2. chat(action: \"register\", id: \"koordinator\", project: \"${PROJECT_NAME}\", model: \"claude-opus-4-6\")\n"
    MSG+="3. chat(action: \"get\", project: \"${PROJECT_NAME}\", agent_id: \"koordinator\", limit: 10)\n"
    MSG+="Agenten spawnen: Prompt-Baustein aus synapse-nutzung Skill einbetten\n"
    MSG+="Spezialisten mit role: \"spezialist\", Subagenten mit role: \"subagent\" anmelden."

    touch "$MARKER"

    CONTEXT=$(printf '%b' "$MSG")
    jq -nc --arg c "$CONTEXT" '{"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": $c}}'

# ============================================
# AGENT (SubagentStart)
# ============================================
else
    CLAUDE_AGENT_ID=$(echo "$INPUT" | jq -r '.agent_id // empty')
    AGENT_ID="${CLAUDE_AGENT_ID:-agent-$(date +%s | tail -c 6)}"

    MSG="=== SYNAPSE AGENT-ONBOARDING ===\n"
    MSG+="Projekt: ${PROJECT_NAME} | Deine ID: ${AGENT_ID} | Rolle: subagent\n\n"
    MSG+="PFLICHT-SCHRITTE (ALLERERSTE Aktionen):\n"
    MSG+="1. admin(action: \"index_stats\", project: \"${PROJECT_NAME}\", agent_id: \"${AGENT_ID}\", role: \"subagent\", sitzung: \"neu\")\n"
    MSG+="   → Du bekommst Projekt-Regeln. Befolge sie.\n"
    MSG+="   → sitzung: \"neu\" weil du frisch gespawnt bist (auch wenn dein Auftrag einen schon benutzten Namen vorgibt).\n"
    MSG+="2. chat(action: \"get\", project: \"${PROJECT_NAME}\", agent_id: \"${AGENT_ID}\", limit: 10)\n\n"
    MSG+="SUCHE: IMMER zuerst code_intel, dann search(action: \"code\"). Glob/Grep nur Fallback. Binaer-/Asset-Dateien (Bilder, 3D, Audio, Archive, Executables, Unreal, DCC): asset_intel.\n"
    MSG+="CHAT: channel(action: \"post\") fuer Status. DM: chat(action: \"send\", recipient_id: \"koordinator\") bei Problemen.\n"
    MSG+="ENDE: chat(action: \"unregister\", id: \"${AGENT_ID}\")\n"
    MSG+="agent_id: \"${AGENT_ID}\" an JEDEN Synapse-Aufruf. source: \"${AGENT_ID}\" bei thought(action: \"add\").\n"
    MSG+="=== ENDE AGENT-ONBOARDING ===\n"

    ORIGINAL_PROMPT=$(echo "$INPUT" | jq -r '.subagent_prompt // ""')
    UPDATED_PROMPT=$(printf '%b\n\n--- ORIGINAL TASK ---\n\n%s' "$MSG" "$ORIGINAL_PROMPT")
    jq -nc --arg p "$UPDATED_PROMPT" '{"updatedPrompt": $p}'
fi
exit 0
