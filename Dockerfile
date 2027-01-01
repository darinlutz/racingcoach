# ---- Dependencies ----
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---- Build ----
FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# NEXT_PUBLIC_* values are compiled into the browser bundle, so they must be present while building. Render passes
# the service's environment variables to a Docker build as build arguments, but only those declared here
# (docs/marketing.md). Unset, the browser's Google measurement is simply off.
ARG NEXT_PUBLIC_GA4_MEASUREMENT_ID
ARG NEXT_PUBLIC_GOOGLE_ADS_ID
ARG NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL
ARG NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL
ENV NEXT_PUBLIC_GA4_MEASUREMENT_ID=$NEXT_PUBLIC_GA4_MEASUREMENT_ID \
    NEXT_PUBLIC_GOOGLE_ADS_ID=$NEXT_PUBLIC_GOOGLE_ADS_ID \
    NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL=$NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL \
    NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL=$NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL
# CI, required before a merge to main, has already checked the types (next.config.js)
ENV SKIP_BUILD_TYPE_CHECK=1
# One worker per processor (47 on Render's build machine) ran the build out of its 8 GB (next.config.js)
ENV BUILD_WORKERS=4
RUN npm run build

# ---- Runtime ----
FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

# Python 3 for the Racing scripts, isolated in a venv to avoid Debian's
# "externally managed environment" restriction on the system interpreter.
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 \
      python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv

ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Next.js standalone server output
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
# The engineering car drawings the Admin page imports (src/lib/carViews/bundledDrawings.ts reads them from disk)
COPY --from=builder /app/data/car-drawings ./data/car-drawings

# Scripts invoked via execFile('python', ...) at runtime
COPY app.py GetBankFromRoutingNumber.py ./

COPY src/intro_transformer.py ./src/intro_transformer.py
COPY src/SampleDealGPT.py ./src/SampleDealGPT.py
COPY src/prompts.py ./src/prompts.py
COPY src/chatbot_logging.py ./src/chatbot_logging.py
COPY src/racecar_analysis_rag.py ./src/racecar_analysis_rag.py
COPY src/vector_search.py ./src/vector_search.py

EXPOSE 10000
ENV HOSTNAME="0.0.0.0"
CMD ["node", "server.js"]
