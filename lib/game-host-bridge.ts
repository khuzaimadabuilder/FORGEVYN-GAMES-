/**
 * Host-side game bridge injected into every raw HTML game in the feed.
 *
 * Games never receive same-origin access. They can only emit the three allowed
 * signal types; the host validates message.source and message type before any
 * UI state changes, and replies with REWARD_GRANTED for ad requests.
 */

function hostBridge(initialStorage: Record<string, string>): string {
  const seed = JSON.stringify(initialStorage ?? {}).replace(/</g, "\\u003c");

  return `<script>
(function () {
  var rewardCallbacks = [];
  var initialStorage = ${seed};

  function post(type, detail) {
    try {
      window.parent.postMessage({
        source: "forgevyn-game",
        type: type,
        detail: detail && typeof detail === "object" ? detail : {}
      }, "*");
    } catch (error) {}
  }

  window.ForgeVyn = {
    requestRevive: function () {
      post("REQUEST_AD", { kind: "revive" });
    },
    requestReward: function (type) {
      post("REQUEST_AD", {
        kind: "reward",
        rewardType: typeof type === "string" ? type.slice(0, 60) : "default"
      });
    },
    onRewardGranted: function (cb) {
      if (typeof cb === "function") rewardCallbacks.push(cb);
    },
    gameOver: function (detail) {
      post("GAME_OVER", detail || {});
    },
    playTimePing: function (seconds) {
      post("PLAY_TIME_PING", {
        seconds: Math.max(0, Math.floor(Number(seconds) || 0))
      });
    }
  };

  // Sandboxed games can't touch real localStorage, so mirror it in memory and
  // let the host persist it in Supabase (high scores, unlocks, progress).
  var memoryStorage = {};
  try {
    Object.keys(initialStorage || {}).forEach(function (key) {
      memoryStorage[key] = String(initialStorage[key]);
    });
  } catch (error) {}

  var storageShim = {
    getItem: function (key) {
      key = String(key);
      return Object.prototype.hasOwnProperty.call(memoryStorage, key)
        ? memoryStorage[key]
        : null;
    },
    setItem: function (key, value) {
      key = String(key).slice(0, 200);
      value = String(value).slice(0, 100000);
      memoryStorage[key] = value;
      post("STORAGE_SET", { key: key, value: value });
    },
    removeItem: function (key) {
      key = String(key).slice(0, 200);
      delete memoryStorage[key];
      post("STORAGE_REMOVE", { key: key });
    },
    clear: function () {
      memoryStorage = {};
      post("STORAGE_CLEAR", {});
    },
    key: function (index) {
      var keys = Object.keys(memoryStorage);
      return index >= 0 && index < keys.length ? keys[index] : null;
    }
  };

  try {
    Object.defineProperty(storageShim, "length", {
      get: function () {
        return Object.keys(memoryStorage).length;
      }
    });
  } catch (error) {}

  try {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: function () {
        return storageShim;
      }
    });
  } catch (error) {
    try { window.localStorage = storageShim; } catch (error2) {}
  }

  try {
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get: function () {
        return storageShim;
      }
    });
  } catch (error) {}

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.source !== "forgevyn-host" || data.type !== "REWARD_GRANTED") return;

    var detail = data.detail && typeof data.detail === "object" ? data.detail : {};
    rewardCallbacks.slice().forEach(function (cb) {
      try { cb(detail); } catch (error) {}
    });
  });

  // Host mute button: silence Web Audio and media without touching game logic.
  var muted = false;
  var masterGains = [];

  try {
    var audioNodeProto = window.AudioNode && window.AudioNode.prototype;
    if (audioNodeProto && typeof audioNodeProto.connect === "function") {
      var originalConnect = audioNodeProto.connect;
      audioNodeProto.connect = function (destination) {
        var args = [].slice.call(arguments);
        try {
          if (destination && this.context && destination === this.context.destination) {
            var gain = this.context.createGain();
            gain.gain.value = muted ? 0 : 1;
            // Bypass the patched connect for the master gain itself.
            originalConnect.call(gain, destination);
            masterGains.push(gain);
            args[0] = gain;
          }
        } catch (error) {}
        return originalConnect.apply(this, args);
      };
    }
  } catch (error) {}

  function applyMute() {
    masterGains.forEach(function (gain) {
      try { gain.gain.value = muted ? 0 : 1; } catch (error) {}
    });

    var media = document.querySelectorAll("audio, video");
    for (var i = 0; i < media.length; i += 1) {
      try { media[i].muted = muted; } catch (error) {}
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== "forgevyn-host" || data.type !== "SET_MUTED") return;
    muted = Boolean(data.detail && data.detail.muted);
    applyMute();
  });

  // Active-time heartbeat: only counts seconds while the game tab is visible.
  var activeSeconds = 0;
  var lastTick = Date.now();
  window.setInterval(function () {
    var now = Date.now();
    if (!document.hidden) {
      activeSeconds += Math.floor((now - lastTick) / 1000);
    }
    lastTick = now;
    post("PLAY_TIME_PING", { seconds: activeSeconds });
  }, 5000);
})();
<\/script>`;
}

/** Put the host bridge at the top of a raw HTML game, before its own scripts. */
export function injectHostBridge(
  html: string,
  initialStorage: Record<string, string> = {},
): string {
  const bridge = hostBridge(initialStorage);

  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${bridge}`);
  }

  if (/<body[^>]*>/i.test(html)) {
    return html.replace(/<body[^>]*>/i, (match) => `${match}${bridge}`);
  }

  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${bridge}</head>`);
  }

  if (/^<!doctype[^>]*>/i.test(html)) {
    return html.replace(/^<!doctype[^>]*>/i, (match) => `${match}${bridge}`);
  }

  return `${bridge}${html}`;
}
