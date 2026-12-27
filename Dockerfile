# Imagem única: PWA (Angular) servido pela API (.NET) a partir do wwwroot.
# As bases são fixadas por digest; o Dependabot (ecossistema docker) propõe as atualizações.

# --- Etapa 1: build do PWA ---
FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS web
WORKDIR /src/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/ ./
# O site não diz de onde copia os downloads: o endereço sai antes do build, porque as páginas também importam esses arquivos. A
# etapa `downloads` usa os originais. Uma tag anterior ao script (web-assets.yml) passa direto.
RUN if [ -f scripts/strip-download-origins.mjs ]; then node scripts/strip-download-origins.mjs; fi
RUN npm run build
# O commit (build arg do Render) entra só daqui em diante: o build do Angular segue no cache; o que se refaz
# é o carimbo no index.html e o sw.js, cuja revisão das páginas vem dele. Uma tag anterior ao script (web-assets.yml) passa direto.
ARG RENDER_GIT_COMMIT
RUN if [ -n "$RENDER_GIT_COMMIT" ] && [ -f scripts/stamp-commit.mjs ]; then node scripts/stamp-commit.mjs && node scripts/build-sw.mjs; fi

# --- Etapa 1a: o que o site oferece para baixar ---
# O instalador guiado do PC (/conectar/uniover.exe) e o app do Android (/instalar/uniover.apk) saem do próprio site: os
# anexos dos releases fixados em instalador.json e app.json, conferidos pelo SHA-256; qualquer diferença para o build. Ficam
# fora do dist (não entram no precache nem no web-assets), e a etapa só se refaz quando um destes três arquivos muda.
FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS downloads
WORKDIR /work
COPY apps/web/scripts/fetch-installer.mjs apps/web/public/conectar/instalador.json apps/web/public/instalar/app.json ./
RUN node fetch-installer.mjs /downloads instalador.json app.json

# --- Etapa 1b: os arquivos com hash das últimas versões ---
# Uma página aberta (ou um aparelho sem service worker ativo) ainda pede os pedaços de código da versão que carregou; sem eles
# o pedido dá 404 depois do deploy. Cada versão publica os seus no Release (`web-assets-<versão>.tar.gz`, ver o web-assets.yml)
# e esta etapa baixa os das últimas RETAIN_RELEASES versões anteriores. É de melhor esforço: sem rede, com limite de
# requisições ou sem Release a pasta fica vazia e a imagem é a de sempre (nunca falha o build: a publicação não depende do
# GitHub). A falha sai no log como linhas AVISO e uma faixa final, e o web-assets.yml a confere no ar depois de publicar.
# RETAIN_RELEASES=0 desliga.
# Também os arquivos com hash do build no ar (do sw.js dele, .github/scripts/retain-live-assets.mjs): um deploy contínuo
# mantém o VERSION, e a regra acima pularia o build que uma aba aberta usa. Só respostas 200 do tipo certo cujo md5 bate
# com a revisão do sw.js (gravadas com nome temporário e renomeadas no fim), num prazo total (RETAIN_LIVE_SECONDS);
# RETAIN_LIVE_URL vazio desliga. VERSION, sw.js novo e commit (RENDER_GIT_COMMIT, build
# arg do Render) entram antes do RUN: o cache é refeito a cada commit, mesmo quando um revert devolve um sw.js antigo.
FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS retained
ARG RETAIN_RELEASES=3
ARG RETAIN_REPO=n33miaz/uniover
ARG RETAIN_LIVE_URL=https://uniover.onrender.com
ARG RETAIN_LIVE_SECONDS=180
ARG RENDER_GIT_COMMIT
WORKDIR /work
COPY VERSION ./VERSION
COPY apps/web/scripts/retained-assets.mjs ./retained-assets.mjs
COPY .github/scripts/retain-live-assets.mjs ./retain-live-assets.mjs
COPY --from=web /src/apps/web/dist/web/browser/sw.js ./new-sw.js
RUN echo "Retention for commit ${RENDER_GIT_COMMIT:-unknown}" && mkdir -p /retained \
    && node retained-assets.mjs fetch --repo "$RETAIN_REPO" --count "$RETAIN_RELEASES" --out /retained --current "$(tr -d '\r\n' < VERSION)" \
    && node retain-live-assets.mjs --url "$RETAIN_LIVE_URL" --out /retained --rules ./retained-assets.mjs --seconds "$RETAIN_LIVE_SECONDS"

# --- Etapa 1c: só os arquivos do PWA (não faz parte da imagem) ---
# `docker build --target web-dist --output type=local,dest=<pasta> .` entrega o build do PWA exatamente como a imagem o tem:
# é daqui que o web-assets.yml tira o artefato web-assets-<versão>.
FROM scratch AS web-dist
COPY --from=web /src/apps/web/dist/web/browser /

# --- Etapa 2: publicação da API ---
FROM mcr.microsoft.com/dotnet/sdk:10.0@sha256:aff8e56307cc2389d1b07d60a2d9512402361d445be6e24630e1edf89ae50bcd AS api
WORKDIR /src
# Os esquemas do agente são embutidos no assembly do protocolo.
COPY contracts/agent/ contracts/agent/
# A tabela de categorias de Compras também (a mesma que o app usa).
COPY contracts/shopping/ contracts/shopping/
# As versões por módulo são embutidas no assembly (GET /health/version).
COPY modules.json modules.json
COPY apps/api/ apps/api/
RUN dotnet publish apps/api/src/UniOver.Host -c Release -o /out \
        -r linux-x64 --self-contained false -p:PublishReadyToRun=true \
    && rm -rf /out/wwwroot

# --- Etapa 3: runtime mínimo, sem shell, usuário não root ---
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled@sha256:b0d2fb5222beaf8dd6501192a8cafbef42a04fcfcc72602ecd4c4e756aacc2fb AS final
# O Host lê wwwroot e appsettings.json do diretório atual.
WORKDIR /app
COPY --from=api /out ./
# Primeiro os arquivos com hash das versões anteriores, depois a versão atual por cima (ela sempre vence). O sw.js e o
# precache são só os da versão atual: os retidos servem a quem ainda carrega uma casca antiga, não entram no precache.
COPY --from=retained /retained ./wwwroot
COPY --from=web /src/apps/web/dist/web/browser ./wwwroot
COPY --from=downloads /downloads ./wwwroot
ENV PORT=10000
# O commit que /health/version e a atualização dos agentes leem. O Render o injeta quando ele mesmo constrói, e o valor da
# execução vence este; numa imagem pronta (DEPLOY_IMAGE=registry no deploy.yml) só há este. Fica depois das cópias para elas
# seguirem no cache. Todo ARG e ENV aparece no histórico da imagem, que é pública: nunca um segredo aqui.
ARG RENDER_GIT_COMMIT
ENV RENDER_GIT_COMMIT=$RENDER_GIT_COMMIT
EXPOSE 10000
USER $APP_UID
ENTRYPOINT ["dotnet", "UniOver.Host.dll"]
