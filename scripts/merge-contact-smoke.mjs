import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: Number(process.env.DPR ?? 1), isMobile: true, hasTouch: true });
  await page.goto(process.env.URL ?? 'http://127.0.0.1:5177');
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  await page.evaluate(() => {
    const m = window.__game.scene;
    m.stop('Menu');
    m.start('Game', { resume: false });
  });
  await page.waitForFunction(() => window.__game.scene.isActive('Game'));
  const contacts = await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game');
    const M = Phaser.Physics.Matter.Matter;
    g.matter.world.pause();
    const results = [];
    for (let tier = 1; tier <= 12; tier++) {
      for (const angle of [0, 0.7, 1.5]) {
        const a = g.spawnFruit(tier, g.cx, g.containerTop + 50 * g.scaleK);
        const b = g.spawnFruit(tier, g.cx, g.containerTop + 50 * g.scaleK);
        M.Body.setAngle(a.body, angle);
        M.Body.setAngle(b.body, -angle);
        const vertices = body => (body.parts.length > 1 ? body.parts.slice(1) : [body])
          .flatMap(part => part.vertices);
        const right = vertices(a.body).reduce((p, v) => v.x > p.x ? v : p);
        const left = vertices(b.body).reduce((p, v) => v.x < p.x ? v : p);
        // Match the extremal vertices: a genuine tangent, then a subpixel gap.
        M.Body.translate(b.body, { x: right.x - left.x, y: right.y - left.y });
        const tangent = g.mergeManager.touching(a, b);
        M.Body.translate(b.body, { x: 0.5 * g.scaleK, y: 0 });
        const near = g.mergeManager.touching(a, b);
        g.mergeManager.proximityScan();
        const queued = g.mergeManager.pending.some(pair => pair.a === a && pair.b === b);
        g.mergeManager.pending = [];
        M.Body.translate(b.body, { x: 5 * g.scaleK, y: 0 });
        const separated = g.mergeManager.touching(a, b);
        results.push({ tier, angle, tangent, near, queued, separated });
        a.removeBody(); b.removeBody(); a.destroy(); b.destroy();
      }
    }
    g.fruits = [];
    return results;
  });
  for (const result of contacts) {
    assert.ok(result.tangent && result.near && result.queued, `contact tangent manqué : ${JSON.stringify(result)}`);
    assert.equal(result.separated, false, `fusion à distance : ${JSON.stringify(result)}`);
  }
  console.log('PASS contacts tangents et subpixel, formes simples et composées, fruits séparés exclus');
  assert.ok(await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game');
    const M = Phaser.Physics.Matter.Matter;
    const a = g.spawnFruit(2, g.cx - 27.5 * g.scaleK, g.containerTop + 50 * g.scaleK);
    const b = g.spawnFruit(2, g.cx + 27.5 * g.scaleK, g.containerTop + 50 * g.scaleK);
    const separated = !g.mergeManager.touching(a, b);
    // A queued contact must be discarded if the fruits have moved apart.
    g.mergeManager.pending = [{ a, b }];
    M.Body.translate(b.body, { x: 100 * g.scaleK, y: 0 });
    g.mergeManager.update();
    const discarded = !g.mergeManager.pendingBirth && g.scoreManager.score === 0;
    a.removeBody(); b.removeBody(); a.destroy(); b.destroy(); g.fruits = [];
    return separated && discarded;
  }), 'raisins séparés et ancien contact écarté : aucune fusion');
  console.log('PASS aucune fusion à distance ou après séparation');
  const simultaneous = await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game'), M = Phaser.Physics.Matter.Matter;
    g.mergeManager.pending = [];
    g.mergeManager.busy = true;
    for (const offset of [-70, 70]) {
      g.spawnFruit(1, g.cx + (offset - 10) * g.scaleK, g.containerTop + 50 * g.scaleK);
      g.spawnFruit(1, g.cx + (offset + 10) * g.scaleK, g.containerTop + 50 * g.scaleK);
    }
    M.Engine.update(g.matter.world.engine, 1000 / 60);
    const count = g.mergeManager.pending.length;
    g.mergeManager.busy = false;
    g.mergeManager.update();
    return count;
  });
  assert.equal(simultaneous, 2, 'les deux contacts simultanés doivent être retenus');
  await page.waitForFunction(() => window.__game.scene.getScene('Game').scoreManager.score >= 40);
  assert.deepEqual(errors, [], 'aucune erreur JavaScript');
  console.log('PASS deux contacts simultanés : deux fusions et score attribué');
} finally {
  await browser.close();
}
