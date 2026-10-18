FROM node:24-alpine AS builder
WORKDIR /app

# Declare build-time env vars so Next.js bakes them in at build time
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_MQTT_URL
ARG NEXT_PUBLIC_GOOGLE_CLIENT_ID
ARG NEXT_PUBLIC_REDIRECT_SIGN_IN
ARG NEXT_PUBLIC_REDIRECT_SIGN_OUT
ARG NEXT_PUBLIC_FORCE_CONNECTED
ARG NEXT_PUBLIC_DEVICE_MQTT_PORT
ARG NEXT_PUBLIC_DEVICE_MQTT_BROKER
ARG NEXT_PUBLIC_RELEASES_MANIFEST_URL
ARG RELEASES_MANIFEST_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_MQTT_URL=$NEXT_PUBLIC_MQTT_URL
ENV NEXT_PUBLIC_GOOGLE_CLIENT_ID=$NEXT_PUBLIC_GOOGLE_CLIENT_ID
ENV NEXT_PUBLIC_REDIRECT_SIGN_IN=$NEXT_PUBLIC_REDIRECT_SIGN_IN
ENV NEXT_PUBLIC_REDIRECT_SIGN_OUT=$NEXT_PUBLIC_REDIRECT_SIGN_OUT
ENV NEXT_PUBLIC_FORCE_CONNECTED=$NEXT_PUBLIC_FORCE_CONNECTED
ENV NEXT_PUBLIC_DEVICE_MQTT_PORT=$NEXT_PUBLIC_DEVICE_MQTT_PORT
ENV NEXT_PUBLIC_DEVICE_MQTT_BROKER=$NEXT_PUBLIC_DEVICE_MQTT_BROKER
ENV NEXT_PUBLIC_RELEASES_MANIFEST_URL=$NEXT_PUBLIC_RELEASES_MANIFEST_URL
ENV RELEASES_MANIFEST_URL=$RELEASES_MANIFEST_URL

# Copy shared/ui (dependency of frontend) and the symlink helper used by the
# frontend's prebuild step.
COPY shared/ui ./shared/ui
COPY scripts/link-shared-ui.cjs ./scripts/link-shared-ui.cjs

# Copy frontend package files and install deps. shared/ui declares only
# peerDependencies, so npm ci does NOT create shared/ui/node_modules.
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm ci

# Symlink shared/ui/node_modules -> frontend/node_modules so shared/ui source
# resolves react/@chakra-ui/etc for tsc. (The build's `prebuild` script also
# does this; kept here so the layer is correct even before source is copied.)
RUN ln -s /app/frontend/node_modules /app/shared/ui/node_modules

# Copy frontend source and build
COPY frontend/ ./frontend/
RUN cd frontend && npm run build

FROM node:24-alpine
WORKDIR /app

# curl is for the compose healthcheck. apk has no retry option, so retry here,
# with a time limit per try so a stalled mirror can't hang the build.
RUN for i in 1 2 3 4 5; do \
      timeout 120 apk add --no-cache curl && exit 0; \
      echo "apk add failed (try $i), retrying"; sleep 10; \
    done; exit 1

COPY --from=builder /app/frontend/.next/standalone ./
COPY --from=builder /app/frontend/.next/static ./.next/static
COPY --from=builder /app/frontend/public ./public

ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ARG NEXT_PUBLIC_RELEASES_MANIFEST_URL
ARG RELEASES_MANIFEST_URL
ENV NEXT_PUBLIC_RELEASES_MANIFEST_URL=$NEXT_PUBLIC_RELEASES_MANIFEST_URL
ENV RELEASES_MANIFEST_URL=$RELEASES_MANIFEST_URL
EXPOSE 3000
CMD ["node", "server.js"]
