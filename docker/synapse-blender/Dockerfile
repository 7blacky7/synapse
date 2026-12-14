# Blender-Bruecke Stufe 0: headless Blender (nur CPU, kein GPU/OpenGL noetig) fuer feste Operationen info | vorschau | export.
# Bauen (auf dem Build-Rechner, NICHT lokal laufen lassen ohne Auftrag):
#   docker build -t synapse-blender:<tag> docker/synapse-blender
#   Version wechseln: --build-arg BLENDER_VERSION=5.1.1 --build-arg BLENDER_SERIE=5.1   (Entscheid E4: Version per Build-Arg)
#   PFLICHT: Pruefsumme des Archivs: --build-arg BLENDER_SHA256=<sha256 aus blender-archiv.sha256 (Quelle download.blender.org)>; ohne gueltige 64-stellige Summe bricht der Bau ab
# Betrieb (macht der Runner rest-api services/blender-bruecke-lauf.ts, nie von Hand): --network none, Root-Dateisystem read-only,
#   tmpfs /arbeit und /ausgabe mit Groessengrenze, Nicht-root (uid 10001), pids/Speicher/CPU begrenzt, Eingabe als Tar ueber stdin, Ergebnis als Tar ueber stdout (Probe C2: putArchive geht bei read-only Wurzel nicht), Einstieg /opt/synapse/lauf.sh, zusaetzlich tmpfs /tmp (HOME).
ARG BLENDER_VERSION=5.1.1
ARG BLENDER_SERIE=5.1

FROM debian:bookworm-slim AS laden
ARG BLENDER_VERSION
ARG BLENDER_SERIE
ARG BLENDER_SHA256
RUN printf '%s' "$BLENDER_SHA256" | grep -Eq '^[0-9a-f]{64}$' \
 || { echo 'BLENDER_SHA256 fehlt oder ist keine 64-stellige Hex-Summe: die Pruefsumme ist Pflicht (P32-K2), siehe blender-archiv.sha256' >&2; exit 1; } \
 && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && curl -fsSL -o /tmp/blender.tar.xz "https://download.blender.org/release/Blender${BLENDER_SERIE}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" \
 && echo "$BLENDER_SHA256  /tmp/blender.tar.xz" | sha256sum -c - \
 && mkdir /opt/blender && tar -xJf /tmp/blender.tar.xz -C /opt/blender --strip-components=1 \
 && rm -f /tmp/blender.tar.xz

FROM debian:bookworm-slim
ARG BLENDER_VERSION
LABEL org.synapse.blender_version="${BLENDER_VERSION}" org.synapse.zweck="blender-bruecke-stufe-0"
# Laufzeitbibliotheken, die Blender auch im Hintergrundmodus laedt (kein X-Server, kein GPU-Treiber).
RUN apt-get update && apt-get install -y --no-install-recommends \
    libx11-6 libxext6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libice6 libgl1 libegl1 libgomp1 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin blender \
 && mkdir -p /arbeit /ausgabe /opt/synapse \
 && chown 10001:10001 /arbeit /ausgabe
COPY --from=laden /opt/blender /opt/blender
COPY blender_lauf.py /opt/synapse/blender_lauf.py
COPY lauf.sh /opt/synapse/lauf.sh
RUN ln -s /opt/blender/blender /usr/local/bin/blender && chmod 0444 /opt/synapse/blender_lauf.py && chmod 0555 /opt/synapse/lauf.sh
ENV HOME=/tmp BLENDER_USER_CONFIG=/tmp/blender-config BLENDER_USER_SCRIPTS=/tmp/blender-scripts
USER 10001
WORKDIR /arbeit
# Kein ENTRYPOINT: der Runner startet den festen Befehl (core blenderBefehl()).
CMD ["blender", "--version"]
