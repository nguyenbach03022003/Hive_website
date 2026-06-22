FROM node:22-bookworm-slim AS llm-wiki

ARG TARGETARCH
ARG LLM_WIKI_VERSION=0.4.25
ARG LLM_WIKI_SHA256_AMD64=14c4a3588efb0643127f627734f40ec1b9ac2acb1c1d6eb25ee49dba3007ab53
ARG LLM_WIKI_SHA256_ARM64=9d385cd98869ce35948484ba21ef0f104dbd3e9114e7ef70d97756453dca2140

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && case "$TARGETARCH" in \
         amd64) asset_arch=amd64; expected="$LLM_WIKI_SHA256_AMD64" ;; \
         arm64) asset_arch=aarch64; expected="$LLM_WIKI_SHA256_ARM64" ;; \
         *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
       esac \
    && curl --fail --location --retry 4 --output /tmp/llm-wiki.AppImage \
       "https://github.com/nashsu/llm_wiki/releases/download/v${LLM_WIKI_VERSION}/LLM.Wiki_${LLM_WIKI_VERSION}_${asset_arch}.AppImage" \
    && echo "$expected  /tmp/llm-wiki.AppImage" | sha256sum --check - \
    && chmod +x /tmp/llm-wiki.AppImage \
    && cd /opt \
    && /tmp/llm-wiki.AppImage --appimage-extract \
    && mv squashfs-root llm-wiki \
    && rm /tmp/llm-wiki.AppImage

FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    DISPLAY=:99 \
    XDG_DATA_HOME=/home/node/.local/share \
    LLM_WIKI_EXECUTABLE=/opt/llm-wiki/AppRun

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates git python3 python3-pip tini xvfb \
       libasound2 libayatana-appindicator3-1 libegl1 libgl1 libgtk-3-0 \
       libjavascriptcoregtk-4.1-0 librsvg2-2 libwebkit2gtk-4.1-0 libxdo3 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=llm-wiki /opt/llm-wiki /opt/llm-wiki
RUN chmod 755 /opt/llm-wiki/AppRun.wrapped

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY agents/runtime/requirements.txt ./agents/runtime/requirements.txt
RUN pip3 install --no-cache-dir --break-system-packages -r agents/runtime/requirements.txt

COPY --chown=node:node . .
RUN chmod +x ops/docker-entrypoint.sh \
    && mkdir -p /home/node/.local/share/com.llmwiki.app /app/workspace /app/apps/website/knowledge /tmp/.X11-unix \
    && chmod 1777 /tmp/.X11-unix \
    && chown -R node:node /home/node/.local /app/workspace /app/apps/website/knowledge

USER node
EXPOSE 8000
ENTRYPOINT ["/usr/bin/tini", "--", "/app/ops/docker-entrypoint.sh"]
