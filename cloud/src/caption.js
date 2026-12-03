export const CAPTION_LANGUAGES = ['zh', 'en', 'ja', 'vi', 'th'];

export const DEFAULT_CAPTION_MODEL = 'gemini-3.8-flash';
const FALLBACK_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];

const LANGUAGE_NAMES = {
  zh: 'Traditional Chinese (Taiwan usage, 臺灣繁體中文)',
  en: 'English',
  ja: 'Japanese (日本語)',
  vi: 'Vietnamese (Tiếng Việt)',
  th: 'Thai (ภาษาไทย)',
};

const FILLER_ONLY_PATTERN = /^[\s\p{P}\p{S}嗯喔啊哦呃唉欸喂嘿哈呵呢吧呀嘛]+$/u;
const EXCLUDED_MODEL_PATTERN = /(?:tts|image|audio|embed|live|computer-use|robotics|vision|learnlm|gemma|nano)/i;

export function normalizeCaptionLanguages(languages) {
  if (!Array.isArray(languages) || !languages.length) return [...CAPTION_LANGUAGES];
  const valid = [...new Set(languages.filter(code => CAPTION_LANGUAGES.includes(code)))];
  if (!valid.includes('zh')) valid.unshift('zh');
  return valid;
}

export function isFillerCaption(text) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  return !trimmed || FILLER_ONLY_PATTERN.test(trimmed);
}

export function captionPreviewFragment(text, previous = '') {
  const sample = text.slice(0, 160);
  const lastBoundary = [...sample.matchAll(/[，。！？、；：,.!?;:]/gu)].at(-1);
  const phrase = lastBoundary ? sample.slice(0, lastBoundary.index + 1) : '';
  if ((phrase.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 10) return phrase;

  // Unpunctuated Web Speech drafts can still have a prefix that survived consecutive results.
  let end = 0;
  while (end < sample.length && end < previous.length && sample[end] === previous[end]) end++;
  let stable = sample.slice(0, end);
  if (/[a-z0-9]/i.test(sample[end] ?? '') || /[a-z0-9]/i.test(previous[end] ?? '')) {
    stable = stable.replace(/[a-z0-9]+$/i, '');
  }
  stable = stable.trim();
  return (stable.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 12 ? stable : '';
}

function candidateModels(configured, preferred) {
  const list = [];
  for (const name of [preferred, configured, ...FALLBACK_MODELS]) {
    const cleaned = typeof name === 'string' ? name.trim() : '';
    if (cleaned && !list.includes(cleaned)) list.push(cleaned);
  }
  return list;
}

function extractJsonText(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const visible = parts
    .filter(part => part && part.thought !== true && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim();
  const raw = visible || parts.map(part => (typeof part?.text === 'string' ? part.text : '')).join('').trim();
  return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
}

async function readErrorSummary(response) {
  const raw = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(raw);
    const message = parsed?.error?.message;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, 160);
  } catch { /* Fall back to raw text snippet. */ }
  return raw.trim().slice(0, 160);
}

async function discoverFlashModels(apiKey, fetchImpl) {
  try {
    const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return [];
    const data = await response.json();
    const names = (data?.models ?? [])
      .filter(model => Array.isArray(model.supportedGenerationMethods)
        && model.supportedGenerationMethods.includes('generateContent'))
      .map(model => String(model.name ?? '').replace(/^models\//, ''))
      .filter(name => /gemini.*flash/i.test(name) && !EXCLUDED_MODEL_PATTERN.test(name));
    // Prefer higher version numbers & non-preview flash models.
    return [...new Set(names)].sort((a, b) => {
      const score = name => {
        if (name === 'gemini-3.8-flash') return 100;
        if (name === 'gemini-3.1-flash-lite') return 95;
        if (/^gemini-3\./.test(name) && !name.includes('preview')) return 90;
        if (/^gemini-3/.test(name)) return 85;
        if (name === 'gemini-flash-lite-latest') return 80;
        if (name === 'gemini-flash-latest') return 75;
        if (name === 'gemini-2.5-flash-lite') return 70;
        if (name === 'gemini-2.5-flash') return 65;
        return 50;
      };
      return score(b) - score(a);
    });
  } catch {
    return [];
  }
}

export async function refineCaption(
  env,
  { lessonTitle = '', recentContext = [], rawText, languages, preferredModel, preview = false } = {},
  fetchImpl = fetch,
) {
  const cleanedRaw = typeof rawText === 'string' ? rawText.trim() : '';
  const fallback = { texts: { zh: cleanedRaw }, fallback: true, refined: false };
  if (!cleanedRaw) return fallback;

  const apiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) return { ...fallback, errorStatus: 'missing-key', errorDetail: '尚未設定 GEMINI_API_KEY' };

  const configuredModel = (typeof env?.GEMINI_CAPTION_MODEL === 'string' && env.GEMINI_CAPTION_MODEL.trim())
    || DEFAULT_CAPTION_MODEL;
  const queue = candidateModels(configuredModel, preferredModel);
  const tried = new Set();
  let discovered = false;
  const requested = normalizeCaptionLanguages(languages);
  const targetLanguages = preview ? requested.filter(code => code !== 'zh') : requested;
  if (!targetLanguages.length) return fallback;
  const previewDeadline = preview ? Date.now() + 2300 : 0;

  const schemaProperties = {};
  for (const code of targetLanguages) {
    schemaProperties[code] = { type: 'STRING', description: LANGUAGE_NAMES[code] };
  }

  const systemText = preview
    ? 'Translate this provisional Traditional Chinese speech fragment concisely. Preserve its meaning without completing unfinished ideas. Return ONLY JSON with the requested language keys.'
    : 'Fix Taiwan Traditional Chinese ASR errors/punctuation (zh) using lessonTitle and recentContext, then translate concisely into all requested languages. Return ONLY JSON with the exact language keys.';

  const userPayload = {
    lessonTitle,
    recentContext: recentContext.slice(preview ? -1 : -2),
    rawTranscript: cleanedRaw,
    languages: Object.fromEntries(targetLanguages.map(code => [code, LANGUAGE_NAMES[code]])),
  };

  const baseGenerationConfig = {
    temperature: 0.1,
    maxOutputTokens: preview ? 180 : 300,
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: schemaProperties,
      required: targetLanguages,
    },
  };

  const callModel = (model, useThinkingConfig) => {
    const generationConfig = useThinkingConfig
      ? { ...baseGenerationConfig, thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false } }
      : baseGenerationConfig;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    return fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig,
      }),
      signal: AbortSignal.timeout(preview ? Math.max(1, previewDeadline - Date.now()) : 5000),
    });
  };

  let lastStatus = null;
  let lastDetail = '';

  while (queue.length && tried.size < (preview ? 2 : 6) && (!preview || Date.now() < previewDeadline)) {
    const model = queue.shift();
    if (!model || tried.has(model)) continue;
    tried.add(model);

    try {
      const wantsThinking = model.startsWith('gemini-3');
      let response = await callModel(model, wantsThinking);
      // If Gemini rejects thinkingConfig with HTTP 400, immediately retry the same model without thinkingConfig.
      if (response.status === 400 && wantsThinking && (!preview || Date.now() < previewDeadline)) {
        response = await callModel(model, false);
      }

      if (response.status === 429) {
        return { ...fallback, rateLimited: true, errorStatus: 429, errorDetail: await readErrorSummary(response), model };
      }
      if (!response.ok) {
        lastStatus = response.status;
        lastDetail = await readErrorSummary(response);
        if (!preview && (response.status === 404 || response.status === 403) && !discovered) {
          discovered = true;
          const liveModels = await discoverFlashModels(apiKey, fetchImpl);
          for (const live of liveModels.reverse()) {
            if (!tried.has(live) && !queue.includes(live)) queue.unshift(live);
          }
        }
        if (response.status === 404 || response.status === 400 || response.status === 403) continue;
        return { ...fallback, errorStatus: lastStatus, errorDetail: lastDetail, model };
      }

      const payload = await response.json();
      const rawJson = extractJsonText(payload);
      if (!rawJson) {
        lastStatus = 200;
        lastDetail = 'empty-response';
        continue;
      }

      const parsed = JSON.parse(rawJson);
      if (!parsed || typeof parsed !== 'object') {
        lastStatus = 200;
        lastDetail = 'invalid-json';
        continue;
      }

      const texts = {};
      for (const code of targetLanguages) {
        const value = typeof parsed[code] === 'string' ? parsed[code].trim() : '';
        if (value) texts[code] = value;
      }
      if (!preview && !texts.zh) texts.zh = cleanedRaw;
      return { texts, fallback: false, refined: true, model };
    } catch (error) {
      lastStatus = 'network';
      lastDetail = error instanceof Error ? error.message : 'fetch-error';
    }
  }

  if (!preview) console.error('Gemini caption refinement failed', { tried: [...tried], lastStatus, lastDetail });
  return { ...fallback, errorStatus: lastStatus, errorDetail: lastDetail };
}
