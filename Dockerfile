# Stage 1: Build Frontend React 19 PWA (static assets; build natively on host)
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Build Backend Python Environment with uv
FROM python:3.15-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d AS backend-builder
COPY --from=ghcr.io/astral-sh/uv:0.13.12@sha256:9a080616fc96583cc7014041433121eec66b0e00d255a25b4d9ba81397716fbb /uv /bin/uv

WORKDIR /app

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PYTHON_PREFERENCE=only-system

# Runtime dependencies only; the dev dependency group (pytest) is excluded.
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN uv sync --locked --no-dev --no-install-project --no-cache

# Stage 3: Unified Execution Environment (Docker Compose / AWS Lambda Web Adapter)
# Base images are pinned by digest (Dependabot bumps tag and digest together).
FROM python:3.15-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0@sha256:17cfd08eff1dfea3f6a9a1e9c65fdac80aa4919b6085e746615530f43f57d2f1 /lambda-adapter /opt/extensions/lambda-adapter

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH" \
    PORT=8000 \
    AWS_LWA_PORT=8000 \
    AWS_LWA_ASYNC_INIT=true

# No extra OS packages: the slim image already has CA certificates, and the
# health check uses Python rather than curl.

COPY --from=backend-builder /app/.venv /app/.venv
COPY backend/ .
# Copy compiled Frontend PWA into /app/static
COPY --from=frontend-builder /app/frontend/dist /app/static

# Precompile the application (as root, before USER appuser: the code stays
# root-owned and read-only to the app) so a cold start imports .pyc files
# instead of compiling on the first import. PYTHONDONTWRITEBYTECODE is set, so
# nothing is written at runtime.
RUN python -m compileall -q app migrations

# Non-root user without a login shell. Only the data directory is writable by
# it: the application code stays owned by root.
RUN groupadd -g 1000 appuser && \
    useradd -u 1000 -g appuser -d /app -s /usr/sbin/nologin appuser && \
    mkdir -p /app/data/uploads && \
    chown -R appuser:appuser /app/data

USER appuser

EXPOSE 8000

# Container health for Docker / Compose (Lambda ignores HEALTHCHECK and uses the
# Lambda Web Adapter readiness check on AWS_LWA_READINESS_CHECK_PATH instead).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"]

# No Server header (don't advertise the stack) and no uvicorn access log: the app
# writes its own JSON access line per request (logger folio.access).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-server-header", "--no-access-log"]

