# git-colab

Simulador visual de Git colaborativo: duas pessoas (Ana e Bruno), cada uma no seu PC, e um
repositório remoto no GitLab. Conflitos com arquivos de verdade, cenários guiados com explicação
e um modo livre com um terminal por pessoa.

## Estado atual

| Fase                                       | Situação                                     |
| ------------------------------------------ | -------------------------------------------- |
| 0. Setup (Docker, Kubernetes, CI)          | pronto                                       |
| 1–3. Motor Git (local, integração, remoto) | pronto: 33 testes + golden contra o Git real |
| 4. UI do modo livre                        | pronto: http://localhost:5173                |
| 5. Modo guiado                             | próxima                                      |

Os protótipos que originaram o projeto estão em [docs/prototypes/](docs/prototypes/).

## Ambiente de desenvolvimento

Nada é instalado na sua máquina: Node, npm e dependências vivem nos containers do Docker Desktop.
No VS Code, `Ctrl+Shift+P` → **Tasks: Run Task** lista todos os comandos abaixo.

| O quê                                                      | Comando                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| Servidor com hot reload (http://localhost:5173)            | `docker compose up dev`                                                 |
| Testes uma vez / em modo watch                             | `docker compose run --rm dev npm test` / `docker compose run --rm test` |
| Motor × Git real                                           | `docker compose run --rm dev npm run golden`                            |
| Interface num navegador real (screenshots em `.smoke/`)    | `bash scripts/smoke.sh` (com o `dev` no ar)                             |
| Tudo que a CI roda                                         | `docker compose run --rm dev npm run check`                             |
| Instalar/atualizar dependências                            | `docker compose run --rm dev npm install <pacote>`                      |
| Build de produção + deploy no Kubernetes do Docker Desktop | `bash scripts/k8s.sh up`                                                |
| Abrir a versão do Kubernetes (http://localhost:8080)       | `bash scripts/k8s.sh open`                                              |
| Remover do Kubernetes                                      | `bash scripts/k8s.sh down`                                              |

**Compose ou Kubernetes?** O Compose é para o dia a dia: o código fica montado no container e o
Vite recarrega a cada mudança, sem rebuild de imagem. O Kubernetes roda a imagem de produção
(nginx sem root, sistema de arquivos só leitura, probes), como um staging local.

O `node_modules` fica num volume do Docker, não na pasta do projeto. Por isso o editor do Windows
não enxerga os tipos das dependências (os testes e o build não são afetados). Para ter autocomplete
completo, abra o projeto num Dev Container, que usa o mesmo container.

## Arquitetura

```
src/engine/        motor Git em TypeScript puro (sem DOM): roda no navegador e nos testes
  graph.ts         commits, hashes (SHA-1 próprio), ancestrais, merge-base, órfãos
  repo.ts          refs, HEAD, reflog, revisões (HEAD~2, main@{1}, origin/main), cópia de trabalho
  text.ts          diffstat e merge de 3 vias com marcadores no formato do Git
  commands/        um módulo por grupo de comandos git
  shell.ts         ls, cat, echo >, sed -i, rm, &&, ||
  world.ts         Ana + Bruno + GitLab, relógio, undo, merge requests, detecção de órfãos
  events.ts        eventos estruturados (push recusado, conflito, órfãos...) para UI e explicações
src/scenarios/     roteiros dos cenários (executados pelo motor e pelo teste golden)
tests/             Vitest: primitivas, comandos locais, cenários e golden
```

A regra central: **tudo passa pelo motor**. Os cenários guiados são listas de comandos com
narração. O motor calcula os estados, e o teste golden garante que eles batem com o Git real.

## Fluxo de trabalho

- O GitHub guarda o código; o projeto roda só localmente (Compose ou Kubernetes).
- A cada push, a CI do GitHub roda typecheck, lint, formatação, testes e golden.
- Antes de enviar, rode `docker compose run --rm dev npm run check`.
