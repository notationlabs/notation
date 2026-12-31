FROM node:26-bookworm-slim

# gh comes from GitHub's repository, because Debian's version fails `gh pr edit`.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates clang-16 curl git jq libc6-dev lld-16 openssh-client procps python3 ripgrep unzip \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@11.17.0 pokit@0.5.2 bun@1.5.0

# Keep this version the same as BLOOD_VERSION in .github/workflows/pr.test.yaml. Blood finds
# Clang and lld on PATH to build native tests, and Debian adds the version to their names.
ARG BLOOD_VERSION=0.0.23
RUN archive="blood-$BLOOD_VERSION-linux-x86_64.tar.gz" \
 && base="https://github.com/anomalyco/blood/releases/download/v$BLOOD_VERSION" \
 && cd /tmp \
 && curl -fsSLO "$base/$archive" \
 && curl -fsSLO "$base/SHA256SUMS.txt" \
 && grep "  $archive\$" SHA256SUMS.txt | sha256sum -c \
 && mkdir /opt/blood \
 && tar -xzf "$archive" -C /opt/blood \
 && rm "$archive" SHA256SUMS.txt \
 && ln -s /opt/blood/blood /usr/local/bin/blood \
 && ln -s /usr/bin/clang-16 /usr/local/bin/clang \
 && ln -s /usr/bin/lld-16 /usr/local/bin/lld \
 && ln -s /usr/bin/ld.lld-16 /usr/local/bin/ld.lld \
 && blood --version && clang --version && ld.lld --version

# The skills that notation's own skills refer to, such as execute-plan. Claude Code reads the skills in this folder for
# every user. To update them, change the commit.
ARG AGENTKIT_COMMIT=3032cb0b5d66ebb961949fd686773db3118af47d
RUN git init -q /opt/agentkit \
 && git -C /opt/agentkit fetch -q --depth 1 https://github.com/djgrant/agentkit "$AGENTKIT_COMMIT" \
 && git -C /opt/agentkit checkout -q FETCH_HEAD \
 && mkdir -p /etc/claude-code/.claude \
 && ln -s /opt/agentkit/skills /etc/claude-code/.claude/skills

# Node and Bun programs send their calls of Cloudflare's API to the hub's proxy.
COPY cloudflare-proxy.mjs /opt/cloudflare-proxy.mjs
ENV NODE_OPTIONS="--import /opt/cloudflare-proxy.mjs" BUN_OPTIONS="--preload /opt/cloudflare-proxy.mjs"

# Programs that use an AWS SDK get credentials from the hub.
COPY aws-config /opt/aws-config
ENV AWS_CONFIG_FILE=/opt/aws-config AWS_REGION=eu-west-2

# The domain of the end-to-end tests. The hub gives the jobs its ID.
ENV NOTATION_E2E_CLOUDFLARE_ZONE_NAME=notation.run
