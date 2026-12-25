FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY backend/package*.json backend/
RUN cd backend && npm ci --omit=dev
COPY frontend/package*.json frontend/
RUN cd frontend && npm ci
COPY frontend/ frontend/
ENV VITE_DATA_MODE=backend
RUN cd frontend && npm run build

FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1 MALLOC_ARENA_MAX=2 NODE_ENV=production NODE_OPTIONS=--max-old-space-size=128
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt scikit-learn==1.9.0 xgboost==3.4.1
COPY . .
COPY --from=build /app/backend/node_modules backend/node_modules
COPY --from=build /app/frontend/dist frontend/dist
RUN useradd --create-home --uid 10001 epiwatch && chown -R epiwatch:epiwatch /app
USER epiwatch
CMD ["python","deploy/start.py"]
