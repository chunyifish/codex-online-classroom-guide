const STORAGE_KEY = 'classroom-caption-mode';

export const CAPTION_MODES = [
  ['zh', '繁體中文'],
  ['en', 'English'],
  ['ja', '日本語'],
  ['vi', 'Tiếng Việt'],
  ['th', 'ภาษาไทย'],
  ['zh-en', '中英雙語'],
  ['zh-ja', '中日雙語'],
  ['zh-vi', '中越雙語'],
  ['zh-th', '中泰雙語'],
  ['off', '關閉字幕'],
];

const ALL_LANGUAGES = ['zh', 'en', 'ja', 'vi', 'th'];
const VALID_MODES = new Set(CAPTION_MODES.map(([value]) => value));
const INTERIM_THROTTLE_MS = 300;
const FADE_AFTER_MS = 10000;

function readSavedMode() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return VALID_MODES.has(saved) ? saved : 'zh';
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

export function liveCaptions({ view, teacher, send, status, onTogglePopover }) {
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
  let consecutiveErrors = 0;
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

  function renderLines() {
    if (closed || !bar || !list) return;
    const sorted = [...lines.values()].sort((a, b) => a.seq - b.seq).slice(-2);
    if (mode === 'off' || !sorted.length) {
      list.replaceChildren();
      bar.hidden = !(teacher && capturing && mode !== 'off');
      return;
    }
    const bilingual = mode.includes('-');
    const [primaryLang, secondaryLang] = bilingual ? mode.split('-') : [mode, null];

    list.replaceChildren(...sorted.map(entry => {
      const item = document.createElement('div');
      item.className = 'caption-line';
      if (entry.interim) item.classList.add('is-interim');

      const texts = entry.texts ?? {};
      const primaryText = texts[primaryLang] || texts.zh || '';
      const secondaryText = secondaryLang ? (texts[secondaryLang] || '') : '';

      const primaryEl = document.createElement('p');
      primaryEl.className = 'caption-primary';
      if (!bilingual && primaryLang !== 'zh' && !texts[primaryLang] && texts.zh) {
        primaryEl.classList.add('is-translating');
      }
      primaryEl.textContent = primaryText;
      item.append(primaryEl);

      if (secondaryText && secondaryText !== primaryText) {
        const secondaryEl = document.createElement('p');
        secondaryEl.className = 'caption-secondary';
        secondaryEl.textContent = secondaryText;
        item.append(secondaryEl);
      }
      return item;
    }));
    bar.hidden = false;
  }

  function scheduleFade() {
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      if (closed) return;
      lines.clear();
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
  }

  function postCaption(payload) {
    if (closed) return;
    send(payload).catch(() => { /* Transient network errors should not interrupt speech recognition. */ });
  }

  function flushInterim() {
    clearTimeout(interimTimer);
    interimTimer = null;
    const text = pendingInterim.trim();
    pendingInterim = '';
    if (!text || !capturing || !micActive || closed) return;
    lastInterimSentAt = Date.now();
    postCaption({ id: currentId, kind: 'interim', text, languages: ALL_LANGUAGES });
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
      let interimChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript?.trim() ?? '';
        if (!transcript) continue;
        if (result.isFinal) {
          clearTimeout(interimTimer);
          interimTimer = null;
          pendingInterim = '';
          const id = currentId;
          currentId = crypto.randomUUID();
          postCaption({ id, kind: 'final', text: transcript, languages: ALL_LANGUAGES });
        } else {
          interimChunk += transcript;
        }
      }
      if (interimChunk) queueInterim(interimChunk);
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

  return {
    receive(event) {
      if (closed) return;
      if (event.clear) {
        clearTimeout(fadeTimer);
        lines.clear();
        renderLines();
        return;
      }
      const existing = lines.get(event.id);
      if (existing && existing.revision > event.revision) return;
      lines.set(event.id, {
        id: event.id,
        seq: event.seq ?? existing?.seq ?? Date.now(),
        revision: event.revision ?? 0,
        speaker: event.speaker ?? existing?.speaker ?? '',
        interim: Boolean(event.interim),
        refined: Boolean(event.refined),
        texts: { ...(existing?.texts ?? {}), ...(event.texts ?? {}) },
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
      if (capturing) {
        if (micActive) startRecognition();
        else stopRecognition();
      }
    },
    resetRoom() {
      if (closed) return;
      clearTimeout(fadeTimer);
      lines.clear();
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
