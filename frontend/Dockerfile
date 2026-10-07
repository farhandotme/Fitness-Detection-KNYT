# syntax=docker/dockerfile:1

FROM node:22-slim AS build
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .

ARG VITE_COMPETITION_API_URL=http://localhost:5173
ARG VITE_COMPETITION_WS_URL=http://localhost:5173
ARG VITE_WEBSOCKET_FASTAPI_URL=ws://localhost:5173

ENV VITE_COMPETITION_API_URL=$VITE_COMPETITION_API_URL \
    VITE_COMPETITION_WS_URL=$VITE_COMPETITION_WS_URL \
    VITE_WEBSOCKET_FASTAPI_URL=$VITE_WEBSOCKET_FASTAPI_URL \
    NODE_ENV=production

# Vite performs the actual production build. A separate TypeScript-only
# check is intentionally not part of the local Docker build, because it can
# fail on type-only issues while the Vite bundle itself is valid.
RUN npm run build

FROM nginx:1.27-alpine AS serve

RUN rm -rf /usr/share/nginx/html/*

COPY --from=build /app/dist/public /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:80/ >/dev/null || exit 1

CMD ["nginx", "-g", "daemon off;"]
