'use strict';

const scenes = {
  intro: ['Intro', 'Welcome in', 'Opener'], starting: ['Starting soon', 'Starting soon', 'Standby'],
  live: ['Live', 'Live now', 'On air'], paused: ['Paused', 'Be right back', 'Intermission'],
  ending: ['Ending', 'Thanks for watching', 'Sign-off'],
};
const themes = {
  signal: ['#baff83', '#171b3c', '#424287'], ember: ['#ffba84', '#311626', '#a74850'],
  tide: ['#85ffdf', '#14273d', '#176782'],
};
const $ = (id) => document.getElementById(id);
const all = (selector) => Array.from(document.querySelectorAll(selector));
const packs = {
  original: {name: 'Stream-E Original', category: 'Signature', description: 'A space-inspired look for any stream.', accent: '#baff83', theme: 'signal'},
  ...window.STREAME_PACKS,
};
const packArt = new Map(), packRequests = new Map(), packTiles = new Map();
let state = {
  theme: 'signal', pack: 'original', accent: '#baff83', motion: 'flow', decor: 'orbit', brandName: '',
  channel: '', platform: '', headlines: {}, widgets: {chat: true, viewers: true, follower: true}, widgetUrls: {},
};
let scene = 'starting', page = 'studio', pendingPlatform = '', paused = false;
let api, saveTimer, toastTimer, busy = false;
let wizardStep = 0, wizardBusy = false, wizardCaptureEdited = false;
const captureFields = {
  'capture-device': 'Auto · when one capture card is recognized',
  'capture-audio-device': 'Embedded capture card audio',
  'mic-device': 'Windows default microphone',
};
const obsButtons = ['apply', 'export', 'diagnose', 'repair', 'top-action', 'find-capture', 'capture-check'];
const captureHelp = 'Play game sound, move in the game, and speak during the check.';

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const box = $('toast');
  box.textContent = message;
  box.classList.toggle('toast-error', error);
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; }, error ? 7500 : 3600);
}

function failure(error) {
  const msg = typeof error?.message === 'string' ? error.message : 'The operation could not be completed.';
  toast(msg, true);
}

function showPage(next) {
  page = next;
  all('.page').forEach((el) => { el.hidden = el.id !== `page-${next}`; });
  all('.nav').forEach((el) => {
    el.classList.toggle('active', el.dataset.page === next);
    if (el.dataset.page === next) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  $('crumb').textContent = {studio: 'Overlay studio', channel: 'Channel setup', obs: 'OBS & diagnostics'}[next];
  window.scrollTo(0, 0);
  if (next === 'studio') render();
}

function makeSceneButtons() {
  Object.entries(scenes).forEach(([key, [label, headline, stage]]) => {
    const button = document.createElement('button');
    button.className = 'scene';
    button.dataset.scene = key;
    button.setAttribute('aria-label', `Preview ${label}`);
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    const status = document.createElement('small');
    status.className = 'scene-stage';
    status.textContent = stage;
    const text = document.createElement('strong');
    text.textContent = headline;
    thumb.append(status, text);
    const caption = document.createElement('small');
    caption.className = 'scene-caption';
    caption.textContent = label;
    button.append(thumb, caption);
    button.addEventListener('click', () => selectScene(key));
    $('scenes').append(button);
  });
}

function activePack() {
  if (state.pack === 'signature' && !state.verified) return 'original';
  return Object.hasOwn(packs, state.pack) ? state.pack : 'original';
}

function packLocked(id) {
  return Boolean(packs[id]?.verifiedOnly) && !state.verified;
}

function refreshSignatureTile() {
  const tile = packTiles.get('signature');
  if (!tile) return;
  const locked = packLocked('signature');
  tile.button.classList.toggle('locked', locked);
  tile.button.title = locked ? 'Save your Twitch channel. This unlocks when Twitch confirms it.' : '';
  tile.visual.style.setProperty('--pack-accent', state.signature?.accent || packs.signature.accent);
  tile.visual.querySelector('strong').textContent = state.verified && state.channel ? `Made for @${state.channel}` : packs.signature.name;
}

async function checkVerification() {
  if (typeof api?.verification !== 'function') return;
  try {
    const result = await api.verification();
    const verified = Boolean(result?.verified);
    if (verified === Boolean(state.verified) && result?.channel === state.channel) return;
    const unlocked = verified && !state.verified && result?.channel === state.channel;
    state.verified = verified;
    state.signature = result?.signature || null;
    populateChannel();
    refreshSignatureTile();
    render();
    if (unlocked) toast(`Twitch confirmed @${state.channel}. You're verified, and your Signature pack is unlocked.`);
  } catch { /* Next check retries. */ }
}

function imageLayer(source) {
  return source ? `url(${JSON.stringify(source)})` : 'none';
}

function loadPackArt(id) {
  if (packArt.has(id) || packRequests.has(id) || typeof api?.get_pack_art !== 'function') return;
  const request = api.get_pack_art(id).then((source) => {
    const image = typeof source === 'string' && /^data:image\/(png|jpeg|webp);base64,/i.test(source) ? source : '';
    packArt.set(id, image);
    packTiles.get(id)?.visual.style.setProperty('--pack-image', imageLayer(image));
    if (activePack() === id) render();
  }).catch(() => {}).finally(() => packRequests.delete(id));
  packRequests.set(id, request);
}

function makePackTiles() {
  for (const [id, pack] of Object.entries(packs)) {
    const tile = document.createElement('article');
    tile.className = 'pack-tile';
    const button = document.createElement('button');
    button.className = 'pack-tile-button';
    button.type = 'button';
    button.dataset.pack = id;
    const visual = document.createElement('span');
    visual.className = 'pack-visual';
    visual.style.setProperty('--pack-accent', pack.accent);
    visual.style.setProperty('--pack-image', imageLayer(packArt.get(id)));
    const category = document.createElement('span');
    category.className = 'pack-category';
    category.textContent = pack.category;
    const name = document.createElement('strong');
    name.textContent = pack.name;
    visual.append(category, name);
    const description = document.createElement('span');
    description.className = 'pack-description';
    description.textContent = pack.description;
    button.append(visual, description);
    button.addEventListener('click', () => selectPack(id));
    tile.append(button);
    if (pack.reference) {
      const reference = document.createElement('button');
      reference.type = 'button';
      reference.className = 'link-button pack-reference';
      reference.textContent = 'View reference ↗';
      reference.setAttribute('aria-label', `View ${pack.name} reference`);
      reference.addEventListener('click', () => api?.open_pack_reference(id));
      tile.append(reference);
    }
    packTiles.set(id, {button, visual});
    $('pack-grid').append(tile);
  }
  refreshSignatureTile();
}

function openPackPicker() {
  const active = activePack();
  for (const [id, {button}] of packTiles) {
    button.setAttribute('aria-pressed', id === active);
    loadPackArt(id);
  }
  $('pack-picker').showModal();
  packTiles.get(active)?.button.focus({preventScroll: true});
}

function selectPack(id) {
  if (packLocked(id)) {
    toast(state.platform === 'twitch' && state.channel
      ? `Waiting for Twitch to confirm @${state.channel}. Signature unlocks as soon as it does.`
      : 'Save your Twitch channel first. Signature unlocks once Twitch confirms it.', true);
    return;
  }
  const {name, theme} = packs[id];
  const accent = id === 'signature' && state.signature ? state.signature.accent : packs[id].accent;
  $('pack-picker').close();
  if (activePack() === id) return;
  state.pack = id;
  state.theme = theme;
  state.accent = accent;
  populateStyle();
  styleChanged();
  toast(`${name} applied to your scenes.`);
}

function render() {
  const id = activePack();
  const pack = packs[id];
  const art = packArt.get(id) || '';
  loadPackArt(id);
  const frame = $('preview').contentWindow;
  if (typeof frame?.renderOverlay === 'function') frame.renderOverlay({...state, pack: id, packStyle: pack, packArt: art}, scene, {paused});
  $('current-scene').textContent = scenes[scene][0];
  $('preview-note').textContent = scene === 'live' ? 'Sample widget data' : '16:9 · OBS browser source';
  const [, base, glow] = themes[state.theme];
  $('current-pack').textContent = pack.name;
  $('current-pack-thumb').style.setProperty('--pack-accent', state.accent);
  $('current-pack-thumb').style.setProperty('--pack-image', imageLayer(state.artUrl || art));
  $('scenes').style.setProperty('--thumb-base', base);
  $('scenes').style.setProperty('--thumb-glow', glow);
  $('scenes').style.setProperty('--thumb-accent', state.accent);
  $('scenes').style.setProperty('--pack-image', imageLayer(state.artUrl || art));
  $('scenes').toggleAttribute('data-artwork', Boolean(state.artUrl || art));
  all('.scene').forEach((el) => {
    const selected = el.dataset.scene === scene;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-pressed', selected);
    el.querySelector('strong').textContent = state.headlines[el.dataset.scene] || scenes[el.dataset.scene][1];
    const off = el.dataset.scene !== 'live' && !cardOn(el.dataset.scene);
    el.classList.toggle('card-off', off);
    el.title = off ? 'Switched off: this card won’t be added to OBS' : '';
  });
}

function cardOn(id) {
  return state.sceneCards?.[id] !== false;
}

function selectScene(key) {
  scene = key;
  $('scene-text').value = state.headlines[scene] || '';
  $('scene-text').placeholder = scenes[scene][1];
  render();
}

function populateStyle() {
  $('brand-name').value = state.brandName || '';
  $('brand-name').placeholder = state.channel ? `@${state.channel}` : 'Your channel name';
  $('accent').value = state.accent;
  $('hex').textContent = state.accent;
  $('motion').value = state.motion;
  $('decor').value = state.decor;
  $('countdown').value = String(state.countdownMinutes ?? 5);
  $('alert-sound').value = state.alertSound === false ? 'off' : 'on';
  $('socials').value = state.socials || '';
  $('next-stream').value = state.nextStream || '';
  $('art-row').hidden = !state.artName;
  $('art-name').textContent = state.artName || '';
  all('[data-theme]').forEach((el) => {
    const selected = el.dataset.theme === state.theme;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-pressed', selected);
  });
  all('[data-widget]').forEach((el) => { el.checked = state.widgets[el.dataset.widget]; });
  all('[data-card]').forEach((el) => { el.checked = cardOn(el.dataset.card); });
  selectScene(scene);
}

function platformFields() {
  all('[data-platform]').forEach((el) => {
    const selected = el.dataset.platform === pendingPlatform;
    el.classList.toggle('active', selected);
    el.setAttribute('aria-pressed', selected);
  });
  $('kick-server-row').hidden = pendingPlatform !== 'kick';
  $('twitch-link').hidden = pendingPlatform === 'kick';
  $('kick-link').hidden = pendingPlatform !== 'kick';
  $('widget-help').textContent = pendingPlatform === 'kick'
    ? 'Connect viewer count with a Kick API token. Add hosted browser widget links for Kick chat and alerts.'
    : 'Twitch chat works automatically while Stream-E is open. Authorize Twitch to add the viewer count and follower alerts, or use hosted browser widget links.';
}

async function applyTwitchClientMode() {
  let builtIn = false;
  try { builtIn = Boolean(await api?.twitch_client_built_in()); } catch { /* Older backend: keep the manual field. */ }
  const field = $('twitch-client').closest('div');
  field.hidden = builtIn;
  $('developer-link').hidden = builtIn;
}

function populateChannel() {
  pendingPlatform = state.platform;
  $('channel').value = state.channel || '';
  $('workspace-name').textContent = state.channel ? `@${state.channel}` : 'Your workspace';
  $('workspace-platform').textContent = {twitch: 'Twitch channel', kick: 'Kick channel'}[state.platform] || 'Add a stream channel';
  $('verified-badge').hidden = !state.verified;
  refreshSignatureTile();
  $('avatar').textContent = state.channel ? state.channel[0].toUpperCase() : '✳';
  document.querySelector('.nav-dot').hidden = Boolean(state.channel);
  $('watch-channel').hidden = !state.channel;
  $('twitch-inspector').hidden = !state.channel || state.platform !== 'twitch';
  all('[data-url]').forEach((el) => { el.value = state.widgetUrls[el.dataset.url] || ''; });
  platformFields();
}

function populateObs() {
  $('preset').value = state.preset || 'balanced';
  $('low-delay').checked = state.low_delay !== false;
  $('port').value = state.obs_port ?? '';
  $('obs-path').value = state.obs_path || '';
  populateCapture();
}

function populateCapture() {
  $('capture').value = state.capture || 'game';
  $('mic').checked = state.mic !== false;
  setDeviceOptions('capture-device', [], state.capture_device || '');
  setDeviceOptions('capture-audio-device', [], state.capture_audio_device || '');
  setDeviceOptions('mic-device', [], state.mic_device || '');
  $('capture-discovery').textContent = 'Connect and power your capture card before searching.';
  showCaptureFields();
}

function setDeviceOptions(id, devices, selected = $(id).value, discovered = false) {
  const select = $(id);
  const options = [new Option(captureFields[id], '')];
  const values = new Set();
  for (const device of devices) {
    if (!device?.id || values.has(device.id)) continue;
    values.add(device.id);
    options.push(new Option(device.name, device.id));
  }
  if (selected && !values.has(selected)) {
    options.push(new Option(discovered ? 'Saved device · not detected' : 'Saved device · search to identify', selected));
  }
  select.replaceChildren(...options);
  select.value = selected || '';
}

function showCaptureFields() {
  const useCard = $('capture').value === 'card';
  $('capture-card-fields').hidden = !useCard;
  $('capture-mic-fields').hidden = !useCard || !$('mic').checked;
}

function setObsBusy(active) {
  busy = active;
  for (const id of [...obsButtons, 'capture', 'mic', ...Object.keys(captureFields)]) $(id).disabled = active;
  $('report').setAttribute('aria-busy', active);
}

function updateCaptureDevices(result) {
  const {devices, audioDevices, microphones, selectedDevice} = result;
  if (!Array.isArray(devices) || result.connected === false || result.items?.some(({level}) => level === 'error')) {
    $('capture-discovery').textContent = 'Device search could not finish. See the setup report.';
    return;
  }
  setDeviceOptions('capture-device', devices, $('capture-device').value || selectedDevice || '', true);
  if (Array.isArray(audioDevices)) setDeviceOptions('capture-audio-device', audioDevices, $('capture-audio-device').value, true);
  if (Array.isArray(microphones)) setDeviceOptions('mic-device', microphones, $('mic-device').value, true);
  $('capture-discovery').textContent = devices.length
    ? 'Choose your card from the video devices found by OBS.'
    : 'OBS found no video devices. Check the card’s power, connection, and driver, then search again.';
}

function styleFields() {
  const {theme, accent, motion, decor, brandName, headlines, widgets, countdownMinutes, alertSound, sceneCards, socials, nextStream} = state;
  return {theme, pack: activePack(), accent, motion, decor, brandName, headlines, widgets, countdownMinutes, alertSound, sceneCards,
    socials: socials || '', nextStream: nextStream || ''};
}

function styleChanged() {
  render();
  if (!api) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.save_style(styleFields()).catch(failure), 220);
}

async function saveChannel() {
  if (!api) return;
  const button = $('save-channel');
  button.disabled = true;
  try {
    clearTimeout(saveTimer);
    await api.save_style(styleFields());
    const result = await api.save_channel(pendingPlatform, $('channel').value);
    if (!result.ok) return toast(result.message, true);
    adoptChannel(result.settings);
    showPage('studio');
    toast(`Channel saved · @${state.channel}`);
  } catch (error) { failure(error); }
  finally { button.disabled = false; }
}

function adoptChannel(settings, fromWizard = false) {
  const switched = state.platform && (state.platform !== settings.platform || state.channel !== settings.channel);
  if (switched) {
    $('stream-key').value = '';
    $('kick-server').value = '';
    $('kick-token').value = '';
  }
  state = settings;
  populateChannel();
  populateStyle();
  if (switched || fromWizard) populateCapture();
  if (fromWizard) $('preset').value = state.preset || 'balanced';
}

function requestChannel() {
  showPage('channel');
  toast('Choose Twitch or Kick and save your channel first.');
  document.querySelector('[data-platform]').focus();
}

function reportUi(result, action) {
  const items = result.items || [];
  const errors = items.some((item) => item.level === 'error');
  const warnings = items.some((item) => item.level === 'warn');
  const text = errors ? 'Some steps need attention.' : warnings ? 'Finished with notes.' : ({
    apply: 'OBS setup finished.', repair: 'OBS repair finished.', diagnose: 'Checks finished.', export: 'Scene export finished.',
    discover: 'Device search finished.', capture_check: 'Capture signal check finished.',
  }[action]);
  $('report-note').textContent = text;
  const report = $('report');
  report.replaceChildren(...items.map(({level, text: message}) => {
    const item = document.createElement('li');
    item.className = level;
    item.textContent = message;
    return item;
  }));
  report.hidden = !items.length;
  if (typeof result.connected === 'boolean') {
    $('obs-status').textContent = result.connected ? 'OBS connected' : 'OBS not connected';
    $('obs-dot').classList.toggle('connected', result.connected);
  }
  if (result.preset) $('preset').value = result.preset;
  if (result.pack) $('open-pack-row').hidden = false;
  const hasPreview = typeof result.preview === 'string' && /^data:image\/(png|jpeg|webp);base64,/i.test(result.preview);
  $('capture-preview').hidden = !hasPreview;
  $('report-layout').classList.toggle('has-capture-preview', hasPreview);
  if (hasPreview) $('capture-frame').src = result.preview;
  else $('capture-frame').removeAttribute('src');
  if (page === 'obs' && (action === 'capture_check' || hasPreview)) $('report-box').scrollIntoView({block: 'nearest'});
  toast(text, errors);
}

async function obsAction(action) {
  if (!api || busy) return;
  if (!['diagnose', 'discover'].includes(action) && !state.channel) return requestChannel();
  if (page !== 'obs') showPage('obs');
  setObsBusy(true);
  $('report-note').textContent = {
    apply: 'Installing your scenes and configuring OBS…', repair: 'Checking and repairing your setup…',
    diagnose: 'Checking OBS…', export: 'Exporting scenes…',
    discover: 'Searching for capture devices in OBS…',
    capture_check: 'Checking capture signals. Play game sound, move in the game, and speak now.',
  }[action];
  if (action === 'discover') $('capture-discovery').textContent = 'Searching for devices in OBS…';
  if (action === 'capture_check') $('capture-check-help').textContent = `Checking signals… ${captureHelp}`;
  if (['apply', 'repair'].includes(action) && $('capture').value === 'card') {
    $('capture-check-help').textContent = `The setup will check the card. ${captureHelp}`;
  }
  $('report').hidden = true;
  $('capture-preview').hidden = true;
  $('report-layout').classList.remove('has-capture-preview');
  $('capture-frame').removeAttribute('src');
  const options = {
    preset: $('preset').value, capture: $('capture').value, mic: $('mic').checked,
    low_delay: $('low-delay').checked, obs_port: $('port').value, obs_path: $('obs-path').value,
    capture_device: $('capture-device').value, capture_audio_device: $('capture-audio-device').value,
    mic_device: $('mic-device').value,
  };
  const credentials = {
    stream_key: $('stream-key').value.trim(), kick_server: $('kick-server').value.trim(),
    obs_password: $('obs-password').value,
  };
  try {
    if (action === 'discover') {
      const result = await api.find_capture_devices(options, {obs_password: credentials.obs_password});
      updateCaptureDevices(result);
      reportUi(result, action);
    } else {
      if (action !== 'capture_check') {
        clearTimeout(saveTimer);
        await api.save_style(styleFields());
      }
      reportUi(await api.run_obs(action, options, credentials), action);
    }
  } catch (error) {
    $('report-note').textContent = 'The operation stopped. Try running the checks again.';
    if (action === 'discover') $('capture-discovery').textContent = 'Device search could not finish. Try searching again.';
    failure(error);
  } finally {
    $('capture-check-help').textContent = captureHelp;
    setObsBusy(false);
  }
}

async function widgetConnection(kind) {
  if (!api) return;
  try {
    const result = kind === 'twitch' ? await api.authorize_twitch($('twitch-client').value) : await api.connect_kick($('kick-token').value);
    if (result.ok && kind === 'kick') $('kick-token').value = '';
    $('live-status').textContent = result.message || '';
    toast(result.message, !result.ok);
  } catch (error) { failure(error); }
}

function wizardValue(field) {
  return document.querySelector(`[name="wizard-${field}"]:checked`)?.value || '';
}

function wizardError(message = '') {
  $('wizard-error').textContent = message;
  $('wizard-error').hidden = !message;
}

function showWizardWelcome() {
  $('intro-welcome').hidden = false;
  $('onboarding').hidden = true;
  $('intro').setAttribute('aria-labelledby', 'intro-title');
  $('intro-start').focus();
}

function showWizardStep(index) {
  wizardStep = index;
  $('intro-welcome').hidden = true;
  $('onboarding').hidden = false;
  wizardError();
  const steps = all('.wizard-step');
  steps.forEach((step, stepIndex) => { step.hidden = stepIndex !== index; });
  const title = steps[index].querySelector('h2');
  $('intro').setAttribute('aria-labelledby', title.id);
  $('wizard-progress-label').textContent = `Step ${index + 1} of ${steps.length}`;
  $('wizard-progress').value = index + 1;
  $('wizard-next').firstChild.textContent = index === steps.length - 1 ? 'Finish setup ' : 'Continue ';
  $('intro').scrollTop = 0;
  title.focus({preventScroll: true});
}

function openWizard() {
  const defaults = {platform: state.platform, aim: state.aim || state.onboarding_aim, preset: state.channel ? state.preset : ''};
  for (const [field, value] of Object.entries(defaults)) {
    all(`[name="wizard-${field}"]`).forEach((input) => { input.checked = input.value === value; });
  }
  $('wizard-channel').value = state.channel || '';
  $('wizard-card').checked = state.capture === 'card';
  wizardCaptureEdited = false;
  if (!$('intro').open) $('intro').showModal();
  showWizardWelcome();
}

async function wizardNext(event) {
  event.preventDefault();
  if (wizardBusy) return;
  const platform = wizardValue('platform');
  const channel = $('wizard-channel').value.trim();
  const aim = wizardValue('aim');
  const preset = wizardValue('preset');
  if (wizardStep === 0 && (!platform || !channel)) return wizardError('Choose Twitch or Kick and enter your channel.');
  if (wizardStep === 1 && !aim) return wizardError('Choose what you plan to stream.');
  if (wizardStep < 2) return showWizardStep(wizardStep + 1);
  if (!preset) return wizardError('Choose a performance preference.');
  if (!api) return;

  wizardBusy = true;
  for (const id of ['wizard-next', 'wizard-back', 'close-intro']) $(id).disabled = true;
  $('wizard-next').firstChild.textContent = 'Saving… ';
  wizardError();
  try {
    clearTimeout(saveTimer);
    await api.save_style(styleFields());
    const channelResult = await api.save_channel(platform, channel);
    if (!channelResult.ok) {
      showWizardStep(0);
      return wizardError(channelResult.message || 'Check your channel name and try again.');
    }
    const preferences = {aim, preset};
    if (wizardCaptureEdited) preferences.capture = $('wizard-card').checked ? 'card' : aim === 'gameplay' ? 'game' : 'none';
    const result = await api.save_onboarding(preferences);
    if (!result.ok) return wizardError(result.message || 'Your setup could not be saved. Try again.');
    adoptChannel(result.settings, true);
    $('intro').close();
    showPage('studio');
    $('top-action').focus({preventScroll: true});
    toast('Stream preferences saved.');
  } catch (error) {
    wizardError(error?.message || 'Your setup could not be saved. Try again.');
  } finally {
    wizardBusy = false;
    for (const id of ['wizard-next', 'wizard-back', 'close-intro']) $(id).disabled = false;
    $('wizard-next').firstChild.textContent = wizardStep === 2 ? 'Finish setup ' : 'Continue ';
  }
}

async function closeIntro() {
  if (wizardBusy) return;
  if ($('intro').open) $('intro').close();
  if (api) await api.dismiss_intro();
}

if (window.STREAME_PREVIEW) $('preview').srcdoc = window.STREAME_PREVIEW;
makeSceneButtons();
makePackTiles();
populateStyle();
populateObs();
all('[data-page]').forEach((el) => el.addEventListener('click', () => showPage(el.dataset.page)));
all('[data-theme]').forEach((el) => el.addEventListener('click', () => {
  if (state.theme === el.dataset.theme) return;
  state.theme = el.dataset.theme;
  state.accent = themes[state.theme][0];
  populateStyle();
  styleChanged();
}));
all('[data-platform]').forEach((el) => el.addEventListener('click', () => {
  pendingPlatform = el.dataset.platform;
  platformFields();
}));
const editors = {'brand-name': 'brandName', accent: 'accent', motion: 'motion', decor: 'decor'};
Object.entries(editors).forEach(([id, key]) => $(id).addEventListener('input', (event) => {
  state[key] = event.target.value;
  $('hex').textContent = state.accent;
  styleChanged();
}));
$('scene-text').addEventListener('input', (event) => { state.headlines[scene] = event.target.value; styleChanged(); });
$('countdown').addEventListener('change', (event) => { state.countdownMinutes = Number(event.target.value); styleChanged(); });
$('socials').addEventListener('input', (event) => { state.socials = event.target.value; render(); styleChanged(); });
$('next-stream').addEventListener('input', (event) => { state.nextStream = event.target.value; render(); styleChanged(); });
$('alert-sound').addEventListener('change', (event) => { state.alertSound = event.target.value === 'on'; styleChanged(); });
all('[data-widget]').forEach((el) => el.addEventListener('change', () => {
  state.widgets[el.dataset.widget] = el.checked;
  styleChanged();
}));
all('[data-card]').forEach((el) => el.addEventListener('change', () => {
  state.sceneCards = {...(state.sceneCards || {}), [el.dataset.card]: el.checked};
  render();
  styleChanged();
}));
$('preview').addEventListener('load', render);
$('open-packs').addEventListener('click', openPackPicker);
$('close-packs').addEventListener('click', () => $('pack-picker').close());
$('play').addEventListener('click', () => {
  paused = !paused;
  $('play').textContent = paused ? '▶' : 'Ⅱ';
  const label = paused ? 'Resume preview motion' : 'Pause preview motion';
  $('play').title = label;
  $('play').setAttribute('aria-label', label);
  render();
});
$('expand').addEventListener('click', async () => {
  try { await $('viewport').requestFullscreen(); } catch (error) { failure(error); }
});
$('test-alert').addEventListener('click', () => {
  if (!state.widgets.follower) {
    state.widgets.follower = true;
    populateStyle();
    styleChanged();
  }
  selectScene('live');
  $('preview').contentWindow.testAlert?.();
});
$('choose-art').addEventListener('click', async () => {
  if (!api) return;
  try {
    clearTimeout(saveTimer);
    await api.save_style(styleFields());
    const result = await api.pick_art();
    if (result.cancelled) return;
    if (!result.ok) return toast(result.message, true);
    state = result.settings;
    populateStyle();
  } catch (error) { failure(error); }
});
$('remove-art').addEventListener('click', async () => {
  if (!api) return;
  try {
    clearTimeout(saveTimer);
    await api.save_style(styleFields());
    state = await api.remove_art();
    populateStyle();
  } catch (error) { failure(error); }
});
$('save-channel').addEventListener('click', saveChannel);
$('channel').addEventListener('keydown', (event) => { if (event.key === 'Enter') saveChannel(); });
$('reveal-key').addEventListener('click', () => {
  const hidden = $('stream-key').type === 'password';
  $('stream-key').type = hidden ? 'text' : 'password';
  $('reveal-key').textContent = hidden ? 'Hide' : 'Show';
});
$('dashboard').addEventListener('click', () => {
  if (pendingPlatform) api?.open_site(pendingPlatform);
  else toast('Choose Twitch or Kick to open its dashboard.', true);
});
$('developer-link').addEventListener('click', () => api?.open_site('twitch-dev'));
$('kick-docs').addEventListener('click', () => api?.open_site('kick-dev'));
$('latency-guide').addEventListener('click', () => api?.open_site('latency'));
$('watch-channel').addEventListener('click', () => api?.open_site('channel'));
$('twitch-inspector').addEventListener('click', () => api?.open_site('twitch-inspector'));
$('twitch-auth').addEventListener('click', () => widgetConnection('twitch'));
$('kick-auth').addEventListener('click', () => widgetConnection('kick'));
$('save-widgets').addEventListener('click', async () => {
  if (!api) return;
  try {
    const urls = Object.fromEntries(all('[data-url]').map((el) => [el.dataset.url, el.value.trim()]));
    const result = await api.save_widgets(urls);
    if (result.ok) state.widgetUrls = urls;
    toast(result.ok ? 'Widget connections saved.' : result.message, !result.ok);
  } catch (error) { failure(error); }
});
document.querySelector('[data-action="widget-settings"]').addEventListener('click', () => {
  showPage('channel');
  $('widget-settings').scrollIntoView({block: 'nearest', behavior: 'smooth'});
});
$('choose-obs').addEventListener('click', async () => {
  if (!api) return;
  try { const path = await api.pick_obs(); if (path) $('obs-path').value = path; } catch (error) { failure(error); }
});
['apply', 'export', 'diagnose', 'repair'].forEach((action) => $(action).addEventListener('click', () => obsAction(action)));
$('capture-check').addEventListener('click', () => obsAction('capture_check'));
$('find-capture').addEventListener('click', () => obsAction('discover'));
$('capture').addEventListener('change', showCaptureFields);
$('mic').addEventListener('change', showCaptureFields);
$('top-action').addEventListener('click', () => obsAction('apply'));
$('open-pack').addEventListener('click', () => api?.open_pack().catch(failure));
$('intro-start').addEventListener('click', () => showWizardStep(0));
$('close-intro').addEventListener('click', () => closeIntro().catch(failure));
$('intro').addEventListener('cancel', (event) => { event.preventDefault(); closeIntro().catch(failure); });
$('replay-onboarding').addEventListener('click', openWizard);
$('onboarding').addEventListener('submit', wizardNext);
$('wizard-back').addEventListener('click', () => wizardStep > 0 ? showWizardStep(wizardStep - 1) : showWizardWelcome());
$('wizard-card').addEventListener('change', () => { wizardCaptureEdited = true; });

async function refreshLiveStatus() {
  if (page !== 'channel' || !api) return;
  try { $('live-status').textContent = await api.live_status(); } catch { /* Next refresh retries. */ }
}

async function initialize() {
  try {
    api = window.pywebview.api;
    state = await api.get_settings();
    populateStyle();
    populateChannel();
    populateObs();
    if (!state.introSeen && !state.channel) openWizard();
    applyTwitchClientMode();
    refreshSignatureTile();
    setInterval(checkVerification, 3000);
    setInterval(refreshLiveStatus, 2500);
  } catch (error) { failure(error); }
}

if (window.pywebview?.api) initialize();
else window.addEventListener('pywebviewready', initialize, {once: true});
