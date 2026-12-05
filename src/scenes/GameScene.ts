import Phaser from 'phaser';
import { Fruit, FRUIT_CATEGORY, WALL_CATEGORY, WALL_LABEL, Matter, MatterBody } from '../entities/Fruit';
import { GAMEPLAY } from '../data/GameplayBalance';
import { JokerManager } from '../systems/JokerManager';
import { JokerButton } from '../ui/JokerButton';
import { getFruit, rollSpawnTier } from '../data/FruitData';
import { FruitExpression, GameOverData } from '../types/GameTypes';
import { UIHelpers } from '../ui/UIHelpers';
import { MergeManager } from '../systems/MergeManager';
import { ScoreManager } from '../systems/ScoreManager';
import { ComboManager } from '../systems/ComboManager';
import { DangerManager } from '../systems/DangerManager';
import { ScoreUI } from '../ui/ScoreUI';
import { ComboPopup } from '../ui/ComboPopup';
import { NextFruitUI } from '../ui/NextFruitUI';
import { EvolutionBar } from '../ui/EvolutionBar';
import { SaveManager, SavedFruit } from '../managers/SaveManager';
import { ParticleManager } from '../managers/ParticleManager';
import { ScreenEffects } from '../effects/ScreenEffects';
import { audioManager } from '../managers/AudioManager';

/**
 * Scène de jeu principale.
 * Responsabilités : layout adaptatif, récipient physique, contrôles, spawn.
 * La fusion (Phase 2), le score/combo (Phase 3) et les effets (Phase 4)
 * sont délégués à des managers dédiés.
 */
export class GameScene extends Phaser.Scene {
  private scaleK = 1;
  cx = 360;
  containerTop = 0;
  containerBottom = 0;
  containerLeft = 0;
  containerRight = 0;
  private previewY = 0;
  /** Partie en pause (bouton pause). */
  paused = false;
  private pauseOverlay?: Phaser.GameObjects.Container;
  private pauseResumeBtn?: Phaser.GameObjects.Container;
  private pauseRestartBtn?: Phaser.GameObjects.Container;
  private pauseMenuBtn?: Phaser.GameObjects.Container;
  private pauseSettingsBtn?: Phaser.GameObjects.Container;
  private settingsOverlay?: Phaser.GameObjects.Container;
  private settingsCloseBtn?: Phaser.GameObjects.Container;

  fruits: Fruit[] = [];
  private walls: MatterBody[] = [];
  private bgGraphics!: Phaser.GameObjects.Graphics;
  private bowlGraphics!: Phaser.GameObjects.Graphics;
  private previewGroup!: Phaser.GameObjects.Container;
  private previewSprite!: Phaser.GameObjects.Image;
  private guideGraphics!: Phaser.GameObjects.Graphics;
  private previewX = 360;
  private currentTier = 1;
  private nextTier = 1;
  private dropLocked = false;
  private arrivingFruit: Fruit | null = null;
  private arrivingFruitContact = false;
  private dropReadyAt = 0;
  private arrivalTimeLeftMs: number = GAMEPLAY.drop.arrivalTimeoutMs;
  private aimPointerId: number | null = null;
  private aimTargetX = 0;
  private guideShape = '';
  private pausedTweens: Phaser.Tweens.Tween[] = [];
  private jokerManager!: JokerManager;
  private jokerButton!: JokerButton;
  private keys!: Phaser.Types.Input.Keyboard.CursorKeys;
  private escKey?: Phaser.Input.Keyboard.Key;
  /** Accumulateur du balayage anti-coincement (fruits qui flottent). */
  private unstickAccum = 0;

  private scoreManager!: ScoreManager;
  private comboManager!: ComboManager;
  private mergeManager!: MergeManager;
  private scoreUI!: ScoreUI;
  private comboPopup!: ComboPopup;
  private nextFruitUI!: NextFruitUI;
  private evolutionBar!: EvolutionBar;
  private particleManager!: ParticleManager;
  private screenEffects!: ScreenEffects;
  private dangerManager!: DangerManager;
  private gameOverTriggered = false;

  constructor() {
    super('Game');
  }

  create(data?: { resume?: boolean }): void {
    // Reset d'état : scene.restart() réutilise la même instance de scène
    this.fruits = [];
    this.time.paused = false;
    this.pausedTweens = [];
    this.unstickAccum = 0;
    this.matter.world.engine.timing.timeScale = 1;
    this.walls = [];
    this.dropLocked = false;
    this.arrivingFruit = null;
    this.arrivingFruitContact = false;
    this.dropReadyAt = 0;
    this.arrivalTimeLeftMs = GAMEPLAY.drop.arrivalTimeoutMs;
    this.aimPointerId = null;
    this.gameOverTriggered = false;
    this.paused = false;
    this.pauseOverlay = undefined;
    this.pauseResumeBtn = undefined;
    this.pauseRestartBtn = undefined;
    this.pauseMenuBtn = undefined;
    this.pauseSettingsBtn = undefined;
    this.settingsOverlay = undefined;
    this.settingsCloseBtn = undefined;

    // Physique ferme : les fruits se poussent sans se superposer
    const engine = this.matter.world.engine;
    engine.positionIterations = 10;
    engine.velocityIterations = 8;

    this.bgGraphics = this.add.graphics().setDepth(0);
    this.bowlGraphics = this.add.graphics().setDepth(1);

    this.layout();
    this.drawBackground();
    this.buildDoodles();
    this.buildWalls();
    this.matter.world.on('collisionstart', this.onArrivalCollision, this);
    this.drawBowl();
    this.buildPreview();
    this.setupInput();

    // Managers (fusion, score, combo, effets, danger)
    this.scoreManager = new ScoreManager(this);
    this.comboManager = new ComboManager();
    this.scoreUI = new ScoreUI(this);
    this.comboPopup = new ComboPopup(this);
    this.nextFruitUI = new NextFruitUI(this);
    this.evolutionBar = new EvolutionBar(this);
    this.particleManager = new ParticleManager(this);
    this.screenEffects = new ScreenEffects(this);
    // Règle Ball Guys : fruit qui s'échappe de la calebasse = game over
    this.dangerManager = new DangerManager(this, () => this.gameOver());
    this.mergeManager = new MergeManager(
      this,
      this.scoreManager,
      this.comboManager,
      this.comboPopup,
      this.particleManager,
      this.screenEffects,
      audioManager,
    );

    // Débloque l'audio au premier geste (exigence navigateurs mobiles)
    audioManager.attachScene(this);
    this.input.once('pointerdown', () => audioManager.unlock());
    if (audioManager.musicEnabled) audioManager.startMusic();

    // Bouton pause (haut centre) + overlay REPRENDRE / MENU
    this.buildPauseButton();

    const saved = data?.resume ? SaveManager.loadGame() : null;
    if (saved) {
      this.restoreSavedGame(saved);
    } else {
      SaveManager.clearGame();
      this.currentTier = rollSpawnTier();
      this.nextTier = rollSpawnTier();
    }
    this.jokerManager = new JokerManager(saved?.joker);
    this.jokerButton = new JokerButton(this, () => this.useJoker());
    this.updateJokerButton();
    this.evolutionBar.setProgress(this.mergeManager.bestTier);
    this.refreshPreview();
    this.previewSprite.setVisible(!this.dropLocked);
    this.guideGraphics.setVisible(!this.dropLocked);
    this.saveGameState();
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHide);
    // Première révélation du NEXT (aucun fruit en chute au démarrage)
    this.nextFruitUI.setTier(this.nextTier);

    this.scale.on('resize', this.onResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);

    // Sauvegarde périodique : permet de reprendre la partie depuis le menu
    this.time.addEvent({ delay: 3000, loop: true, callback: () => this.saveGameState() });
  }

  /** Recrée les fruits d'une partie sauvegardée à partir de positions normalisées. */
  private restoreSavedGame(saved: import('../managers/SaveManager').GameSaveState): void {
    this.scoreManager.score = saved.score;
    this.scoreManager.best = Math.max(this.scoreManager.best, saved.score);
    this.mergeManager.bestTier = Math.max(4, saved.bestTier);
    SaveManager.setUnlockedTier(this.mergeManager.bestTier);
    this.currentTier = saved.currentTier;
    this.nextTier = saved.nextTier;
    const halfW = (this.containerRight - this.containerLeft) / 2;
    const halfH = this.containerBottom - this.containerTop;
    for (const f of saved.fruits) {
      const x = this.cx + f.nx * halfW;
      const y = this.containerTop + f.ny * halfH;
      const fruit = this.spawnFruit(f.tier, x, y);
      Matter.Body.setAngle(fruit.body, f.angle ?? 0);
      Matter.Body.setVelocity(fruit.body, { x: (f.vx ?? 0) * this.scaleK, y: (f.vy ?? 0) * this.scaleK });
      Matter.Body.setAngularVelocity(fruit.body, f.angularVelocity ?? 0);
      if (f.awaitingArrival) {
        this.arrivingFruit = fruit;
        this.dropLocked = true;
      }
    }
  }

  /** Sauvegarde l'état courant (score, tiers, positions) pour reprise ultérieure. */
  saveGameState(): void {
    if (this.gameOverTriggered || this.mergeManager.pendingBirth) return;
    const halfW = (this.containerRight - this.containerLeft) / 2;
    const halfH = this.containerBottom - this.containerTop;
    const fruits: SavedFruit[] = this.fruits
      .filter((f) => !f.isRemoved && f.body)
      .map((f) => ({
        tier: f.def.id,
        awaitingArrival: f === this.arrivingFruit,
        nx: (f.body.position.x - this.cx) / halfW,
        ny: (f.body.position.y - this.containerTop) / halfH,
        angle: f.body.angle,
        vx: f.body.velocity.x / this.scaleK,
        vy: f.body.velocity.y / this.scaleK,
        angularVelocity: f.body.angularVelocity,
      }));
    SaveManager.saveGame({
      score: this.scoreManager.score,
      bestTier: this.mergeManager.bestTier,
      currentTier: this.currentTier,
      nextTier: this.nextTier,
      fruits,
      joker: this.jokerManager.snapshot(),
    });
  }

  get isGameOver(): boolean { return this.gameOverTriggered; }

  onMergeCompleted(): void {
    this.jokerManager.registerMerge();
    this.updateJokerButton();
    this.saveGameState();
  }

  private updateJokerButton(): void {
    this.jokerButton.update(this.jokerManager,
      !this.paused && !this.dropLocked && !this.gameOverTriggered && !this.mergeManager.pendingBirth,
      this.currentTier === this.nextTier);
  }

  private useJoker(): void {
    this.aimPointerId = null;
    if (this.paused || this.gameOverTriggered || this.dropLocked || this.mergeManager.pendingBirth) return;
    if (!this.jokerManager.use(this.currentTier, this.nextTier)) return;
    [this.currentTier, this.nextTier] = [this.nextTier, this.currentTier];
    this.refreshPreview();
    this.nextFruitUI.setTier(this.nextTier);
    audioManager.playButton();
    this.updateJokerButton();
    this.saveGameState();
  }

  private onVisibilityChange = (): void => {
    if (document.hidden) this.onPageHide();
  };

  private onPageHide = (): void => {
    if (!this.paused && !this.gameOverTriggered) this.togglePause();
    this.saveGameState();
  };

  override update(_time: number, delta: number): void {
    if (this.paused) {
      if (this.escKey && Phaser.Input.Keyboard.JustDown(this.escKey)) this.togglePause();
      return;
    }
    // Clavier (test desktop) : flèches + espace, Échap = pause
    if (this.escKey && Phaser.Input.Keyboard.JustDown(this.escKey)) {
      this.togglePause();
      return;
    }
    if (this.gameOverTriggered) return;
    if (this.aimPointerId !== null) {
      // Suivi indépendant de la fréquence irrégulière des événements tactiles.
      const target = this.clampPreviewX(this.aimTargetX);
      const alpha = 1 - Math.exp(-delta / GAMEPLAY.aim.responseMs);
      this.previewX += (target - this.previewX) * alpha;
      if (Math.abs(target - this.previewX) < 0.1 * this.scaleK) this.previewX = target;
      this.updatePreviewPosition();
    }
    this.comboManager.update(delta);
    this.updateJokerButton();
    if (this.keys) {
      const step = 720 * this.scaleK * delta / 1000;
      if (this.keys.left.isDown) {
        this.previewX -= step;
        this.updatePreviewPosition();
      }
      if (this.keys.right.isDown) {
        this.previewX += step;
        this.updatePreviewPosition();
      }
      if (Phaser.Input.Keyboard.JustDown(this.keys.space) || Phaser.Input.Keyboard.JustDown(this.keys.up)) {
        this.dropCurrent();
      }
    }
    for (const fruit of this.fruits) {
      fruit.update();
    }
    // Nettoyage des fruits retirés (fusion)
    if (this.fruits.some((f) => f.isRemoved)) {
      const removed = this.fruits.filter((f) => f.isRemoved);
      this.fruits = this.fruits.filter((f) => !f.isRemoved);
      for (const fruit of removed) if (!fruit.isMerging) fruit.destroy();
    }
    this.mergeManager.update();
    // Le rebord ou le premier contact termine le trajet. Si aucun des deux
    // n'est détecté, limiter l'attente au temps écoulé en jeu actif.
    const arriving = this.arrivingFruit;
    if (arriving) this.arrivalTimeLeftMs -= delta;
    if (arriving && this.time.now >= this.dropReadyAt &&
        (arriving.isRemoved || this.arrivingFruitContact || arriving.body.bounds.max.y >= this.containerTop ||
         this.arrivalTimeLeftMs <= 0)) {
      this.arrivingFruit = null;
      this.arrivingFruitContact = false;
      this.dropLocked = false;
      this.previewSprite.setVisible(true);
      this.refreshPreview();
      this.nextFruitUI.setTier(this.nextTier);
    }
    this.scoreUI.update(this.scoreManager.score, this.scoreManager.best);
    if (!this.mergeManager.pendingBirth) this.dangerManager.update(this.fruits);
    this.evolutionBar.setProgress(this.mergeManager.bestTier);
    // Balayage anti-coincement : réveille les fruits endormis en l'air
    // ou collés sur les parois sans support
    this.unstickAccum += this.game.loop.delta;
    if (this.unstickAccum >= 800) {
      this.unstickAccum = 0;
      this.unstickSleepingFruits();
    }
    // Occlusion : les fruits du bas dessinés derrière, ceux du haut devant
    this.fruits.sort((a, b) => a.y - b.y);
    for (let i = 0; i < this.fruits.length; i++) {
      this.fruits[i].setDepth(10 + i / Math.max(1, this.fruits.length));
    }
    // Les fruits regardent le prochain fruit à lancer (éveillés seulement :
    // les endormis n'ont pas besoin de bouger les yeux chaque frame)
    for (const fruit of this.fruits) {
      if (!fruit.body.isSleeping) fruit.lookAt(this.previewX, this.previewY);
    }
  }

  // ---------- layout ----------

  private layout(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    this.scaleK = h / 1280;
    const k = this.scaleK;
    this.cx = w / 2;
    // Calebasse peu profonde, large, en bas de l'écran (façon Ball Guys) :
    // on remplit, un fruit déborde → game over. Taille réduite de 20% ×2.
    // Remontée pour laisser la place à la barre d'évolution des fruits en bas.
    const halfW = Math.min(w * 0.46, 330 * k) * 0.78;
    this.containerLeft = this.cx - halfW;
    this.containerRight = this.cx + halfW;
    this.containerBottom = h - 300 * k;
    this.containerTop = this.containerBottom - halfW;
    // Le fruit est lancé depuis le haut, mais descendu pour réduire la chute
    this.previewY = 300 * k;
    this.matter.world.setGravity(0, 1.1 * k);
  }

  private onResize(): void {
    this.layout();
    this.drawBackground();
    this.buildWalls();
    this.drawBowl();
    this.updatePreviewPosition();
    this.aimPointerId = null;
    if (this.jokerButton) {
      this.jokerButton.destroy();
      this.jokerButton = new JokerButton(this, () => this.useJoker());
      this.updateJokerButton();
    }
  }

  private onShutdown(): void {
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pagehide', this.onPageHide);
    this.time.paused = false;
    if (this.matter.world) this.matter.world.engine.timing.timeScale = 1;
    this.scale.off('resize', this.onResize, this);
    this.matter.world?.off('collisionstart', this.onArrivalCollision, this);
    this.mergeManager.destroy();
    this.particleManager.destroy();
  }

  // ---------- décor ----------

  private drawBackground(): void {
    UIHelpers.drawNotebookBackground(this, this.bgGraphics, this.scaleK);
  }

  /** Fruits décoratifs flottants (ambiance arcade, derrière le bol). */
  private buildDoodles(): void {
    const k = this.scaleK;
    const w = this.scale.width;
    const h = this.scale.height;
    const specs: [string, number, number, number][] = [
      ['fruit_2', 0.32, 42 * k, h * 0.34],
      [`fruit_${Math.min(8, SaveManager.getUnlockedTier())}`, 0.3, w - 42 * k, h * 0.4],
      ['fruit_4', 0.28, 38 * k, h * 0.56],
    ];
    for (const [tex, alpha, x, y] of specs) {
      const img = this.add.image(x, y, tex).setScale(k * 0.3).setAlpha(alpha).setDepth(0.6);
      this.tweens.add({
        targets: img,
        y: y + 14 * k,
        angle: 10,
        duration: 2200 + Math.random() * 800,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }
  }

  /**
   * Dessine la calebasse : coquille en DEMI-CERCLE (fond arrondi, pas de pointe),
   * intérieur crème, rebord épais, rayures radiales.
   * La coquille est légèrement plus grande que la physique (les fruits
   * restent visuellement à l'intérieur).
   */
  private drawBowl(): void {
    const g = this.bowlGraphics;
    g.clear();
    const k = this.scaleK;
    const cx = this.cx;
    const rimTop = this.containerTop;
    const R = (this.containerRight - this.containerLeft) / 2; // rayon du demi-cercle
    const RShell = R + 26 * k; // coquille (anneau autour de l'intérieur)

    // Coquille : demi-cercle vers le BAS (0 → PI en sens horaire = traverse +y)
    g.fillStyle(0xc97b3f, 1);
    g.beginPath();
    g.arc(cx, rimTop, RShell, 0, Math.PI, false);
    g.closePath();
    g.fillPath();

    // Rayures radiales (méridiens de la calebasse)
    g.lineStyle(3 * k, 0x8d5524, 0.28);
    for (const sx of [-0.62, -0.3, 0.3, 0.62]) {
      const dy = Math.sqrt(Math.max(0, 1 - sx * sx));
      g.beginPath();
      g.moveTo(cx + sx * (R - 6 * k), rimTop + dy * (R - 6 * k));
      g.lineTo(cx + sx * (RShell - 5 * k), rimTop + dy * (RShell - 5 * k));
      g.strokePath();
    }

    // Contour épais
    g.lineStyle(6 * k, 0x27272f, 1);
    g.beginPath();
    g.arc(cx, rimTop, RShell, 0, Math.PI, false);
    g.closePath();
    g.strokePath();

    // Intérieur crème
    g.fillStyle(0xf3dfae, 1);
    g.beginPath();
    g.arc(cx, rimTop, R - 8 * k, 0, Math.PI, false);
    g.closePath();
    g.fillPath();

    // Ombre du fond (profondeur, suit la courbe)
    g.fillStyle(0x000000, 0.1);
    g.fillEllipse(cx, this.containerBottom - 16 * k, (R - 8 * k) * 1.35, 30 * k);

    // Reflet haut-gauche de la coquille
    g.fillStyle(0xffffff, 0.13);
    g.fillEllipse(cx - R * 0.45, rimTop + R * 0.3, R * 0.3, R * 0.14);
    // Liseré brillant le long de la coquille (haut-gauche)
    g.lineStyle(9 * k, 0xffffff, 0.16);
    g.beginPath();
    g.arc(cx, rimTop, RShell - 12 * k, Math.PI * 0.12, Math.PI * 0.55, false);
    g.strokePath();
  }

  // ---------- physique ----------

  /**
   * Physique de la calebasse demi-cercle : uniquement l'ARC du fond
   * (chaîne de petits cercles statiques le long du demi-cercle).
   * La surface intérieure colle à la courbe dessinée (R - 8k) et les
   * fruits roulent naturellement vers le centre. (fromVertices/poly-decomp
   * produit des triangles parasites sur cette forme concave : on évite.)
   */
  private buildWalls(): void {
    const engine = this.matter.world.engine;
    for (const body of this.walls) {
      Matter.Composite.remove(engine.world, body);
    }
    this.walls = [];
    const k = this.scaleK;
    const cx = this.cx;
    const rimTop = this.containerTop;
    const R = (this.containerRight - this.containerLeft) / 2; // rayon du demi-cercle

    const base = {
      isStatic: true,
      // Friction faible : les fruits glissent vers le centre au lieu
      // de rester collés sur les parois
      friction: 0.35,
      restitution: 0.05,
      label: WALL_LABEL,
      collisionFilter: { category: WALL_CATEGORY, mask: FRUIT_CATEGORY | WALL_CATEGORY, group: 0 },
    };

    // Fond en demi-ellipse (la hauteur du bol est indépendante de sa largeur)
    const rInnerX = R - 4 * k;
    const rInnerY = this.containerBottom - rimTop - 4 * k;
    const circleR = 5 * k;
    const arcCircles = 100;
    for (let i = 0; i <= arcCircles; i++) {
      const t = (i / arcCircles) * Math.PI;
      const body = Matter.Bodies.circle(
        cx + rInnerX * Math.cos(t),
        rimTop + rInnerY * Math.sin(t) + 5 * k,
        circleR,
        base,
      );
      Matter.Composite.add(engine.world, body);
      this.walls.push(body);
    }

    // Petites butées d'angle au rebord (gauche et droite) :
    // rattrapent les fruits lâchés trop près des bords, qui rebondissent
    // dessus et roulent dans le bol (visibles en rouge dans le debug)
    // Petites corniches horizontales aux angles du rebord (lignes plates)
    const cornerW = 36 * k;
    const cornerH = 6 * k;
    const corners = [
      Matter.Bodies.rectangle(this.containerLeft - 8 * k, rimTop + 0.01 * k, cornerW, cornerH, base),
      Matter.Bodies.rectangle(this.containerRight + 8 * k, rimTop + 0.01 * k, cornerW, cornerH, base),
    ];
    for (const body of corners) {
      Matter.Composite.add(engine.world, body);
      this.walls.push(body);
    }
  }

  /**
   * Un fruit endormi doit toucher le fond du bol ou reposer sur un autre
   * fruit. Sinon (coincé sur une paroi, suspendu) : on le réveille avec
   * une petite impulsion pour qu'il retombe.
   */
  private unstickSleepingFruits(): void {
    const k = this.scaleK;
    const rX = (this.containerRight - this.containerLeft) / 2 - 4 * k;
    const rY = this.containerBottom - this.containerTop - 4 * k;
    for (const f of this.fruits) {
      if (f.isRemoved || !f.body || !f.body.isSleeping) continue;
      const p = f.body.position;
      const dx = p.x - this.cx;
      if (Math.abs(dx) > rX) continue; // hors bol : règle d'échappement
      const t = dx / rX;
      const floorY = this.containerTop + rY * Math.sqrt(Math.max(0, 1 - t * t)) - f.physicsRadius;
      if (p.y >= floorY - 4) continue; // posé sur le fond : normal
      // Soutenu par un autre fruit en dessous ?
      let supported = false;
      for (const o of this.fruits) {
        if (o === f || o.isRemoved || !o.body) continue;
        if (o.body.position.y <= p.y) continue;
        const ddx = o.body.position.x - p.x;
        const ddy = o.body.position.y - p.y;
        const minD = (o.physicsRadius + f.physicsRadius) * 0.85;
        if (ddx * ddx + ddy * ddy < minD * minD) {
          supported = true;
          break;
        }
      }
      if (!supported) {
        Matter.Sleeping.set(f.body, false);
        f.body.velocity.y = 0.6;
      }
    }
  }

  // ---------- preview + contrôles ----------

  private buildPreview(): void {
    this.previewX = this.cx;
    // depth 30 : le fruit à lancer passe au-dessus des cartes du HUD
    this.previewGroup = this.add.container(this.previewX, this.previewY).setDepth(30);
    this.previewSprite = this.add.image(0, 0, `fruit_${this.currentTier}`).setScale(this.scaleK * 0.3);
    this.previewGroup.add(this.previewSprite);
    this.guideGraphics = this.add.graphics().setDepth(5);
    this.guideShape = "";
    this.popInPreview();
    this.updatePreviewPosition();
  }

  private startPreviewBounce(): void {
    this.tweens.add({
      targets: this.previewSprite,
      scale: this.scaleK * 1.06,
      duration: 450,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }

  /** Apparition du fruit en main : pop avec rebond (au lieu d'un cut instantané). */
  private popInPreview(): void {
    const k = this.scaleK;
    this.tweens.add({
      targets: this.previewSprite,
      scale: k * 1.15,
      duration: 220,
      ease: 'Back.easeOut',
      onComplete: () => {
        this.tweens.add({
          targets: this.previewSprite,
          scale: k,
          duration: 140,
          ease: 'Quad.easeOut',
          onComplete: () => this.startPreviewBounce(),
        });
      },
    });
  }

  private refreshPreview(): void {
    this.tweens.killTweensOf(this.previewSprite);
    this.previewSprite.setTexture(`fruit_${this.currentTier}`).setScale(this.scaleK * 0.3);
    this.popInPreview();
    this.updatePreviewPosition();
    // NB : nextFruitUI est mis à jour séparément à la fin de la préparation.
  }

  private clampPreviewX(x: number): number {
    const k = this.scaleK;
    const r = getFruit(this.currentTier).radius * k;
    return Phaser.Math.Clamp(x, this.containerLeft + r - 40 * k, this.containerRight - r + 40 * k);
  }

  private updatePreviewPosition(): void {
    this.previewX = this.clampPreviewX(this.previewX);
    this.previewGroup.setPosition(this.previewX, this.previewY);
    this.drawGuide();
  }

  /** La forme est locale : glisser la visée déplace le dessin sans le recréer. */
  private drawGuide(): void {
    const g = this.guideGraphics;
    g.setPosition(this.previewX, 0).setVisible(this.previewSprite.visible);
    const k = this.scaleK;
    const r = getFruit(this.currentTier).radius * k;
    const topY = this.containerTop + 14 * k;
    const startY = this.previewY + r + 14 * k;
    const shape = `${k}:${startY}:${topY}`;
    if (shape === this.guideShape) return;
    this.guideShape = shape;
    g.clear().fillStyle(0x27272f, 0.3);
    for (let y = startY; y < topY; y += 16 * k) {
      g.fillCircle(0, y, 3 * k);
    }
    g.fillTriangle(0, topY + 16 * k, -7 * k, topY + 2 * k, 7 * k, topY + 2 * k);
  }

  private setupInput(): void {
    // Inclure la coque et l'espace sous le bol ; les boutons sont exclus
    // séparément par le test `over.length` au début et à la fin du geste.
    const inPlayArea = (pointer: Phaser.Input.Pointer): boolean =>
      pointer.x >= 0 && pointer.x <= this.scale.width &&
      pointer.y >= 200 * this.scaleK && pointer.y <= this.scale.height;
    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]) => {
      if (this.paused || this.gameOverTriggered || this.aimPointerId !== null || over.length || !inPlayArea(pointer)) return;
      this.aimPointerId = pointer.id;
      this.onPointerMove(pointer);
    });
    this.input.on('pointermove', (pointer: Phaser.Input.Pointer) => {
      if (pointer.isDown && this.aimPointerId === pointer.id && !this.paused) this.aimTargetX = pointer.x;
    });
    this.input.on('pointerup', (pointer: Phaser.Input.Pointer, over: Phaser.GameObjects.GameObject[]) => {
      if (this.aimPointerId !== pointer.id) return;
      this.aimPointerId = null;
      // La zone de départ filtre les gestes UI. Une fois la visée engagée,
      // tolérer le doigt qui dérive, tout en excluant les boutons et annulations.
      if (pointer.wasCanceled || over.length || pointer.x < 0 || pointer.x > this.scale.width || pointer.y < 0 || pointer.y > this.scale.height) return;
      this.onPointerMove(pointer);
      this.dropCurrent();
    });
    this.input.on('pointerupoutside', (pointer: Phaser.Input.Pointer) => {
      if (this.aimPointerId === pointer.id) this.aimPointerId = null;
    });
    this.input.on('gameout', () => { this.aimPointerId = null; });
    const kb = this.input.keyboard;
    if (kb) {
      this.keys = kb.createCursorKeys();
      this.escKey = kb.addKey(Phaser.Input.Keyboard.KeyCodes.ESC);
    }
  }

  private onPointerMove(pointer: Phaser.Input.Pointer): void {
    this.aimTargetX = pointer.x;
    this.previewX = pointer.x;
    this.updatePreviewPosition();
  }

  private onArrivalCollision(_event: unknown, bodyA: MatterBody, bodyB: MatterBody): void {
    if (!this.arrivingFruit || this.paused || this.gameOverTriggered) return;
    const a = bodyA.parent ?? bodyA;
    const b = bodyB.parent ?? bodyB;
    const arrivingBody = this.arrivingFruit.body;
    const other = a === arrivingBody ? b : b === arrivingBody ? a : null;
    if (other && (other.label === WALL_LABEL || other.plugin?.fruit)) {
      this.arrivingFruitContact = true;
    }
  }

  private dropCurrent(): void {
    // Une fusion ailleurs dans le bol ne bloque pas le fruit prêt en main.
    if (this.dropLocked || this.paused || this.gameOverTriggered) return;
    this.dropLocked = true;
    this.dropReadyAt = this.time.now + GAMEPLAY.drop.cooldownMs;
    this.arrivalTimeLeftMs = GAMEPLAY.drop.arrivalTimeoutMs;
    const fruit = this.spawnFruit(this.currentTier, this.previewX, this.previewY);
    this.arrivingFruit = fruit;
    this.arrivingFruitContact = false;
    // Le fruit est excité de tomber
    fruit.express(FruitExpression.EXCITED);
    audioManager.playDrop();
    // Le suivant reste caché pendant la chute, dans la limite du délai de secours.
    // La file est avancée immédiatement pour conserver une reprise cohérente.
    this.currentTier = this.nextTier;
    this.nextTier = rollSpawnTier();
    this.previewSprite.setVisible(false);
    this.guideGraphics.setVisible(false);
    this.updateJokerButton();
    if (this.mergeManager.pendingBirth) {
      // La sauvegarde avant fusion contient encore les deux parents. Y ajouter
      // ce lancer évite de le perdre si le joueur quitte pendant leur animation.
      const saved = SaveManager.loadGame();
      if (saved) {
        saved.fruits.push({
          tier: fruit.def.id,
          awaitingArrival: true,
          nx: (fruit.body.position.x - this.cx) / ((this.containerRight - this.containerLeft) / 2),
          ny: (fruit.body.position.y - this.containerTop) / (this.containerBottom - this.containerTop),
          angle: fruit.body.angle,
          vx: fruit.body.velocity.x / this.scaleK,
          vy: fruit.body.velocity.y / this.scaleK,
          angularVelocity: fruit.body.angularVelocity,
        });
        saved.currentTier = this.currentTier;
        saved.nextTier = this.nextTier;
        SaveManager.saveGame(saved);
      }
    } else {
      this.saveGameState();
    }
  }

  spawnFruit(tier: number, x: number, y: number): Fruit {
    const fruit = new Fruit(this, tier, x, y, { radiusScale: this.scaleK });
    Matter.Composite.add(this.matter.world.engine.world, fruit.body);
    this.fruits.push(fruit);
    return fruit;
  }

  // ---------- pause ----------

  private buildPauseButton(): void {
    const k = this.scaleK;
    UIHelpers.makeButton(
      this,
      {
        x: 16 * k + 46 * k,
        y: 118 * k,
        width: 92 * k,
        height: 100 * k,
        label: '❚❚',
        fill: 0xffd54f,
        radius: 22 * k,
        depth: 25,
        shadowColor: 0xc94f3d,
        fontSize: Math.round(36 * k),
      },
      () => {
        audioManager.playButton();
        this.togglePause();
      },
    );
  }

  togglePause(): void {
    if (this.gameOverTriggered) return;
    this.aimPointerId = null;
    this.paused = !this.paused;
    if (this.paused) {
      this.matter.world.pause();
      this.saveGameState();
      this.time.paused = true;
      this.pausedTweens = this.tweens.getTweens().filter((tween) => !tween.isPaused());
      this.pausedTweens.forEach((tween) => tween.pause());
      this.showPauseOverlay();
    } else {
      // Les boutons sont créés en absolu (input fiable) : à détruire à part
      this.closePauseSettings();
      this.pauseResumeBtn?.destroy();
      this.pauseRestartBtn?.destroy();
      this.pauseSettingsBtn?.destroy();
      this.pauseMenuBtn?.destroy();
      this.pauseResumeBtn = undefined;
      this.pauseRestartBtn = undefined;
      this.pauseSettingsBtn = undefined;
      this.pauseMenuBtn = undefined;
      this.pauseOverlay?.destroy();
      this.pauseOverlay = undefined;
      this.time.paused = false;
      this.pausedTweens.forEach((tween) => tween.resume());
      this.pausedTweens = [];
      this.matter.world.resume();
      // Anti "tap-through" : le tap sur REPRENDRE ne doit pas lâcher un fruit
      this.aimPointerId = null;
      // L'identifiant de visée réinitialisé suffit à ignorer le tap REPRENDRE.
      // Conserver seulement l'éventuel délai du lancer précédent.
    }
  }

  private showPauseOverlay(): void {
    if (this.pauseOverlay) return;
    const k = this.scaleK;
    const w = this.scale.width;
    const h = this.scale.height;
    const cx = w / 2;
    const cy = h / 2;

    const overlay = this.add.container(0, 0).setDepth(80);
    const dim = this.add.rectangle(cx, cy, w, h, 0x27272f, 0.5).setInteractive();
    overlay.add(dim);

    // Panneau crème avec double ombre décalée (indigo puis foncée)
    const pw = Math.min(480 * k, w * 0.94);
    const ph = 700 * k;
    const g = this.add.graphics();
    g.fillStyle(0x3d599e, 1);
    g.fillRoundedRect(cx - pw / 2 + 9 * k, cy - ph / 2 + 12 * k, pw, ph, 30 * k);
    g.fillStyle(0x27272f, 1);
    g.fillRoundedRect(cx - pw / 2 + 4 * k, cy - ph / 2 + 5 * k, pw, ph, 30 * k);
    g.fillStyle(0xfff9ec, 1);
    g.fillRoundedRect(cx - pw / 2, cy - ph / 2, pw, ph, 30 * k);
    g.lineStyle(6 * k, 0x27272f, 1);
    g.strokeRoundedRect(cx - pw / 2, cy - ph / 2, pw, ph, 30 * k);
    overlay.add(g);

    // Bandeau wax en tête avec PAUSE (coins hauts arrondis : pas de débordement)
    const headH = 96 * k;
    const inset = 10 * k;
    const head = this.add.graphics();
    head.fillStyle(0xf7be36, 1);
    head.fillRoundedRect(cx - pw / 2, cy - ph / 2, pw, headH, { tl: 30 * k, tr: 30 * k, bl: 0, br: 0 });
    UIHelpers.drawWaxBand(head, cx - pw / 2 + inset, cy - ph / 2, pw - inset * 2, headH);
    head.lineStyle(4 * k, 0x27272f, 1);
    head.lineBetween(cx - pw / 2, cy - ph / 2 + headH, cx + pw / 2, cy - ph / 2 + headH);
    overlay.add(head);
    const titleY = cy - ph / 2 + headH / 2;
    const FONT = '"Fredoka", "Arial Rounded MT Bold", "Trebuchet MS", sans-serif';
    overlay.add(
      this.add
        .text(cx + 4 * k, titleY + 4 * k, 'PAUSE', {
          fontFamily: FONT,
          fontSize: `${Math.round(64 * k)}px`,
          color: '#c94f3d',
          fontStyle: 'bold',
        })
        .setOrigin(0.5),
    );
    const title = this.add
      .text(cx, titleY, 'PAUSE', {
        fontFamily: FONT,
        fontSize: `${Math.round(64 * k)}px`,
        color: '#ffffff',
        fontStyle: 'bold',
      })
      .setOrigin(0.5)
      .setStroke('#27272f', 6 * k);
    overlay.add(title);
    // trait sous le bandeau
    const rule = this.add.graphics();
    rule.lineStyle(4 * k, 0x27272f, 0.35);
    rule.lineBetween(cx - 180 * k, cy - ph / 2 + headH + 14 * k, cx + 180 * k, cy - ph / 2 + headH + 14 * k);
    overlay.add(rule);

    this.pauseOverlay = overlay;
    overlay.setScale(0.6).setAlpha(0);
    this.tweens.add({ targets: overlay, scale: 1, alpha: 1, duration: 240, ease: 'Back.easeOut' });

    // Boutons (absolus : input fiable sur mobile) — couleurs wax vives
    const bw = Math.min(380 * k, w * 0.78);
    const bh = 84 * k;
    const step = 96 * k;

    // Halo pulsant derrière REPRENDRE (action principale, attire l'œil)
    const halo = this.add.graphics();
    halo.fillStyle(0xc8f36b, 0.4);
    halo.fillRoundedRect(cx - bw / 2 - 10 * k, cy - 1.5 * step - bh / 2 - 10 * k, bw + 20 * k, bh + 20 * k, 30 * k);
    overlay.add(halo);
    this.tweens.add({ targets: halo, alpha: 0.1, scale: 1.04, duration: 750, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });

    this.pauseResumeBtn = UIHelpers.makeButton(
      this,
      {
        x: cx,
        y: cy - 1.5 * step,
        width: bw,
        height: bh,
        label: 'REPRENDRE',
        fill: 0x2f9e44,
        textColor: '#ffffff',
        radius: 24 * k,
        depth: 85,
        shadowColor: 0x1b5e20,
        icon: 'play',
        iconColor: 0xffffff,
        iconPosition: 'left',
      },
      () => {
        audioManager.playButton();
        this.togglePause();
      },
    );
    this.pauseRestartBtn = UIHelpers.makeButton(
      this,
      {
        x: cx,
        y: cy - 0.5 * step,
        width: bw,
        height: bh,
        label: 'RECOMMENCER',
        fill: 0xffc53d,
        radius: 24 * k,
        depth: 85,
        shadowColor: 0xc94f3d,
        icon: 'restart',
        iconPosition: 'left',
        fontSize: Math.round(bh * 0.3),
      },
      () => {
        audioManager.playButton();
        this.matter.world.resume();
        this.paused = false;
        SaveManager.clearGame();
        this.pauseOverlay?.destroy();
        this.pauseOverlay = undefined;
        this.pauseResumeBtn?.destroy();
        this.pauseRestartBtn?.destroy();
        this.pauseSettingsBtn?.destroy();
        this.pauseMenuBtn?.destroy();
        this.scene.restart({ resume: false });
      },
    );
    this.pauseSettingsBtn = UIHelpers.makeButton(
      this,
      {
        x: cx,
        y: cy + 0.5 * step,
        width: bw,
        height: bh,
        label: 'PARAMÈTRES',
        fill: 0x3d599e,
        textColor: '#ffffff',
        radius: 24 * k,
        depth: 85,
        shadowColor: 0x27272f,
        icon: 'bolt',
        iconColor: 0xffffff,
        iconPosition: 'left',
        fontSize: Math.round(bh * 0.28),
      },
      () => {
        audioManager.playButton();
        this.openPauseSettings();
      },
    );
    this.pauseMenuBtn = UIHelpers.makeButton(
      this,
      {
        x: cx,
        y: cy + 1.5 * step,
        width: bw,
        height: bh,
        label: 'MENU',
        fill: 0xc94f3d,
        textColor: '#ffffff',
        radius: 24 * k,
        depth: 85,
        shadowColor: 0x3d599e,
        icon: 'home',
        iconColor: 0xffffff,
        iconPosition: 'left',
        fontSize: Math.round(bh * 0.32),
      },
      () => {
        audioManager.playButton();
        this.saveGameState();
        this.matter.world.resume();
        this.paused = false;
        this.scene.stop();
        this.scene.start('Menu');
      },
    );

    // Entrée en cascade des boutons
    for (const [i, btn] of [this.pauseResumeBtn, this.pauseRestartBtn, this.pauseSettingsBtn, this.pauseMenuBtn].entries()) {
      btn.setAlpha(0).setY(btn.y + 50 * k);
      this.tweens.add({
        targets: btn,
        alpha: 1,
        y: btn.y - 50 * k,
        delay: 100 + i * 90,
        duration: 300,
        ease: 'Back.easeOut',
      });
    }
  }

  // ---------- paramètres (depuis pause) ----------

  private openPauseSettings(): void {
    if (this.settingsOverlay) return;
    const k = this.scaleK;
    const w = this.scale.width;
    const h = this.scale.height;
    const cx = w / 2;
    const cy = h / 2;
    const pw = Math.min(440 * k, w * 0.88);
    const ph = 420 * k;

    const container = this.add.container(0, 0).setDepth(95);
    this.settingsOverlay = container;
    const dim = this.add.rectangle(cx, cy, w, h, 0x27272f, 0.55).setInteractive();
    dim.on('pointerdown', () => this.closePauseSettings());
    container.add(dim);

    const g = this.add.graphics();
    g.fillStyle(0x3d599e, 1);
    g.fillRoundedRect(cx - pw / 2 + 6 * k, cy - ph / 2 + 6 * k, pw, ph, 26 * k);
    g.fillStyle(0xfff9ec, 1);
    g.fillRoundedRect(cx - pw / 2, cy - ph / 2, pw, ph, 26 * k);
    g.lineStyle(6 * k, 0x27272f, 1);
    g.strokeRoundedRect(cx - pw / 2, cy - ph / 2, pw, ph, 26 * k);
    container.add(g);

    const FONT = '"Fredoka", "Arial Rounded MT Bold", "Trebuchet MS", sans-serif';
    container.add(
      this.add
        .text(cx, cy - ph / 2 + 56 * k, 'RÉGLAGES', {
          fontFamily: FONT,
          fontSize: `${Math.round(38 * k)}px`,
          color: '#27272f',
          fontStyle: 'bold',
        })
        .setOrigin(0.5),
    );

    const state = this.add.graphics();
    container.add(state);
    const drawToggles = () => {
      state.clear();
      const rows: [number, string, 'volume' | 'music', boolean][] = [
        [cy - ph / 2 + 150 * k, 'SON', 'volume', audioManager.soundEnabled],
        [cy - ph / 2 + 260 * k, 'MUSIQUE', 'music', audioManager.musicEnabled],
      ];
      for (const [y, label, icon, value] of rows) {
        state.fillStyle(0xffffff, 1);
        state.fillRoundedRect(cx - pw / 2 + 24 * k, y - 44 * k, pw - 48 * k, 88 * k, 16 * k);
        state.lineStyle(2.5 * k, 0x27272f, 1);
        state.strokeRoundedRect(cx - pw / 2 + 24 * k, y - 44 * k, pw - 48 * k, 88 * k, 16 * k);
        state.fillStyle(0xfdc33b, 1);
        state.fillCircle(cx - pw / 2 + 76 * k, y, 28 * k);
        state.lineStyle(2.5 * k, 0x27272f, 1);
        state.strokeCircle(cx - pw / 2 + 76 * k, y, 28 * k);
        UIHelpers.drawIcon(state, cx - pw / 2 + 76 * k, y, 22 * k, icon);
        const sx = cx + pw / 2 - 140 * k;
        state.fillStyle(value ? 0x4ade80 : 0xbdbdbd, 1);
        state.fillRoundedRect(sx, y - 26 * k, 92 * k, 52 * k, 26 * k);
        state.lineStyle(2.5 * k, 0x27272f, 1);
        state.strokeRoundedRect(sx, y - 26 * k, 92 * k, 52 * k, 26 * k);
        const px = value ? sx + 66 * k : sx + 26 * k;
        state.fillStyle(0xffffff, 1);
        state.fillCircle(px, y, 21 * k);
        state.strokeCircle(px, y, 21 * k);
        void label;
      }
    };
    drawToggles();
    const labels: [number, string][] = [
      [cy - ph / 2 + 150 * k, 'SON'],
      [cy - ph / 2 + 260 * k, 'MUSIQUE'],
    ];
    for (const [y, label] of labels) {
      container.add(
        this.add
          .text(cx - pw / 2 + 118 * k, y, label, {
            fontFamily: FONT,
            fontSize: `${Math.round(26 * k)}px`,
            color: '#27272f',
            fontStyle: 'bold',
          })
          .setOrigin(0, 0.5),
      );
    }

    const soundZone = this.add
      .zone(cx, cy - ph / 2 + 150 * k, pw - 48 * k, 88 * k)
      .setInteractive({ useHandCursor: true });
    soundZone.on('pointerdown', () => {
      audioManager.setSoundEnabled(!audioManager.soundEnabled);
      audioManager.playButton();
      drawToggles();
    });
    container.add(soundZone);
    const musicZone = this.add
      .zone(cx, cy - ph / 2 + 260 * k, pw - 48 * k, 88 * k)
      .setInteractive({ useHandCursor: true });
    musicZone.on('pointerdown', () => {
      audioManager.setMusicEnabled(!audioManager.musicEnabled);
      audioManager.playButton();
      drawToggles();
    });
    container.add(musicZone);

    container.setScale(0.6).setAlpha(0);
    this.tweens.add({ targets: container, scale: 1, alpha: 1, duration: 200, ease: 'Back.easeOut' });

    this.settingsCloseBtn = UIHelpers.makeButton(
      this,
      {
        x: cx,
        y: cy + ph / 2 - 60 * k,
        width: 220 * k,
        height: 76 * k,
        label: 'FERMER',
        fill: 0xffd54f,
        radius: 20 * k,
        depth: 96,
        shadowColor: 0xc94f3d,
        fontSize: Math.round(28 * k),
      },
      () => {
        audioManager.playButton();
        this.closePauseSettings();
      },
    );
  }

  private closePauseSettings(): void {
    this.settingsCloseBtn?.destroy();
    this.settingsCloseBtn = undefined;
    this.settingsOverlay?.destroy();
    this.settingsOverlay = undefined;
  }

  // ---------- fin de partie ----------

  gameOver(): void {
    if (this.gameOverTriggered) return;
    this.gameOverTriggered = true;
    // Petit moment dramatique : les fruits sont tristes, l'écran tremble
    for (const fruit of this.fruits) {
      fruit.express(FruitExpression.GAME_OVER);
    }
    this.screenEffects.shake(0.02, 500);
    this.screenEffects.flash(0.5, 250);
    audioManager.playGameOver();
    this.particleManager.gameOverConfetti();

    // Délai allongé : laisse le temps au dernier popup COMBO d'être vu avant la transition
    this.time.delayedCall(1100, () => {
      this.matter.world.pause();
      SaveManager.clearGame();
      this.scoreManager.submit();
      SaveManager.setUnlockedTier(this.mergeManager.bestTier);
      const data: GameOverData = {
        score: this.scoreManager.score,
        best: SaveManager.getBestScore(),
        bestTier: this.mergeManager.bestTier,
      };
      this.scene.stop();
      this.scene.start('GameOver', data);
    });
  }
}
