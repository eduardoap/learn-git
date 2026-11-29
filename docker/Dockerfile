# syntax=docker/dockerfile:1.7
# Um Dockerfile, três alvos:
#   dev      -> ambiente de desenvolvimento (código montado por volume, hot reload)
#   build    -> instala dependências travadas e gera o site estático em /app/dist
#   runtime  -> nginx sem root servindo o dist (usado no Kubernetes)

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
# git é necessário para os testes "golden" (comparam o motor com o Git real)
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system user.name "git-colab" \
 && git config --system user.email "git-colab@example.invalid" \
 && git config --system init.defaultBranch main
WORKDIR /app
# node_modules vira um volume nomeado; criar a pasta aqui garante o dono correto
RUN mkdir -p /app/node_modules && chown -R node:node /app
USER node

FROM base AS dev
ENV CHOKIDAR_USEPOLLING=true
EXPOSE 5173
CMD ["npm", "run", "dev"]

FROM base AS build
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci
COPY --chown=node:node . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
