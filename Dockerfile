###############
# BUILD STAGE #
###############
# Use Node.js Alpine for minimal build image
FROM node:22.23.2-alpine AS builder

RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    sqlite-dev \
    sqlite \
    bash

WORKDIR /app

COPY package.json package-lock.json ./

# Install all dependencies (frontend and backend)
RUN npm ci --no-audit --no-fund

# Copy source code
COPY . ./

# Build frontend
RUN NODE_ENV=production npm run frontend:build && npm prune --omit=dev --no-audit --no-fund

# Run backend tests
# RUN npm run backend:test

# Cleanup
RUN npm cache clean --force && \
    rm -rf ~/.npm /tmp/*


####################
# Production stage #
####################
FROM node:22.23.2-alpine AS production

ENV APP_UID=1001
ENV APP_GID=1001

# Install minimal runtime dependencies
RUN apk add --no-cache \
    bash \
    python3 \
    sqlite \
    dumb-init \
    su-exec && \
    rm -rf /tmp/* /var/cache/apk/*

# Create app user and group
RUN addgroup -g ${APP_GID} app && \
    adduser -D -u ${APP_UID} -G app app

# Set working directory
WORKDIR /app

# Copy backend
COPY --chown=app:app ./backend/ /app/backend/
RUN chmod +x /app/backend/cmd/start.sh

COPY --chown=app:app ./scripts/docker-entrypoint.sh /app/scripts/docker-entrypoint.sh
COPY --chown=app:app ./scripts/life-planner/writer-lease.py /app/scripts/life-planner/writer-lease.py
RUN chmod +x /app/scripts/docker-entrypoint.sh
RUN chmod 0555 /app/scripts/life-planner/writer-lease.py && python3 -m py_compile /app/scripts/life-planner/writer-lease.py

# Copy package files first
COPY --chown=app:app package.json package-lock.json /app/

COPY --from=builder --chown=app:app /app/node_modules /app/node_modules
RUN ln -s /app/node_modules /app/backend/node_modules

# Copy frontend
RUN rm -rf /app/backend/dist
COPY --from=builder --chown=app:app /app/dist ./backend/dist
COPY --from=builder --chown=app:app /app/public/favicon* ./backend/dist/
COPY --from=builder --chown=app:app /app/public/manifest.json ./backend/dist/
COPY --from=builder --chown=app:app /app/public/locales ./backend/dist/locales

# Create necessary directories
RUN mkdir -p /app/db /app/backend/certs /app/uploads && \
    chown -R app:app /app/db /app/backend/certs /app/uploads

VOLUME ["/app/db"]
VOLUME ["/app/uploads"]

EXPOSE 3002

ENV NODE_ENV=production \
    DB_FILE="/app/db/production.sqlite3" \
    PORT=3002 \
    TUDUDI_ALLOWED_ORIGINS="http://localhost:8080,http://localhost:3002,http://127.0.0.1:8080,http://127.0.0.1:3002" \
    TUDUDI_SESSION_SECRET="" \
    TUDUDI_USER_EMAIL="" \
    TUDUDI_USER_PASSWORD="" \
    TUDUDI_TRUST_PROXY=false \
    DISABLE_TELEGRAM=false \
    DISABLE_SCHEDULER=false \
    TUDUDI_UPLOAD_PATH="/app/uploads" \
    SWAGGER_ENABLED=false \
    FF_ENABLE_BACKUPS=false \
    FF_ENABLE_CALDAV=false \
    FF_ENABLE_CALENDAR=false \
    FF_ENABLE_HABITS=false

HEALTHCHECK --interval=60s --timeout=3s --start-period=10s --retries=2 \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:3002/api/health"]

WORKDIR /app/backend
ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
