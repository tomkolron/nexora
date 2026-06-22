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
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_MQTT_URL=$NEXT_PUBLIC_MQTT_URL
ENV NEXT_PUBLIC_GOOGLE_CLIENT_ID=$NEXT_PUBLIC_GOOGLE_CLIENT_ID
ENV NEXT_PUBLIC_REDIRECT_SIGN_IN=$NEXT_PUBLIC_REDIRECT_SIGN_IN
ENV NEXT_PUBLIC_REDIRECT_SIGN_OUT=$NEXT_PUBLIC_REDIRECT_SIGN_OUT
ENV NEXT_PUBLIC_FORCE_CONNECTED=$NEXT_PUBLIC_FORCE_CONNECTED
ENV NEXT_PUBLIC_DEVICE_MQTT_PORT=$NEXT_PUBLIC_DEVICE_MQTT_PORT
ENV NEXT_PUBLIC_DEVICE_MQTT_BROKER=$NEXT_PUBLIC_DEVICE_MQTT_BROKER

# Copy shared/ui (dependency of frontend)
COPY shared/ui ./shared/ui

# Copy frontend package files and install deps
# npm ci also installs the file:../shared/ui dependency which creates
# a node_modules inside shared/ui for its peer deps to resolve.
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm ci

# Symlink shared/ui node_modules to frontend's so TypeScript can resolve
# peer deps (@chakra-ui/react, etc.) from shared/ui source files.
RUN ln -s /app/frontend/node_modules /app/shared/ui/node_modules

# Copy frontend source and build
COPY frontend/ ./frontend/
RUN cd frontend && npm run build

FROM node:24-alpine
WORKDIR /app

COPY --from=builder /app/frontend/.next/standalone ./
COPY --from=builder /app/frontend/.next/static ./.next/static
COPY --from=builder /app/frontend/public ./public

ENV PORT=3000
ENV HOSTNAME=0.0.0.0
EXPOSE 3000
CMD ["node", "server.js"]
