FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/core/package.json packages/core/
COPY packages/storage/package.json packages/storage/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @worldstack/server build && mkdir apps/server/dist/node_modules && \
    cp -RL node_modules/.pnpm/@node-rs+argon2@*/node_modules/@node-rs apps/server/dist/node_modules/

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/server/dist/ ./
RUN mkdir /data /backups && chown node:node /data /backups
USER node
ENV DATA_DIR=/data PORT=3000
EXPOSE 3000
CMD ["node", "main.mjs"]
