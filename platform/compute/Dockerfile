FROM node:24-bookworm-slim
COPY --from=docker.io/cloudflare/sandbox:1.0.1 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global bun@1.3.14 pnpm@10.32.1 @anthropic-ai/claude-code@2.1.293 \
    && npm cache clean --force
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
RUN useradd --create-home --shell /bin/bash setup && chmod 700 /home/node
WORKDIR /workspace
COPY verify.mjs review.mjs provider-failure.mjs environment-bridge.mjs ./
USER node
RUN node --version && pnpm --version && git --version && claude --version && bun --version && ffmpeg -version
CMD ["sleep", "infinity"]
