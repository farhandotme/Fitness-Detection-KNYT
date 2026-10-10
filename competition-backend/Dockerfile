# syntax=docker/dockerfile:1

FROM oven/bun:1-slim AS build
WORKDIR /app

COPY package.json ./
RUN bun install

COPY tsconfig.json ./
COPY src ./src

RUN bunx tsc -p tsconfig.json --noEmit

FROM oven/bun:1-slim AS runtime
WORKDIR /app

COPY package.json ./
COPY --from=build /app/bun.lock ./bun.lock
RUN bun install --production --frozen-lockfile
COPY --from=build /app/src ./src

ENV NODE_ENV=production
EXPOSE 4000

# Run as a non-root user.
RUN useradd --system --create-home --user-group app \
    && mkdir -p /app/uploads \
    && chown app:app /app/uploads
USER app

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://localhost:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "src/index.ts"]
