# --- frontend build
FROM node:24-slim AS web
WORKDIR /web
RUN corepack enable
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# --- backend
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MALLOC_ARENA_MAX=2
# LibreOffice converts PPT decks to PDF; Nanum fonts render Korean slides. (Before requirements.txt
# so changing a Python dependency doesn't reinstall LibreOffice.)
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-impress-nogui fonts-nanum \
    && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt ./
RUN pip install -r requirements.txt
COPY backend/app ./app
COPY --from=web /web/dist ./static
ENV DATA_DIR=/data MODELS_DIR=/models STATIC_DIR=/app/static
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--ws-ping-interval", "20", "--ws-ping-timeout", "60"]
