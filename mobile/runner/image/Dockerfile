FROM node:26.15.1-trixie-slim
COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git util-linux libsecret-1-0 ripgrep && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/gleam
RUN npm install -g @openai/codex@0.180.0 @anthropic-ai/claude-code@2.1.352 && npm install --no-audit --no-fund ws@8.23.4 @napi-rs/keyring@2.1.3 @voidzero-dev/vite-plus-prompts@1.12.0 uqr@0.1.3
COPY runtime/ ./
RUN npm pkg set type=module && chmod -R a+rX mobile agent codex skills host.mjs claude.mjs claude-plugin && chmod +x mobile/cli.mjs && ln -s /opt/gleam/mobile/cli.mjs /usr/local/bin/gleam
WORKDIR /workspace
CMD ["sleep", "infinity"]
