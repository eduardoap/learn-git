// Teste de fumaça da interface num navegador real (Chromium via Playwright, em container).
//   bash scripts/smoke.sh   -> gera screenshots em .smoke/
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://dev:5173/';
const OUT = process.env.OUT ?? '/out';
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1500, height: 1300 },
  colorScheme: process.env.SCHEME ?? 'light',
});
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(BASE);
await page.waitForSelector('.term input');
await page.screenshot({ path: `${OUT}/01-inicio.png`, fullPage: true });

const run = async (who, cmd) => {
  const input = page.locator(`#term-${who}`);
  await input.fill(cmd);
  await input.press('Enter');
  await page.waitForTimeout(150);
};

await page.click('[data-act=clone]');
await run('ana', "sed -i 's/porta: 3000/porta: 8080/' config.yml");
await run('ana', 'git commit -am "Ana: muda porta para 8080"');
await run('ana', 'git push');
await run('bruno', "sed -i 's/porta: 3000/porta: 5000/' config.yml");
await run('bruno', 'git commit -am "Bruno: muda porta para 5000"');
await run('bruno', 'git push');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/02-push-recusado.png`, fullPage: true });
await page.waitForTimeout(2200);
await run('bruno', 'git pull --rebase');
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/03-conflito.png`, fullPage: true });

// resolve pelo botão do painel de arquivos e termina o rebase
await page.getByRole('button', { name: /Manter a de baixo/ }).click();
await run('bruno', 'git add config.yml');
await run('bruno', 'git rebase --continue');
await run('bruno', 'git push');
await page.waitForTimeout(2600);
await page.locator('[data-col=bruno] .node').first().click();
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/04-resolvido.png`, fullPage: true });

console.log(JSON.stringify({ errors }, null, 2));
await browser.close();
if (errors.length) process.exit(1);
