import { Fruit, MatterBody } from '../entities/Fruit';
import { FRUITS, MAX_TIER_MERGE_BONUS, getFruit } from '../data/FruitData';
import { FruitExpression } from '../types/GameTypes';
import { FruitEffects } from '../effects/FruitEffects';
import { ScreenEffects } from '../effects/ScreenEffects';
import { ParticleManager } from '../managers/ParticleManager';
import { AudioManager } from '../managers/AudioManager';
import { ScoreManager } from './ScoreManager';
import { ComboManager } from './ComboManager';
import { ComboPopup } from '../ui/ComboPopup';
import { SaveManager } from '../managers/SaveManager';
import { GAMEPLAY } from '../data/GameplayBalance';
import type { GameScene } from '../scenes/GameScene';

interface PendingMerge {
  a: Fruit;
  b: Fruit;
}

/** Vitesse minimale (px/step) pour déclencher un impact visuel/sonore. */
const IMPACT_SPEED = 5;

/**
 * Détection et exécution des fusions + réactions aux collisions (impacts).
 * Les fusions en chaîne sont automatiques : le nouveau fruit naît au point
 * de contact et déclenche immédiatement de nouvelles collisions.
 */
export class MergeManager {
  /** Fruit le plus élevé atteint pendant la partie (les 4 premiers sont débloqués d'office). */
  bestTier = 4;
  /** Sauvegarde interdite entre retrait des parents et naissance du résultat. */
  pendingBirth = false;

  private pending: PendingMerge[] = [];
  /** Une fusion à la fois : le fruit résultant doit être entièrement apparu avant d'en lancer une autre. */
  private busy = false;

  private scanTimer!: Phaser.Time.TimerEvent;

  constructor(
    private scene: GameScene,
    private score: ScoreManager,
    private combo: ComboManager,
    private popup: ComboPopup,
    private particles: ParticleManager,
    private screens: ScreenEffects,
    private audio: AudioManager,
  ) {
    scene.matter.world.on('collisionstart', this.onCollision, this);
    // Filet de sécurité : scan de proximité périodique — attrape les fusions
    // que les événements de collision auraient manquées (corps endormis, etc.)
    this.scanTimer = scene.time.addEvent({
      delay: GAMEPLAY.merge.scanMs,
      loop: true,
      callback: () => this.proximityScan(),
    });
  }

  destroy(): void {
    this.scanTimer.remove();
    // matter.world peut déjà être détruit lors du SHUTDOWN de la scène
    this.scene.matter.world?.off('collisionstart', this.onCollision, this);
  }

  private onCollision(event: { pairs: { bodyA: MatterBody; bodyB: MatterBody }[] }): void {
    if (this.scene.paused || this.scene.isGameOver) return;
    // Phaser transmet en arguments les corps de la dernière paire seulement.
    for (const pair of event.pairs) this.onPairCollision(pair.bodyA, pair.bodyB);
  }

  private onPairCollision(bodyA: MatterBody, bodyB: MatterBody): void {
    const a = (bodyA?.parent ?? bodyA)?.plugin?.fruit as Fruit | undefined;
    const b = (bodyB?.parent ?? bodyB)?.plugin?.fruit as Fruit | undefined;

    // Réactions d'impact (fruits entre eux ou contre les murs)
    this.handleImpact(bodyA, bodyB, a, b);

    if (!a || !b || a === b) return;
    if (a.isRemoved || b.isRemoved || a.isMerging || b.isMerging) return;
    if (a.def.id !== b.def.id) return;
    if (this.pending.some((p) => p.a === a || p.b === a || p.a === b || p.b === b)) return;
    this.pending.push({ a, b });
  }

  private handleImpact(
    bodyA: MatterBody,
    bodyB: MatterBody,
    a: Fruit | undefined,
    b: Fruit | undefined,
  ): void {
    const now = performance.now();
    const react = (fruit: Fruit | undefined, speed: number): void => {
      if (!fruit || fruit.isRemoved || fruit.isMerging) return;
      if (speed < IMPACT_SPEED) return;
      if (now - fruit.lastImpactAt < 350) return;
      fruit.lastImpactAt = now;
      const dir = fruit.body ? fruit.body.velocity.x : 0;
      FruitEffects.impact(fruit, dir);
      fruit.express(FruitExpression.SURPRISED, 500);
      this.particles.impactDust(fruit.x, fruit.y);
      this.audio.playImpact();
      this.screens.shake(0.004, 90);
    };
    react(a, bodyA.speed);
    react(b, bodyB.speed);
  }

  /** Fusions manquées par les événements : deux fruits de même niveau qui se touchent. */
  private proximityScan(): void {
    if (this.scene.paused || this.scene.isGameOver) return;
    const fruits = this.scene.fruits;
    for (let i = 0; i < fruits.length; i++) {
      const a = fruits[i];
      if (a.isRemoved || a.isMerging) continue;
      for (let j = i + 1; j < fruits.length; j++) {
        const b = fruits[j];
        if (b.isRemoved || b.isMerging) continue;
        if (a.def.id !== b.def.id) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const minDist = (a.mergeReach + b.mergeReach) * 1.02;
        if (dx * dx + dy * dy < minDist * minDist && this.touching(a, b)) {
          if (!this.pending.some((p) => p.a === a || p.b === a || p.a === b || p.b === b)) {
            this.pending.push({ a, b });
          }
        }
      }
    }
  }

  /**
   * À appeler chaque frame : exécute une fusion à la fois.
   * Tant que le fruit résultant de la précédente n'est pas entièrement apparu,
   * les fusions détectées restent en file (pas d'enchaînement instantané).
   */
  private touching(a: Fruit, b: Fruit): boolean {
    if (!a.body || !b.body) return false;
    const partsA = a.body.parts.length > 1 ? a.body.parts.slice(1) : [a.body];
    const partsB = b.body.parts.length > 1 ? b.body.parts.slice(1) : [b.body];
    // Une tangence n'est pas un chevauchement pour Matter.Query.collides.
    // Tolérance d'une unité de dessin, appliquée aux vrais morceaux convexes
    // (jamais au cercle englobant ni au creux d'un fruit composé).
    const tolerance = Math.min(a.radiusScale, b.radiusScale);
    return partsA.some(partA => partsB.some(partB => {
      if (partA.bounds.max.x + tolerance < partB.bounds.min.x ||
          partB.bounds.max.x + tolerance < partA.bounds.min.x ||
          partA.bounds.max.y + tolerance < partB.bounds.min.y ||
          partB.bounds.max.y + tolerance < partA.bounds.min.y) return false;
      // Bodies.fromVertices/circle fournissent toujours axes et sommets.
      for (const axis of [...partA.axes!, ...partB.axes!]) {
        let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
        for (const v of partA.vertices!) {
          const projection = v.x * axis.x + v.y * axis.y;
          minA = Math.min(minA, projection); maxA = Math.max(maxA, projection);
        }
        for (const v of partB.vertices!) {
          const projection = v.x * axis.x + v.y * axis.y;
          minB = Math.min(minB, projection); maxB = Math.max(maxB, projection);
        }
        if (minA - maxB > tolerance || minB - maxA > tolerance) return false;
      }
      return true;
    }));
  }

  update(): void {
    if (this.busy || this.scene.paused || this.scene.isGameOver) return;
    while (this.pending.length > 0) {
      const { a, b } = this.pending.shift()!;
      if (a.isRemoved || b.isRemoved || a.isMerging || b.isMerging) continue;
      if (!this.touching(a, b)) continue;
      this.doMerge(a, b);
      return;
    }
  }

  private doMerge(a: Fruit, b: Fruit): void {
    const scene = this.scene;
    const tier = a.def.id;
    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    const color = a.def.color;

    scene.saveGameState();
    this.pendingBirth = true;
    this.busy = true;
    a.isMerging = true;
    b.isMerging = true;

    // Déblocage : première apparition d'un fruit de niveau ≥ 4
    const newTier = Math.min(tier + 1, FRUITS.length);
    const isUnlock = newTier >= 4 && newTier > this.bestTier;


    // Les deux fruits se compressent vers le centre puis disparaissent
    a.express(FruitExpression.MERGING);
    b.express(FruitExpression.MERGING);
    a.removeBody();
    b.removeBody();
    scene.tweens.killTweensOf(a);
    scene.tweens.killTweensOf(b);
    FruitEffects.mergeSquash(scene, a, x, y, () => a.destroy());
    FruitEffects.mergeSquash(scene, b, x, y, () => b.destroy());

    // Flash + particules + shake au moment du "pop"
    scene.time.delayedCall(GAMEPLAY.merge.squashMs - 20, () => {
      this.particles.mergeBurst(x, y, color, tier);
      this.screens.shake(Math.min(0.004 + tier * 0.0025, 0.03), 220 + tier * 8);
      if (tier >= 8) this.screens.flash(0.35, 110);
      this.audio.playMerge(tier);
    });

    scene.time.delayedCall(GAMEPLAY.merge.squashMs, () => {
      const comboN = this.combo.registerMerge();
      if (tier >= FRUITS.length) {
        // Deux pastèques : elles disparaissent, bonus géant
        this.score.addBonus(MAX_TIER_MERGE_BONUS * comboN, x, y);
        this.particles.comboBurst(x, y, 8);
        this.screens.flash(0.5, 200);
        this.audio.playMerge(tier + 2);
        // Pas de nouveau fruit à voir apparaître : file libérée après le flash/burst
        scene.time.delayedCall(260, () => {
          this.busy = false;
        });
      } else {
        const fruit = scene.spawnFruit(tier + 1, x, y);
        // Naissance au repos : aucune impulsion vers le haut dans une calebasse pleine.
        FruitEffects.spawnPop(scene, fruit);
        fruit.express(FruitExpression.CELEBRATING, 1400);
        this.score.addMerge(tier + 1, comboN, x, y);
        // File libérée seulement une fois le fruit fusionné entièrement apparu (fin du pop)
        scene.time.delayedCall(comboN > 1 ? GAMEPLAY.merge.chainRevealMs : GAMEPLAY.merge.revealMs, () => {
          this.busy = false;
        });
      }
      this.bestTier = Math.max(this.bestTier, newTier);
      SaveManager.setUnlockedTier(this.bestTier);
      this.pendingBirth = false;
      scene.onMergeCompleted();
      if (comboN >= 2) {
        this.popup.show(comboN);
        this.audio.playCombo(comboN);
        this.particles.comboBurst(scene.scale.width / 2, 250 * (scene.scale.height / 1280), comboN);
      }
      // Animation de déblocage (première fois qu'on atteint un fruit ≥ 4)
      if (isUnlock && tier < FRUITS.length) {
        this.unlockCelebration(x, y, newTier);
      }
    });
  }

  /** Célébration "DÉBLOQUÉ !" simple : petite carte, fruit, nom, auto-fermeture.
   * Pomme cannelle (tier 7) : célébration spéciale, plus généreuse. */
  private unlockCelebration(x: number, y: number, tier: number): void {
    const scene = this.scene;
    const k = scene.scale.height / 1280;
    const def = getFruit(tier);
    const cx = scene.scale.width / 2;
    const cy = scene.scale.height / 2;
    const isFavorite = tier === SaveManager.getFavoriteTier();
    const isEpic = tier === 11 || tier === 12;
    this.screens.flash(0.55, 220);
    this.screens.shake(isFavorite ? 0.035 : 0.025, isFavorite ? 500 : 350);
    if (isEpic) {
      // Ralenti dramatique : le monde physique se fige un instant, zoom léger
      const engine = scene.matter.world.engine;
      engine.timing.timeScale = 0.25;
      scene.cameras.main.zoomTo(1.08, 250, 'Sine.easeOut');
      scene.time.delayedCall(650, () => {
        engine.timing.timeScale = 1;
        scene.cameras.main.zoomTo(1, 250, 'Sine.easeIn');
      });
    }
    this.audio.playUnlock();
    if (isFavorite) this.audio.playUnlock();
    this.particles.radialConfetti(
      cx,
      cy - 30 * k,
      isFavorite ? 28 : 14,
      isFavorite ? [0xd0e040, 0x93a02c, 0xfff176, 0xffffff] : undefined,
    );
    this.particles.comboBurst(x, y, isFavorite ? 10 : 6);

    const pw = isFavorite ? 380 : 340;
    const ph = isFavorite ? 220 : 200;
    const panel = scene.add.container(cx, cy).setDepth(60).setScale(0.4);
    const g = scene.add.graphics();
    g.fillStyle(isFavorite ? 0x93a02c : 0x3d599e, 1);
    g.fillRoundedRect(-pw / 2 * k + 6 * k, -ph / 2 * k + 6 * k, pw * k, ph * k, 22 * k);
    g.fillStyle(0xfff9ec, 1);
    g.fillRoundedRect(-pw / 2 * k, -ph / 2 * k, pw * k, ph * k, 22 * k);
    g.lineStyle(4 * k, 0x27272f, 1);
    g.strokeRoundedRect(-pw / 2 * k, -ph / 2 * k, pw * k, ph * k, 22 * k);
    panel.add(g);

    panel.add(scene.add.image(0, 52 * k, `fruit_${def.id}`).setScale(k * (isFavorite ? 0.72 : 0.6)));
    const title = scene.add
      .text(0, -52 * k, isFavorite ? 'TON PRÉFÉRÉ !' : 'DÉBLOQUÉ !', {
        fontFamily: '"Fredoka", "Arial Rounded MT Bold", "Trebuchet MS", sans-serif',
        fontSize: `${Math.round((isFavorite ? 34 : 40) * k)}px`,
        color: '#c94f3d',
        fontStyle: 'bold',
      })
      .setOrigin(0.5);
    panel.add(title);
    const name = scene.add
      .text(0, -4 * k, def.name, {
        fontFamily: '"Fredoka", "Arial Rounded MT Bold", "Trebuchet MS", sans-serif',
        fontSize: `${Math.round(26 * k)}px`,
        color: '#27272f',
        fontStyle: 'bold',
      })
      .setOrigin(0.5);
    panel.add(name);

    scene.tweens.add({
      targets: panel,
      scale: 1,
      duration: 260,
      ease: 'Back.easeOut',
    });
    scene.tweens.add({
      targets: panel,
      alpha: 0,
      delay: isFavorite ? 2100 : 1600,
      duration: 300,
      onComplete: () => panel.destroy(),
    });
  }
}
