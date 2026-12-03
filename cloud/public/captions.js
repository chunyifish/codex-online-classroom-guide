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

export function liveCaptions({ view, teacher, send, status, onTogglePopover, previewTranslations = false }) {
  let closed = false;
  let mode = readSavedMode();
  let capturing = false;
  let micActive = false;
  let recognition = null;
  let running = false;
  let restartTimer = null;
  let interimTimer = null;
  let fadeTimer = null;
  let currentId = crypto.randomUUID();
  let pendingInterim = '';
  let lastInterimSentAt = 0;
  let interimSequence = 0;
  let consecutiveErrors = 0;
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
    } else if (micActive) {
      toggleBtn.textContent = '即時字幕：收音中';
    } else {
      toggleBtn.textContent = '即時字幕：待命（請開麥）';
    }
    if (statusPill) {
      statusPill.hidden = !(teacher && capturing);
      statusPill.textContent = micActive ? '● 字幕收音中' : '◌ 字幕待命（請開麥）';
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
        hint.textContent = micActive ? '即時字幕收音中，說話後會顯示於此…' : '即時字幕已啟用，開啟麥克風後開始辨識…';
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
    const text = pendingInterim.trim();
    pendingInterim = '';
    if (!text || !capturing || !micActive || closed) return;
    lastInterimSentAt = Date.now();
    postCaption({ id: currentId, kind: 'interim', text, update: ++interimSequence });
  }

  function queueInterim(text) {
    pendingInterim = text;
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

  function stopRecognition() {
    clearTimeout(restartTimer);
    restartTimer = null;
    clearTimeout(interimTimer);
    interimTimer = null;
    pendingInterim = '';
    const active = recognition;
    recognition = null;
    running = false;
    if (active) {
      active.onresult = active.onerror = active.onend = active.onstart = null;
      try { active.stop(); } catch {}
    }
  }

  function startRecognition() {
    if (closed || !teacher || !capturing || !micActive || running || !SpeechRecognitionCtor) return;
    stopRecognition();
    lastInterimSentAt = 0;
    const rec = new SpeechRecognitionCtor();
    rec.lang = 'zh-TW';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    recognition = rec;
    running = true;

    rec.onstart = () => {
      consecutiveErrors = 0;
    };

    rec.onresult = event => {
      if (closed || recognition !== rec || !capturing || !micActive) return;
      consecutiveErrors = 0;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result.isFinal) continue;
        const transcript = result[0]?.transcript?.trim() ?? '';
        if (!transcript) continue;
        clearTimeout(interimTimer);
        interimTimer = null;
        pendingInterim = '';
        lastInterimSentAt = 0;
        const id = currentId;
        currentId = crypto.randomUUID();
        showLocalCaption(id, transcript, false);
        postCaption({ id, kind: 'final', text: transcript, languages: ALL_LANGUAGES });
      }
      const interimChunk = Array.from(event.results).filter(result => !result.isFinal)
        .map(result => result[0]?.transcript ?? '').join('').trim();
      if (interimChunk) {
        showLocalCaption(currentId, interimChunk, true);
        queueInterim(interimChunk);
      }
    };

    rec.onerror = event => {
      if (closed || recognition !== rec) return;
      const code = event.error;
      if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
        capturing = false;
        stopRecognition();
        syncToggleLabel();
        renderLines();
        status('無法存取麥克風語音辨識權限，已關閉即時字幕。');
        return;
      }
      if (code !== 'no-speech' && code !== 'aborted') {
        consecutiveErrors++;
        if (consecutiveErrors >= 5) {
          capturing = false;
          stopRecognition();
          syncToggleLabel();
          renderLines();
          status('即時語音辨識連續連線失敗，已暫停字幕，請稍後重試。');
        }
      }
    };

    rec.onend = () => {
      if (recognition !== rec) return;
      running = false;
      recognition = null;
      if (pendingInterim) flushInterim();
      currentId = crypto.randomUUID();
      if (!closed && capturing && micActive) {
        const delay = consecutiveErrors > 0 ? Math.min(3000, 300 * (2 ** consecutiveErrors)) : 300;
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => startRecognition(), delay);
      }
    };

    try {
      rec.start();
    } catch {
      running = false;
      recognition = null;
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
        status('已開啟即時字幕。');
      } else {
        status('已啟用即時字幕；開啟麥克風後將自動開始辨識。');
      }
    } else {
      capturing = false;
      stopRecognition();
      lines.clear();
      localPreview = null;
      syncToggleLabel();
      renderLines();
      postCaption({ kind: 'clear' });
      status('已關閉即時字幕。');
    }
  }

  if (toggleBtn) toggleBtn.onclick = toggleCapture;
  if (menuSelect) menuSelect.onchange = () => {
    setMode(menuSelect.value);
    onTogglePopover?.();
  };
  if (barSelect) barSelect.onchange = () => setMode(barSelect.value);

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
    setMicActive(active) {
      if (closed || micActive === Boolean(active)) return;
      micActive = Boolean(active);
      syncToggleLabel();
      renderLines();
      if (capturing) {
        if (micActive) startRecognition();
        else {
          stopRecognition();
          currentId = crypto.randomUUID();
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
        stopRecognition();
        startRecognition();
      }
    },
    close() {
      closed = true;
      capturing = false;
      clearTimeout(fadeTimer);
      stopRecognition();
      lines.clear();
      if (bar) bar.hidden = true;
      if (list) list.replaceChildren();
      if (toggleBtn) {
        toggleBtn.hidden = true;
        toggleBtn.onclick = null;
      }
      if (menuWrap) menuWrap.hidden = true;
      if (menuSelect) menuSelect.onchange = null;
      if (barSelect) barSelect.onchange = null;
    },
  };
}
