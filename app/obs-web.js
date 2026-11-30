'use strict';

/*
 * Stream-E web: install and diagnose the Stream-E workspace through OBS WebSocket v5, from the browser.
 * A port of obs.py (+ capture_check.py and capture_tuning.py). Differences from the desktop app:
 * browsers cannot launch OBS or edit its WebSocket config, and the scene overlays are browser-source
 * URLs instead of local files.
 */
(function (global) {
  const SCENES = {starting: 'Starting soon', intro: 'Intro', live: 'Live', paused: 'Stream paused', ending: 'Stream ending'};
  const PRESETS = {balanced: [1920, 1080, 30, 4500], smooth: [1920, 1080, 60, 6000], stable: [1280, 720, 30, 3000]};
  const CAPTURES = {game: ['Game capture', 'game_capture'], display: ['Display capture', 'monitor_capture'],
    card: ['Capture card', 'dshow_input']};
  const CARD_MODEL = /\bcapture\b|\bHDMI\b|cam link|live gamer|magewell|mirabox|hauppauge|\bxr1\b|\bhd60\b|\b4k(?:60|x|\s+pro)\b/i;
  const CONNECT_HELP = 'Open OBS, then Tools → WebSocket Server Settings → tick Enable WebSocket server, click Show Connect Info, and paste the password here.';
  const LOCAL_ACCESS = 'If your browser asks to let this site reach devices on your local network, choose Allow.';
  const METER_SUBSCRIPTION = 1 << 16;
  const PREVIEW_PREFIX = 'data:image/png;base64,';
  const BITMAP_PREFIX = 'data:image/bmp;base64,';
  const RECENT_ISSUES = new Map();

  class ObsError extends Error {}
  class RequestError extends ObsError {
    constructor(request, status) {
      super(`OBS rejected ${request} (code ${status?.code}).`);
      this.code = status?.code;
    }
  }
  class NotReady extends ObsError {}
  class Unreachable extends ObsError {}

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const now = () => performance.now() / 1000;
  const item = (level, text) => ({level, text});
  const sourceName = (label) => `Stream-E · ${label}`;
  const percent = (value, digits) => `${(value * 100).toFixed(digits)}%`;
  const thousands = (value) => Number(value).toLocaleString('en-US');
  const general = (value) => String(Number(Number(value).toPrecision(6)));

  async function digest(text) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    let binary = '';
    for (const byte of hash) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  class Client {
    constructor(port) {
      this.port = port;
      this.socket = null;
      this.waiting = new Map();
      this.listeners = new Set();
      this.nextId = 1;
    }

    static async open(port, password) {
      const client = new Client(port);
      await client._open(password);
      return client;
    }

    _open(password) {
      return new Promise((resolve, reject) => {
        let settled = false, opened = false;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) {
            this.close();
            reject(error);
          } else resolve();
        };
        const unreachable = () => new Unreachable(`Could not reach OBS on local port ${this.port}. ${CONNECT_HELP} ${LOCAL_ACCESS}`);
        const timer = setTimeout(() => finish(opened
          ? new ObsError('OBS did not complete the WebSocket handshake. Check the WebSocket port and try again.')
          : unreachable()), 4000);
        let socket;
        try {
          socket = new WebSocket(`ws://127.0.0.1:${this.port}`);
        } catch {
          finish(unreachable());
          return;
        }
        this.socket = socket;
        socket.addEventListener('open', () => { opened = true; });
        socket.addEventListener('close', (event) => {
          for (const entry of this.waiting.values()) entry.closed();
          this.waiting.clear();
          if (!opened) finish(unreachable());
          else if (event.code === 4009) finish(new ObsError('OBS rejected the WebSocket password. Check it in OBS Tools → WebSocket Server Settings → Show Connect Info.'));
          else finish(new ObsError('OBS closed the WebSocket connection before setup could start.'));
        });
        socket.addEventListener('message', async (event) => {
          let frame;
          try { frame = JSON.parse(event.data); } catch { return; }
          if (!settled) {
            try {
              if (frame.op === 0) {
                if (!frame.d?.rpcVersion) throw new ObsError('The selected port did not respond as OBS WebSocket v5.');
                const identify = {rpcVersion: 1, eventSubscriptions: 0};
                const auth = frame.d.authentication;
                if (auth) {
                  if (!password) throw new ObsError(`Enter the WebSocket password shown in OBS Tools → WebSocket Server Settings → Show Connect Info.`);
                  identify.authentication = await digest(await digest(password + auth.salt) + auth.challenge);
                }
                this.send(1, identify);
              } else if (frame.op === 2) finish();
            } catch (error) {
              finish(error instanceof ObsError ? error : new ObsError('OBS did not complete the WebSocket handshake. Check the WebSocket port and try again.'));
            }
            return;
          }
          if (frame.op === 7) {
            const entry = this.waiting.get(frame.d?.requestId);
            if (entry) entry.done(frame.d);
          } else if (frame.op === 5) {
            for (const listener of this.listeners) listener(frame.d || {});
          }
        });
      });
    }

    send(op, data) {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new ObsError('OBS closed the WebSocket connection.');
      this.socket.send(JSON.stringify({op, d: data}));
    }

    request(name, data = {}) {
      const requestId = `streame-${this.nextId++}-${Math.random().toString(16).slice(2)}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiting.delete(requestId);
          reject(new ObsError(`OBS timed out during ${name}. Close any OBS dialog and try again.`));
        }, 15000);
        this.waiting.set(requestId, {
          done: (result) => {
            clearTimeout(timer);
            this.waiting.delete(requestId);
            const status = result.requestStatus || {};
            if (!status.result) reject(new RequestError(name, status));
            else resolve(result.responseData || {});
          },
          closed: () => {
            clearTimeout(timer);
            reject(new ObsError(`OBS stopped responding during ${name}. Close any OBS dialog and try again.`));
          },
        });
        try {
          this.send(6, {requestType: name, requestId, requestData: data});
        } catch {
          this.waiting.delete(requestId);
          clearTimeout(timer);
          reject(new ObsError(`OBS stopped responding during ${name}. Close any OBS dialog and try again.`));
        }
      });
    }

    close() {
      try { this.socket?.close(); } catch { /* Already closed. */ }
    }
  }

  async function optional(client, name, data = {}) {
    try {
      return await client.request(name, data);
    } catch (error) {
      if (error instanceof RequestError) return {};
      throw error;
    }
  }

  async function readyClient(port, password) {
    const client = await Client.open(port, password);
    try {
      await client.request('GetProfileList');
      return client;
    } catch (error) {
      client.close();
      if (error instanceof RequestError && error.code === 207) throw new NotReady('OBS is still loading or switching profiles. Wait a moment and retry.');
      throw error;
    }
  }

  async function connect(settings, credentials) {
    const port = Number(settings.obs_port || 4455);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ObsError('Enter a valid WebSocket port from 1 to 65535.');
    return readyClient(port, credentials?.obs_password || '');
  }

  function profileName(settings) {
    const platform = {twitch: 'Twitch', kick: 'Kick'}[settings.platform];
    const channel = String(settings.channel || '').toLowerCase();
    if (!platform || !/^[a-z0-9_][a-z0-9_-]{0,49}$/.test(channel)) throw new ObsError('Save a valid Twitch or Kick channel before configuring OBS.');
    return `Stream-E · ${platform} · ${channel}`;
  }

  const setProfileParameter = (client, category, name, value) => client.request('SetProfileParameter',
    {parameterCategory: category, parameterName: name, parameterValue: String(value)});
  const getProfileParameter = async (client, category, name) => (await client.request('GetProfileParameter',
    {parameterCategory: category, parameterName: name})).parameterValue;
  const truthy = (value) => ['true', '1', 'yes'].includes(String(value).toLowerCase());

  async function waitActive(client, request, field, value, kind) {
    const deadline = now() + 8;
    while (now() < deadline) {
      try {
        if ((await client.request(request))[field] === value) return;
      } catch (error) {
        if (!(error instanceof RequestError) || error.code !== 207) throw error;
      }
      await sleep(150);
    }
    throw new ObsError(`OBS could not switch to the Stream-E ${kind}. Close any OBS dialog and retry.`);
  }

  async function ensureWorkspace(client, name) {
    const profiles = await client.request('GetProfileList');
    if (!profiles.profiles.includes(name)) await client.request('CreateProfile', {profileName: name});
    else if (name !== profiles.currentProfileName) await client.request('SetCurrentProfile', {profileName: name});
    await waitActive(client, 'GetProfileList', 'currentProfileName', name, 'profile');
    const collections = await client.request('GetSceneCollectionList');
    if (!collections.sceneCollections.includes(name)) await client.request('CreateSceneCollection', {sceneCollectionName: name});
    else if (name !== collections.currentSceneCollectionName) await client.request('SetCurrentSceneCollection', {sceneCollectionName: name});
    await waitActive(client, 'GetSceneCollectionList', 'currentSceneCollectionName', name, 'scene collection');
  }

  function outputMode(preset, cardMode = null) {
    let [width, height, fps] = PRESETS[preset];
    if (!cardMode) return [width, height, fps, 1];
    if (cardMode.width <= 1280 && cardMode.height <= 720) [width, height] = [1280, 720];
    fps = Math.min(fps, cardMode.fps);
    const actual = 10_000_000 / cardMode.interval;
    if ([30, 60].includes(fps) && Math.abs(actual - fps * 1000 / 1001) < .02) return [width, height, fps * 1000, 1001];
    return [width, height, fps, 1];
  }

  async function configureVideo(client, platform, preset, lowDelay, congestion, cardMode = null) {
    const [width, height, numerator, denominator] = outputMode(preset, cardMode);
    const fps = numerator / denominator;
    let bitrate = PRESETS[preset][3];
    if (width === 1280) bitrate = Math.min(bitrate, fps >= 45 ? 4500 : 3000);
    else if (fps <= 30) bitrate = Math.min(bitrate, 4500);
    await client.request('SetVideoSettings', {baseWidth: 1920, baseHeight: 1080, outputWidth: width, outputHeight: height,
      fpsNumerator: numerator, fpsDenominator: denominator});
    const encoder = await getProfileParameter(client, 'SimpleOutput', 'StreamEncoder');
    // Custom RTMP cannot apply service-specific keyframe settings to hardware encoders.
    if (platform === 'kick' || !['x264', 'x264_lowcpu', 'nvenc', 'qsv', 'amd'].includes(encoder)) {
      await setProfileParameter(client, 'SimpleOutput', 'StreamEncoder', 'x264');
    }
    let x264 = `keyint=${Math.round(fps * 2)}`;
    if (lowDelay) x264 += ' tune=zerolatency';
    if (platform === 'kick') x264 += ' profile=main';
    for (const [category, key, value] of [
      ['Output', 'Mode', 'Simple'], ['SimpleOutput', 'VBitrate', bitrate],
      ['SimpleOutput', 'ABitrate', 160], ['SimpleOutput', 'StreamAudioEncoder', 'aac'],
      ['SimpleOutput', 'UseAdvanced', 'true'], ['Stream1', 'IgnoreRecommended', 'false'],
      ['SimpleOutput', 'Preset', preset === 'stable' ? 'superfast' : 'veryfast'],
      ['SimpleOutput', 'x264Settings', x264],
    ]) await setProfileParameter(client, category, key, value);
    if (lowDelay) await setProfileParameter(client, 'Output', 'DelayEnable', 'false');
    if (congestion) {
      for (const key of ['DynamicBitrate', 'NewSocketLoopEnable', 'LowLatencyEnable']) await setProfileParameter(client, 'Output', key, 'true');
    }
    return item('ok', `Video set to ${width}×${height} at ${general(fps)} FPS, H.264 at ${thousands(bitrate)} kbps, and AAC audio.`);
  }

  function validateIngest(credentials, platform) {
    const key = String(credentials?.stream_key || '').trim();
    if (key.length > 2048 || /\s/.test(key)) throw new ObsError('The stream key contains unexpected spaces or is too long. Paste it again from the creator dashboard.');
    const server = String(credentials?.kick_server || '').trim();
    if (platform === 'kick' && key && server) {
      let valid = false;
      try {
        const url = new URL(server);
        valid = url.protocol === 'rtmps:' && Boolean(url.hostname) && !url.username && !url.password && !url.search
          && !url.hash && url.port !== '0' && !/\s/.test(server);
      } catch { valid = false; }
      if (!valid) throw new ObsError('Use the rtmps:// server URL provided by the Kick Dashboard.');
    }
    return [key, server];
  }

  async function configureDestination(client, platform, key, server) {
    const current = await client.request('GetStreamServiceSettings');
    const old = current.streamServiceSettings || {};
    if (platform === 'twitch' && key) {
      await client.request('SetStreamServiceSettings', {streamServiceType: 'rtmp_common',
        streamServiceSettings: {service: 'Twitch', server: 'auto', key, bwtest: false, multitrack_video: false}});
    } else if (platform === 'kick' && key) {
      if (!server && current.streamServiceType === 'rtmp_custom') server = old.server || '';
      if (!server) return item('warn', 'Scenes installed. Add the Kick server URL alongside your stream key to set the stream destination.');
      await client.request('SetStreamServiceSettings', {streamServiceType: 'rtmp_custom',
        streamServiceSettings: {server, key, use_auth: false}});
    } else if (old.key && (platform === 'twitch' && old.service === 'Twitch' || platform === 'kick' && current.streamServiceType === 'rtmp_custom')) {
      return item('ok', 'The stream key already in the Stream-E OBS profile is ready for use.');
    } else {
      return item('warn', 'Scenes installed. Add your stream key in Channel setup to set the stream destination.');
    }
    return item('ok', 'Streaming destination and key saved to the Stream-E OBS profile.');
  }

  async function ensureInput(client, scene, name, kind, settings, {enabled = true, update = true} = {}) {
    const existing = await optional(client, 'GetInputSettings', {inputName: name});
    if (!Object.keys(existing).length) {
      const result = await client.request('CreateInput', {sceneName: scene, inputName: name, inputKind: kind,
        inputSettings: settings, sceneItemEnabled: enabled});
      return result.sceneItemId;
    }
    if (existing.inputKind !== kind) throw new ObsError(`The OBS source named ${name} has a different type. Rename it in OBS to make room for Stream-E.`);
    if (settings && Object.keys(settings).length && update) {
      await client.request('SetInputSettings', {inputName: name, inputSettings: settings, overlay: true});
    }
    const current = await optional(client, 'GetSceneItemId', {sceneName: scene, sourceName: name});
    if (!Object.keys(current).length) {
      return (await client.request('CreateSceneItem', {sceneName: scene, sourceName: name, sceneItemEnabled: enabled})).sceneItemId;
    }
    await client.request('SetSceneItemEnabled', {sceneName: scene, sceneItemId: current.sceneItemId, sceneItemEnabled: enabled});
    return current.sceneItemId;
  }

  const setItemPosition = (client, scene, itemId, index) => client.request('SetSceneItemIndex',
    {sceneName: scene, sceneItemId: itemId, sceneItemIndex: index});

  async function setItemEnabled(client, scene, name, enabled) {
    const existing = await optional(client, 'GetSceneItemId', {sceneName: scene, sourceName: name});
    if (Object.keys(existing).length) {
      await client.request('SetSceneItemEnabled', {sceneName: scene, sceneItemId: existing.sceneItemId, sceneItemEnabled: enabled});
    }
  }

  async function outputsActive(client, stream = null) {
    if (!stream) stream = await client.request('GetStreamStatus');
    if (stream.outputActive || (await client.request('GetRecordStatus')).outputActive) return true;
    for (const name of ['GetReplayBufferStatus', 'GetVirtualCamStatus']) {
      if ((await optional(client, name)).outputActive) return true;
    }
    return false;
  }

  async function currentScene(client) {
    const current = await client.request('GetCurrentProgramScene');
    return current.sceneName || current.currentProgramSceneName;
  }

  async function deviceOptions(client, kind, properties) {
    const scene = await currentScene(client);
    if (!scene) throw new ObsError('Open a scene in OBS before looking for capture devices.');
    const probe = sourceName(`Device lookup ${crypto.getRandomValues(new Uint8Array(5)).reduce((text, byte) => text + byte.toString(16).padStart(2, '0'), '')}`);
    const settings = kind === 'dshow_input' ? {video_device_id: '', deactivate_when_not_showing: true} : {device_id: ''};
    await client.request('CreateInput', {sceneName: scene, inputName: probe, inputKind: kind, inputSettings: settings, sceneItemEnabled: false});
    try {
      const lists = [];
      for (const prop of properties) {
        const response = await optional(client, 'GetInputPropertiesListPropertyItems', {inputName: probe, propertyName: prop});
        const items = new Map();
        for (const entry of response.propertyItems || []) {
          if (entry.itemEnabled && typeof entry.itemValue === 'string' && !['', 'default'].includes(entry.itemValue) && entry.itemName) {
            items.set(entry.itemValue, entry.itemName);
          }
        }
        lists.push([...items].map(([id, name]) => ({id, name})));
      }
      return lists;
    } finally {
      await client.request('RemoveInput', {inputName: probe});
    }
  }

  async function captureDevices(client) {
    const kinds = new Set((await client.request('GetInputKindList', {unversioned: true})).inputKinds);
    if (!kinds.has('dshow_input')) throw new ObsError('OBS Video Capture Device is unavailable. Use a full Windows OBS Studio installation.');
    const [video, audio] = await deviceOptions(client, 'dshow_input', ['video_device_id', 'audio_device_id']);
    const [microphones] = kinds.has('wasapi_input_capture') ? await deviceOptions(client, 'wasapi_input_capture', ['device_id']) : [[]];
    const audioDevices = audio.map((device) => ({...device, kind: 'dshow'}));
    audioDevices.push(...microphones.map((device) => ({...device, id: `wasapi:${device.id}`, kind: 'wasapi'})));
    return {devices: video, audioDevices, microphones};
  }

  function suggestCard(devices) {
    const cards = devices.filter((device) => CARD_MODEL.test(device.name) && !/\b(webcam|camera|virtual)\b/i.test(device.name));
    return cards.length === 1 ? cards[0].id : '';
  }

  async function findCaptureDevices(settings, credentials) {
    let client = null;
    try {
      client = await connect(settings, credentials);
      if (await outputsActive(client)) throw new ObsError('Stop OBS outputs before looking for capture devices.');
      const result = await captureDevices(client);
      const count = result.devices.length;
      const items = [count
        ? item('ok', `Found ${count} OBS video device${count !== 1 ? 's' : ''}.`)
        : item('warn', 'OBS found no video devices. Plug in the capture card and check its Windows driver.')];
      return {connected: true, items, ...result, selectedDevice: suggestCard(result.devices)};
    } catch (error) {
      if (!(error instanceof ObsError)) throw error;
      return {connected: client !== null, items: [item('error', error.message)]};
    } finally {
      client?.close();
    }
  }

  async function resolveCard(client, settings) {
    const options = await captureDevices(client);
    const selected = settings.capture_device || suggestCard(options.devices);
    if (!selected) {
      if (!options.devices.length) throw new ObsError('OBS found no video devices. Connect your capture card and select Find capture cards.');
      throw new ObsError('Choose your capture card after selecting Find capture cards.');
    }
    const card = options.devices.find((device) => device.id === selected);
    if (!card) throw new ObsError('Your selected capture card is unavailable. Reconnect it or choose a device found by OBS.');
    let gameAudio = settings.capture_audio_device || '';
    const endpoint = options.audioDevices.find((device) => device.id === gameAudio);
    if (gameAudio && !endpoint) throw new ObsError('The separate game audio device is unavailable. Select a connected device or use embedded audio.');
    const mic = settings.mic_device || 'default';
    const includeMic = settings.mic !== false;
    if (includeMic && mic !== 'default' && !options.microphones.some((device) => device.id === mic)) {
      throw new ObsError('The selected microphone is unavailable. Select a connected microphone or use the Windows default.');
    }
    const audioKind = endpoint ? endpoint.kind || 'dshow' : 'embedded';
    if (audioKind === 'wasapi') {
      gameAudio = gameAudio.replace(/^wasapi:/, '');
      if (includeMic && mic === gameAudio) throw new ObsError('Choose different Windows devices for game audio and microphone so the game audio plays once.');
    }
    return {...card, game_audio: gameAudio, audio_kind: audioKind, mic};
  }

  function sceneIds(settings) {
    const cards = settings.sceneCards && typeof settings.sceneCards === 'object' ? settings.sceneCards : {};
    return Object.keys(SCENES).filter((id) => id === 'live' || cards[id] !== false);
  }

  async function removeDisabledScenes(client, wanted, sceneNames, items) {
    const removed = [], kept = [];
    for (const [id, label] of Object.entries(SCENES)) {
      const scene = sourceName(label);
      if (id in wanted || !sceneNames.has(scene)) continue;
      const browser = sourceName(`${label} overlay`);
      const others = (await client.request('GetSceneItemList', {sceneName: scene})).sceneItems.filter((row) => row.sourceName !== browser);
      if (others.length) {
        await setItemEnabled(client, scene, browser, false);
        kept.push(label);
      } else {
        await client.request('RemoveScene', {sceneName: scene});
        await optional(client, 'RemoveInput', {inputName: browser});
        removed.push(label);
      }
    }
    if (removed.length) items.push(item('ok', `Removed the scene cards you switched off: ${removed.join(', ')}.`));
    if (kept.length) items.push(item('warn', `Hid the Stream-E overlay in ${kept.join(', ')} but kept the scene because it has your own sources.`));
  }

  async function installScenes(client, urls, settings, fps, items, card = null) {
    let sceneNames = new Set((await client.request('GetSceneList')).scenes.map((value) => value.sceneName));
    const firstId = ['starting', 'intro', 'live'].find((id) => id in urls);
    const startingName = sourceName(SCENES[firstId]);
    if (sceneNames.size === 1 && sceneNames.has('Scene') && !(await client.request('GetSceneItemList', {sceneName: 'Scene'})).sceneItems.length) {
      await client.request('SetSceneName', {sceneName: 'Scene', newSceneName: startingName});
      sceneNames = new Set([startingName]);
    }
    for (const [id, label] of Object.entries(SCENES)) {
      if (!(id in urls)) continue;
      const scene = sourceName(label);
      if (!sceneNames.has(scene)) await client.request('CreateScene', {sceneName: scene});
      const browser = sourceName(`${label} overlay`);
      const source = {is_local_file: false, url: urls[id], width: 1920, height: 1080, fps, fps_custom: true,
        shutdown: true, restart_when_active: true};
      // Alert sounds go through OBS so they reach the stream even when desktop audio is muted,
      // and are monitored so the streamer hears them too.
      if (id === 'live') source.reroute_audio = true;
      await ensureInput(client, scene, browser, 'browser_source', source);
      if (id === 'live') {
        await optional(client, 'SetInputAudioMonitorType', {inputName: browser, monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT'});
      }
      await optional(client, 'PressInputPropertiesButton', {inputName: browser, propertyName: 'refreshnocache'});
    }
    await configureCapture(client, settings.capture, items, card);
    if (card) await configureCardAudio(client, settings.mic !== false, card, items);
    else await configureAudio(client, settings.mic !== false, items);
    await client.request('SetCurrentProgramScene', {sceneName: startingName});
    await removeDisabledScenes(client, urls, sceneNames, items);
    const count = Object.keys(urls).length;
    return item('ok', `Installed ${count} animated scene${count !== 1 ? 's' : ''} and opened ${SCENES[firstId]} in OBS.`);
  }

  async function configureCapture(client, capture, items, card = null) {
    const scene = sourceName(SCENES.live);
    const kinds = new Set((await client.request('GetInputKindList', {unversioned: true})).inputKinds);
    for (const [option, [label]] of Object.entries(CAPTURES)) {
      if (option !== capture) await setItemEnabled(client, scene, sourceName(label), false);
    }
    if (!(capture in CAPTURES)) {
      items.push(item('warn', 'Add your preferred video source to Stream-E · Live in OBS.'));
      return;
    }
    const [label, kind] = CAPTURES[capture];
    if (!kinds.has(kind)) {
      items.push(item('warn', `OBS does not have the ${label} source available. Add a video source in OBS.`));
      return;
    }
    const name = sourceName(label);
    let settings = capture === 'game' ? {capture_mode: 'any_fullscreen', limit_framerate: true} : {};
    if (card) {
      settings = {video_device_id: card.id, res_type: 0, buffering: 0, deactivate_when_not_showing: true, audio_output_mode: 0,
        use_custom_audio_device: card.audio_kind !== 'embedded', audio_device_id: card.audio_kind === 'dshow' ? card.game_audio : ''};
    }
    const itemId = await ensureInput(client, scene, name, kind, settings, {update: Boolean(card)});
    await setItemPosition(client, scene, itemId, 0);
    await client.request('SetSceneItemTransform', {sceneName: scene, sceneItemId: itemId, sceneItemTransform: {
      alignment: 5, positionX: 0, positionY: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 1920, boundsHeight: 1080, boundsAlignment: 0}});
    if (card) {
      items.push(item('ok', `Capture card set to ${card.name} using the device’s preferred video mode.`));
      return;
    }
    if (capture === 'game') {
      items.push(item('ok', 'Game Capture added. Launch a fullscreen game and check the Live scene before streaming.'));
      return;
    }
    const props = await optional(client, 'GetInputPropertiesListPropertyItems', {inputName: name, propertyName: 'monitor_id'});
    const monitors = (props.propertyItems || []).filter((entry) => entry.itemEnabled && entry.itemValue);
    if (!monitors.length) {
      await setItemEnabled(client, scene, name, false);
      items.push(item('warn', 'OBS found no active display. Select a monitor in the Display Capture source.'));
      return;
    }
    const current = (await client.request('GetInputSettings', {inputName: name})).inputSettings.monitor_id;
    let selected = monitors.find((entry) => entry.itemValue === current);
    if (!selected) {
      selected = monitors.find((entry) => /\bprimary\b|@\s*0,\s*0\)/i.test(entry.itemName)) || monitors[0];
      await client.request('SetInputSettings', {inputName: name, inputSettings: {monitor_id: selected.itemValue}, overlay: true});
    }
    items.push(item('ok', `Display Capture added using ${selected.itemName}.`));
  }

  async function configureAudio(client, includeMic, items) {
    const scene = sourceName(SCENES.live);
    const special = await client.request('GetSpecialInputs');
    await cardGlobalAudio(client, special, false);
    const kinds = new Set((await client.request('GetInputKindList', {unversioned: true})).inputKinds);
    const desktop = sourceName('Desktop audio');
    await setItemEnabled(client, scene, sourceName('Game audio'), false);
    if (special.desktop1) await setItemEnabled(client, scene, desktop, false);
    else if (kinds.has('wasapi_output_capture')) {
      await ensureInput(client, scene, desktop, 'wasapi_output_capture', {device_id: 'default'}, {update: false});
      items.push(item('ok', 'Default desktop audio added to the Live scene.'));
    } else items.push(item('warn', 'Desktop audio capture is unavailable. Add an audio source in OBS.'));
    const name = sourceName('Microphone');
    if (special.mic1) {
      await client.request('SetInputMute', {inputName: special.mic1, inputMuted: !includeMic});
      await setItemEnabled(client, scene, name, false);
      items.push(item('ok', includeMic ? 'Default microphone enabled.' : 'Default microphone muted.'));
    } else if (includeMic) {
      if (!kinds.has('wasapi_input_capture')) {
        items.push(item('warn', 'OBS does not have an audio-input source available. Add a microphone in OBS.'));
        return;
      }
      await ensureInput(client, scene, name, 'wasapi_input_capture', {device_id: 'default'}, {update: false});
      await client.request('SetInputMute', {inputName: name, inputMuted: false});
      items.push(item('ok', 'Default microphone added to the Live scene.'));
    } else {
      await setItemEnabled(client, scene, name, false);
      items.push(item('ok', 'Microphone excluded from the Stream-E capture setup.'));
    }
  }

  async function cardGlobalAudio(client, special, cardMode) {
    const slot = {realm: 'OBS_WEBSOCKET_DATA_REALM_PROFILE', slotName: 'StreamEPreCaptureCardMutes'};
    const previous = (await optional(client, 'GetPersistentData', slot)).slotValue;
    const inUse = new Set(Object.values(special).filter(Boolean));
    if (cardMode) {
      const restore = new Set((Array.isArray(previous) ? previous : []).filter((name) => inUse.has(name)));
      for (const name of inUse) {
        if ((await optional(client, 'GetInputMute', {inputName: name})).inputMuted === false) restore.add(name);
      }
      await client.request('SetPersistentData', {...slot, slotValue: [...restore].sort()});
      for (const name of restore) await client.request('SetInputMute', {inputName: name, inputMuted: true});
    } else if (Array.isArray(previous) && previous.length) {
      for (const name of new Set(previous.filter((value) => inUse.has(value)))) {
        await client.request('SetInputMute', {inputName: name, inputMuted: false});
      }
      await client.request('SetPersistentData', {...slot, slotValue: []});
    }
  }

  async function routeStreamAudio(client, name) {
    await client.request('SetInputMute', {inputName: name, inputMuted: false});
    await client.request('SetInputAudioMonitorType', {inputName: name, monitorType: 'OBS_MONITORING_TYPE_NONE'});
    const tracks = (await client.request('GetInputAudioTracks', {inputName: name})).inputAudioTracks;
    if (!tracks['1']) await client.request('SetInputAudioTracks', {inputName: name, inputAudioTracks: {...tracks, 1: true}});
  }

  async function configureCardAudio(client, includeMic, card, items) {
    const scene = sourceName(SCENES.live);
    const name = sourceName('Microphone');
    const special = await client.request('GetSpecialInputs');
    await cardGlobalAudio(client, special, true);
    await setItemEnabled(client, scene, sourceName('Desktop audio'), false);
    const video = sourceName(CAPTURES.card[0]);
    const game = sourceName('Game audio');
    if (card.audio_kind === 'wasapi') {
      await ensureInput(client, scene, game, 'wasapi_input_capture', {device_id: card.game_audio});
      await routeStreamAudio(client, game);
      await client.request('SetInputMute', {inputName: video, inputMuted: true});
    } else {
      await setItemEnabled(client, scene, game, false);
      await routeStreamAudio(client, video);
    }
    const route = card.game_audio ? 'the selected audio device' : 'the capture card’s embedded audio';
    items.push(item('ok', `Game audio routed from ${route} to OBS stream track 1.`));
    if (!includeMic) {
      await setItemEnabled(client, scene, name, false);
      items.push(item('ok', 'Microphone excluded from the capture card setup.'));
      return;
    }
    if (!(await client.request('GetInputKindList', {unversioned: true})).inputKinds.includes('wasapi_input_capture')) {
      items.push(item('warn', 'OBS could not add the microphone. Windows Audio Input Capture is unavailable.'));
      return;
    }
    await ensureInput(client, scene, name, 'wasapi_input_capture', {device_id: card.mic});
    await routeStreamAudio(client, name);
    items.push(item('ok', 'Microphone added as a separate input on OBS stream track 1.'));
  }

  /* ---- capture_check.py ---- */

  async function quietRequest(client, request, data = {}) {
    try { return await client.request(request, data); } catch (error) {
      if (error instanceof ObsError) return {};
      throw error;
    }
  }

  async function screenshot(client, source, format, width, height, prefix) {
    const response = await quietRequest(client, 'GetSourceScreenshot', {sourceName: source, imageFormat: format, imageWidth: width, imageHeight: height});
    const image = response.imageData;
    return typeof image === 'string' && image.startsWith(prefix) ? image : null;
  }

  function bitmapSamples(image) {
    // Read RGB samples from Qt's uncompressed BMP screenshots.
    if (!image) return new Uint8Array(0);
    let bitmap;
    try {
      const binary = atob(image.slice(BITMAP_PREFIX.length));
      bitmap = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    } catch { return new Uint8Array(0); }
    if (bitmap.length < 34) return new Uint8Array(0);
    const view = new DataView(bitmap.buffer);
    const offset = view.getUint32(10, true);
    const header = view.getUint32(14, true);
    const width = view.getInt32(18, true);
    const height = Math.abs(view.getInt32(22, true));
    const planes = view.getUint16(26, true);
    const bits = view.getUint16(28, true);
    const compression = view.getUint32(30, true);
    if (bitmap[0] !== 0x42 || bitmap[1] !== 0x4d || header < 40 || planes !== 1 || ![24, 32].includes(bits)
        || compression !== 0 || width < 1 || width > 96 || height < 1 || height > 54) return new Uint8Array(0);
    const pixelSize = bits / 8;
    const stride = (width * pixelSize + 3) & ~3;
    if (offset < 14 + header || offset + stride * height > bitmap.length) return new Uint8Array(0);
    const samples = [];
    for (let row = 0; row < height; row++) {
      const start = offset + row * stride;
      for (let pixel = start; pixel < start + width * pixelSize; pixel += pixelSize) samples.push(bitmap[pixel], bitmap[pixel + 1], bitmap[pixel + 2]);
    }
    return Uint8Array.from(samples);
  }

  function videoFinding(preview, first, last, width, height) {
    if (!preview) return ['missing', item('warn', 'Game video: OBS could not render the capture card. Check the HDMI signal and make sure another app is not using the card.')];
    if (!first.length || first.length !== last.length) return ['preview', item('warn', 'Game video: OBS supplied a preview. Check the picture and verify motion in the Live scene.')];
    const pixels = last.length / 3;
    const visible = [first, last].map((frame) => {
      let lit = 0;
      for (let i = 0; i < frame.length; i += 3) if (Math.max(frame[i], frame[i + 1], frame[i + 2]) > 24) lit++;
      return lit / pixels >= .015;
    });
    if (!visible[0] && visible[1]) return ['still', item('warn', 'Game video: A picture appeared during the check. Move in-game and test again to confirm it updates.')];
    if (!visible[1]) return ['dark', item('warn', 'Game video: The preview was almost black. Open a brighter game screen and test again, or check the HDMI signal.')];
    let changed = 0;
    for (let i = 0; i < last.length; i += 3) {
      if ([0, 1, 2].some((j) => Math.abs(first[i + j] - last[i + j]) >= 16)) changed++;
    }
    if (changed / pixels < .01) return ['still', item('warn', 'Game video: A picture is visible. Move in-game during the next check to confirm the picture updates.')];
    const size = width && height ? ` at ${width} × ${height}` : '';
    return ['motion', item('ok', `Game video: OBS rendered a picture${size} and detected changes between frames. Check the preview for framing.`)];
  }

  async function meterPeaks(client, names, seconds) {
    // Each OBS channel reports [magnitude, output peak, input peak], as linear amplitudes.
    const peaks = Object.fromEntries(names.filter(Boolean).map((name) => [name, [null, null]]));
    if (!Object.keys(peaks).length) {
      await sleep(seconds * 1000);
      return [peaks, true];
    }
    const listener = (event) => {
      if (event.eventType !== 'InputVolumeMeters') return;
      for (const meter of event.eventData?.inputs || []) {
        const entry = peaks[meter.inputName];
        if (!entry) continue;
        for (const channel of meter.inputLevelsMul || []) {
          channel.slice(1, 3).forEach((value, position) => {
            if (typeof value === 'number' && Number.isFinite(value) && value >= 0) entry[position] = Math.max(entry[position] || 0, value);
          });
        }
      }
    };
    let subscribed = false;
    try {
      client.listeners.add(listener);
      client.send(3, {eventSubscriptions: METER_SUBSCRIPTION});
      subscribed = true;
      await sleep(seconds * 1000);
    } catch {
      return [peaks, false];
    } finally {
      client.listeners.delete(listener);
      if (subscribed) { try { client.send(3, {eventSubscriptions: 0}); } catch { /* Closed. */ } }
    }
    return [peaks, true];
  }

  async function audioFinding(client, label, name, peaks, hasMeter, hint) {
    if (!name) return item('warn', 'Microphone: Skipped because no microphone is enabled for this setup.');
    const mute = await quietRequest(client, 'GetInputMute', {inputName: name});
    if (!Object.keys(mute).length) return item('warn', `${label}: OBS could not query this audio input. Run Repair setup and check again.`);
    if (mute.inputMuted) return item('warn', `${label}: This input is muted in the OBS mixer.`);
    const monitor = (await quietRequest(client, 'GetInputAudioMonitorType', {inputName: name})).monitorType;
    if (monitor === 'OBS_MONITORING_TYPE_MONITOR_ONLY') return item('warn', `${label}: OBS sends this input only to monitoring. Change Audio Monitoring to Monitor Off or Monitor and Output.`);
    const tracks = (await quietRequest(client, 'GetInputAudioTracks', {inputName: name})).inputAudioTracks || {};
    if (tracks['1'] === false) return item('warn', `${label}: This input is missing from OBS audio track 1. Enable it in Advanced Audio Properties.`);
    const volume = (await quietRequest(client, 'GetInputVolume', {inputName: name})).inputVolumeMul;
    if (volume === 0) return item('warn', `${label}: The OBS mixer fader is at zero. Raise the fader and test again.`);
    const [outputPeak, inputPeak] = peaks[name] || [null, null];
    if (!hasMeter || outputPeak === null) return item('warn', `${label}: No meter samples were received for this input. ${hint}`);
    if (outputPeak <= .001) return item('warn', `${label}: No audible signal reached the OBS mixer during this check. ${hint}`);
    const peakDb = 20 * Math.log10(outputPeak);
    if (peakDb >= -1 || (inputPeak !== null && inputPeak >= 1)) {
      return item('warn', `${label}: Signal detected, but it reached or approached clipping (${peakDb.toFixed(0)} dBFS at the mixer). Lower the source gain and test again.`);
    }
    if (peakDb < -40) return item('warn', `${label}: Signal detected at a low level (${peakDb.toFixed(0)} dBFS peak). Raise the source level if it sounds too quiet.`);
    return item('ok', `${label}: Signal detected separately in the OBS mixer (${peakDb.toFixed(0)} dBFS peak).`);
  }

  async function programScene(client) {
    const response = await quietRequest(client, 'GetCurrentProgramScene');
    return response.currentProgramSceneName || response.sceneName;
  }

  async function signalCheck(client, {videoName, gameAudioName, micName, inspectSeconds = 5, managedScene = null}) {
    const items = [];
    let transform = {};
    if (managedScene) {
      if (await programScene(client) !== managedScene) return {items: [item('warn', 'Select the Stream-E Live scene in OBS and run the capture check again.')], preview: null};
      const sources = (await quietRequest(client, 'GetSceneItemList', {sceneName: managedScene})).sceneItems || [];
      const source = sources.find((entry) => entry.sourceName === videoName && entry.sceneItemEnabled);
      if (!source) return {items: [item('warn', 'The capture card is missing or disabled in the Stream-E Live scene. Run Configure OBS or Repair setup.')], preview: null};
      transform = (await quietRequest(client, 'GetSceneItemTransform', {sceneName: managedScene, sceneItemId: source.sceneItemId})).sceneItemTransform || {};
    }
    const first = bitmapSamples(await screenshot(client, videoName, 'bmp', 96, 54, BITMAP_PREFIX));
    const baseline = await quietRequest(client, 'GetStats');
    const [peaks, hasMeter] = await meterPeaks(client, [gameAudioName, micName], inspectSeconds);
    const last = bitmapSamples(await screenshot(client, videoName, 'bmp', 96, 54, BITMAP_PREFIX));
    const preview = await screenshot(client, videoName, 'png', 512, 288, PREVIEW_PREFIX);
    const final = await quietRequest(client, 'GetStats');
    if (managedScene && await programScene(client) !== managedScene) {
      return {items: [item('warn', 'The OBS Program scene changed during the test. Keep the Stream-E Live scene selected and check again.')], preview: null};
    }
    const [videoSignal, videoReport] = videoFinding(preview, first, last, Math.trunc(transform.sourceWidth || 0), Math.trunc(transform.sourceHeight || 0));
    items.push(videoReport);
    items.push(await audioFinding(client, 'Game audio', gameAudioName, peaks, hasMeter, 'Play sound on the game device and confirm the capture card uses the correct audio input.'));
    items.push(await audioFinding(client, 'Microphone', micName, peaks, hasMeter, 'Speak while the check is running and confirm the microphone is selected in OBS.'));
    if (Object.keys(baseline).length && Object.keys(final).length) {
      const frames = (final.renderTotalFrames || 0) - (baseline.renderTotalFrames || 0);
      const skipped = (final.renderSkippedFrames || 0) - (baseline.renderSkippedFrames || 0);
      if (frames >= 15 && skipped >= 0) {
        const rate = skipped / frames;
        items.push(item(rate >= .01 ? 'warn' : 'ok', `OBS rendering: ${skipped} skipped frames out of ${frames} during the check (${percent(rate, 1)}).`));
      }
    }
    return {items, preview, videoSignal};
  }

  async function checkCardSignals(client) {
    const live = sourceName(SCENES.live);
    const video = sourceName(CAPTURES.card[0]);
    const game = sourceName('Game audio');
    const mic = sourceName('Microphone');
    const enabled = new Set(((await optional(client, 'GetSceneItemList', {sceneName: live})).sceneItems || [])
      .filter((entry) => entry.sceneItemEnabled).map((entry) => entry.sourceName));
    if (!enabled.has(video)) throw new ObsError('Configure OBS with the capture card first so its video and audio appear in Stream-E Live.');
    const previous = await currentScene(client);
    const switched = previous !== live;
    if (switched && await outputsActive(client)) throw new ObsError('OBS output is active. Run the capture check while Stream-E Live is on air, or stop the output first.');
    try {
      if (switched) {
        await client.request('SetCurrentProgramScene', {sceneName: live});
        await sleep(650);
      }
      return await signalCheck(client, {videoName: video, gameAudioName: enabled.has(game) ? game : video,
        micName: enabled.has(mic) ? mic : null, managedScene: live});
    } finally {
      // Respect a scene change made directly in OBS during the check.
      if (switched && previous && await currentScene(client) === live && !await outputsActive(client)) {
        await client.request('SetCurrentProgramScene', {sceneName: previous});
      }
    }
  }

  async function checkCapture(settings, credentials) {
    let client = null;
    try {
      const workspace = profileName(settings);
      client = await connect(settings, credentials);
      const current = (await client.request('GetSceneCollectionList')).currentSceneCollectionName;
      if (current !== workspace) throw new ObsError('Open this channel’s Stream-E scene collection in OBS before checking the capture card.');
      return {connected: true, ...await checkCardSignals(client)};
    } catch (error) {
      if (!(error instanceof ObsError)) throw error;
      return {connected: client !== null, items: [item('warn', error.message)]};
    } finally {
      client?.close();
    }
  }

  /* ---- capture_tuning.py ---- */

  const FULL_HD = '1920x1080', HD = '1280x720', SD = ['960x540', '854x480', '720x480', '640x480'];
  const MODE_PREFERENCES = {
    smooth: [[FULL_HD, 60], [HD, 60], [FULL_HD, 50], [HD, 50], [FULL_HD, 30], [HD, 30]],
    balanced: [[FULL_HD, 30], [HD, 30], [FULL_HD, 25], [HD, 25]],
    stable: [[HD, 30], [HD, 25], ...SD.map((resolution) => [resolution, 30]), [FULL_HD, 30]],
  };

  const preferredSettings = (device) => ({...device, res_type: 0, resolution: '', last_resolution: '', frame_interval: -1, video_format: 0});

  async function availableValues(client, name, property) {
    const response = await client.request('GetInputPropertiesListPropertyItems', {inputName: name, propertyName: property});
    return (response.propertyItems || []).filter((entry) => entry.itemEnabled).map((entry) => entry.itemValue);
  }

  function matchingInterval(values, target) {
    // DirectShow intervals use 100 ns ticks. The tolerance admits NTSC 29.97 and 59.94.
    const viable = values.filter((value) => Number.isInteger(value) && value > 0 && Math.abs(10_000_000 / value - target) <= .08);
    if (!viable.length) return null;
    return viable.reduce((best, value) => Math.abs(10_000_000 / value - target) < Math.abs(10_000_000 / best - target) ? value : best);
  }

  async function tune(client, source, card, preset, deviceSettings) {
    const preferences = MODE_PREFERENCES[preset];
    const [goalResolution, goalRate] = preferences[0];
    const goal = `${goalResolution.replaceAll('x', ' × ')} at ${goalRate} FPS`;
    const preferred = preferredSettings({...deviceSettings, video_device_id: card.id});
    const setMode = (settings) => client.request('SetInputSettings', {inputName: source, inputSettings: settings, overlay: true});
    try {
      await setMode({...preferred, res_type: 1});
      const available = await availableValues(client, source, 'resolution');
      const byResolution = {};
      for (const [resolution, rate] of preferences) {
        if (!available.includes(resolution)) continue;
        const custom = {...preferred, res_type: 1, resolution, last_resolution: resolution};
        if (!(resolution in byResolution)) {
          await setMode(custom);
          byResolution[resolution] = await availableValues(client, source, 'frame_interval');
        }
        const interval = matchingInterval(byResolution[resolution], rate);
        if (interval === null) continue;
        await setMode({...custom, frame_interval: interval});
        const actual = `${resolution.replaceAll('x', ' × ')} at ${(10_000_000 / interval).toFixed(2)}`.replace(/0+$/, '').replace(/\.+$/, '');
        const matched = resolution === preferences[0][0] && rate === preferences[0][1];
        const message = matched ? `Capture card mode: ${actual} FPS, as reported by OBS.`
          : `Capture card mode: ${actual} FPS. This is the closest preferred mode OBS reported for the ${goal} goal.`;
        const [width, height] = resolution.split('x').map(Number);
        return {items: [item(matched ? 'ok' : 'warn', message)], custom: true, mode: {width, height, fps: rate, interval}};
      }
    } catch (error) {
      if (!(error instanceof ObsError)) throw error;
      await setMode(preferred);
      return {items: [item('warn', 'OBS could not read the capture card’s video mode list. Using its device-preferred mode.')], custom: false};
    }
    await setMode(preferred);
    return {items: [item('warn', `OBS did not report a suitable capture mode for ${goal}. Using the device-preferred mode.`)], custom: false};
  }

  /* ---- configure / diagnose ---- */

  async function quality(client, status) {
    const stats = await client.request('GetStats');
    const dropRatio = (status.outputSkippedFrames || 0) / Math.max(1, status.outputTotalFrames || 0);
    const network = Boolean(status.outputActive && (dropRatio >= .01 || (status.outputCongestion || 0) > .2));
    const renderCount = stats.renderTotalFrames || 0;
    const encodeCount = stats.outputTotalFrames || 0;
    const renderRatio = (stats.renderSkippedFrames || 0) / Math.max(1, renderCount);
    const encodeRatio = (stats.outputSkippedFrames || 0) / Math.max(1, encodeCount);
    return [network, renderCount >= 120 && renderRatio >= .01, encodeCount >= 120 && encodeRatio >= .01, stats, dropRatio, renderRatio, encodeRatio];
  }

  async function configure(settings, sceneUrls, credentials, repair = false) {
    // sceneUrls: a function returning {sceneId: browser-source URL}; runs only once OBS is idle.
    const items = [];
    let connected = false, packReady = false, client = null;
    try {
      const workspace = profileName(settings);
      const [key, server] = validateIngest(credentials, settings.platform);
      let preset = settings.preset || 'balanced';
      if (!(preset in PRESETS)) throw new ObsError('Choose a supported stream quality preset.');
      const lowDelay = settings.low_delay !== false;
      client = await connect(settings, credentials);
      connected = true;
      const version = await client.request('GetVersion');
      items.push(item('ok', `Connected to OBS Studio ${version.obsVersion}.`));
      const status = await client.request('GetStreamStatus');
      if (await outputsActive(client, status)) throw new ObsError('Pause setup until your stream, recording, replay buffer and virtual camera are stopped.');
      if (!(await client.request('GetInputKindList', {unversioned: true})).inputKinds.includes('browser_source')) {
        throw new ObsError('OBS Browser Source is missing. Install a full OBS Studio build and retry.');
      }
      const card = settings.capture === 'card' ? await resolveCard(client, settings) : null;
      const all = typeof sceneUrls === 'function' ? await sceneUrls() : sceneUrls;
      const urls = Object.fromEntries(sceneIds(settings).filter((id) => all[id]).map((id) => [id, all[id]]));
      if (!Object.keys(urls).length) throw new ObsError('The Stream-E scene links could not be prepared. Reload the page and retry.');
      packReady = true;
      const recentKey = `${client.port}|${workspace}`;
      let [network, rendering, encoding] = await quality(client, status);
      const previous = RECENT_ISSUES.get(recentKey);
      if (previous && now() - previous[0] < 3600) {
        network ||= previous[1];
        rendering ||= previous[2];
        encoding ||= previous[3];
      } else if ((await client.request('GetProfileList')).currentProfileName !== workspace) {
        network = rendering = encoding = false;
      }
      if (repair && (network || rendering || encoding) && preset !== 'stable') {
        preset = 'stable';
        items.push(item('ok', 'Selected Stable (720p / 30 FPS) after detecting frame loss or congestion.'));
      }
      await ensureWorkspace(client, workspace);
      const videoReport = await configureVideo(client, settings.platform, preset, lowDelay, repair && network);
      items.push(videoReport);
      items.push(await configureDestination(client, settings.platform, key, server));
      items.push(await installScenes(client, urls, settings, PRESETS[preset][2], items, card));
      if (lowDelay) items.push(item('ok', 'OBS-added stream delay is off for this profile. Platform playback adds its own latency.'));
      if (repair && network) items.push(item('ok', 'Enabled dynamic bitrate and Windows network pacing to handle congestion.'));
      if (repair) RECENT_ISSUES.delete(recentKey);
      const result = {connected, items, preset, pack: packReady, urls};
      if (card) {
        try {
          const videoName = sourceName(CAPTURES.card[0]);
          const original = (await client.request('GetInputSettings', {inputName: videoName})).inputSettings;
          const tuning = await tune(client, videoName, card, preset, original);
          items.push(...tuning.items);
          let report = await checkCardSignals(client);
          let mode = tuning.mode;
          if (tuning.custom && ['dark', 'missing'].includes(report.videoSignal)) {
            await client.request('SetInputSettings', {inputName: videoName, inputSettings: preferredSettings(original), overlay: true});
            items.push(item('warn', 'The tuned mode showed no usable picture. Retesting with the card’s preferred mode.'));
            report = await checkCardSignals(client);
            mode = null;
          }
          if (mode && ['motion', 'still', 'preview'].includes(report.videoSignal)
              && outputMode(preset, mode).join() !== outputMode(preset).join() && !await outputsActive(client)) {
            Object.assign(videoReport, await configureVideo(client, settings.platform, preset, lowDelay, repair && network, mode));
            const [, , numerator, denominator] = outputMode(preset, mode);
            for (const label of Object.values(SCENES)) {
              await optional(client, 'SetInputSettings', {inputName: sourceName(`${label} overlay`), inputSettings: {fps: Math.round(numerator / denominator)}, overlay: true});
            }
            items.push(item('ok', 'Matched the OBS output to the capture mode to reduce frame-rate conversion and unnecessary upscaling.'));
          }
          items.push(...report.items);
          result.preview = report.preview;
        } catch (error) {
          if (!(error instanceof ObsError)) throw error;
          items.push(item('warn', `Capture was set up. Signal check needs attention: ${error.message}`));
        }
      }
      return result;
    } catch (error) {
      if (!(error instanceof ObsError)) throw error;
      items.push(item('error', error.message));
      return {connected, items, pack: packReady};
    } finally {
      client?.close();
    }
  }

  async function diagnose(settings, credentials) {
    const items = [];
    let connected = false, client = null;
    try {
      client = await connect(settings, credentials);
      connected = true;
      const version = await client.request('GetVersion');
      items.push(item('ok', `Connected to OBS Studio ${version.obsVersion}.`));
      const kinds = (await client.request('GetInputKindList', {unversioned: true})).inputKinds;
      items.push(kinds.includes('browser_source') ? item('ok', 'Browser Source is available for animated overlays.')
        : item('error', 'Browser Source is missing. Install a full OBS Studio build.'));
      const profile = (await client.request('GetProfileList')).currentProfileName;
      const collection = (await client.request('GetSceneCollectionList')).currentSceneCollectionName;
      let managed = '';
      try { managed = profileName(settings); } catch (error) { if (!(error instanceof ObsError)) throw error; }
      items.push(item(profile === managed ? 'ok' : 'warn', `Active OBS profile: ${profile}.`));
      if (collection === managed) {
        const scenes = new Set((await client.request('GetSceneList')).scenes.map((row) => row.sceneName));
        const missing = [];
        const wanted = sceneIds(settings);
        for (const [id, label] of Object.entries(SCENES)) {
          if (!wanted.includes(id)) continue;
          const scene = sourceName(label);
          const browser = sourceName(`${label} overlay`);
          if (!scenes.has(scene)) { missing.push(label); continue; }
          const sceneItems = (await client.request('GetSceneItemList', {sceneName: scene})).sceneItems;
          if (!sceneItems.some((row) => row.sourceName === browser && row.sceneItemEnabled)) { missing.push(label); continue; }
          const source = (await optional(client, 'GetInputSettings', {inputName: browser})).inputSettings || {};
          // Browsers cannot check local files; an overlay counts when its URL (or a desktop-installed file path) is set.
          if (!(source.is_local_file === false ? source.url : source.local_file || source.url)) missing.push(label);
        }
        items.push(missing.length ? item('warn', `Run Repair setup to restore overlays for ${missing.join(', ')}.`)
          : item('ok', `All ${wanted.length} Stream-E scenes in OBS have their overlays.`));
      } else items.push(item('warn', 'Configure OBS to activate the Stream-E scene collection.'));
      if (truthy(await getProfileParameter(client, 'Output', 'DelayEnable'))) {
        const delay = await getProfileParameter(client, 'Output', 'DelaySec') || '?';
        items.push(item('warn', `The active profile adds ${delay} seconds of delay. Configure Stream-E with low-delay mode to disable it.`));
      } else items.push(item('ok', 'The active profile has OBS-added stream delay turned off.'));
      const service = (await client.request('GetStreamServiceSettings')).streamServiceSettings || {};
      if (!service.key) items.push(item('warn', 'The active profile has no stream key saved. Connect your channel before streaming.'));
      const status = await client.request('GetStreamStatus');
      const [network, rendering, encoding, stats, drop, render, encode] = await quality(client, status);
      const video = await client.request('GetVideoSettings');
      const targetFps = video.fpsNumerator / Math.max(1, video.fpsDenominator);
      items.push(item('ok', `Configured OBS output: ${video.outputWidth} × ${video.outputHeight} at ${targetFps.toFixed(2)} FPS.`));
      const actualFps = stats.activeFps;
      if (actualFps) items.push(item(actualFps < targetFps * .95 ? 'warn' : 'ok', `OBS rendering at ${actualFps.toFixed(1)} FPS.`));
      if (status.outputActive) {
        items.push(item(network ? 'warn' : 'ok', `OBS reports ${percent(drop, 1)} network frame drops and ${percent(status.outputCongestion || 0, 0)} congestion.`));
        const started = now();
        await sleep(1800);
        const sample = await client.request('GetStreamStatus');
        if (sample.outputActive && (sample.outputDuration || 0) > (status.outputDuration || 0)) {
          const sent = (sample.outputBytes || 0) - (status.outputBytes || 0);
          const bitrate = Math.max(0, Math.round(8 * sent / (now() - started) / 1000));
          if (bitrate) items.push(item('ok', `Measured OBS send rate: ${thousands(bitrate)} kbps, including audio and overhead.`));
        }
      } else items.push(item('warn', 'OBS is offline. Network congestion and playback delay require a live measurement.'));
      if (stats.renderTotalFrames) items.push(item(rendering ? 'warn' : 'ok', `${percent(render, 1)} missed rendering frames.`));
      if (stats.outputTotalFrames) items.push(item(encoding ? 'warn' : 'ok', `${percent(encode, 1)} skipped encoding frames.`));
      if (network || rendering || encoding) {
        if (profile === managed) RECENT_ISSUES.set(`${client.port}|${profile}`, [now(), network, rendering, encoding]);
        items.push(item('warn', 'Run Repair setup after stopping OBS outputs to apply a lighter preset and address observed drops.'));
      }
    } catch (error) {
      if (!(error instanceof ObsError)) throw error;
      items.push(item('error', error.message));
    } finally {
      client?.close();
    }
    return {connected, items};
  }

  global.StreamEObs = {SCENES, PRESETS, CAPTURES, sceneIds, configure, diagnose, findCaptureDevices, checkCapture, ObsError};
})(window);
