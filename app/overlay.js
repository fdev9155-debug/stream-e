(() => {
  'use strict';

  const stage = document.querySelector('.stage');
  const screen = document.querySelector('.screen');
  const liveScreen = document.querySelector('.live-screen');
  const artwork = document.querySelector('.art');
  const brandIcon = document.querySelector('.brand-icon');
  const viewer = document.querySelector('.viewer');
  const viewerNumber = viewer.querySelector('strong');
  const chat = document.querySelector('.chat');
  const follower = document.querySelector('.follower');
  const followerName = follower.querySelector('strong');
  const sigTag = document.querySelector('.sig-tag');
  const sigSticker = document.querySelector('.sig-sticker');
  const sigPatterns = new Set(['dots', 'stripes', 'checker', 'zigzag']);
  const preview = document.documentElement.hasAttribute('data-preview') || new URLSearchParams(location.search).has('preview');
  const sceneCopy = {
    intro: ['', 'Welcome in', '', 'Intro'],
    starting: ['', 'Starting soon', 'The stream starts in a few minutes.', 'Starting soon'],
    live: ['Live broadcast', 'Live', '', 'On air'],
    paused: ['', 'Be right back', 'Short break. Stay put.', 'On a break'],
    ending: ['', 'Stream ending', 'Thanks for watching. See you next time.', 'Offline'],
  };
  const sampleChat = [
    {id: 'demo-1', name: 'orbitcat', text: 'Love the new look ✨', color: '#ff7eb6'},
    {id: 'demo-2', name: 'afterhours', text: 'Ready when you are!', color: '#7ee0ff'},
    {id: 'demo-3', name: 'pixelpilot', text: 'That intro is so good', color: '#ffd166'},
    {id: 'demo-4', name: 'lumen_rae', text: 'first time catching you live, hi!', color: '#b69cff'},
  ];
  const widgetSlots = ['chat', 'viewers', 'follower'];
  const packs = new Set(['voxel', 'court', 'westcoast', 'vice', 'obby', 'tactical', 'drift', 'nightcore']);
  const remote = Object.fromEntries(widgetSlots.map(slot => [slot, document.querySelector(`.${slot}-remote`)]));
  const LIVE_CHAT_LINES = 6;
  const LIVE_CHAT_SECONDS = 90;
  const PANEL_CHAT_LINES = 6;
  const PANEL_CHAT_SECONDS = 15 * 60;
  const FOLLOWER_WINDOW_MS = 15_000;
  const FOLLOWER_SHOW_MS = 5000;
  const chatViews = [
    {host: chat, entries: new Map(), lines: LIVE_CHAT_LINES, seconds: LIVE_CHAT_SECONDS, scene: scene => scene === 'live'},
  ];
  let settings = {};
  let currentScene;
  let currentArt;
  let activeFeed;
  let lastFollowerId;
  let latestFollowerName = '';
  let followerLeave;
  let followerHide;
  let chimeContext;
  let signature = null;
  let sigTagName = '';

  function makeStars() {
    const sky = document.querySelector('.stars');
    for (let index = 0; index < 48; index++) {
      const star = document.createElement('i');
      star.style.setProperty('--x', `${((index * 7919 + 97) % 1009) / 10.09}%`);
      star.style.setProperty('--y', `${((index * 4447 + 307) % 1013) / 10.13}%`);
      star.style.setProperty('--size', `${index % 9 === 0 ? .24 : .12}cqw`);
      star.style.setProperty('--time', `${2.5 + index % 7}s`);
      star.style.setProperty('--delay', `${-.37 * index}s`);
      sky.append(star);
    }
  }

  function changeArtwork(customSource, packSource) {
    const source = customSource || packSource || '';
    stage.toggleAttribute('data-custom-art', Boolean(customSource));
    stage.toggleAttribute('data-pack-art', Boolean(packSource) && !customSource);
    if (source === currentArt) return;
    currentArt = source;
    artwork.hidden = !source;
    if (source) {
      stage.style.setProperty('--scene-art', `url(${JSON.stringify(source)})`);
    } else {
      stage.style.removeProperty('--scene-art');
    }
    if (source) {
      const image = new Image();
      image.alt = '';
      image.src = source;
      image.addEventListener('error', () => {
        if (currentArt === source) brandIcon.textContent = '✳';
      });
      brandIcon.replaceChildren(image);
    } else {
      brandIcon.textContent = '✳';
    }
  }

  function headlineParts(value) {
    const words = value.trim().split(/\s+/);
    if (words.length === 1) return words;
    const breakAt = words.length === 2 ? 1 : Math.ceil(words.length / 2);
    return [words.slice(0, breakAt).join(' '), words.slice(breakAt).join(' ')];
  }

  function drawScreen(sceneName) {
    const [kicker, defaultHeadline, body, status] = sceneCopy[sceneName];
    const title = settings.headlines?.[sceneName]?.trim() || defaultHeadline;
    const headline = screen.querySelector('h1');
    const parts = headlineParts(title);
    const maxLength = Math.max(...parts.map(line => [...line].length));
    headline.style.setProperty('--headline-chars', String(Math.max(1, maxLength)));
    headline.setAttribute('aria-label', title);
    // Reuse the line spans so repeated renders (preview editing) don't replay the entrance animation.
    if (headline.children.length !== parts.length) {
      headline.replaceChildren(...parts.map(() => document.createElement('span')));
    }
    parts.forEach((line, index) => setText(headline.children[index], line));
    setText(screen.querySelector('.kicker span'), kicker);
    setText(screen.querySelector('.scene-copy p'), body);
    setText(screen.querySelector('.screen-status span'), status);
    const handle = channelHandle();
    setText(screen.querySelector('.screen-foot>span'), handle ? handle.host + handle.name : '');
    const handleBox = screen.querySelector('.scene-handle');
    handleBox.hidden = sceneName !== 'ending' || !handle;
    if (handle) {
      setText(handleBox.querySelector('.handle-host'), handle.host);
      setText(handleBox.querySelector('.handle-name'), handle.name);
      const length = [...(handle.host + handle.name)].length;
      handleBox.style.setProperty('--handle-size', `${Math.min(3, 78 / Math.max(1, length))}cqw`);
    }
    const next = String(settings.nextStream || '').trim().slice(0, 40);
    const nextBox = screen.querySelector('.scene-next');
    if (nextBox) {
      nextBox.hidden = sceneName !== 'ending' || !next;
      setText(nextBox.querySelector('strong'), next);
    }
    drawTicker(title, handle, status);
    syncSceneTimer(sceneName);
  }

  function drawTicker(title, handle, status) {
    const track = screen.querySelector('.ticker-track');
    if (!track) return;
    const socials = String(settings.socials || '').trim().slice(0, 90);
    const next = currentScene === 'ending' && String(settings.nextStream || '').trim().slice(0, 40);
    const handleText = handle ? handle.host + handle.name : '';
    const sigName = signature && `@${signature.name}`;
    const sigWord = sigName && sigName.toLowerCase() !== handleText.toLowerCase() ? sigName : '';
    const words = [title, sigWord, handleText, socials, next ? `Next stream ${next}` : '', status].filter(Boolean);
    const run = words.join('  ★  ') + '  ★  ';
    // Two identical halves so a -50% translate loops seamlessly.
    const text = run.repeat(4);
    if (track.dataset.text !== text) {
      track.dataset.text = text;
      const half = () => { const span = document.createElement('span'); span.textContent = text; return span; };
      track.replaceChildren(half(), half());
    }
  }

  // Signature pack: only for verified streamers, and only when every field checks out; anything off falls back to the normal look.
  function readSignature(value) {
    if (value?.pack !== 'signature' || value.verified !== true) return null;
    const sig = value.signature;
    if (!sig || typeof sig !== 'object' || Array.isArray(sig)) return null;
    const hex = /^#[0-9a-f]{6}$/i;
    const name = typeof sig.name === 'string' ? sig.name.trim().replace(/^@+/, '') : '';
    if (!name || [...name].length > 25 || [...name].some(char => { const code = char.codePointAt(0); return code < 32 || (code >= 127 && code < 160) || code === 0x2028 || code === 0x2029; })) return null;
    if (typeof sig.accent !== 'string' || !hex.test(sig.accent)) return null;
    if (typeof sig.accent2 !== 'string' || !hex.test(sig.accent2)) return null;
    if (typeof sig.pattern !== 'string' || !sigPatterns.has(sig.pattern)) return null;
    if (typeof sig.tilt !== 'number' || !Number.isFinite(sig.tilt)) return null;
    return {name, accent: sig.accent, accent2: sig.accent2, pattern: sig.pattern, tilt: Math.min(8, Math.max(-8, sig.tilt))};
  }

  function drawSignatureTag(name) {
    if (name === sigTagName) return;
    sigTagName = name;
    if (!name) {
      sigTag.replaceChildren();
      return;
    }
    // Each row holds two identical halves so the slow drift (translate -50%) loops seamlessly.
    const repeats = Math.max(2, Math.ceil(30 / ([...name].length + 2)));
    const half = `${name}  `.repeat(repeats);
    sigTag.replaceChildren(...[0, 1, 2].map(() => {
      const row = document.createElement('span');
      row.textContent = half + half;
      return row;
    }));
  }

  function applySignature(sig) {
    if (!sig && stage.hasAttribute('data-signature')) {
      // Drop the "@name" ticker text too; drawScreen rebuilds the ticker whenever a scene card is shown.
      const track = screen.querySelector('.ticker-track');
      if (track) {
        track.replaceChildren();
        delete track.dataset.text;
      }
    }
    stage.toggleAttribute('data-signature', Boolean(sig));
    if (sig) {
      stage.dataset.sigPattern = sig.pattern;
      stage.style.setProperty('--sig-a', sig.accent);
      stage.style.setProperty('--sig-b', sig.accent2);
      stage.style.setProperty('--sig-tilt', `${sig.tilt}deg`);
      stage.style.setProperty('--accent', sig.accent);
      chat.dataset.title = `@${sig.name}`;
    } else {
      delete stage.dataset.sigPattern;
      ['--sig-a', '--sig-b', '--sig-tilt'].forEach(property => stage.style.removeProperty(property));
      delete chat.dataset.title;
    }
    drawSignatureTag(sig ? sig.name : '');
    setText(sigSticker.querySelector('strong'), sig ? `@${sig.name}` : '');
    if (sig) sigSticker.style.setProperty('--sig-chars', String([...sig.name].length + 1));
    else sigSticker.style.removeProperty('--sig-chars');
    sigSticker.hidden = !sig;
  }

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function channelHandle() {
    const name = String(settings.channel || '').trim().replace(/^@+/, '');
    if (!name) return null;
    const host = {twitch: 'twitch.tv/', kick: 'kick.com/'}[String(settings.platform || '').toLowerCase()];
    return {host: host || '@', name};
  }

  // Scene timers: "Starting soon" countdown and "Be right back" elapsed clock.
  const sceneTimer = {key: '', kind: '', total: 0, startedAt: 0, interval: 0};

  function countdownSeconds() {
    const raw = settings.countdownMinutes;
    const minutes = raw === undefined || raw === null || raw === '' ? 5 : Number(raw);
    return Number.isFinite(minutes) && minutes > 0 ? Math.round(Math.min(minutes, 599) * 60) : 0;
  }

  function formatClock(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  }

  // Restarts only when the timer kind/length changes (scene switch or new countdownMinutes), never on a plain re-render.
  function syncSceneTimer(sceneName) {
    const total = sceneName === 'starting' ? countdownSeconds() : 0;
    const kind = total ? 'countdown' : sceneName === 'paused' ? 'away' : '';
    const key = kind && `${kind}:${total}`;
    if (key !== sceneTimer.key) {
      clearInterval(sceneTimer.interval);
      Object.assign(sceneTimer, {key, kind, total, startedAt: Date.now(), interval: kind ? setInterval(tickSceneTimer, 250) : 0});
    }
    tickSceneTimer();
  }

  function tickSceneTimer() {
    const box = screen.querySelector('.scene-timer');
    const {kind, total} = sceneTimer;
    box.hidden = !kind;
    if (!kind) return;
    const elapsed = (Date.now() - sceneTimer.startedAt) / 1000;
    const done = kind === 'countdown' && elapsed >= total;
    const [label, value, note] = kind === 'away'
      ? ['Gone for', formatClock(elapsed), '']
      : done ? ['', 'Any second', ''] : ['Live in', formatClock(Math.ceil(total - elapsed)), ''];
    box.dataset.kind = kind;
    box.classList.toggle('is-done', done);
    setText(box.querySelector('.timer-label'), label);
    setText(box.querySelector('.timer-value'), value);
    setText(box.querySelector('.timer-note'), note);
    const bar = box.querySelector('.timer-bar');
    bar.hidden = kind !== 'countdown';
    if (kind === 'countdown') bar.firstElementChild.style.setProperty('--progress', Math.min(1, elapsed / total).toFixed(4));
    if (done && sceneTimer.interval) {
      clearInterval(sceneTimer.interval);
      sceneTimer.interval = 0;
    }
  }

  function widgetUrl(slot) {
    const locationString = settings.widgetUrls?.[slot];
    if (!locationString || preview || !settings.widgets?.[slot]) return '';
    try {
      const parsed = new URL(locationString);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
    } catch {
      return '';
    }
  }

  function builtInWidget(slot) {
    return (settings.widgets?.[slot] ?? true) && !widgetUrl(slot);
  }

  function updateRemoteWidgets() {
    for (const slot of widgetSlots) {
      const host = remote[slot];
      const url = currentScene === 'live' ? widgetUrl(slot) : '';
      if (url && host.firstElementChild?.src !== url) {
        const frame = document.createElement('iframe');
        frame.title = `${slot} widget`;
        frame.src = url;
        frame.referrerPolicy = 'no-referrer';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        host.replaceChildren(frame);
      } else if (!url && host.firstElementChild) {
        host.replaceChildren();
      }
      host.hidden = !url;
    }
  }

  function drawViewers(value) {
    const known = typeof value === 'number' && Number.isFinite(value) && value >= 0;
    viewer.hidden = !builtInWidget('viewers') || !known;
    if (viewer.hidden) return;
    const formatted = new Intl.NumberFormat().format(Math.floor(value));
    if (viewerNumber.textContent !== formatted) {
      viewerNumber.textContent = formatted;
      viewerNumber.classList.remove('bump');
      void viewerNumber.offsetWidth;
      viewerNumber.classList.add('bump');
    }
  }

  function panelView() {
    // The scene cards (starting / paused / ending) carry a chat panel so waiting viewers see chat too.
    const host = document.querySelector('.screen-chat');
    if (!host) return null;
    if (chatViews[1]?.host !== host) {
      chatViews[1] = {host, entries: new Map(), lines: PANEL_CHAT_LINES, seconds: PANEL_CHAT_SECONDS,
        scene: scene => scene === 'starting' || scene === 'paused' || scene === 'ending'};
    }
    return chatViews[1];
  }

  function safeColor(value) {
    return /^#[0-9a-f]{6}$/i.test(value || '') ? value : '';
  }

  function drawChatInto(view, messages) {
    const now = Date.now();
    const active = view.scene(currentScene) && builtInWidget('chat');
    const visible = active && Array.isArray(messages)
      ? messages.filter(message => message?.id && message.name && message.text
          && (preview || !message.at || now - message.at < view.seconds * 1000)).slice(-view.lines)
      : [];
    const currentIds = new Set(visible.map(message => String(message.id)));
    for (const [id, article] of view.entries) {
      if (!currentIds.has(id)) {
        article.remove();
        view.entries.delete(id);
      }
    }
    for (const message of visible) {
      const id = String(message.id);
      if (view.entries.has(id)) continue;
      const article = document.createElement('article');
      const name = document.createElement('strong');
      const text = document.createElement('span');
      name.textContent = String(message.name).slice(0, 35);
      const color = safeColor(message.color);
      if (color) name.style.setProperty('--name-color', color);
      text.textContent = String(message.text).slice(0, 160);
      article.append(name, text);
      view.host.append(article);
      view.entries.set(id, article);
    }
    const box = view.host.closest('.screen-panel') || view.host;
    if (box === view.host) {
      view.host.hidden = !visible.length;
    } else {
      // The panel stays up on scene cards while chat is enabled, even before anyone talks.
      box.hidden = !active || (!preview && !activeFeed);
      box.toggleAttribute('data-empty', !visible.length);
    }
  }

  function drawChat(messages) {
    panelView();
    for (const view of chatViews) drawChatInto(view, messages);
  }

  function drawLatestFollower(name) {
    const latest = document.querySelector('.screen-latest');
    if (!latest) return;
    const label = latest.querySelector('strong');
    const show = Boolean(name) && builtInWidget('follower') && currentScene !== 'live';
    if (label && show) label.textContent = String(name).slice(0, 35);
    latest.hidden = !show;
  }

  function hideFollower() {
    clearTimeout(followerLeave);
    clearTimeout(followerHide);
    follower.hidden = true;
    follower.classList.remove('fading');
  }

  function chime() {
    // A short two-note chime synthesized locally (no audio files). OBS mixes browser audio
    // only when "Control audio via OBS" is enabled on the source; otherwise it plays to desktop audio.
    try {
      chimeContext ||= new AudioContext();
      const now = chimeContext.currentTime;
      [[880, 0], [1318.5, .12]].forEach(([frequency, offset]) => {
        const tone = chimeContext.createOscillator();
        const gain = chimeContext.createGain();
        tone.type = 'sine';
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, now + offset + .02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + .55);
        tone.connect(gain).connect(chimeContext.destination);
        tone.start(now + offset);
        tone.stop(now + offset + .6);
      });
    } catch { /* Audio is optional. */ }
  }

  function showFollower(name) {
    if (currentScene !== 'live' || !builtInWidget('follower')) return;
    hideFollower();
    followerName.textContent = String(name).slice(0, 60);
    follower.hidden = false;
    follower.getAnimations({subtree: true}).forEach(animation => { animation.currentTime = 0; });
    if (!preview && settings.alertSound !== false) chime();
    followerLeave = setTimeout(() => follower.classList.add('fading'), FOLLOWER_SHOW_MS - 450);
    followerHide = setTimeout(hideFollower, FOLLOWER_SHOW_MS);
  }

  function clearFeedDisplay() {
    drawViewers(null);
    drawChat([]);
    drawLatestFollower('');
    hideFollower();
  }

  // --- Web mode: read-only anonymous Twitch chat straight from the overlay page -----------
  // Mirrors live.py (parse_irc / _twitch_irc_line) so the hosted overlay needs no desktop app.

  const TWITCH_IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';
  const IRC_CHAT_LIMIT = 30;
  const IRC_IDLE_MS = 330_000;
  const IRC_REDRAW_MS = 2000;
  const IRC_TAG_ESCAPES = new Map([[':', ';'], ['s', ' '], ['\\', '\\'], ['r', '\r'], ['n', '\n']]);

  function twitchIrcChannel() {
    if (preview || settings.liveSource !== 'twitch-irc' || settings.platform !== 'twitch') return '';
    const channel = String(settings.channel || '').trim().replace(/^@+/, '').toLowerCase();
    return /^[a-z0-9_]{1,25}$/.test(channel) ? channel : '';
  }

  function parseIrc(line) {
    const tags = {};
    if (line.startsWith('@')) {
      const space = line.indexOf(' ');
      const raw = space < 0 ? line.slice(1) : line.slice(1, space);
      line = space < 0 ? '' : line.slice(space + 1);
      for (const item of raw.split(';')) {
        const equals = item.indexOf('=');
        const key = equals < 0 ? item : item.slice(0, equals);
        const value = equals < 0 ? '' : item.slice(equals + 1);
        let out = '';
        for (let index = 0; index < value.length; index++) {
          const char = value[index];
          if (char === '\\' && index + 1 < value.length) {
            const next = value[index + 1];
            out += IRC_TAG_ESCAPES.has(next) ? IRC_TAG_ESCAPES.get(next) : next;
            index++;
            continue;
          }
          out += char;
        }
        tags[key] = out;
      }
    }
    if (line.startsWith(':')) {
      const space = line.indexOf(' ');
      line = space < 0 ? '' : line.slice(space + 1);
    }
    const split = line.indexOf(' :');
    const trailing = split < 0 ? '' : line.slice(split + 2);
    const parts = (split < 0 ? line : line.slice(0, split)).split(/\s+/).filter(Boolean);
    return {tags, command: parts[0] || '', channel: parts[1] || '', trailing};
  }

  function clip(value, length) {
    return [...value].slice(0, length).join('');
  }

  // Returns true when the message list changed, 'reconnect' when Twitch asks us to reconnect.
  function handleIrcLine(feed, socket, line) {
    const {tags, command, trailing} = parseIrc(line);
    let text = trailing;
    if (command === 'PING') {
      socket.send(`PONG :${text || 'tmi.twitch.tv'}`);
    } else if (command === 'RECONNECT') {
      return 'reconnect';
    } else if (command === 'PRIVMSG') {
      const name = tags['display-name'] || line.split('!')[0].replace(/^[:@]+/, '').split(' ').pop();
      if (text.startsWith('\x01ACTION ') && text.endsWith('\x01')) text = text.slice(8, -1);
      feed.messages.push({
        id: tags.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        user: tags['user-id'] || name,
        name: clip(name, 35),
        text: clip(text, 500),
        color: safeColor(tags.color),
        at: Date.now(),
      });
      if (feed.messages.length > IRC_CHAT_LIMIT) feed.messages.splice(0, feed.messages.length - IRC_CHAT_LIMIT);
      return true;
    } else if (command === 'CLEARCHAT') {
      const target = tags['target-user-id'];
      feed.messages = target ? feed.messages.filter(message => message.user !== target) : [];
      return true;
    } else if (command === 'CLEARMSG') {
      const gone = tags['target-msg-id'];
      feed.messages = feed.messages.filter(message => message.id !== gone);
      return true;
    }
    return false;
  }

  function startTwitchChat(channel) {
    const feed = {key: `twitch-irc:${channel}`, irc: true, channel, messages: [], socket: null,
      delay: 2000, retry: 0, idle: 0, redraw: 0, closed: false};
    // Re-filter regularly so messages age out of the live chat box even when chat goes quiet.
    feed.redraw = setInterval(() => { if (feed === activeFeed) drawChat(feed.messages); }, IRC_REDRAW_MS);
    connectTwitchChat(feed);
    return feed;
  }

  function connectTwitchChat(feed) {
    if (feed.closed) return;
    let socket;
    try {
      socket = new WebSocket(TWITCH_IRC_URL);
    } catch {
      scheduleTwitchReconnect(feed);
      return;
    }
    feed.socket = socket;
    const alive = () => !feed.closed && feed.socket === socket;
    const watchIdle = () => {
      clearTimeout(feed.idle);
      feed.idle = setTimeout(() => { if (alive()) dropTwitchSocket(feed); }, IRC_IDLE_MS);
    };
    socket.addEventListener('open', () => {
      if (!alive()) return;
      socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      socket.send('PASS SCHMOOPIIE');
      socket.send(`NICK justinfan${10000 + Math.floor(Math.random() * 90000)}`);
      socket.send(`JOIN #${feed.channel}`);
    });
    socket.addEventListener('message', event => {
      if (!alive()) return;
      watchIdle();
      feed.delay = 2000;
      let changed = false;
      for (const line of String(event.data).split('\r\n')) {
        if (!line) continue;
        const result = handleIrcLine(feed, socket, line);
        if (result === 'reconnect') {
          dropTwitchSocket(feed);
          break;
        }
        changed ||= result;
      }
      if (changed && feed === activeFeed) drawChat(feed.messages);
    });
    const lost = () => { if (alive()) dropTwitchSocket(feed); };
    socket.addEventListener('close', lost);
    socket.addEventListener('error', lost);
    watchIdle();
  }

  function dropTwitchSocket(feed) {
    const socket = feed.socket;
    feed.socket = null;
    clearTimeout(feed.idle);
    try { socket?.close(); } catch { /* Already closed. */ }
    scheduleTwitchReconnect(feed);
  }

  function scheduleTwitchReconnect(feed) {
    if (feed.closed) return;
    clearTimeout(feed.retry);
    feed.retry = setTimeout(() => connectTwitchChat(feed), feed.delay);
    feed.delay = Math.min(feed.delay * 2, 30_000);
  }

  function stopFeed(feed) {
    if (!feed) return;
    clearTimeout(feed.timer);
    if (!feed.irc) return;
    feed.closed = true;
    clearTimeout(feed.retry);
    clearTimeout(feed.idle);
    clearInterval(feed.redraw);
    const socket = feed.socket;
    feed.socket = null;
    try { socket?.close(); } catch { /* Already closed. */ }
  }

  async function pollFeed(feed) {
    if (feed !== activeFeed) return;
    try {
      const response = await fetch(feed.url, {cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(3500)});
      if (!response.ok) throw new Error('Widget data unavailable');
      const state = await response.json();
      if (feed !== activeFeed) return;
      if (!Number.isFinite(state.updatedAt) || Date.now() - state.updatedAt > 8000) {
        clearFeedDisplay();
        return;
      }
      drawViewers(currentScene === 'live' ? state.viewers : null);
      drawChat(state.chat);
      const item = state.follower;
      if (item?.name) latestFollowerName = String(item.name);
      drawLatestFollower(latestFollowerName);
      if (item?.id && item?.name && item.id !== lastFollowerId) {
        const fresh = !item.at || Date.now() - item.at < FOLLOWER_WINDOW_MS;
        lastFollowerId = item.id;
        if (fresh) showFollower(item.name);
      }
    } catch {
      if (feed === activeFeed) clearFeedDisplay();
    } finally {
      if (feed === activeFeed) feed.timer = setTimeout(() => pollFeed(feed), 2250);
    }
  }

  function refreshFeed() {
    const wantsFeed = currentScene === 'live' ? widgetSlots.some(builtInWidget)
      : currentScene !== 'intro' && (builtInWidget('chat') || builtInWidget('follower'));
    // Web mode reads Twitch chat directly; otherwise the desktop app's events.json is polled.
    const ircChannel = wantsFeed ? twitchIrcChannel() : '';
    const url = wantsFeed && !preview && !ircChannel ? settings.eventsUrl || '' : '';
    const key = ircChannel ? `twitch-irc:${ircChannel}` : url;
    if ((activeFeed ? activeFeed.key : '') !== key) {
      stopFeed(activeFeed);
      activeFeed = ircChannel ? startTwitchChat(ircChannel) : url ? {key: url, url, timer: null} : null;
      if (activeFeed?.url) pollFeed(activeFeed);
    }
    if (preview) {
      drawViewers(currentScene === 'live' ? 124 : null);
      drawChat(sampleChat);
      drawLatestFollower(currentScene === 'live' ? '' : 'orbitcat');
      if (!builtInWidget('follower') || currentScene !== 'live') hideFollower();
    } else if (!activeFeed) {
      clearFeedDisplay();
    } else if (activeFeed.irc) {
      // Chat only: viewers and follower alerts stay hidden (hosted widget URLs still work).
      drawChat(activeFeed.messages);
      drawViewers(null);
      hideFollower();
      drawLatestFollower('');
    } else {
      // Scene switched on an existing feed: re-filter what is already on screen right away.
      drawChat([]);
      if (currentScene !== 'live') { drawViewers(null); hideFollower(); }
      drawLatestFollower(latestFollowerName);
    }
  }

  function renderOverlay(nextSettings = {}, scene = 'starting', options = {}) {
    settings = nextSettings;
    const nextScene = Object.hasOwn(sceneCopy, scene) ? scene : 'starting';
    const sceneChanged = nextScene !== currentScene;
    currentScene = nextScene;
    stage.dataset.scene = nextScene;
    stage.dataset.pack = packs.has(settings.pack) ? settings.pack : 'original';
    stage.toggleAttribute('data-themed', stage.dataset.pack !== 'original');
    stage.dataset.theme = settings.theme || settings.packStyle?.theme || 'signal';
    stage.dataset.motion = settings.motion || 'flow';
    stage.dataset.decor = settings.decor || 'orbit';
    stage.toggleAttribute('data-paused', Boolean(options.paused));
    stage.toggleAttribute('data-preview', preview);
    const accent = settings.accent || settings.packStyle?.accent;
    if (/^#[0-9a-f]{6}$/i.test(accent || '')) {
      stage.style.setProperty('--accent', accent);
    } else {
      stage.style.removeProperty('--accent');
    }
    signature = readSignature(settings);
    applySignature(signature);
    const label = settings.brandName?.trim() || settings.channel || '';
    document.querySelectorAll('.brand-text').forEach(element => { element.textContent = label; });
    changeArtwork(settings.artUrl, stage.dataset.pack === 'original' ? '' : settings.packArt);
    screen.hidden = nextScene === 'live';
    liveScreen.hidden = nextScene !== 'live';
    if (!screen.hidden) drawScreen(nextScene); else syncSceneTimer('');
    if (sceneChanged) {
      (screen.hidden ? liveScreen : screen).getAnimations({subtree: true}).forEach(animation => {
        if (animation.effect?.getTiming().iterations === 1) animation.currentTime = 0;
      });
    }
    updateRemoteWidgets();
    refreshFeed();
  }

  // --- Config in the URL hash (hosted / web mode): #cfg=<base64url of UTF-8 JSON {settings, scene}> ---

  function encodeOverlayConfig(config) {
    const bytes = new TextEncoder().encode(JSON.stringify(config));
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeOverlayConfig(value) {
    try {
      let text = String(value || '').trim();
      try { text = decodeURIComponent(text); } catch { /* Keep it as is. */ }
      text = text.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      if (!text || /[^A-Za-z0-9+/=]/.test(text)) return null;
      text = text.replace(/=+$/, '');
      const binary = atob(text + '='.repeat((4 - text.length % 4) % 4));
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      const config = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
      const settingsValue = config.settings;
      return {
        settings: settingsValue && typeof settingsValue === 'object' && !Array.isArray(settingsValue) ? settingsValue : {},
        scene: typeof config.scene === 'string' ? config.scene : 'starting',
      };
    } catch {
      return null;
    }
  }

  function hashConfig() {
    const match = /(?:^#|&)cfg=([^&]*)/.exec(location.hash || '');
    return match ? decodeOverlayConfig(match[1]) : null;
  }

  function initialConfig() {
    if (preview) return null;
    return window.STREAME_OVERLAY || hashConfig();
  }

  window.renderOverlay = renderOverlay;
  window.encodeOverlayConfig = encodeOverlayConfig;
  window.decodeOverlayConfig = decodeOverlayConfig;
  window.testAlert = () => { if (preview) showFollower('orbitcat'); };
  makeStars();
  const initial = initialConfig();
  renderOverlay(initial?.settings, initial?.scene);
  if (!preview && !window.STREAME_OVERLAY) {
    window.addEventListener('hashchange', () => {
      const next = hashConfig();
      renderOverlay(next?.settings, next?.scene);
    });
  }
})();
