# Docker Compose Setup Guide

This document describes the Docker Compose configuration for BANKERCHANGER, including all services, health checks, and dependency management.

## Overview

The Docker Compose setup includes five services that work together:

- **PostgreSQL** - Primary database (port 5432)
- **Redis** - Caching and session store (port 6379)
- **Backend** - Express.js TypeScript API (port 3001)
- **Indexer** - Stellar ledger indexer (port 3002)
- **Frontend** - Next.js React application (port 3000)

## Service Architecture

```
┌─────────────────────────────────────────────────────────┐
│                      Frontend (3000)                     │
│                 (depends on Backend health)              │
└────────────────────────┬────────────────────────────────┘
                         │
                         ▼
┌─────────────────────────────────────────────────────────┐
│                      Backend (3001)                      │
│          (depends on Postgres & Redis health)           │
└────────────────────────┬────────────────────────────────┘
                    ┌────┴────┐
                    ▼         ▼
        ┌──────────────┐  ┌──────────────┐
        │  Postgres    │  │    Redis     │
        │   (5432)     │  │   (6379)     │
        │   (health)   │  │   (health)   │
        └──────────────┘  └──────────────┘
                    │
                    ▼
        ┌──────────────────────┐
        │     Indexer (3002)   │
        │  (depends on Backend  │
        │      health)         │
        └──────────────────────┘
```

## Health Checks

Each service has a health check configured to ensure it starts properly before dependent services begin.

### PostgreSQL Health Check

```yaml
healthcheck:
  test: ['CMD-SHELL', 'pg_isready -U bankerchanger']
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 10s
```

Returns healthy when PostgreSQL is ready to accept connections.

### Redis Health Check

```yaml
healthcheck:
  test: ['CMD', 'redis-cli', 'ping']
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 10s
```

Returns healthy when Redis responds to PING.

### Backend Health Check

```yaml
healthcheck:
  test: ['CMD', 'node', '-e', "require('http').get('http://localhost:3001/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); }).on('error', () => process.exit(1));"]
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 30s
```

Calls the `/health` endpoint and verifies it returns HTTP 200. This endpoint confirms both database and Redis connectivity.

**Backend /health endpoint:**
- Located in: `backend/src/index.ts`
- Returns: `{ status: "healthy", timestamp: "ISO timestamp" }`
- Checks: PostgreSQL connectivity and Redis connectivity

### Indexer Health Check

```yaml
healthcheck:
  test: ['CMD', 'wget', '--quiet', '--tries=1', '--spider', 'http://localhost:3002/health']
  interval: 10s
  timeout: 5s
  retries: 5
  start_period: 30s
```

Checks for a 200 response from the indexer's `/health` endpoint.

## Dependency Management

Services start in order of their dependencies:

1. **PostgreSQL** and **Redis** start immediately (no dependencies)
2. **Backend** waits for both PostgreSQL and Redis to be healthy
3. **Indexer** waits for PostgreSQL, Redis, and Backend to be healthy
4. **Frontend** waits for Backend to be healthy

```
docker-compose up
  ├─ postgres (starts immediately, waits for health check)
  ├─ redis (starts immediately, waits for health check)
  ├─ backend (waits for postgres & redis healthy)
  ├─ indexer (waits for postgres & redis & backend healthy)
  └─ frontend (waits for backend healthy)
```

## Environment Configuration

### Backend Environment (.env files)

**Database Connection**
- `DATABASE_URL=postgresql://bankerchanger:bankerchanger@postgres:5432/bankerchanger`
  - Note: Uses `postgres` hostname (Docker service name), not localhost
- `REDIS_URL=redis://redis:6379`
  - Note: Uses `redis` hostname (Docker service name), not localhost

**Key Configuration Files:**
- `backend/.env` - Backend service environment
- `frontend/.env` - Frontend service environment
- `indexer/.env` - Indexer service environment

All `.env` files are automatically loaded by `docker-compose` via the `env_file` directive.

## Volumes

### Named Volumes

- **postgres_data** - PostgreSQL data persistence across restarts
- **backend_node_modules** - Node modules caching for faster rebuilds
- **indexer_data** - Indexer local database storage

### Volume Benefits

- Persistent storage survives container restarts
- Faster subsequent builds (node_modules cached)
- Database state persists between deployments

## Network

All services connect via the `bankerchanger` bridge network:

```yaml
networks:
  default:
    name: bankerchanger
    driver: bridge
```

This allows services to communicate using their service names as hostnames (e.g., `postgres:5432`, `redis:6379`).

## TypeScript Build Configuration

The backend uses a multi-stage Dockerfile for optimized production builds:

```dockerfile
# Stage 1: Build (includes TypeScript compilation)
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build:prod  # Compiles TypeScript to dist/

# Stage 2: Runtime (minimal production image)
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
USER node
CMD ["node", "dist/index.js"]
```

**Benefits:**
- Final image doesn't include TypeScript compiler or source files
- Smaller production image (only runtime dependencies)
- Faster startup time

## Running the Stack

### Prerequisites

- Docker and Docker Compose installed
- `.env` files configured (provided in setup)

### Start All Services

```bash
# Build all images
docker-compose build

# Start all services
docker-compose up

# Start in background (detached mode)
docker-compose up -d
```

### Monitor Services

```bash
# View all logs
docker-compose logs -f

# View specific service logs
docker-compose logs -f backend
docker-compose logs -f postgres
docker-compose logs -f redis

# View real-time service status
docker-compose ps
```

### Health Checks

```bash
# Check all services
docker-compose ps

# Manual health check for backend
curl http://localhost:3001/health

# Response (success):
# {"status":"healthy","timestamp":"2024-11-24T06:00:00.000Z"}

# Response (failure):
# HTTP 503 - Service Unavailable
```

### Stop Services

```bash
# Stop all services (keep data)
docker-compose stop

# Remove all containers (keep data)
docker-compose down

# Remove everything including volumes (destructive)
docker-compose down -v
```

## Development Workflow

### Local Development (without Docker)

```bash
# Start only database services
docker-compose up postgres redis

# In another terminal, run backend locally
cd backend
npm install
npm run dev
```

### Docker Development

```bash
# Start everything in background
docker-compose up -d

# Watch backend logs
docker-compose logs -f backend

# Access services:
# - Frontend: http://localhost:3000
# - Backend: http://localhost:3001
# - Indexer: http://localhost:3002
# - Postgres: localhost:5432
# - Redis: localhost:6379
```

### Rebuilding After Code Changes

```bash
# Rebuild specific service
docker-compose build backend

# Restart service
docker-compose up -d backend

# Or rebuild and restart in one command
docker-compose up -d --build backend
```

## Troubleshooting

### Port conflicts

**Symptom:** `docker-compose up` fails with `Bind for 0.0.0.0:3000 failed: port is already allocated` (or 3001, 3002, 5432, 6379).

**Cause:** Another process (often a locally running Postgres, Redis, or dev server) is already bound to the port.

**Fix:**

```bash
# Find the process using the port (Linux/macOS)
lsof -i :3000
# or
sudo netstat -tulpn | grep 3000

# Stop the conflicting process, or change the host port mapping in docker-compose.yml
# e.g. "3000:3000" -> "3100:3000"
```

### Missing `.env` files

**Symptom:** `docker-compose up` fails with `env file .../.env not found`, or the backend crashes with missing `DATABASE_URL` / `REDIS_URL`.

**Cause:** `docker-compose.yml` references `backend/.env`, `frontend/.env`, and `indexer/.env` via `env_file`, but one or more files were not created.

**Fix:**

```bash
# Create the missing files from the provided examples
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
cp indexer/.env.example indexer/.env
```

Ensure `DATABASE_URL` and `REDIS_URL` use the Docker service hostnames (`postgres`, `redis`), not `localhost`.

### Migration failures

**Symptom:** Backend logs show migration errors such as `relation "..." does not exist` or `migration failed` on startup.

**Cause:** Migrations ran before PostgreSQL was ready, or the database volume is in an inconsistent state.

**Fix:**

```bash
# Confirm Postgres is healthy first
docker-compose ps

# Re-run migrations manually
docker-compose exec backend npm run migrate

# If the schema is corrupted, reset the database volume (destructive)
docker-compose down -v
docker-compose up -d
```

### Freighter not connecting to localhost

**Symptom:** The Freighter wallet extension does not detect or connect to the app running at `http://localhost:3000`.

**Cause:** Freighter only injects into pages served over `http://localhost` or HTTPS, and the frontend must be reachable on the expected origin. Using `127.0.0.1` or a non-localhost host can prevent the extension from injecting.

**Fix:**

- Open the app at `http://localhost:3000` (not `127.0.0.1`).
- Ensure the Freighter extension is installed and unlocked in the same browser.
- Confirm the frontend container is healthy: `docker-compose ps` and `docker-compose logs frontend`.
- Set the correct Stellar network (e.g. `TESTNET`) in `frontend/.env` and restart the frontend.

### Redis `NOAUTH` errors

**Symptom:** Backend logs show `NOAUTH Authentication required` when connecting to Redis.

**Cause:** Redis is running with a password (`requirepass`), but `REDIS_URL` does not include credentials, or vice versa.

**Fix:**

```bash
# Include the password in REDIS_URL when Redis requires auth
# REDIS_URL=redis://:yourpassword@redis:6379

# Or, if no password is configured, ensure Redis is started without requirepass
```

Verify the value in `backend/.env` matches the Redis configuration, then restart the backend:

```bash
docker-compose up -d backend
```
