# Stage 1: Build React + Vite + Three.js frontend
FROM node:20-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Lightweight FastAPI server serving both API/WebSocket and built SPA
FROM python:3.11-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements-render.txt ./
RUN pip install --no-cache-dir -r requirements-render.txt

COPY engine/ ./engine/
COPY data/ ./data/
COPY simulation/ ./simulation/
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

EXPOSE 8000
CMD ["sh", "-c", "uvicorn engine.api.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
