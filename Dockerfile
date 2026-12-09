# Multi-stage build: compile with dev dependencies, ship only dist/ and production dependencies.
# The same image runs the API (default) and the worker (`node dist/worker.js`).

FROM node:22-alpine AS build
WORKDIR /app
# postinstall runs `prisma generate`, which needs the schema and config.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# For `npm run start:prod`, which applies migrations before starting (hosts without a
# pre-deploy step).
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
