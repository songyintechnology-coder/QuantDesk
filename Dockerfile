# QuantDesk for a public server. Build: docker build -t quantdesk .
# Usually run with docker-compose.yml, which adds HTTPS (Caddy) and the data volume.
FROM node:22-slim AS node

FROM ubuntu:24.04
# python3 runs Python signals and users' sandboxed bot code; util-linux provides unshare for the sandbox.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 util-linux tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
COPY signals ./signals
COPY clients ./clients
COPY scripts ./scripts
COPY README.md ./

# The app starts as root only so the code sandbox can run each user's code as the unprivileged
# "nobody" user; compose drops every other root capability. Data lives in the /app/data volume.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 TRUST_PROXY=1 PYTHON_BIN=python3
VOLUME /app/data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.js"]
