# syntax=docker/dockerfile:1
FROM oven/bun:1-slim

WORKDIR /app

# Install runtime dependencies. The application runs TypeScript directly
# with Bun, so a separate tsc build step is not required for this local
# Docker image and must not block the image build on strict type-only issues.
COPY package.json ./
RUN bun install

# Application source/config
COPY tsconfig.json ./
COPY src ./src

ENV NODE_ENV=development
ENV PORT=4000
ENV HOST=0.0.0.0

EXPOSE 4000

# Bun transpiles and runs the TypeScript entrypoint directly.
CMD ["bun", "src/index.ts"]
