'use strict';

/*
 * Stream-E web: the browser stand-in for app.py's Studio class (window.pywebview.api).
 * Settings live in localStorage, with the same defaults and validation as the desktop app.
 */
(() => {
  const STORE = 'stream-e.web.settings.v1';
  const PACKS = window.STREAME_PACKS || {};
  const WEB = window.STREAME_WEB || {};
  const PACK_ART = WEB.packArt || {};  // pack id -> 'art/<file>' (from the build)
  const CREDITS = WEB.credits || {};
  const SCENES = ['starting', 'live', 'paused', 'ending', 'intro'];
  const SCENE_LABELS = {starting: 'Starting soon', intro: 'Intro', live: 'Live', paused: 'Stream paused', ending: 'Stream ending'};
  const CARDS = ['starting', 'intro', 'paused', 'ending'];
  const WIDGETS = ['chat', 'viewers', 'follower'];
  const THEMES = ['signal', 'ember', 'tide'];
  // The desktop app keeps custom artwork as a file ('artFile'); the web keeps it as a data URL ('artUrl').
  const STYLE_KEYS = ['pack', 'theme', 'accent', 'brandName', 'motion', 'decor', 'headlines', 'artName', 'artUrl', 'widgets',
    'countdownMinutes', 'alertSound', 'sceneCards', 'socials', 'nextStream'];
  const COUNTDOWNS = [0, 2, 3, 5, 10, 15];
  const DEVICE_KEYS = ['capture_device', 'capture_audio_device', 'mic_device'];
  const CAPTURE_KEYS = ['aim', 'preset', 'capture', 'mic', ...DEVICE_KEYS];
  const PRESETS = ['balanced', 'smooth', 'stable'];
  const CAPTURES = ['game', 'display', 'card'];
  const fill = (keys, value) => Object.fromEntries(keys.map((key) => [key, value]));
  const DEFAULTS = {
    platform: '', channel: '', brandName: '', pack: 'original', theme: 'signal', accent: '#baff83',
    motion: 'flow', decor: 'orbit', headlines: {}, artName: '', artUrl: '',
    countdownMinutes: 5, alertSound: true, sceneCards: fill(CARDS, true),
    socials: '', nextStream: '',
    widgets: fill(WIDGETS, true), widgetUrls: fill(WIDGETS, ''),
    connectors: {}, channelStyles: {}, channelCapture: {}, aim: '', preset: 'balanced',
    capture: 'game', mic: true, low_delay: true, ...fill(DEVICE_KEYS, ''),
    obs_path: '', obs_port: null, introSeen: false,
    verifiedChannels: {},  // 'twitch-<login>' -> Twitch user id, confirmed by the channel's chat room
  };
  const MAX_ART = 1024 * 1024;  // Smaller than desktop: the artwork travels inside the overlay URL.
  const SIGNATURE_COLORS = ['#baff83', '#ff4fa3', '#7ee0ff', '#ffd23f', '#ff7a3d', '#b69cff', '#3dffb5', '#ff5e5e', '#c3ff3d', '#5ec8ff'];
  const SIGNATURE_PATTERNS = ['dots', 'stripes', 'checker', 'zigzag'];
  const SIGNATURE_TILTS = [-6, -5, -4, -3, 3, 4, 5, 6];
  const DESKTOP_ONLY = 'The viewer count and follower alerts need the Stream-E desktop app for now. Chat works in the browser version.';
  const TWITCH_IRC = 'wss://irc-ws.chat.twitch.tv:443';

  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const cut = (text, limit) => Array.from(text).slice(0, limit).join('');

  async function sha256(text) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  }

  const signatureCache = new Map();
  async function signatureStyle(channel) {
    // The Signature pack's look, derived from the channel name. Same algorithm as app.py signature_style().
    if (signatureCache.has(channel)) return clone(signatureCache.get(channel));
    const digest = await sha256(`stream-e-signature:${channel}`);
    const first = digest[0] % SIGNATURE_COLORS.length;
    const second = (first + 3 + digest[1] % (SIGNATURE_COLORS.length - 5)) % SIGNATURE_COLORS.length;
    const style = {
      name: cut(channel, 25),
      accent: SIGNATURE_COLORS[first],
      accent2: SIGNATURE_COLORS[second],
      pattern: SIGNATURE_PATTERNS[digest[2] % SIGNATURE_PATTERNS.length],
      tilt: SIGNATURE_TILTS[digest[3] % SIGNATURE_TILTS.length],
    };
    signatureCache.set(channel, style);
    return clone(style);
  }

  function encodeOverlayConfig(config) {
    // base64url of the UTF-8 JSON, the same encoding ui/overlay.js reads from '#cfg='.
    const bytes = new TextEncoder().encode(JSON.stringify(config));
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  if (typeof window.encodeOverlayConfig !== 'function') window.encodeOverlayConfig = encodeOverlayConfig;

  function widgetUrl(value) {
    if (!value) return '';
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password && !/\s/.test(value) && value.length <= 2048) return value;
    } catch { /* Fall through. */ }
    throw new Error('Widget URLs must be full HTTPS browser-source links.');
  }

  function channelName(value, platform) {
    value = value.trim().replace(/\/+$/, '');
    if (value.includes('/') || value.includes('.')) {
      const domain = {twitch: 'twitch.tv', kick: 'kick.com'}[platform];
      let parsed;
      try { parsed = new URL(value.includes('://') ? value : `https://${value}`); } catch { throw new Error('Enter a channel link for the selected platform.'); }
      const path = decodeURIComponent(parsed.pathname).replace(/^\/+|\/+$/g, '');
      if (![domain, `www.${domain}`].includes(parsed.hostname) || path.includes('/')) throw new Error('Enter a channel link for the selected platform.');
      value = path;
    }
    value = value.replace(/^@/, '').toLowerCase();
    const pattern = platform === 'twitch' ? /^[a-z0-9_]{1,25}$/ : /^[a-z0-9_-]{1,30}$/;
    if (!pattern.test(value)) throw new Error('Enter a valid Twitch or Kick channel name.');
    return value;
  }

  function sniffImage(bytes) {
    if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
    return '';
  }

  function dataUrl(bytes, type) {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    return `data:${type};base64,${btoa(binary)}`;
  }

  /* ---- settings ---- */

  let data = clone(DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || '{}');
    if (isObject(saved)) for (const key of Object.keys(DEFAULTS)) if (key in saved) data[key] = saved[key];
  } catch { /* Start from the defaults. */ }

  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify(data));
    } catch {
      throw new Error('Your browser could not save Stream-E settings. Allow site data for this page, or use smaller custom artwork.');
    }
  }

  function isVerified(source = data) {
    const verified = isObject(source.verifiedChannels) ? source.verifiedChannels : {};
    return source.platform === 'twitch' && Boolean(source.channel) && Object.hasOwn(verified, `twitch-${source.channel}`);
  }

  async function publicSettings() {
    const result = clone(data);
    for (const key of ['connectors', 'channelStyles', 'channelCapture', 'verifiedChannels']) delete result[key];
    result.verified = isVerified();
    result.signature = result.verified ? await signatureStyle(data.channel) : null;
    if (!result.artUrl) delete result.artUrl;
    return result;
  }

  function requireChannel() {
    if (!data.platform || !data.channel) throw new Error('Save your Twitch or Kick channel first.');
  }

  /* ---- Twitch channel verification over anonymous chat (live.py watch_twitch_chat) ---- */

  const irc = {socket: null, channel: '', timer: null, retry: null, attempts: 0, message: ''};

  function stopIrc() {
    clearTimeout(irc.timer);
    clearTimeout(irc.retry);
    const socket = irc.socket;
    irc.socket = null;
    if (socket) { try { socket.close(); } catch { /* Closed. */ } }
  }

  function confirmChannel(channel, room) {
    if (data.platform !== 'twitch' || data.channel !== channel || isVerified()) return;
    if (!isObject(data.verifiedChannels)) data.verifiedChannels = {};
    data.verifiedChannels[`twitch-${channel}`] = room;
    try { save(); } catch { /* Kept in memory for this visit. */ }
  }

  function watchTwitch(channel) {
    stopIrc();
    irc.channel = channel;
    irc.attempts = 0;
    irc.message = '';
    if (!channel || isVerified()) return;
    connectIrc(channel);
  }

  function connectIrc(channel) {
    if (irc.channel !== channel || data.platform !== 'twitch' || data.channel !== channel) return;
    irc.attempts++;
    irc.message = `Checking @${channel} with Twitch…`;
    let socket, confirmed = false;
    try { socket = new WebSocket(TWITCH_IRC); } catch { irc.message = 'Twitch chat could not be reached from this browser.'; return; }
    irc.socket = socket;
    socket.addEventListener('open', () => {
      socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      socket.send('PASS SCHMOOPIIE');
      socket.send('NICK justinfan12345');
      socket.send(`JOIN #${channel}`);
      // Twitch only answers a JOIN with ROOMSTATE for channels that exist.
      irc.timer = setTimeout(() => {
        if (confirmed || irc.socket !== socket) return;
        irc.message = `Twitch couldn't find @${channel}. Check the channel name.`;
        stopIrc();
      }, 15000);
    });
    socket.addEventListener('message', (event) => {
      for (const line of String(event.data).split('\r\n')) {
        if (!line) continue;
        if (line.startsWith('PING')) { socket.send(line.replace('PING', 'PONG')); continue; }
        let rest = line;
        const tags = {};
        if (rest.startsWith('@')) {
          const space = rest.indexOf(' ');
          for (const pair of rest.slice(1, space).split(';')) {
            const equals = pair.indexOf('=');
            if (equals > 0) tags[pair.slice(0, equals)] = pair.slice(equals + 1);
          }
          rest = rest.slice(space + 1);
        }
        if (rest.startsWith(':')) rest = rest.slice(rest.indexOf(' ') + 1);
        const [command, target] = rest.split(' ');
        if (command === 'ROOMSTATE' && target === `#${channel}` && /^\d{1,20}$/.test(tags['room-id'] || '')) {
          confirmed = true;
          confirmChannel(channel, tags['room-id']);
          irc.message = `Twitch confirmed @${channel}.`;
          stopIrc();
        }
      }
    });
    socket.addEventListener('close', () => {
      if (confirmed || irc.socket !== socket) return;
      clearTimeout(irc.timer);
      irc.socket = null;
      if (irc.attempts < 4) {
        irc.message = 'Reconnecting to Twitch…';
        irc.retry = setTimeout(() => connectIrc(channel), 4000 * irc.attempts);
      } else irc.message = 'Twitch chat could not be reached from this browser. Reload the page to try again.';
    });
  }

  function startChat() {
    if (data.platform === 'twitch' && data.channel) watchTwitch(data.channel);
    else watchTwitch('');
  }

  /* ---- overlay links (app.py _write_pack, as browser-source URLs) ---- */

  function enabledScenes(source) {
    const cards = isObject(source.sceneCards) ? source.sceneCards : {};
    return SCENES.filter((scene) => scene === 'live' || cards[scene] !== false);
  }

  const absolute = (path) => new URL(path, location.href).href;

  async function overlaySettings(source) {
    const fields = ['platform', 'channel', 'widgetUrls', ...STYLE_KEYS].filter((key) => !['artName', 'artUrl'].includes(key));
    const settings = Object.fromEntries(fields.map((key) => [key, clone(source[key])]));
    if (source.platform === 'twitch') settings.liveSource = 'twitch-irc';  // The overlay reads Twitch chat itself.
    const verified = isVerified(source);
    let pack = Object.hasOwn(PACKS, settings.pack) ? settings.pack : 'original';
    if (pack === 'signature' && !verified) pack = 'original';
    settings.pack = pack;
    settings.packStyle = clone(PACKS[pack]);
    settings.verified = verified;
    settings.signature = verified ? await signatureStyle(source.channel) : null;
    if (PACK_ART[pack]) settings.packArt = absolute(PACK_ART[pack]);
    if (source.artUrl) settings.artUrl = source.artUrl;
    return settings;
  }

  async function overlayUrls(source) {
    const settings = await overlaySettings(source);
    const base = absolute('overlay.html');
    return Object.fromEntries(enabledScenes(source).map((scene) => [scene, `${base}#cfg=${encodeOverlayConfig({settings, scene})}`]));
  }

  function packCredit(pack) {
    const credit = CREDITS[pack];
    if (!credit) return '';
    return ['title', 'author', 'source', 'license'].map((key) => credit[key]).filter(Boolean).join(' · ');
  }

  function clearSceneLinks() {
    document.getElementById('web-scene-links')?.remove();
  }

  function showSceneLinks(urls) {
    // The studio report lists items as text; add copy/open buttons for the (possibly long) links.
    clearSceneLinks();
    const box = document.getElementById('report-box');
    if (!box) return;
    const panel = document.createElement('div');
    panel.id = 'web-scene-links';
    panel.className = 'actions';
    panel.style.flexWrap = 'wrap';
    for (const [scene, url] of Object.entries(urls)) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'ghost small';
      copy.textContent = `Copy ${SCENE_LABELS[scene]} link`;
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url);
          copy.textContent = `Copied ${SCENE_LABELS[scene]} ✓`;
        } catch {
          copy.textContent = 'Copy blocked · use Open';
        }
      });
      const open = document.createElement('a');
      open.className = 'link-button';
      open.href = url;
      open.target = '_blank';
      open.rel = 'noopener';
      open.textContent = 'Open ↗';
      panel.append(copy, open);
    }
    box.append(panel);
  }

  /* ---- the API studio.js calls ---- */

  let obsBusy = false;

  function applyOptions(options) {
    const port = String(options.obs_port ?? '').trim();
    if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error('Enter an OBS WebSocket port from 1 to 65535.');
    for (const [key, allowed] of Object.entries({preset: PRESETS, capture: [...CAPTURES, 'none']})) {
      if (allowed.includes(options[key])) data[key] = options[key];
    }
    for (const key of DEVICE_KEYS) {
      if (key in options && typeof options[key] === 'string' && options[key].length <= 2048) data[key] = options[key];
    }
    data.mic = Boolean(options.mic ?? true);
    data.low_delay = Boolean(options.low_delay ?? true);
    data.obs_path = String(options.obs_path ?? '').trim().replace(/^"+|"+$/g, '');
    data.obs_port = port ? Number(port) : null;
    save();
  }

  const api = {
    async get_settings() {
      return publicSettings();
    },

    async verification() {
      const verified = isVerified();
      return {verified, channel: data.channel, signature: verified ? await signatureStyle(data.channel) : null};
    },

    async get_pack_art(pack) {
      const path = typeof pack === 'string' && Object.hasOwn(PACKS, pack) ? PACK_ART[pack] : '';
      if (!path) return '';
      try {
        const response = await fetch(path);
        if (!response.ok) return '';
        const bytes = new Uint8Array(await response.arrayBuffer());
        const type = sniffImage(bytes);
        return type ? dataUrl(bytes, type) : '';
      } catch { return ''; }
    },

    async open_pack_reference(pack) {
      const reference = typeof pack === 'string' ? PACKS[pack]?.reference : '';
      if (!reference) return false;
      window.open(reference, '_blank', 'noopener');
      return true;
    },

    async save_style(values) {
      values = isObject(values) ? values : {};
      const pack = values.pack;
      if (typeof pack === 'string' && Object.hasOwn(PACKS, pack) && (pack !== 'signature' || isVerified())) data.pack = pack;
      for (const [key, allowed] of Object.entries({theme: THEMES, motion: ['flow', 'pulse', 'off'], decor: ['orbit', 'grid', 'clean']})) {
        if (allowed.includes(values[key])) data[key] = values[key];
      }
      if (typeof values.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(values.accent)) data.accent = values.accent.toLowerCase();
      data.brandName = cut(String(values.brandName ?? '').trim(), 30);
      const headlines = isObject(values.headlines) ? values.headlines : {};
      data.headlines = Object.fromEntries(SCENES.map((key) => [key, cut(String(headlines[key] ?? '').trim(), 38)]));
      const widgets = isObject(values.widgets) ? values.widgets : {};
      data.widgets = Object.fromEntries(WIDGETS.map((key) => [key, Boolean(widgets[key] ?? true)]));
      const minutes = values.countdownMinutes;
      if (typeof minutes === 'number' && Number.isFinite(minutes) && COUNTDOWNS.includes(Math.trunc(minutes))) data.countdownMinutes = Math.trunc(minutes);
      if (typeof values.alertSound === 'boolean') data.alertSound = values.alertSound;
      if (isObject(values.sceneCards)) data.sceneCards = Object.fromEntries(CARDS.map((key) => [key, Boolean(values.sceneCards[key] ?? true)]));
      for (const [key, limit] of [['socials', 90], ['nextStream', 40]]) {
        if (typeof values[key] === 'string') data[key] = cut(values[key].split(/\s+/).filter(Boolean).join(' '), limit);
      }
      save();
      return {ok: true};
    },

    async dismiss_intro() {
      data.introSeen = true;
      save();
      return {ok: true};
    },

    async save_channel(platform, value) {
      try {
        if (!['twitch', 'kick'].includes(platform)) throw new Error('Choose Twitch or Kick first.');
        const channel = channelName(String(value ?? ''), platform);
        const previous = [data.platform, data.channel];
        if (previous[0] !== platform || previous[1] !== channel) {
          if (previous[0]) {
            const previousKey = previous.join('-');
            data.connectors[previousKey] = clone(data.widgetUrls);
            data.channelStyles[previousKey] = Object.fromEntries(STYLE_KEYS.map((key) => [key, clone(data[key])]));
            data.channelCapture[previousKey] = Object.fromEntries(CAPTURE_KEYS.map((key) => [key, clone(data[key])]));
          }
          const channelKey = `${platform}-${channel}`;
          data.widgetUrls = clone(data.connectors[channelKey]) || fill(WIDGETS, '');
          if (previous[0]) {
            const capture = data.channelCapture[channelKey] || {};
            for (const key of CAPTURE_KEYS) data[key] = clone(key in capture ? capture[key] : DEFAULTS[key]);
          }
          data.platform = platform;
          data.channel = channel;
          startChat();
          if (Object.hasOwn(data.channelStyles, channelKey)) {
            const savedStyle = data.channelStyles[channelKey];
            for (const key of STYLE_KEYS) data[key] = clone(key in savedStyle ? savedStyle[key] : DEFAULTS[key]);
          } else {
            if (previous[0]) for (const key of STYLE_KEYS) data[key] = clone(DEFAULTS[key]);
            if (data.theme === DEFAULTS.theme && data.accent === DEFAULTS.accent) {
              data.theme = platform === 'twitch' ? 'signal' : 'tide';
              const choices = platform === 'twitch' ? ['#baff83', '#c4aaff', '#f0acff', '#a5d1ff'] : ['#83ffb3', '#caff7a', '#8ef8ef', '#9fff9b'];
              data.accent = choices[(await sha256(channel))[0] % choices.length];
            }
          }
        }
        data.introSeen = true;
        save();
        return {ok: true, settings: await publicSettings()};
      } catch (error) {
        return {ok: false, message: error.message};
      }
    },

    async save_widgets(values) {
      try {
        requireChannel();
        values = isObject(values) ? values : {};
        data.widgetUrls = Object.fromEntries(WIDGETS.map((key) => [key, widgetUrl(String(values[key] ?? '').trim())]));
        save();
        return {ok: true};
      } catch (error) {
        return {ok: false, message: error.message};
      }
    },

    async save_onboarding(values) {
      try {
        values = isObject(values) ? values : {};
        const {aim, preset} = values;
        if (!['gameplay', 'variety', 'chatting'].includes(aim) || !PRESETS.includes(preset)) {
          throw new Error('Choose a stream goal and performance target to finish setup.');
        }
        requireChannel();
        if (!data.aim && aim === 'chatting' && !data.brandName) Object.assign(data, {theme: 'ember', accent: '#ffba84', decor: 'clean'});
        data.aim = aim;
        data.preset = preset;
        const capture = values.capture;
        if (typeof capture === 'string' && [...CAPTURES, 'none'].includes(capture)) data.capture = capture;
        else if (data.capture === 'game' && aim !== 'gameplay') data.capture = 'none';
        data.introSeen = true;
        save();
        return {ok: true, settings: await publicSettings()};
      } catch (error) {
        return {ok: false, message: error.message};
      }
    },

    pick_art() {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          window.removeEventListener('focus', onFocus);
          resolve(value);
        };
        // Older browsers have no 'cancel' event: treat a return of focus without a file as cancelled.
        const onFocus = () => setTimeout(() => { if (!input.files?.length) finish({cancelled: true}); }, 1500);
        input.addEventListener('cancel', () => finish({cancelled: true}));
        input.addEventListener('change', async () => {
          const file = input.files?.[0];
          if (!file) return finish({cancelled: true});
          try {
            if (file.size > MAX_ART) throw new Error('Choose artwork smaller than 1 MB. In the browser version the image travels inside the overlay link.');
            const bytes = new Uint8Array(await file.arrayBuffer());
            const type = sniffImage(bytes);
            if (!type) throw new Error('Choose a valid PNG, JPEG, or WebP file.');
            const previous = [data.artName, data.artUrl];
            data.artName = file.name;
            data.artUrl = dataUrl(bytes, type);
            try { save(); } catch (error) {
              [data.artName, data.artUrl] = previous;
              throw error;
            }
            finish({ok: true, settings: await publicSettings()});
          } catch (error) {
            finish({ok: false, message: error.message});
          }
        });
        window.addEventListener('focus', onFocus, {once: true});
        input.click();
      });
    },

    async remove_art() {
      data.artUrl = data.artName = '';
      save();
      return publicSettings();
    },

    async pick_obs() {
      return '';  // Browsers cannot pick or launch programs.
    },

    async open_site(target) {
      const sites = {twitch: 'https://dashboard.twitch.tv/settings/stream', kick: 'https://dashboard.kick.com/',
        'twitch-dev': 'https://dev.twitch.tv/console/apps', 'kick-dev': 'https://github.com/KickEngineering/KickDevDocs',
        latency: 'https://help.twitch.tv/s/article/low-latency-video', 'twitch-inspector': 'https://inspector.twitch.tv/'};
      let url = Object.hasOwn(sites, target) ? sites[target] : '';
      if (target === 'channel' && data.channel) {
        const domain = {twitch: 'www.twitch.tv', kick: 'kick.com'}[data.platform];
        if (domain) url = `https://${domain}/${data.channel}`;
      }
      if (url && target === 'twitch' && data.platform === 'twitch' && data.channel) url = `https://dashboard.twitch.tv/u/${data.channel}/settings/stream`;
      if (!url) return false;
      window.open(url, '_blank', 'noopener');
      return true;
    },

    async authorize_twitch() {
      return {ok: false, message: DESKTOP_ONLY};
    },

    async connect_kick() {
      return {ok: false, message: DESKTOP_ONLY};
    },

    async live_status() {
      if (!data.channel) return 'No live account connected.';
      if (data.platform === 'twitch') {
        const check = isVerified() ? `Twitch confirmed @${data.channel}. ` : irc.message ? `${irc.message} ` : '';
        return `${check}Twitch chat is read by the overlay itself in OBS. Viewer count and follower alerts need the Stream-E desktop app, or hosted widget links below.`;
      }
      return 'Add hosted widget links below for Kick chat and alerts. The built-in viewer count needs the Stream-E desktop app.';
    },

    async twitch_client_built_in() {
      return true;  // Hides the Client ID field: Twitch authorization is desktop-only for now.
    },

    find_capture_devices(options, credentials) {
      return api.run_obs('discover', options, credentials);
    },

    async run_obs(action, options, credentials) {
      if (obsBusy) return {items: [{level: 'warn', text: 'Another OBS operation is in progress.'}]};
      obsBusy = true;
      clearSceneLinks();
      try {
        options = isObject(options) ? options : {};
        credentials = isObject(credentials) ? credentials : {};
        applyOptions(options);
        if (!['diagnose', 'discover'].includes(action)) requireChannel();
        const settings = clone(data);
        const obs = window.StreamEObs;
        if (action === 'export') {
          const urls = await overlayUrls(settings);
          const count = Object.keys(urls).length;
          const items = [
            {level: 'ok', text: `${count} animated scene${count !== 1 ? 's' : ''} ready as browser-source links. Configure OBS adds them for you, or add them yourself:`},
            {level: 'ok', text: 'In OBS, add a Browser source to each scene, untick Local file, paste the scene’s link as the URL, and set the size to 1920 × 1080.'},
          ];
          for (const [scene, url] of Object.entries(urls)) {
            const reason = settings.artUrl ? 'long because it carries your custom artwork; ' : '';
            const shown = url.length <= 4000 ? url : `${url.slice(0, 90)}… (${reason}use the Copy buttons below)`;
            items.push({level: 'ok', text: `${SCENE_LABELS[scene]}: ${shown}`});
          }
          const pack = Object.hasOwn(PACKS, settings.pack) && !(settings.pack === 'signature' && !isVerified(settings)) ? settings.pack : 'original';
          const credit = packCredit(pack);
          if (credit) items.push({level: 'ok', text: `Scene artwork: ${credit}`});
          setTimeout(() => showSceneLinks(urls), 0);
          return {items, urls};
        }
        if (!obs) throw new Error('The OBS connector did not load. Reload the page and try again.');
        if (action === 'diagnose') return await obs.diagnose(settings, credentials);
        if (action === 'discover') return await obs.findCaptureDevices(settings, credentials);
        if (action === 'capture_check') return await obs.checkCapture(settings, credentials);
        const result = await obs.configure(settings, () => overlayUrls(settings), credentials, action === 'repair');
        if (PRESETS.includes(result.preset)) {
          data.preset = result.preset;
          save();
        }
        return result;
      } catch (error) {
        if (error instanceof Error && !(error instanceof TypeError) && !(error instanceof ReferenceError)) {
          return {items: [{level: 'error', text: error.message}]};
        }
        console.warn('Stream-E OBS setup error', error);
        return {items: [{level: 'error', text: 'An unexpected setup error occurred. Run OBS checks and try again.'}]};
      } finally {
        obsBusy = false;
      }
    },

    async open_pack() {
      return false;  // No overlay folder on the web; Export scenes lists the scene links instead.
    },
  };

  window.pywebview = {api};
  window.StreamEWeb = {encodeOverlayConfig, overlayUrls: () => overlayUrls(clone(data)), signatureStyle};
  startChat();
  const ready = () => window.dispatchEvent(new Event('pywebviewready'));
  if (document.readyState === 'complete') setTimeout(ready, 0);
  else window.addEventListener('load', ready, {once: true});
})();
