# Build stage
FROM oven/bun:1.4.5 AS builder
WORKDIR /app

# Copy configuration files
COPY package.json bun.lock ./
COPY packages/database/package.json ./packages/database/
COPY apps/job-server/package.json ./apps/job-server/
COPY apps/nextjs-app/package.json ./apps/nextjs-app/

# Install dependencies
RUN bun install --frozen-lockfile

# Copy source code
COPY packages/database ./packages/database
COPY apps/job-server ./apps/job-server

# Build the database package (if it requires a build step)
WORKDIR /app/packages/database
RUN bun run build

# Compile the migration runner to a single binary (used at container startup)
RUN bun build ./src/migrate-entrypoint.ts --compile --minify --outfile migrate-bin

# Compile the job-server to a single binary
WORKDIR /app/apps/job-server

# Install geoip-lite with its data (the package includes pre-built data files)
RUN bun add geoip-lite@2.0.3

# The countries of addresses, as of this build. A new commit downloads them anew
# instead of taking them from the build cache.
ARG COMMIT_SHA
RUN COMMIT_SHA=${COMMIT_SHA} COUNTRY_DB_PATH=/app/dbip-country.mmdb bun run download:countries

# Compile for the current architecture (matches builder and runner)
RUN bun build ./src/index.ts --compile --minify --outfile server

# Production runtime stage - Debian Slim (glibc compatible)
FROM debian:bookworm-20261123-slim AS runner

# Install minimal dependencies (wget/curl for healthcheck)
RUN apt-get update && apt-get install -y curl ca-certificates && rm -rf /var/lib/apt/lists/*


WORKDIR /app

# Copy migration binary and drizzle files (migrate-bin expects ./drizzle relative to CWD)
COPY --from=builder /app/packages/database/migrate-bin ./migrate-bin
COPY --from=builder /app/packages/database/drizzle ./drizzle

# Copy only the compiled binary
COPY --from=builder /app/apps/job-server/server ./server

# Copy geoip-lite data files to the exact path bun expects at runtime
# Bun stores packages in .bun cache with version-specific paths
COPY --from=builder /app/apps/job-server/node_modules/geoip-lite/data ./node_modules/.bun/geoip-lite@2.0.3/node_modules/geoip-lite/data

COPY --from=builder /app/dbip-country.mmdb ./dbip-country.mmdb

# Environment setup
ENV NODE_ENV=production
ENV PORT=3005
ENV COUNTRY_DB_PATH=/app/dbip-country.mmdb
ENV HOST=0.0.0.0

LABEL org.opencontainers.image.source="https://github.com/fredrikburmester/streamystats"

EXPOSE 3005

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl -f http://127.0.0.1:3005/health || exit 1

# Run migrations before starting the job server. Next.js depends on the job-server healthcheck,
# so this effectively enforces: db -> (migrate + job-server healthy) -> nextjs.
CMD ["sh", "-c", "./migrate-bin && exec ./server"]
