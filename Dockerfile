FROM node:22.23.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.js index.html ./
COPY src ./src
COPY demo ./demo
COPY server ./server
COPY shared ./shared
RUN npm run build

FROM node:22.23.1-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY demo ./demo
COPY server ./server
COPY shared ./shared
COPY scripts/start-server.mjs ./scripts/start-server.mjs
COPY package.json ./package.json
USER node
EXPOSE 10000
CMD ["node","scripts/start-server.mjs"]
