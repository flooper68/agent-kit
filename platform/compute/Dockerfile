FROM node:24-bookworm-slim
COPY --from=docker.io/cloudflare/sandbox:1.0.1 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@10.32.1 @anthropic-ai/claude-code@2.1.293 \
    && npm cache clean --force
WORKDIR /workspace
COPY verify.mjs review.mjs ./
USER node
RUN node --version && pnpm --version && git --version && claude --version
CMD ["sleep", "infinity"]
