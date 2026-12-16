# syntax=docker/dockerfile:1.7
# labagent console: the web console and the labagent CLI in one image. Build from the repository root:
#   docker build -f console/Dockerfile -t labagent-console .
# The labagent installed here is the one in this commit, not a download, so the console and the CLI always match.

# Pinned by digest; Dependabot (.github/dependabot.yml) proposes updates.
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
ARG TOFU_IMAGE=ghcr.io/opentofu/opentofu:minimal@sha256:e7cb7de7e0da44750e7023987ce7a9792c32965a538d21427dce33015fdb607e

# --- the Next.js server ------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS web
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY console/package.json console/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY console/ ./
RUN npm run build && rm -rf .next/cache

# --- the Databricks CLI (Databricks labs), a pinned release checked against its published SHA-256 ------------------
ARG TARGETARCH
FROM ${NODE_IMAGE} AS dbcli-amd64
ADD --checksum=sha256:cc33ba2243521c1be27996134b83e2ec974de11d45221c91a5b8af2f7a1e9fcf \
    https://github.com/databricks/cli/releases/download/v1.31.0/databricks_cli_1.31.0_linux_amd64.zip /dbcli.zip
FROM ${NODE_IMAGE} AS dbcli-arm64
ADD --checksum=sha256:79a9b24ec16cb2206752803fd9bf4bf9bb1e12bb62f8ca663e1e6840aff92074 \
    https://github.com/databricks/cli/releases/download/v1.31.0/databricks_cli_1.31.0_linux_arm64.zip /dbcli.zip
FROM dbcli-${TARGETARCH} AS dbcli

# --- the labagent CLI, in its own virtual environment --------------------------------------------------------------
FROM ${NODE_IMAGE} AS cli
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY pyproject.toml MANIFEST.in README.md LICENSE ./
COPY labagent ./labagent
ARG LABAGENT_EXTRAS=""
COPY --from=dbcli /dbcli.zip /tmp/dbcli.zip
RUN python3 -c "import zipfile; zipfile.ZipFile('/tmp/dbcli.zip').extract('databricks', '/opt/bin')" && chmod 0755 /opt/bin/databricks && rm /tmp/dbcli.zip
RUN python3 -m venv /opt/labagent \
 && /opt/labagent/bin/pip install --no-cache-dir --upgrade pip \
 && /opt/labagent/bin/pip install --no-cache-dir ".${LABAGENT_EXTRAS:+[$LABAGENT_EXTRAS]}"

FROM ${TOFU_IMAGE} AS tofu

# --- what runs ----------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates git openssh-client tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 labagent \
 && useradd --system --uid 10001 --gid labagent --home-dir /data --shell /usr/sbin/nologin labagent \
 && mkdir -p /data && chown labagent:labagent /data && chmod 0700 /data

COPY --from=tofu /usr/local/bin/tofu /usr/local/bin/tofu
COPY --from=cli /opt/labagent /opt/labagent
COPY --from=cli /opt/bin/databricks /usr/local/bin/databricks
WORKDIR /app
COPY --from=web /app/.next/standalone ./
COPY --from=web /app/.next/static ./.next/static
COPY --from=web /app/public ./public
COPY console/migrations ./migrations
COPY console/docker/bootstrap.mjs console/docker/entrypoint.sh /opt/console/

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    HOME=/data \
    CONSOLE_DATA_DIR=/data \
    LABAGENT_HOME=/data/.labagent \
    LABAGENT_BIN=/opt/labagent/bin/labagent \
    PATH=/opt/labagent/bin:$PATH

USER labagent
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/console/entrypoint.sh"]
