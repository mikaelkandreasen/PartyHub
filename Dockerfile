FROM node:24-alpine

# Links the published image to the repository (and shows the right description on GitHub)
LABEL org.opencontainers.image.source="https://github.com/mikaelkandreasen/PartyHub" \
      org.opencontainers.image.title="PartyHub" \
      org.opencontainers.image.licenses="UNLICENSED"

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

WORKDIR /app
# No npm dependencies: the app uses only Node built-ins, so there is no install step.
COPY package.json CHANGELOG.md seed.json ./
COPY src ./src
COPY public ./public

ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA

RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
