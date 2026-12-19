FROM node:24-bookworm-slim AS ui
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ENV VITE_DATA_MODE=backend
RUN npm run build

FROM caddy:2-alpine AS web
COPY --from=ui /app/dist /srv
COPY deployment/staging/Caddyfile /etc/caddy/Caddyfile

FROM node:24-bookworm-slim AS api
WORKDIR /srv/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY backend/app ./app
COPY backend/tests/mock_overview.json ./tests/mock_overview.json
COPY scripts/run/simulation-reports.mjs scripts/run/seed-simulation.mjs /srv/scripts/run/
COPY frontend/src/services/pulsePriority.ts /srv/frontend/src/services/pulsePriority.ts
USER node
CMD ["node","app/server.js"]

FROM python:3.14-slim AS ml
WORKDIR /srv
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY requirements-replay.txt .
RUN pip install --no-cache-dir -r requirements-replay.txt
COPY ml ./ml
COPY ml_service ./ml_service
COPY configs ./configs
COPY pipelines ./pipelines
COPY deployment/staging/prepare.py ./prepare.py
ENV PYTHONDONTWRITEBYTECODE=1
USER 65534:65534
CMD ["python","-m","uvicorn","ml_service.app:app","--host","0.0.0.0","--port","8000"]
