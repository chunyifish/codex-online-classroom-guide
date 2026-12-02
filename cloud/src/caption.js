export const CAPTION_LANGUAGES = ['zh', 'en', 'ja', 'vi', 'th'];

const LANGUAGE_NAMES = {
  zh: 'Traditional Chinese (Taiwan usage, 臺灣繁體中文)',
  en: 'English',
  ja: 'Japanese (日本語)',
  vi: 'Vietnamese (Tiếng Việt)',
  th: 'Thai (ภาษาไทย)',
};

const FILLER_ONLY_PATTERN = /^[\s\p{P}\p{S}嗯喔啊哦呃唉欸喂嘿哈呵呢吧呀嘛]+$/u;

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

export async function refineCaption(env, { lessonTitle = '', recentContext = [], rawText, languages } = {}, fetchImpl = fetch) {
  const cleanedRaw = typeof rawText === 'string' ? rawText.trim() : '';
  const fallback = { texts: { zh: cleanedRaw }, fallback: true, refined: false };
  if (!cleanedRaw) return fallback;

  const apiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) return fallback;

  const model = (typeof env?.GEMINI_CAPTION_MODEL === 'string' && env.GEMINI_CAPTION_MODEL.trim())
    || 'gemini-2.5-flash-lite';
  const targetLanguages = normalizeCaptionLanguages(languages);

  const schemaProperties = {};
  for (const code of targetLanguages) {
    schemaProperties[code] = { type: 'STRING', description: LANGUAGE_NAMES[code] };
  }

  const systemText = [
    'You are a real-time classroom caption editor and translator.',
    'Correct speech recognition errors (homophones, technical terms, punctuation) in Taiwan Traditional Chinese (zh) using the lesson title and recent context.',
    'Translate the corrected sentence naturally and concisely into every requested language.',
    'Preserve the speaker\'s meaning without adding explanations, commentary, or extra sentences.',
    'Return ONLY a JSON object with the exact requested language keys.',
  ].join(' ');

  const userPayload = {
    lessonTitle,
    recentContext: recentContext.slice(-2),
    rawTranscript: cleanedRaw,
    languages: Object.fromEntries(targetLanguages.map(code => [code, LANGUAGE_NAMES[code]])),
  };

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts: [{ text: JSON.stringify(userPayload) }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: schemaProperties,
            required: targetLanguages,
          },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (response.status === 429) {
      return { ...fallback, rateLimited: true };
    }
    if (!response.ok) return fallback;

    const payload = await response.json();
    const rawJson = payload?.candidates?.[0]?.content?.parts
      ?.map(part => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
    if (!rawJson) return fallback;

    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return fallback;

    const texts = {};
    for (const code of targetLanguages) {
      const value = typeof parsed[code] === 'string' ? parsed[code].trim() : '';
      if (value) texts[code] = value;
    }
    if (!texts.zh) texts.zh = cleanedRaw;
    return { texts, fallback: false, refined: true };
  } catch {
    return fallback;
  }
}
