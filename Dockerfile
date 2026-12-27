# --- build stage: compile the SPA from source ---
FROM node:20-alpine AS build

WORKDIR /app

# Install dependencies against the lockfile first for better layer caching.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# --- runtime stage: serve the built static files ---
FROM node:20-alpine

WORKDIR /app

# Only the built output is needed at runtime. A mounted /app/config.json is served
# at /config.json instead of the built one.
COPY --from=build /app/dist ./public/
COPY server.mjs ./

ENV PORT=5000

EXPOSE $PORT

# Use the environment variable in the command
CMD ["node", "server.mjs"]
