FROM node:22-alpine AS base
WORKDIR /app

# docker-cli so the sandbox executor can drive the host daemon (mounted socket) to
# run a runtime:sandbox skill in a sibling container. CLI only — no daemon in here.
RUN apk add --no-cache docker-cli

RUN corepack enable && corepack prepare pnpm@latest --activate

# Copy workspace manifests for dependency install
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/core/package.json ./packages/core/

# Install all deps (need devDeps to build core)
RUN pnpm install --frozen-lockfile

# Copy source
COPY apps/api ./apps/api
COPY packages/core ./packages/core
COPY tsconfig.base.json ./

# Build @useroothq/core
RUN pnpm --filter @useroothq/core run build

EXPOSE 3000
# The release this image is (GET-1727): the self-host sidebar shows it, even on ROOT_VERSION=latest.
# Empty on a local or source build, where the sidebar shows the commit instead.
ARG APP_VERSION=""
ENV APP_VERSION=$APP_VERSION
CMD ["node", "apps/api/src/index.mjs"]
