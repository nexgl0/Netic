# Multi-stage hardened non-root Node.js Solver container (@epb/solver)
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/sdk/package.json packages/sdk/tsconfig.json ./packages/sdk/
COPY apps/solver/package.json apps/solver/tsconfig.json ./apps/solver/
COPY apps/web/package.json ./apps/web/
COPY contracts/package.json ./contracts/

RUN npm ci

COPY packages/sdk ./packages/sdk
COPY apps/solver ./apps/solver

RUN npm run build -w @epb/sdk && npm run build -w @epb/solver

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/packages/sdk/package.json ./packages/sdk/
COPY --from=builder /app/packages/sdk/dist ./packages/sdk/dist
COPY --from=builder /app/apps/solver/package.json ./apps/solver/
COPY --from=builder /app/apps/solver/dist ./apps/solver/dist
COPY --from=builder /app/node_modules ./node_modules

USER node
EXPOSE 8787
CMD ["node", "apps/solver/dist/src/index.js"]
