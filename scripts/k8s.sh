#!/usr/bin/env bash
# Builda a imagem de produção e publica no Kubernetes do Docker Desktop.
#   scripts/k8s.sh up      -> build + deploy + espera ficar pronto
#   scripts/k8s.sh open    -> port-forward em http://localhost:8080 (Ctrl+C encerra)
#   scripts/k8s.sh down    -> remove tudo (namespace git-colab)
#   scripts/k8s.sh logs    -> logs do nginx
#   scripts/k8s.sh status  -> pods e service
set -euo pipefail
cd "$(dirname "$0")/.."

NS=git-colab
TAG="git-colab:$(git rev-parse --short HEAD 2>/dev/null || echo dev)-$(date +%s)"
CTX=docker-desktop

kube() { kubectl --context "$CTX" "$@"; }

case "${1:-up}" in
  up)
    docker build -f docker/Dockerfile --target runtime -t "$TAG" -t git-colab:local .
    # O Kubernetes do Docker Desktop (modo kind) roda os nós como containers:
    # a imagem precisa ser copiada para dentro de cada nó.
    for node in $(kube get nodes -o name | sed 's#node/##'); do
      if docker inspect "$node" >/dev/null 2>&1; then
        docker save "$TAG" git-colab:local | docker exec -i "$node" ctr -n k8s.io images import - >/dev/null
      fi
    done
    kube apply -k k8s/overlays/local
    kube -n "$NS" set image deployment/git-colab web="$TAG"
    kube -n "$NS" rollout status deployment/git-colab --timeout=120s
    echo "Pronto. Para abrir: scripts/k8s.sh open  ->  http://localhost:${PORT:-8080}"
    ;;
  open) kube -n "$NS" port-forward service/git-colab "${PORT:-8080}:80" ;;
  down) kube delete namespace "$NS" --ignore-not-found ;;
  logs) kube -n "$NS" logs deployment/git-colab -f ;;
  status) kube -n "$NS" get pods,svc -o wide ;;
  *) echo "uso: $0 {up|down|logs|status}" >&2; exit 1 ;;
esac
