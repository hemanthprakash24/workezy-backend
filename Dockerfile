# Stage 1: Build
FROM node:20-alpine AS builder

WORKDIR /app
COPY backend/package*.json ./
RUN npm install

COPY backend/ ./
RUN npm run build

# Stage 2: Production Runner
FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=5000

COPY backend/package*.json ./
RUN npm install --omit=dev

COPY --from=builder /app/dist ./dist

# Create uploads directory with non-root access
RUN mkdir -p /app/uploads && chown -R node:node /app

USER node
EXPOSE 5000

CMD ["node", "dist/index.js"]
