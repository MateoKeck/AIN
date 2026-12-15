# AINA: one small Node process, no dependencies, no build step.
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

# The content library, audio cache and cost metrics live here. Mount a volume to keep them.
RUN mkdir -p /data && chown -R node:node /data /app
VOLUME /data
USER node

EXPOSE 3000
# /login is the one page that answers without signing in.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/login || exit 1

# The app listens on all interfaces only when ACCESS_CODE is set. Without one it binds to
# 127.0.0.1 inside the container and is unreachable, so it can never be exposed by accident.
CMD ["node", "src/server.js"]
