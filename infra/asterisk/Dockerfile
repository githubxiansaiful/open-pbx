# ==============================================================================
# GTA PBX — Pinned Asterisk 22.12.0 LTS Multi-Stage Container
# ADR-0002: Official upstream tarball verified by SHA-256, bundled PJPROJECT,
# non-root runtime user, unixODBC + PostgreSQL driver, English core sounds.
# ==============================================================================

FROM debian:bookworm-slim AS builder

ARG ASTERISK_VERSION=22.12.0
ARG ASTERISK_SHA256=f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    bzip2 \
    ca-certificates \
    curl \
    file \
    libcurl4-openssl-dev \
    libedit-dev \
    libjansson-dev \
    libncurses-dev \
    libsqlite3-dev \
    libsrtp2-dev \
    libssl-dev \
    libxml2-dev \
    libxslt1-dev \
    patch \
    pkg-config \
    tar \
    unixodbc-dev \
    uuid-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src

RUN curl -fsSL "https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-${ASTERISK_VERSION}.tar.gz" \
      -o "asterisk-${ASTERISK_VERSION}.tar.gz" \
    && echo "${ASTERISK_SHA256}  asterisk-${ASTERISK_VERSION}.tar.gz" | sha256sum -c - \
    && tar -xzf "asterisk-${ASTERISK_VERSION}.tar.gz" \
    && rm -f "asterisk-${ASTERISK_VERSION}.tar.gz"

WORKDIR /usr/src/asterisk-${ASTERISK_VERSION}

RUN ./configure \
      --with-pjproject-bundled \
      --with-jansson-bundled=no \
      --with-srtp \
      --with-unixodbc

RUN make menuselect.makeopts \
    && menuselect/menuselect \
      --disable BUILD_NATIVE \
      --enable res_pjsip \
      --enable chan_pjsip \
      --enable res_rtp_asterisk \
      --enable res_srtp \
      --enable res_http_websocket \
      --enable res_pjsip_transport_websocket \
      --enable app_voicemail \
      --enable app_queue \
      --enable app_mixmonitor \
      --enable app_confbridge \
      --enable app_echo \
      --enable app_playback \
      --enable app_record \
      --enable res_odbc \
      --enable res_config_odbc \
      --enable cdr_adaptive_odbc \
      --enable cel_odbc \
      --enable cdr_csv \
      --enable CORE-SOUNDS-EN-WAV \
      --enable CORE-SOUNDS-EN-ULAW \
      --disable app_voicemail_imap \
      --disable app_voicemail_odbc \
      menuselect.makeopts

RUN make -j"$(nproc)" \
    && make install \
    && ldconfig

# ==============================================================================
# Runtime Stage — Minimal Debian 12 with non-root asterisk user
# ==============================================================================
FROM debian:bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=UTC
ENV ODBCINI=/etc/asterisk/generated/odbc.ini

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    libcurl4 \
    libedit2 \
    libjansson4 \
    libncurses6 \
    libsqlite3-0 \
    libsrtp2-1 \
    libssl3 \
    libuuid1 \
    libxml2 \
    libxslt1.1 \
    odbc-postgresql \
    tzdata \
    unixodbc \
    && rm -rf /var/lib/apt/lists/*

# Copy compiled Asterisk binaries, shared libs, modules, and core sounds
COPY --from=builder /usr/sbin/asterisk /usr/sbin/asterisk
COPY --from=builder /usr/lib/libasterisk*.so* /usr/lib/
COPY --from=builder /usr/lib/asterisk /usr/lib/asterisk
COPY --from=builder /var/lib/asterisk /var/lib/asterisk

RUN ldconfig \
    && ! ldd /usr/sbin/asterisk | grep -q "not found" \
    && groupadd -r -g 1000 asterisk \
    && useradd -r -u 1000 -g asterisk -d /var/lib/asterisk -s /usr/sbin/nologin asterisk \
    && mkdir -p \
      /etc/asterisk/generated \
      /var/lib/asterisk/astdb \
      /var/spool/asterisk/voicemail \
      /var/spool/asterisk/monitor \
      /var/spool/asterisk/tmp \
      /var/log/asterisk/cdr-csv \
      /var/run/asterisk \
    && chown -R asterisk:asterisk \
      /etc/asterisk \
      /var/lib/asterisk \
      /var/spool/asterisk \
      /var/log/asterisk \
      /var/run/asterisk

# Copy version-controlled baseline configs and entrypoint
COPY --chown=asterisk:asterisk config/ /etc/asterisk/
COPY --chmod=0755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

USER asterisk

EXPOSE 5062/udp
EXPOSE 10200-10300/udp
EXPOSE 5038/tcp

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=6 \
  CMD /usr/sbin/asterisk -rx "core show uptime" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["/usr/sbin/asterisk", "-f", "-vvv"]
