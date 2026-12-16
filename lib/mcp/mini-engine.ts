/**
 * Shared ForgeVyn mini-game engine.
 *
 * The string is inlined into every starter template so a deployed game remains
 * one self-contained HTML document with no external script URLs.
 */

export const FORGEVYN_MINI_ENGINE_VERSION = "1.0.0";

export const FORGEVYN_MINI_ENGINE = String.raw`(function () {
  'use strict';

  if (window.ForgeVynMini) return;

  var DESIGN_W = 540;
  var DESIGN_H = 960;
  var MAX_DPR = 2;
  var STORAGE_PREFIX = 'forgevyn:mini:';
  var hosted = window.ForgeVyn && typeof window.ForgeVyn === 'object';

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function circleRect(cx, cy, radius, rect) {
    var nx = clamp(cx, rect.x, rect.x + rect.w);
    var ny = clamp(cy, rect.y, rect.y + rect.h);
    var dx = cx - nx;
    var dy = cy - ny;
    return dx * dx + dy * dy <= radius * radius;
  }

  function circlesOverlap(ax, ay, ar, bx, by, br) {
    var dx = ax - bx;
    var dy = ay - by;
    var radius = ar + br;
    return dx * dx + dy * dy <= radius * radius;
  }

  function roundedRect(ctx, x, y, width, height, radius) {
    var r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }

  function postHost(type, detail) {
    try {
      window.parent.postMessage({
        source: 'forgevyn-game',
        type: type,
        detail: detail && typeof detail === 'object' ? detail : {}
      }, '*');
    } catch (error) {}
  }

  function createSound() {
    var context = null;

    // Every effect is a short list of synthesized notes: f=frequency,
    // d=duration, t=wave, v=volume, e=end frequency, at=start offset.
    var SOUNDS = {
      click: [{ f: 480, d: 0.04, t: 'sine', v: 0.02 }],
      pop: [{ f: 700, d: 0.06, t: 'sine', v: 0.03, e: 900 }],
      jump: [{ f: 520, d: 0.09, t: 'square', v: 0.032, e: 780 }],
      coin: [
        { f: 988, d: 0.06, t: 'sine', v: 0.035 },
        { f: 1319, d: 0.1, t: 'sine', v: 0.035, at: 0.06 }
      ],
      score: [{ f: 880, d: 0.08, t: 'sine', v: 0.04, e: 1320 }],
      powerup: [
        { f: 523, d: 0.08, t: 'square', v: 0.03 },
        { f: 659, d: 0.08, t: 'square', v: 0.03, at: 0.08 },
        { f: 784, d: 0.12, t: 'square', v: 0.03, at: 0.16 }
      ],
      laser: [{ f: 1200, d: 0.12, t: 'square', v: 0.028, e: 220 }],
      hit: [{ f: 170, d: 0.18, t: 'sawtooth', v: 0.045, e: 60 }],
      explosion: [
        { f: 120, d: 0.3, t: 'sawtooth', v: 0.05, e: 40 },
        { f: 220, d: 0.18, t: 'square', v: 0.03, e: 60, at: 0.02 }
      ],
      over: [
        { f: 220, d: 0.2, t: 'triangle', v: 0.04, e: 110 },
        { f: 140, d: 0.3, t: 'sawtooth', v: 0.035, e: 65, at: 0.12 }
      ],
      lose: [
        { f: 330, d: 0.18, t: 'triangle', v: 0.035, e: 220 },
        { f: 220, d: 0.24, t: 'triangle', v: 0.035, e: 110, at: 0.16 }
      ],
      win: [
        { f: 523, d: 0.1, t: 'sine', v: 0.035 },
        { f: 659, d: 0.1, t: 'sine', v: 0.035, at: 0.1 },
        { f: 784, d: 0.1, t: 'sine', v: 0.035, at: 0.2 },
        { f: 1047, d: 0.2, t: 'sine', v: 0.035, at: 0.3 }
      ],
      error: [
        { f: 200, d: 0.12, t: 'square', v: 0.035 },
        { f: 160, d: 0.16, t: 'square', v: 0.03, at: 0.12 }
      ],
      notify: [
        { f: 880, d: 0.07, t: 'sine', v: 0.03 },
        { f: 1175, d: 0.1, t: 'sine', v: 0.03, at: 0.07 }
      ],
      whoosh: [{ f: 300, d: 0.2, t: 'triangle', v: 0.02, e: 900 }],
      heart: [
        { f: 660, d: 0.08, t: 'sine', v: 0.03 },
        { f: 990, d: 0.12, t: 'sine', v: 0.03, at: 0.08 }
      ]
    };

    function audio() {
      try {
        if (!context) {
          var AudioCtor = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtor) return null;
          context = new AudioCtor();
        }
        if (context.state === 'suspended') context.resume();
        return context;
      } catch (error) {
        return null;
      }
    }

    function tone(frequency, duration, type, volume, endFrequency, at) {
      var audioContext = audio();
      if (!audioContext) return;

      var oscillator = audioContext.createOscillator();
      var gain = audioContext.createGain();
      var now = audioContext.currentTime + Math.max(0, at || 0);
      var length = Math.max(0.03, duration || 0.1);

      oscillator.type = type || 'sine';
      oscillator.frequency.setValueAtTime(Math.max(20, frequency || 440), now);
      if (endFrequency) {
        oscillator.frequency.exponentialRampToValueAtTime(
          Math.max(20, endFrequency),
          now + length
        );
      }

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume || 0.04), now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + length);

      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(now);
      oscillator.stop(now + length + 0.03);
    }

    return {
      resume: audio,
      play: function (name) {
        var steps = SOUNDS[name] || SOUNDS.pop;
        for (var i = 0; i < steps.length; i += 1) {
          var step = steps[i];
          tone(step.f, step.d, step.t, step.v, step.e, step.at);
        }
      },
      list: function () {
        return Object.keys(SOUNDS);
      },
      tone: tone
    };
  }

  function createInput(canvas) {
    var pointer = { x: DESIGN_W / 2, y: DESIGN_H / 2, down: false, id: null };
    var keys = Object.create(null);
    var listeners = {
      down: [],
      move: [],
      up: [],
      keydown: [],
      keyup: []
    };

    function on(type, callback) {
      if (!listeners[type] || typeof callback !== 'function') return function () {};
      listeners[type].push(callback);
      return function () {
        var index = listeners[type].indexOf(callback);
        if (index >= 0) listeners[type].splice(index, 1);
      };
    }

    function fire(type, payload) {
      var event = payload || {};
      event.consumed = false;
      var list = listeners[type] || [];
      for (var index = 0; index < list.length; index += 1) {
        if (event.consumed) break;
        try {
          list[index](event);
        } catch (error) {}
      }
    }

    function point(event) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: clamp((event.clientX - rect.left) / Math.max(rect.width, 1) * DESIGN_W, 0, DESIGN_W),
        y: clamp((event.clientY - rect.top) / Math.max(rect.height, 1) * DESIGN_H, 0, DESIGN_H)
      };
    }

    function pointerDown(event) {
      if (pointer.down) return;
      var position = point(event);
      pointer.x = position.x;
      pointer.y = position.y;
      pointer.down = true;
      pointer.id = event.pointerId;
      if (canvas.setPointerCapture) {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch (error) {}
      }
      if (event.cancelable) event.preventDefault();
      fire('down', { x: pointer.x, y: pointer.y, pointer: pointer, originalEvent: event });
    }

    function pointerMove(event) {
      var position = point(event);
      pointer.x = position.x;
      pointer.y = position.y;
      fire('move', { x: pointer.x, y: pointer.y, pointer: pointer, originalEvent: event });
    }

    function pointerUp(event) {
      if (!pointer.down) return;
      pointer.down = false;
      pointer.id = null;
      if (canvas.releasePointerCapture && event.pointerId !== undefined) {
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch (error) {}
      }
      fire('up', { x: pointer.x, y: pointer.y, pointer: pointer, originalEvent: event });
    }

    function keyDown(event) {
      if (keys[event.key]) return;
      keys[event.key] = true;
      if (
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === ' ' ||
        event.key === 'Spacebar'
      ) {
        if (event.cancelable) event.preventDefault();
      }
      fire('keydown', { key: event.key, code: event.code, originalEvent: event });
    }

    function keyUp(event) {
      keys[event.key] = false;
      fire('keyup', { key: event.key, code: event.code, originalEvent: event });
    }

    canvas.addEventListener('pointerdown', pointerDown, { passive: false });
    window.addEventListener('pointermove', pointerMove, { passive: true });
    window.addEventListener('pointerup', pointerUp, { passive: true });
    window.addEventListener('pointercancel', pointerUp, { passive: true });
    window.addEventListener('keydown', keyDown, { passive: false });
    window.addEventListener('keyup', keyUp, { passive: true });

    return {
      pointer: pointer,
      on: on,
      fire: fire,
      isDown: function () {
        return pointer.down;
      },
      isKeyDown: function (key) {
        return Boolean(keys[key]);
      }
    };
  }

  function createScore(key) {
    var score = 0;
    var storageKey = STORAGE_PREFIX + 'high:' + (key || 'arcade');
    var high = 0;

    try {
      high = Number(window.localStorage.getItem(storageKey)) || 0;
    } catch (error) {
      high = 0;
    }

    function commitHigh() {
      if (score > high) {
        high = score;
        try {
          window.localStorage.setItem(storageKey, String(Math.floor(high)));
        } catch (error) {}
      }
      return high;
    }

    return {
      get: function () {
        return score;
      },
      set: function (value) {
        score = Math.max(0, Number(value) || 0);
        return score;
      },
      add: function (value) {
        score += Number(value) || 0;
        return score;
      },
      reset: function () {
        score = 0;
        return score;
      },
      high: function () {
        return high;
      },
      commitHigh: commitHigh,
      storageKey: storageKey
    };
  }

  function create(options) {
    var config = options || {};
    var canvas = config.canvas || document.getElementById('stage') || document.querySelector('canvas');

    if (!canvas || !canvas.getContext) {
      throw new Error('ForgeVynMini needs a canvas element.');
    }

    var ctx = canvas.getContext('2d');
    var input = createInput(canvas);
    var score = createScore(config.highScoreKey || 'arcade');
    var sound = createSound();
    var over = false;
    var started = false;
    var loopFunction = null;
    var raf = 0;
    var last = 0;
    var overCallbacks = [];
    var restartCallbacks = [];
    var rewardCallbacks = [];
    var detail = {};

    function resize() {
      var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      var pixelWidth = Math.round(DESIGN_W * dpr);
      var pixelHeight = Math.round(DESIGN_H * dpr);

      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

      ctx.setTransform(pixelWidth / DESIGN_W, 0, 0, pixelHeight / DESIGN_H, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    }

    function clear(color) {
      ctx.fillStyle = color || '#060913';
      ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
    }

    function gameOver(nextDetail) {
      if (over) return;

      over = true;
      detail = nextDetail && typeof nextDetail === 'object' ? nextDetail : {};
      score.commitHigh();
      sound.play('over');

      var payload = {
        score: Math.floor(score.get()),
        highScore: Math.floor(score.high())
      };

      if (window.ForgeVyn && typeof window.ForgeVyn.gameOver === 'function') {
        try {
          window.ForgeVyn.gameOver(payload);
        } catch (error) {}
      } else {
        postHost('GAME_OVER', payload);
      }

      overCallbacks.slice().forEach(function (callback) {
        try {
          callback(payload);
        } catch (error) {}
      });
    }

    function restart() {
      over = false;
      detail = {};
      score.reset();
      restartCallbacks.slice().forEach(function (callback) {
        try {
          callback();
        } catch (error) {}
      });
    }

    function frame(now) {
      if (!started) return;
      var delta = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (loopFunction) {
        try {
          loopFunction(delta, now / 1000);
        } catch (error) {}
      }
      raf = window.requestAnimationFrame(frame);
    }

    function start(loop) {
      if (started) return;
      loopFunction = typeof loop === 'function' ? loop : loopFunction;
      started = true;
      last = window.performance.now();
      if (loopFunction) {
        try {
          loopFunction(0, last / 1000);
        } catch (error) {}
      }
      raf = window.requestAnimationFrame(frame);
    }

    function stop() {
      started = false;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
    }

    function requestRevive() {
      if (window.ForgeVyn && typeof window.ForgeVyn.requestRevive === 'function') {
        window.ForgeVyn.requestRevive();
      } else {
        postHost('REQUEST_AD', { kind: 'revive' });
      }
    }

    function requestReward(type) {
      var rewardType = typeof type === 'string' ? type.slice(0, 60) : 'default';
      if (window.ForgeVyn && typeof window.ForgeVyn.requestReward === 'function') {
        window.ForgeVyn.requestReward(rewardType);
      } else {
        postHost('REQUEST_AD', { kind: 'reward', rewardType: rewardType });
      }
    }

    function onRewardGranted(callback) {
      if (typeof callback !== 'function') return;
      if (window.ForgeVyn && typeof window.ForgeVyn.onRewardGranted === 'function') {
        window.ForgeVyn.onRewardGranted(callback);
      } else {
        rewardCallbacks.push(callback);
      }
    }

    function onGameOver(callback) {
      if (typeof callback === 'function') overCallbacks.push(callback);
    }

    function onRestart(callback) {
      if (typeof callback === 'function') restartCallbacks.push(callback);
    }

    input.on('down', function (event) {
      sound.resume();
      if (over) {
        event.consumed = true;
        restart();
      }
    });

    input.on('keydown', function (event) {
      sound.resume();
      if (over && (event.key === ' ' || event.key === 'Spacebar' || event.key === 'Enter')) {
        event.consumed = true;
        restart();
      }
    });

    window.addEventListener('message', function (event) {
      var data = event.data;
      if (!data || data.source !== 'forgevyn-host' || data.type !== 'REWARD_GRANTED') return;
      var reward = data.detail && typeof data.detail === 'object' ? data.detail : {};
      rewardCallbacks.slice().forEach(function (callback) {
        try {
          callback(reward);
        } catch (error) {}
      });
    });

    window.addEventListener('resize', resize);
    resize();

    return {
      canvas: canvas,
      ctx: ctx,
      width: DESIGN_W,
      height: DESIGN_H,
      input: input,
      score: score,
      sound: sound,
      resize: resize,
      clear: clear,
      start: start,
      stop: stop,
      gameOver: gameOver,
      restart: restart,
      isOver: function () {
        return over;
      },
      detail: function () {
        return detail;
      },
      requestRevive: requestRevive,
      requestReward: requestReward,
      onRewardGranted: onRewardGranted,
      onGameOver: onGameOver,
      onRestart: onRestart,
      hosted: Boolean(hosted)
    };
  }

  window.ForgeVynMini = {
    version: '1.0.0',
    create: create,
    design: { width: DESIGN_W, height: DESIGN_H, ratio: '9:16' },
    clamp: clamp,
    lerp: lerp,
    rectsOverlap: rectsOverlap,
    circleRect: circleRect,
    circlesOverlap: circlesOverlap,
    roundedRect: roundedRect,
    random: function (min, max) {
      return min + Math.random() * (max - min);
    },
    postHost: postHost
  };
})();`;

export const MINI_ENGINE_API = [
  {
    name: "ForgeVynMini.create({ canvas, highScoreKey })",
    description:
      "Creates the engine for a canvas. The canvas is scaled to a 540×960 9:16 drawing space and is sized with devicePixelRatio.",
  },
  {
    name: "engine.input.on('down' | 'move' | 'up' | 'keydown' | 'keyup', callback)",
    description:
      "Unified pointer/touch and keyboard input. Pointer coordinates are already converted to the 540×960 game space.",
  },
  {
    name: "engine.score.get() / add(n) / set(n) / reset() / high()",
    description:
      "Tracks the current score and a localStorage-backed high score. High scores are saved when the run ends.",
  },
  {
    name: "engine.gameOver({ score? }) / engine.restart() / engine.onGameOver(cb) / engine.onRestart(cb)",
    description:
      "Built-in game-over state. A pointer tap while the game is over instantly restarts it and consumes that tap.",
  },
  {
    name: "ForgeVynMini.rectsOverlap / circleRect / circlesOverlap / clamp / lerp / random",
    description:
      "Lightweight collision and math helpers for small canvas games.",
  },
  {
    name: "engine.sound.play(name) / engine.sound.list() / engine.sound.tone(freq, duration, type, volume, endFreq)",
    description:
      "Zero-file Web Audio sound library. Names: click, pop, jump, coin, score, powerup, laser, hit, explosion, over, lose, win, error, notify, whoosh, heart. Audio is unlocked on the first pointer or keyboard input.",
  },
  {
    name: "engine.requestRevive() / requestReward(type) / onRewardGranted(cb)",
    description:
      "Safe host hooks. They call the host-injected window.ForgeVyn API when present and otherwise fall back to the documented postMessage events. No ad script is embedded in the game.",
  },
  {
    name: "engine.start(loop) / stop() / clear(color)",
    description:
      "Starts the requestAnimationFrame loop. loop receives {dt, time}; clear() fills the 540×960 game area.",
  },
] as const;
