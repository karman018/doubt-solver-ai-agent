# Container build for DoubtSolver AI Backend (Express + Local PaddleOCR Worker)
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/backend/package.json apps/backend/package.json

RUN npm ci --workspace=packages/shared --workspace=apps/backend --include-workspace-root

# Copy source needed for shared + backend build
COPY packages/shared packages/shared
COPY apps/backend apps/backend

RUN npm run build --workspace=packages/shared && npm run build --workspace=apps/backend

# Provision local Python environment for PaddleOCR worker
RUN python3 -m venv /app/.venv-ocr \
  && /app/.venv-ocr/bin/pip install --no-cache-dir --upgrade pip \
  && /app/.venv-ocr/bin/pip install --no-cache-dir paddlepaddle paddleocr opencv-python-headless pillow

ENV NODE_ENV=production
ENV PADDLEOCR_PYTHON=/app/.venv-ocr/bin/python
ENV PORT=4000

EXPOSE 4000

CMD ["node", "apps/backend/dist/index.js"]
