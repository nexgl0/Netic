# Multi-stage production build for Netic Web Frontend (@epb/web)
FROM node:22-alpine AS builder
WORKDIR /app

ARG VITE_EPB_NETWORK=testnet
ARG VITE_SOLVER_API_URL=""
ARG VITE_ELYSIUM_USDC_ADDRESS=0xa3dea8d18052f0e0f3f4ccb28ab9acc77af3895c
ARG VITE_ELYSIUM_FAST_BRIDGE_ADDRESS=0xfed336e864f0be654c834d4a05715b1454a12ff1
ARG VITE_ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS=0x49207c97cc9592c9ce06678b4e6f79f63c59325b
ARG VITE_ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS=0x064308729d3502bc89b35accfda4635b9d309a1f
ARG VITE_PAPERTRADE_BUILDER_ADDRESS=0x2E72b7c95B0e416939a831f6Ce086005c482F4C8

ENV VITE_EPB_NETWORK=$VITE_EPB_NETWORK \
    VITE_SOLVER_API_URL=$VITE_SOLVER_API_URL \
    VITE_ELYSIUM_USDC_ADDRESS=$VITE_ELYSIUM_USDC_ADDRESS \
    VITE_ELYSIUM_FAST_BRIDGE_ADDRESS=$VITE_ELYSIUM_FAST_BRIDGE_ADDRESS \
    VITE_ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS=$VITE_ELYSIUM_CONDITIONAL_ORDER_REGISTRY_ADDRESS \
    VITE_ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS=$VITE_ELYSIUM_BUILDER_FEE_TRACKER_ADDRESS \
    VITE_PAPERTRADE_BUILDER_ADDRESS=$VITE_PAPERTRADE_BUILDER_ADDRESS

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/sdk/package.json packages/sdk/tsconfig.json ./packages/sdk/
COPY apps/web/package.json apps/web/tsconfig.json ./apps/web/
COPY apps/solver/package.json ./apps/solver/
COPY contracts/package.json ./contracts/

RUN npm ci

COPY packages/sdk ./packages/sdk
COPY apps/web ./apps/web

RUN npm run build -w @epb/sdk && npm run build -w @epb/web

FROM nginx:1.27-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
