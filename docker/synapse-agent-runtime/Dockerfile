# syntax=docker/dockerfile:1
# synapse-agent-runtime — Agenten-Runtime-Image (P22-T4, W2a; W0c-Bericht 502500cd Abschn. 4, User e039ae52).
#
# Inhalt:
#   /opt/synapse/<revision>/   Daemon (packages/file-watcher-daemon-ts, Startprofil runtime) samt @synapse/agents
#                              (Wrapper) und @synapse/core, per pnpm deploy eigenstaendig; /opt/synapse/current zeigt darauf.
#   /opt/synapse/cli-bundle/   Claude Code (nativ) und Codex in EXAKTEN Versionen (Build-Argumente, "latest" wird beim
#                              Build aufgeloest und festgehalten). Der Daemon kopiert sie beim ersten Start in den
#                              beschreibbaren home-Mount (~/.local/share/synapse-cli), falls dort noch nichts liegt.
#   synapse-runtime            Bedienung: status, cli list|install|use|update|rollback|verlauf.
#
# Laufzeitvertrag (unveraendert zu den bestehenden Runtime-Containern, codex-driver.ts persistentRuntimeBinds):
#   Mounts <root>/home:/root, <root>/projects:/projects, <root>/state:/state, <root>/attachments:/attachments;
#   Rootfs read-only, /tmp als exec-tmpfs, Init (tini) durch Docker, CapDrop ALL, no-new-privileges.
#   Alles Beschreibbare (CLI-Versionen, Auth, pnpm-Store, Status) liegt auf diesen Mounts, nie unter /usr oder /opt.
#   Keine Projekt-/PC-Nebendienste, kein Docker-Socket, keine Datenbank.
#
# Updates im Betrieb: neue Version daneben installieren, Launcher atomar umschalten, alte Versionen bleiben
# (Rollback). DISABLE_AUTOUPDATER=1 verhindert eigenmaechtige Hintergrund-Updates von Claude Code.
#
# Bauen (aus dem Repo-Root; Dockerfile.dockerignore haelt node_modules/dist des Arbeitsbaums heraus):
#   docker build -f docker/synapse-agent-runtime/Dockerfile \
#     --build-arg SYNAPSE_REVISION=$(git rev-parse --short HEAD) \
#     --build-arg CLAUDE_VERSION=latest --build-arg CODEX_VERSION=latest \
#     -t synapse-agent-runtime:$(git rev-parse --short HEAD) .
#
# Die bestehenden Runtime-Container (synapse-runtime-claude/-codex) werden durch dieses Image NICHT veraendert;
# die Umstellung ist ein eigener, freigegebener Betriebsschritt (README.md).

ARG NODE_IMAGE=node:22-bookworm-slim
ARG PNPM_VERSION=10.33.0

# ---------------------------------------------------------------------------
# P29-T3: Ohne benannten BuildKit-Kontext enthält diese Stufe kein agy.
# Mit --build-context agy-paket=<Ordner> stellt Deploy allein die Datei agy bereit.
FROM scratch AS agy-paket
COPY docker/synapse-agent-runtime/README.md /README.md

# 1) Daemon/Wrapper bauen und eigenstaendig ablegen
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
ARG SYNAPSE_REVISION=dev
ARG PNPM_VERSION
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/agents/package.json packages/agents/
COPY packages/agents-antigravity/package.json packages/agents-antigravity/
COPY packages/mcp-server/package.json packages/mcp-server/
COPY packages/file-watcher-daemon-ts/package.json packages/file-watcher-daemon-ts/
RUN pnpm install --frozen-lockfile --filter @synapse/file-watcher-daemon-ts... --filter @synapse/agents-antigravity...
COPY packages/core packages/core
COPY packages/agents packages/agents
COPY packages/agents-antigravity packages/agents-antigravity
COPY packages/mcp-server packages/mcp-server
COPY packages/file-watcher-daemon-ts packages/file-watcher-daemon-ts
RUN pnpm --filter @synapse/file-watcher-daemon-ts... --filter @synapse/agents-antigravity... run build
RUN pnpm --filter @synapse/file-watcher-daemon-ts deploy --legacy --prod /out/app \
 && chmod 0755 /out/app/dist/runtime-main.js /out/app/dist/runtime-cli.js /out/app/node_modules/@synapse/agents/dist/runtime-mod-policy-helper.js
# Der Adapter hängt selbst an @synapse/agents. Keine zirkuläre Paketkante
# anlegen. Aus dem echten Wrapper und dem Adapter in beide Richtungen prüfen.
RUN ziel=/out/app/node_modules/@synapse/agents-antigravity \
 && mkdir -p "$ziel" \
 && cp -R packages/agents-antigravity/package.json packages/agents-antigravity/dist "$ziel/" \
 && node -e 'const {createRequire}=require("node:module");const app=createRequire("/out/app/package.json");const wrapper=createRequire(app.resolve("@synapse/agents"));const adapter=wrapper.resolve("@synapse/agents-antigravity/runtime");require("node:assert/strict").equal(createRequire(adapter).resolve("@synapse/agents"),app.resolve("@synapse/agents"));'
# P22-T194: nur die freigegebene gemeinsame Mod, keine Probe-Plugins/Arbeitskopie.
COPY mods/synapse-inbox mods/synapse-inbox
COPY mods/.claude-plugin/marketplace.json mods/.claude-plugin/marketplace.json
COPY docker/synapse-agent-runtime/paketiere-mods.mjs docker/synapse-agent-runtime/paketiere-mods.mjs
RUN node docker/synapse-agent-runtime/paketiere-mods.mjs /src/mods /out/app/mods "${SYNAPSE_REVISION}"

# ---------------------------------------------------------------------------
# 2) CLI-Bundle: exakte Versionen ueber denselben Installweg wie im Betrieb (cli-versionen.ts)
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS cli-bundle
ARG PNPM_VERSION
ARG CLAUDE_VERSION=latest
ARG CODEX_VERSION=latest
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl bash procps \
 && rm -rf /var/lib/apt/lists/*
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 DISABLE_AUTOUPDATER=1 \
    SYNAPSE_CLI_PNPM_STORE=/tmp/pnpm-store
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
COPY --from=build /out/app /opt/synapse/app
RUN node /opt/synapse/app/dist/runtime-cli.js cli install claude "${CLAUDE_VERSION}" \
      --basis /opt/synapse/cli-bundle --launcher-dir /tmp/kein-launcher --akteur image-build \
 && node /opt/synapse/app/dist/runtime-cli.js cli install codex "${CODEX_VERSION}" \
      --basis /opt/synapse/cli-bundle --launcher-dir /tmp/kein-launcher --akteur image-build \
 && node /opt/synapse/app/dist/runtime-cli.js cli list --basis /opt/synapse/cli-bundle --launcher-dir /tmp/kein-launcher \
      > /opt/synapse/cli-bundle/inhalt.json
# P29-T3: Gemini-CLI (aktuelle stabile Version, Build-Arg) fuer den gemeinsamen CLI-Container. cli-versionen.ts kennt
# gemini noch nicht (Standard-CLI-Liste der Daemons bliebe sonst nicht unveraendert): Installation fest im Image,
# Update = Image-Neubau. Anmeldung liegt im persistenten HOME (~/.gemini).
ARG GEMINI_VERSION=latest
RUN mkdir -p /opt/synapse/gemini-cli && cd /opt/synapse/gemini-cli \
 && printf '{"name":"synapse-gemini-cli","private":true}\n' > package.json \
 && CI=1 pnpm add --ignore-workspace --store-dir /tmp/pnpm-store "@google/gemini-cli@${GEMINI_VERSION}" \
 && rm -rf /tmp/pnpm-store

# ---------------------------------------------------------------------------
# 3) Laufzeit-Image
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE}
ARG PNPM_VERSION
ARG SYNAPSE_REVISION=dev
# procps (ps) fuer Codex' pid-verwalteten app-server (bdeed061); git/curl/bash fuer CLIs und Installer.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl bash git procps \
 && rm -rf /var/lib/apt/lists/*
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate
COPY --from=build /out/app /opt/synapse/${SYNAPSE_REVISION}
COPY --from=cli-bundle /opt/synapse/cli-bundle /opt/synapse/cli-bundle
COPY --from=cli-bundle /opt/synapse/gemini-cli /opt/synapse/gemini-cli
# P29-T13: Der pnpm-Shim leitet sein Verzeichnis aus $0 ab und bricht ueber einen Symlink. Stattdessen Startskript
# mit dem bin-Eintrag aus der package.json; gemini --version ist die Build-Probe (Exit != 0 bricht den Build ab).
RUN set -eu; d=/opt/synapse/gemini-cli/node_modules/@google/gemini-cli; \
 bin=$(node -p 'const p=require(process.argv[1]+"/package.json");typeof p.bin==="string"?p.bin:p.bin.gemini' "$d"); \
 test -f "$d/$bin"; \
 printf '#!/bin/sh\nexec node "%s/%s" "$@"\n' "$d" "$bin" > /usr/local/bin/gemini; \
 chmod 0755 /usr/local/bin/gemini; \
 gemini --version
# P29-T3: Nur das explizit freigegebene Linux-Binary, ohne Home oder Login.
# Die Prüfsumme bindet auch den Build-Cache an die gewählte Version.
ARG AGY_SHA256
ARG TARGETARCH
RUN --network=none --mount=type=bind,from=agy-paket,target=/mnt/agy-paket,ro \
    set -eu; bin=/mnt/agy-paket/agy; \
    if [ -e "$bin" ] || [ -L "$bin" ] || [ -n "${AGY_SHA256:-}" ]; then \
      test -f "$bin" && test ! -L "$bin" || exit 1; \
      test "$(sha256sum "$bin" | cut -d' ' -f1)" = "${AGY_SHA256:-}" || exit 1; \
      case "$TARGETARCH:$(od -An -tx1 -j18 -N2 "$bin" | tr -d ' ')" in \
        amd64:3e00|arm64:b700) ;; *) echo 'agy: Zielarchitektur stimmt nicht' >&2; exit 1 ;; \
      esac; \
      install -m 0755 "$bin" /usr/local/bin/agy; \
      /usr/local/bin/agy --version; \
    fi
# P22-T194 (t223-Nachbesserung): managed-settings.json ruft nur den policyHelper auf. Ohne verwalteten Start
# (runtime_synapse_mods AUS, Standard) gibt er eine leere managed Policy aus und die CLI startet wie bisher.
# SYNAPSE_RUNTIME_MOD_POLICY=1 unten ist nur die Faehigkeit dieses Images, kein Schalter.
COPY docker/synapse-agent-runtime/managed-settings.json /etc/claude-code/managed-settings.json
# P29-T3 S1-Rest: Probelauf fuer Katalog-CLIs (nur im Wegwerf-Container ausfuehren, siehe Kopf der Datei).
COPY docker/synapse-agent-runtime/probelauf-cli.mjs /opt/synapse/probelauf-cli.mjs
# P29-T3: Pflicht-Nachweis zwei echte Daemons im gemeinsamen Container (Wegwerf-Container, Fake-API).
COPY docker/synapse-agent-runtime/zweidaemon-test.mjs /opt/synapse/zweidaemon-test.mjs
RUN ln -s /opt/synapse/${SYNAPSE_REVISION} /opt/synapse/current \
 && printf '%s\n' "${SYNAPSE_REVISION}" > /opt/synapse/REVISION \
 && ln -s /opt/synapse/current/dist/runtime-cli.js /usr/local/bin/synapse-runtime \
 && ln -s /opt/synapse/current/dist/runtime-main.js /usr/local/bin/synapse-runtime-daemon \
 && ln -s /opt/synapse/current/dist/runtime-multi.js /usr/local/bin/synapse-runtime-multi \
 && ln -s /opt/synapse/current/node_modules/@synapse/agents/dist/runtime-mod-policy-helper.js /usr/local/bin/synapse-runtime-mod-policy
ENV HOME=/root \
    PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    DISABLE_AUTOUPDATER=1 \
    SYNAPSE_DAEMON_PROFIL=runtime \
    SYNAPSE_RUNTIME_MOD_POLICY=1 \
    SYNAPSE_RUNTIME_MOD_MARKETPLACE=/opt/synapse/current/mods \
    SYNAPSE_IMAGE_REVISION=${SYNAPSE_REVISION} \
    PNPM_HOME=/root/.local/share/pnpm \
    XDG_CACHE_HOME=/root/.cache \
    NODE_ENV=production
LABEL org.opencontainers.image.title="synapse-agent-runtime" \
      org.opencontainers.image.revision="${SYNAPSE_REVISION}" \
      org.opencontainers.image.description="Synapse Agenten-Runtime: Daemon (Startprofil runtime) + versionierte Claude-/Codex-CLI"
WORKDIR /projects
CMD ["node", "/opt/synapse/current/dist/runtime-main.js"]
