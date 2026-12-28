# Stage 1: compile TypeScript with all development tools.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# Stage 2: a smaller image with only what is needed to run.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
# Do not run as root inside the container.
USER node
EXPOSE 3000
# Update the database first; "exec" lets the app receive the stop signal.
CMD ["sh", "-c", "node dist/scripts/migrate.js && exec node dist/src/server.js"]
