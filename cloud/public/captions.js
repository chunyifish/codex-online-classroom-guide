const STORAGE_KEY = 'classroom-caption-mode';

export const CAPTION_MODES = [
  ['zh', '繁體中文'],
  ['en', 'English'],
  ['ja', '日本語'],
  ['vi', 'Tiếng Việt'],
  ['th', 'ภาษาไทย'],
  ['off', '關閉字幕'],
];

const ALL_LANGUAGES = ['zh', 'en', 'ja', 'vi', 'th'];
const VALID_MODES = new Set(CAPTION_MODES.map(([value]) => value));
const INTERIM_THROTTLE_MS = 150;
const FADE_AFTER_MS = 10000;
const START_TIMEOUT_MS = 5000;
const SPEECH_STALL_MS = 6500;
const IDLE_REFRESH_MS = 45000;
const FORCE_REFRESH_MS = 55000;
const LONG_INTERIM_SPLIT_CHARS = 220;
const MAX_CAPTION_CHARS = 450;
const MIC_VOICE_THRESHOLD = 0.018;
const MAX_CONSECUTIVE_ERRORS = 8;

function readSavedMode() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (VALID_MODES.has(saved)) return saved;
    if (typeof saved === 'string' && saved.startsWith('zh-')) {
      const target = saved.slice(3);
      if (VALID_MODES.has(target)) return target;
    }
    return 'zh';
  } catch {
    return 'zh';
  }
}

function saveMode(mode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch { /* Continue with in-memory preference when storage is blocked. */ }
}

function populateSelect(select, currentMode) {
  if (!select) return;
  select.replaceChildren(...CAPTION_MODES.map(([value, label]) => new Option(label, value, false, value === currentMode)));
}

function splitCaptionChunks(text, limit = MAX_CAPTION_CHARS) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return [];
  if (cleaned.length <= limit) return [cleaned];
  const chunks = [];
  let rest = cleaned;
  while (rest.length > limit) {
    const slice = rest.slice(0, limit);
    const boundary = Math.max(
      slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'),
      slice.lastIndexOf('，'), slice.lastIndexOf('；'), slice.lastIndexOf(' '),
    );
    const cut = boundary >= Math.floor(limit * 0.5) ? boundary + 1 : limit;
    const part = rest.slice(0, cut).trim();
    if (part) chunks.push(part);
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function liveCaptions({
  view,
  teacher,
  send,
  status,
  onTogglePopover,
  previewTranslations = false,
  timings = {},
}) {
  const startTimeoutMs = timings.startTimeoutMs ?? START_TIMEOUT_MS;
  const speechStallMs = timings.speechStallMs ?? SPEECH_STALL_MS;
  const idleRefreshMs = timings.idleRefreshMs ?? IDLE_REFRESH_MS;
  const forceRefreshMs = timings.forceRefreshMs ?? FORCE_REFRESH_MS;
  const watchdogIntervalMs = timings.watchdogIntervalMs ?? 1000;
  const restartBaseDelayMs = timings.restartBaseDelayMs ?? 300;
  const longInterimLimit = timings.longInterimLimit ?? LONG_INTERIM_SPLIT_CHARS;

  let closed = false;
  let mode = readSavedMode();
  let capturing = false;
  let micActive = false;
  let micTrack = null;
  let recognition = null;
  let running = false;
  let recState = 'idle'; // 'idle' | 'starting' | 'listening' | 'restarting'
  let restartTimer = null;
  let startTimeoutTimer = null;
  let watchdogTimer = null;
  let interimTimer = null;
  let fadeTimer = null;
  let currentId = crypto.randomUUID();
  let pendingInterim = '';
  let lastInterimText = '';
  let lastInterimSentAt = 0;
  let interimSequence = 0;
  let consecutiveErrors = 0;
  let startedAt = 0;
  let lastActivityAt = 0;
  let lastResultAt = 0;
  let voiceStartedAt = 0;
  let lastVoiceAt = 0;
  let micMonitor = null;
  let localPreview = null;
  const lines = new Map();

  const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const bar = view['caption-bar'];
  const list = view['caption-lines'];
  const statusPill = view['caption-live-badge'];
  const toggleBtn = view['toggle-captions'];
  const menuSelect = view['caption-language'];
  const menuWrap = view['caption-language-wrap'];
  const barSelect = view['caption-bar-language'];

  populateSelect(menuSelect, mode);
  populateSelect(barSelect, mode);
  if (menuWrap) menuWrap.hidden = false;
  if (toggleBtn) toggleBtn.hidden = !teacher;

  function syncToggleLabel() {
    if (!toggleBtn || !teacher) return;
    toggleBtn.setAttribute('aria-pressed', String(capturing));
    if (!capturing) {
      toggleBtn.textContent = '即時字幕：關閉';
    } else if (!micActive) {
      toggleBtn.textContent = '即時字幕：待命（請開麥）';
    } else if (recState === 'listening') {
      toggleBtn.textContent = '即時字幕：收音中';
    } else {
      toggleBtn.textContent = '即時字幕：重連中';
    }
    if (statusPill) {
      const visible = Boolean(teacher && capturing);
      statusPill.hidden = !visible;
      if (!visible) {
        statusPill.removeAttribute('role');
        statusPill.removeAttribute('tabindex');
        statusPill.removeAttribute('title');
        delete statusPill.dataset.state;
        return;
      }
      if (!micActive) {
        statusPill.textContent = '◌ 字幕待命（請開麥）';
        statusPill.dataset.state = 'standby';
        statusPill.removeAttribute('role');
        statusPill.removeAttribute('tabindex');
        statusPill.removeAttribute('title');
      } else if (recState === 'listening') {
        statusPill.textContent = '● 字幕收音中';
        statusPill.dataset.state = 'listening';
        statusPill.setAttribute('role', 'button');
        statusPill.setAttribute('tabindex', '0');
        statusPill.setAttribute('title', '點此立即重啟語音辨識');
      } else {
        statusPill.textContent = '◌ 字幕重連中…';
        statusPill.dataset.state = 'restarting';
        statusPill.setAttribute('role', 'button');
        statusPill.setAttribute('tabindex', '0');
        statusPill.setAttribute('title', '正在自動重連，點此可立即重試');
      }
    }
  }

  function notifyLayout() {
    window.dispatchEvent(new Event('resize'));
  }

  function renderLines() {
    if (closed || !bar || !list) return;
    const wasHidden = bar.hidden;
    if (mode === 'off') {
      list.replaceChildren();
      bar.hidden = true;
      if (!wasHidden) notifyLayout();
      return;
    }
    const allSorted = [...lines.values()].sort((a, b) => a.seq - b.seq);
    const visible = mode === 'zh' && localPreview
      ? [localPreview]
      : allSorted.filter(entry => Boolean(entry.texts?.[mode])).slice(-1);

    if (!visible.length) {
      if (teacher && capturing) {
        const hint = document.createElement('p');
        hint.className = 'caption-placeholder';
        hint.textContent = !micActive
          ? '即時字幕已啟用，開啟麥克風後開始辨識…'
          : recState === 'listening'
            ? '即時字幕收音中，說話後會顯示於此…'
            : '即時字幕正在重新連線語音辨識…';
        list.replaceChildren(hint);
        bar.hidden = false;
      } else {
        list.replaceChildren();
        bar.hidden = true;
      }
      if (wasHidden !== bar.hidden) notifyLayout();
      return;
    }

    list.replaceChildren(...visible.map(entry => {
      const item = document.createElement('div');
      item.className = 'caption-line';
      if (mode === 'zh' ? entry.interim : entry.preview) item.classList.add('is-interim');

      const primaryEl = document.createElement('p');
      primaryEl.className = 'caption-primary';
      primaryEl.textContent = entry.texts[mode];
      item.append(primaryEl);
      return item;
    }));
    bar.hidden = false;
    if (wasHidden !== bar.hidden) notifyLayout();
  }

  function scheduleFade() {
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      if (closed) return;
      lines.clear();
      localPreview = null;
      renderLines();
    }, FADE_AFTER_MS);
  }

  function setMode(nextMode) {
    if (!VALID_MODES.has(nextMode)) return;
    mode = nextMode;
    saveMode(mode);
    if (menuSelect && menuSelect.value !== mode) menuSelect.value = mode;
    if (barSelect && barSelect.value !== mode) barSelect.value = mode;
    renderLines();
    announceLanguage();
  }

  function announceLanguage() {
    if (previewTranslations) postCaption({ kind: 'language', language: mode });
  }

  function postCaption(payload) {
    if (closed) return;
    send(payload).then(result => {
      if (closed || payload.kind !== 'final' || !result) return;
      if (result.errorStatus && result.errorStatus !== 'missing-key') {
        const detail = result.errorDetail ? `：${result.errorDetail}` : '';
        status(`Gemini 翻譯失敗（${result.errorStatus}${detail}），暫時保留可用字幕。`);
      }
    }).catch(() => { /* Transient network errors should not interrupt speech recognition. */ });
  }

  function flushInterim() {
    clearTimeout(interimTimer);
    interimTimer = null;
    const text = pendingInterim.trim().slice(0, MAX_CAPTION_CHARS);
    pendingInterim = '';
    if (!text || !capturing || !micActive || closed) return;
    lastInterimSentAt = Date.now();
    postCaption({ id: currentId, kind: 'interim', text, update: ++interimSequence });
  }

  function queueInterim(text) {
    pendingInterim = text.slice(0, MAX_CAPTION_CHARS);
    const elapsed = Date.now() - lastInterimSentAt;
    if (elapsed >= INTERIM_THROTTLE_MS) {
      flushInterim();
    } else if (!interimTimer) {
      interimTimer = setTimeout(flushInterim, INTERIM_THROTTLE_MS - elapsed);
    }
  }

  function showLocalCaption(id, text, interim) {
    localPreview = { id, interim, texts: { zh: text } };
    scheduleFade();
    if (mode === 'zh') renderLines();
  }

  function commitFinal(rawText) {
    const chunks = splitCaptionChunks(rawText, MAX_CAPTION_CHARS);
    if (!chunks.length) return;
    clearTimeout(interimTimer);
    interimTimer = null;
    pendingInterim = '';
    lastInterimText = '';
    lastInterimSentAt = 0;
    for (let i = 0; i < chunks.length; i++) {
      const id = i === 0 ? currentId : crypto.randomUUID();
      if (i === 0) currentId = crypto.randomUUID();
      showLocalCaption(id, chunks[i], false);
      postCaption({ id, kind: 'final', text: chunks[i], languages: ALL_LANGUAGES });
    }
  }

  function stopMicMonitor() {
    if (!micMonitor) return;
    clearInterval(micMonitor.timer);
    micMonitor.context.close().catch(() => {});
    micMonitor = null;
    voiceStartedAt = 0;
    lastVoiceAt = 0;
  }

  function syncMicMonitor() {
    const needed = Boolean(!closed && teacher && capturing && micActive && micTrack &&
      micTrack.readyState !== 'ended' && window.AudioContext && typeof MediaStream === 'function');
    if (!needed) {
      stopMicMonitor();
      return;
    }
    if (micMonitor && micMonitor.track === micTrack) return;
    stopMicMonitor();
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      const source = context.createMediaStreamSource(new MediaStream([micTrack]));
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const timer = setInterval(() => {
        if (closed || !capturing || !micActive) return;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        const rms = Math.sqrt(sum / samples.length);
        const now = Date.now();
        if (rms >= MIC_VOICE_THRESHOLD) {
          if (!voiceStartedAt) voiceStartedAt = now;
          lastVoiceAt = now;
        } else if (voiceStartedAt && now - lastVoiceAt > 1500) {
          voiceStartedAt = 0;
        }
      }, 250);
      micMonitor = { track: micTrack, context, timer };
      context.resume().catch(() => {});
    } catch {
      stopMicMonitor();
    }
  }

  function stopWatchdog() {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }

  function startWatchdog() {
    stopWatchdog();
    if (closed || !teacher || !capturing || !micActive) return;
    watchdogTimer = setInterval(() => {
      if (closed || !capturing || !micActive) return;
      const now = Date.now();
      if (!running && !restartTimer) {
        startRecognition();
        return;
      }
      if (!running || recState !== 'listening') return;
      // 偵測到老師持續說話但辨識器久未吐出結果，判定 Web Speech 靜默假死並主動重啟。
      if (voiceStartedAt && now - voiceStartedAt >= speechStallMs && now - lastResultAt >= speechStallMs) {
        voiceStartedAt = 0;
        restartRecognitionNow(false);
        return;
      }
      // 定期於句尾空檔無縫輪換乾淨實例，避開瀏覽器約 60 秒強制斷線與長會話累積卡頓。
      const sessionAge = now - startedAt;
      if (sessionAge >= forceRefreshMs || (sessionAge >= idleRefreshMs && !lastInterimText)) {
        restartRecognitionNow(false);
      }
    }, watchdogIntervalMs);
  }

  function stopRecognition({ useAbort = false, flushFinal = false } = {}) {
    clearTimeout(restartTimer);
    restartTimer = null;
    clearTimeout(startTimeoutTimer);
    startTimeoutTimer = null;
    clearTimeout(interimTimer);
    interimTimer = null;
    if (flushFinal && lastInterimText) {
      commitFinal(lastInterimText);
    } else {
      pendingInterim = '';
      lastInterimText = '';
    }
    const active = recognition;
    recognition = null;
    running = false;
    recState = 'idle';
    if (active) {
      active.onresult = active.onerror = active.onend = active.onstart =
        active.onspeechstart = active.onsoundstart = null;
      try {
        if (useAbort && typeof active.abort === 'function') active.abort();
        else active.stop();
      } catch {
        try { active.stop(); } catch {}
      }
    }
  }

  function scheduleRestart(delayOverride) {
    if (closed || !capturing || !micActive) return;
    recState = 'restarting';
    syncToggleLabel();
    renderLines();
    const delay = delayOverride ?? (consecutiveErrors > 0
      ? Math.min(3000, restartBaseDelayMs * (2 ** Math.min(consecutiveErrors, 4)))
      : restartBaseDelayMs);
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      startRecognition();
    }, delay);
  }

  function restartRecognitionNow(notify = false) {
    if (closed || !teacher || !capturing || !micActive) return;
    consecutiveErrors = 0;
    voiceStartedAt = 0;
    stopRecognition({ useAbort: true, flushFinal: true });
    recState = 'restarting';
    syncToggleLabel();
    if (notify) status('正在重新啟動即時字幕…');
    scheduleRestart(120);
  }

  function startRecognition() {
    if (closed || !teacher || !capturing || !micActive || running || !SpeechRecognitionCtor) return;
    stopRecognition({ useAbort: true });
    lastInterimSentAt = 0;
    const rec = new SpeechRecognitionCtor();
    rec.lang = 'zh-TW';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recognition = rec;
    running = true;
    recState = 'starting';
    syncToggleLabel();

    startTimeoutTimer = setTimeout(() => {
      startTimeoutTimer = null;
      if (closed || recognition !== rec || recState !== 'starting') return;
      consecutiveErrors++;
      stopRecognition({ useAbort: true });
      scheduleRestart();
    }, startTimeoutMs);

    rec.onstart = () => {
      if (closed || recognition !== rec) return;
      clearTimeout(startTimeoutTimer);
      startTimeoutTimer = null;
      consecutiveErrors = 0;
      recState = 'listening';
      startedAt = Date.now();
      lastActivityAt = startedAt;
      lastResultAt = startedAt;
      voiceStartedAt = 0;
      syncToggleLabel();
      renderLines();
    };

    rec.onsoundstart = () => {
      if (recognition === rec) lastActivityAt = Date.now();
    };

    rec.onspeechstart = () => {
      if (recognition === rec) lastActivityAt = Date.now();
    };

    rec.onresult = event => {
      if (closed || recognition !== rec || !capturing || !micActive) return;
      const now = Date.now();
      lastActivityAt = now;
      lastResultAt = now;
      voiceStartedAt = 0;
      consecutiveErrors = 0;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result.isFinal) continue;
        const transcript = result[0]?.transcript?.trim() ?? '';
        if (!transcript) continue;
        commitFinal(transcript);
      }
      const interimChunk = Array.from(event.results).filter(result => !result.isFinal)
        .map(result => result[0]?.transcript ?? '').join('').trim();
      if (interimChunk) {
        lastInterimText = interimChunk;
        if (interimChunk.length >= longInterimLimit) {
          // 連續不間斷長句達到安全上限時主動分段定稿並輪換辨識，避免觸發 500 字上限或停滯。
          commitFinal(interimChunk);
          restartRecognitionNow(false);
          return;
        }
        showLocalCaption(currentId, interimChunk, true);
        queueInterim(interimChunk);
      } else {
        lastInterimText = '';
      }
    };

    rec.onerror = event => {
      if (closed || recognition !== rec) return;
      const code = event.error;
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        capturing = false;
        stopWatchdog();
        stopMicMonitor();
        stopRecognition({ useAbort: true });
        syncToggleLabel();
        renderLines();
        status('無法存取麥克風語音辨識權限，已關閉即時字幕。');
        return;
      }
      if (code !== 'no-speech' && code !== 'aborted') {
        consecutiveErrors++;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          capturing = false;
          stopWatchdog();
          stopMicMonitor();
          stopRecognition({ useAbort: true, flushFinal: true });
          syncToggleLabel();
          renderLines();
          status('即時語音辨識連續連線失敗，已暫停字幕，請稍後重試。');
        }
      }
    };

    rec.onend = () => {
      if (recognition !== rec) return;
      clearTimeout(startTimeoutTimer);
      startTimeoutTimer = null;
      running = false;
      recognition = null;
      if (lastInterimText) {
        commitFinal(lastInterimText);
      } else if (pendingInterim) {
        flushInterim();
        currentId = crypto.randomUUID();
      } else {
        currentId = crypto.randomUUID();
      }
      if (!closed && capturing && micActive) {
        scheduleRestart();
      } else {
        recState = 'idle';
        syncToggleLabel();
      }
    };

    try {
      rec.start();
    } catch {
      clearTimeout(startTimeoutTimer);
      startTimeoutTimer = null;
      running = false;
      recognition = null;
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        capturing = false;
        stopWatchdog();
        stopMicMonitor();
        recState = 'idle';
        syncToggleLabel();
        renderLines();
        status('即時語音辨識啟動失敗，已暫停字幕，請稍後重試。');
      } else {
        scheduleRestart();
      }
    }
  }

  function onOnline() {
    if (closed || !teacher || !capturing || !micActive) return;
    consecutiveErrors = 0;
    if (!running) {
      clearTimeout(restartTimer);
      restartTimer = null;
      startRecognition();
    } else if (Date.now() - lastActivityAt > 10000) {
      restartRecognitionNow(false);
    }
  }

  function onVisibilityChange() {
    if (closed || !teacher || !capturing || !micActive || document.hidden) return;
    if (!running && !restartTimer) startRecognition();
  }

  function onBadgeClick() {
    if (closed || !teacher || !capturing || !micActive) return;
    restartRecognitionNow(true);
  }

  function onBadgeKeyDown(event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onBadgeClick();
    }
  }

  function toggleCapture() {
    if (!teacher || closed) return;
    onTogglePopover?.();
    if (!capturing) {
      if (!SpeechRecognitionCtor) {
        status('此瀏覽器不支援即時語音辨識，建議使用電腦版 Chrome 或 Edge。');
        return;
      }
      capturing = true;
      consecutiveErrors = 0;
      currentId = crypto.randomUUID();
      if (mode === 'off') setMode('zh');
      syncToggleLabel();
      renderLines();
      if (micActive) {
        startRecognition();
        startWatchdog();
        syncMicMonitor();
        status('已開啟即時字幕。');
      } else {
        status('已啟用即時字幕；開啟麥克風後將自動開始辨識。');
      }
    } else {
      capturing = false;
      stopWatchdog();
      stopMicMonitor();
      stopRecognition({ useAbort: true, flushFinal: true });
      lines.clear();
      localPreview = null;
      syncToggleLabel();
      renderLines();
      postCaption({ kind: 'clear' });
      status('已關閉即時字幕。');
    }
  }

  if (toggleBtn) toggleBtn.onclick = toggleCapture;
  if (statusPill && teacher) {
    statusPill.addEventListener('click', onBadgeClick);
    statusPill.addEventListener('keydown', onBadgeKeyDown);
  }
  if (menuSelect) menuSelect.onchange = () => {
    setMode(menuSelect.value);
    onTogglePopover?.();
  };
  if (barSelect) barSelect.onchange = () => setMode(barSelect.value);
  if (teacher) {
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  syncToggleLabel();
  renderLines();
  announceLanguage();

  return {
    receive(event) {
      if (closed) return;
      if (event.clear) {
        clearTimeout(fadeTimer);
        lines.clear();
        localPreview = null;
        renderLines();
        return;
      }
      const existing = lines.get(event.id);
      if (existing && existing.revision > event.revision) return;
      if (localPreview?.id === event.id && (event.revision ?? 0) >= 1) localPreview = null;
      lines.set(event.id, {
        id: event.id,
        seq: event.seq ?? existing?.seq ?? Date.now(),
        revision: event.revision ?? 0,
        speaker: event.speaker ?? existing?.speaker ?? '',
        interim: Boolean(event.interim),
        preview: Boolean(event.preview),
        refined: Boolean(event.refined),
        texts: event.refined ? { ...event.texts } : { ...(existing?.texts ?? {}), ...(event.texts ?? {}) },
        at: event.at ?? existing?.at ?? '',
      });
      if (lines.size > 6) {
        const oldest = [...lines.values()].sort((a, b) => a.seq - b.seq)[0];
        if (oldest) lines.delete(oldest.id);
      }
      scheduleFade();
      renderLines();
    },
    setMicActive(active, track = null) {
      if (closed) return;
      const nextActive = Boolean(active);
      const trackChanged = micTrack !== (nextActive ? track : null);
      micTrack = nextActive ? track : null;
      if (micActive === nextActive) {
        if (trackChanged && capturing) syncMicMonitor();
        return;
      }
      micActive = nextActive;
      syncToggleLabel();
      renderLines();
      if (capturing) {
        if (micActive) {
          startRecognition();
          startWatchdog();
          syncMicMonitor();
        } else {
          stopWatchdog();
          stopMicMonitor();
          stopRecognition({ useAbort: false, flushFinal: true });
          currentId = crypto.randomUUID();
          syncToggleLabel();
        }
      }
    },
    resetRoom() {
      if (closed) return;
      clearTimeout(fadeTimer);
      lines.clear();
      localPreview = null;
      currentId = crypto.randomUUID();
      renderLines();
      if (capturing && micActive) {
        stopRecognition({ useAbort: true });
        startRecognition();
        startWatchdog();
        syncMicMonitor();
      }
    },
    close() {
      closed = true;
      capturing = false;
      clearTimeout(fadeTimer);
      stopWatchdog();
      stopMicMonitor();
      stopRecognition({ useAbort: true });
      lines.clear();
      if (bar) bar.hidden = true;
      if (list) list.replaceChildren();
      if (toggleBtn) {
        toggleBtn.hidden = true;
        toggleBtn.onclick = null;
      }
      if (statusPill && teacher) {
        statusPill.removeEventListener('click', onBadgeClick);
        statusPill.removeEventListener('keydown', onBadgeKeyDown);
      }
      if (teacher) {
        window.removeEventListener('online', onOnline);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (menuWrap) menuWrap.hidden = true;
      if (menuSelect) menuSelect.onchange = null;
      if (barSelect) barSelect.onchange = null;
    },
  };
}
