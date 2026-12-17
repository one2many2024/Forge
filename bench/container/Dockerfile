# Benchmark run image (PROTOCOL-AMENDMENT-2026-12-17 §4). Built by bench/lib/container-infra.mjs
# from a context outside every repository: forge.tar (git archive of the Forge commit under test)
# and babysitter/ (the babysitter plugin, Forge's prerequisite). Network access is needed only to
# build the image; runs use an internal network whose only way out is the egress proxy.
FROM node:24-bookworm

ARG CLAUDE_CODE_VERSION
ARG BABYSITTER_SDK_VERSION
RUN test -n "$CLAUDE_CODE_VERSION" && test -n "$BABYSITTER_SDK_VERSION" \
 && npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@a5c-ai/babysitter-sdk@${BABYSITTER_SDK_VERSION}" \
 && npm cache clean --force \
 && command -v git curl timeout claude babysitter

ADD forge.tar /opt/forge/
COPY babysitter/ /opt/babysitter/
# The plugin is copied from a Windows install, so its text files have CRLF endings, which break its
# bash hooks on Linux. Line endings only are normalised; nothing else in the plugin is changed.
RUN find /opt/babysitter -type f \( -name '*.sh' -o -name '*.json' -o -name '*.md' -o -name '*.js' -o -name '*.mjs' -o -name '*.cjs' -o -name '*.ts' \) -exec sed -i 's/\r$//' {} +
RUN mkdir -p /work/repo /out && chown -R node:node /work /out

USER node
RUN git config --global user.name forge-bench \
 && git config --global user.email bench@localhost \
 && git config --global init.defaultBranch main \
 && git config --global core.autocrlf false \
 && git config --global --add safe.directory '*'
WORKDIR /work/repo
