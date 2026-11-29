// Ponto de entrada da UI. A interface (fases 4 e 5) ainda não existe:
// por enquanto a página só confirma que o build e o deploy funcionam.
const app = document.querySelector<HTMLElement>('#app');
if (app) {
  app.innerHTML = `<h1>git-colab</h1><p>Motor em construção. A interface chega na fase 4.</p>`;
}
