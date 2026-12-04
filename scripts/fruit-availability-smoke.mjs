import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

// A fruit landing on a high pile must reveal the next fruit even above the rim.
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-unsafe-swiftshader'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(process.env.URL ?? 'http://127.0.0.1:5177');
  await page.waitForFunction(() => window.__game?.scene.isActive('Menu'));
  await page.evaluate(() => {
    const manager = window.__game.scene;
    manager.stop('Menu');
    manager.start('Game', { resume: false });
  });
  await page.waitForFunction(() => window.__game.scene.isActive('Game'));
  await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game');
    const M = Phaser.Physics.Matter.Matter;
    g.currentTier = 1;
    g.nextTier = 3;
    g.refreshPreview();
    // A fixed support isolates the actual Matter contact from pile movement.
    const support = g.spawnFruit(12, g.cx, g.containerTop - 70 * g.scaleK);
    M.Body.setStatic(support.body, true);
    window.highPileContacts = 0;
    g.matter.world.on('collisionstart', () => { window.highPileContacts++; });
  });
  await page.touchscreen.tap(195, 300);
  await page.waitForFunction(() => window.highPileContacts > 0);
  await page.waitForFunction(() => {
    const g = window.__game.scene.getScene('Game');
    return Math.abs(g.fruits.find(f => f.def.id === 1).body.velocity.y) < 0.05;
  });
  const landed = await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game');
    return g.fruits.find(f => f.def.id === 1).body.bounds.max.y < g.containerTop;
  });
  assert.ok(landed, 'fixture: fruit posé au-dessus du rebord');
  await page.waitForFunction(() => !window.__game.scene.getScene('Game').dropLocked, { timeout: 2000 })
    .catch(() => assert.fail('le fruit suivant reste caché après un contact au-dessus du rebord'));
  assert.ok(await page.evaluate(() => {
    const g = window.__game.scene.getScene('Game');
    return g.previewSprite.visible && g.guideGraphics.visible;
  }), 'fruit suivant et guide visibles');
  await page.touchscreen.tap(240, 300);
  assert.equal(await page.evaluate(() => window.__game.scene.getScene('Game').fruits.length), 3,
    'le lancer suivant est accepté');
  assert.deepEqual(errors, [], 'aucune erreur JavaScript');
  console.log('PASS contact au-dessus du rebord : fruit suivant visible et jouable');
} finally {
  await browser.close();
}
