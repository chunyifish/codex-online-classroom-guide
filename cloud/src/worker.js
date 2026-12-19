import { timingSafeEqualStrings } from './chat-store.js';
export { ClassroomHub } from './classroom-hub.js';

const fixedPrefix = '/ntputec';
const previewPrefix = '/tec';
const reservedPrefixes = new Set(['/t', '/s', '/h', '/tec', '/api']);
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/group.js', ['group.js', 'text/javascript; charset=utf-8']],
  ['/classroom.js', ['classroom.js', 'text/javascript; charset=utf-8']],
  ['/interact-tools.js', ['interact-tools.js', 'text/javascript; charset=utf-8']],
  ['/captions.js', ['captions.js', 'text/javascript; charset=utf-8']],
  ['/breakout.js', ['breakout.js', 'text/javascript; charset=utf-8']],
  ['/lesson-recording.js', ['lesson-recording.js', 'text/javascript; charset=utf-8']],
  ['/teacher-tools.js', ['teacher-tools.js', 'text/javascript; charset=utf-8']],
  ['/attachments.js', ['attachments.js', 'text/javascript; charset=utf-8']],
  ['/history-page.js', ['history-page.js', 'text/javascript; charset=utf-8']],
  ['/teacher/history', ['history.html', 'text/html; charset=utf-8']],
  ['/download.js', ['download.js', 'text/javascript; charset=utf-8']],
  ['/qrcode.js', ['qrcode.js', 'text/javascript; charset=utf-8']],
  ['/soil-meet-logo.svg', ['soil-meet-logo.svg', 'image/svg+xml']],
  ['/soil-meet-icon.svg', ['soil-meet-icon.svg', 'image/svg+xml']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);

function hasPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

export function resolveEntryPrefix(env) {
  const raw = typeof env?.CLASSROOM_ENTRY_PREFIX === 'string' ? env.CLASSROOM_ENTRY_PREFIX.trim() : '';
  if (!raw) return fixedPrefix;
  const normalized = ('/' + raw.replace(/^\/+|\/+$/g, '')).toLowerCase();
  if (!/^\/[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(normalized) || reservedPrefixes.has(normalized)) {
    return fixedPrefix;
  }
  return normalized;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function applyBrandOverrides(html, env) {
  let out = html;
  const unit = typeof env.CLASSROOM_BRAND_UNIT === 'string' ? env.CLASSROOM_BRAND_UNIT.trim() : '';
  // 舊站可能仍帶有成對的學校抬頭與校徽設定。
  if (/^(?:國立)?[臺台]北大學|^北大師培/.test(unit)) return html;
  if (unit) {
    const safeUnit = escapeHtml(unit);
    out = out
      .replace('<title>SOIL Meet</title>', () => `<title>${safeUnit}｜SOIL Meet</title>`)
      .replace('id="classroom-brand-unit"><', () => `id="classroom-brand-unit">${safeUnit}<`)
      .replace('這是 SOIL Meet 的固定學生入口。', () => `這是${safeUnit}的固定學生入口。`);
  }
  const logoRaw = typeof env.CLASSROOM_BRAND_LOGO === 'string' ? env.CLASSROOM_BRAND_LOGO.trim() : '';
  if (logoRaw) {
    try {
      const parsed = new URL(logoRaw);
      if (parsed.protocol === 'https:' && !/(^|\.)ntpu\.edu\.tw$/.test(parsed.hostname)) {
        const imgTag = `<img src="${escapeHtml(parsed.href)}" width="44" height="44" alt="" loading="lazy" referrerpolicy="no-referrer">`;
        out = out.replace('<span class="classroom-brand" id="classroom-brand">', match => match + imgTag);
      }
    } catch { /* Ignore invalid logo URLs and keep the fallback emblem. */ }
  }
  return out;
}

function securityHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const entryPrefix = resolveEntryPrefix(env);
    const isPreview = hasPrefix(url.pathname, previewPrefix);
    const isCustomEntry = entryPrefix !== fixedPrefix && hasPrefix(url.pathname, entryPrefix);
    const isLegacyFixed = hasPrefix(url.pathname, fixedPrefix);
    const isFixed = isPreview || isCustomEntry || isLegacyFixed;
    const routePrefix = isPreview ? previewPrefix : isCustomEntry ? entryPrefix : isLegacyFixed ? fixedPrefix : '';
    const localPath = isFixed ? url.pathname.slice(routePrefix.length) || '/' : url.pathname;
    const normalizedPath = isFixed && localPath === '/teacher' ? '/' : localPath;

    // 選配：若設定 CLASSROOM_ORIGIN_RELAY_KEY，僅允許附帶相同 Bearer 金鑰的上游閘道存取（例如原本 Sites 轉送）。
    if (env.CLASSROOM_ORIGIN_RELAY_KEY) {
      const auth = request.headers.get('Authorization') ?? '';
      const valid = await timingSafeEqualStrings(auth, 'Bearer ' + env.CLASSROOM_ORIGIN_RELAY_KEY);
      if (!valid) {
        return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } });
      }
    }

    // 短路徑轉址：支援可自訂入口前綴（預設 /ntputec），保留既有 /ntputec/* 與原型連結（/?demo=1、/?room=...）。
    if (request.method === 'GET' || request.method === 'HEAD') {
      const shortTargets = new Map([
        ['/t', `${entryPrefix}/teacher`],
        ['/t/', `${entryPrefix}/teacher`],
        ['/h', `${entryPrefix}/teacher/history`],
        ['/h/', `${entryPrefix}/teacher/history`],
        ['/s', entryPrefix],
        ['/s/', entryPrefix],
      ]);
      const targetPath = (url.pathname === '/' && !url.searchParams.has('demo') && !url.searchParams.has('room'))
        ? entryPrefix
        : shortTargets.get(url.pathname);
      if (targetPath) {
        const destination = new URL(targetPath + url.search, url.origin);
        return new Response(null, {
          status: 302,
          headers: {
            Location: destination.pathname + destination.search,
            'Cache-Control': 'no-store',
          },
        });
      }
    }

    const file = staticFiles.get(normalizedPath);
    if (request.method === 'GET' && file) {
      const [filename, contentType] = file;
      const assetUrl = new URL('/' + filename, url.origin);
      const assetResponse = await env.ASSETS.fetch(new Request(assetUrl, { method: 'GET' }));
      if (!assetResponse.ok) {
        return new Response('找不到靜態檔案。', { status: 404, headers: securityHeaders('text/plain; charset=utf-8') });
      }
      if (normalizedPath !== '/' && normalizedPath !== '/teacher/history') {
        return new Response(assetResponse.body, { status: 200, headers: securityHeaders(contentType) });
      }
      let html = await assetResponse.text();
      const useLight = (env.CLASSROOM_DEFAULT_THEME ?? 'light') === 'light' && !url.searchParams.has('demo');
      if (useLight) {
        html = html.replace(/<html(?=\s|>)/i, '<html data-classroom-theme="light"');
      }
      const entryAttr = isFixed ? ` data-entry-prefix="${routePrefix}"` : '';
      html = html.replace(/<html\b[^>]*>/i, tag => tag.slice(0, -1) + ` data-cloud-classroom${entryAttr}>`);
      html = applyBrandOverrides(html, env);
      if (isFixed) {
        const assetBase = routePrefix;
        html = html
          .replace('href="/style.css"', `href="${assetBase}/style.css"`)
          .replaceAll('"/soil-meet-', `"${assetBase}/soil-meet-`)
          .replace('src="/app.js"', `src="${assetBase}/app.js"`)
          .replace('src="/history-page.js"', `src="${assetBase}/history-page.js"`)
          .replace('href="/ntputec/teacher/history"', `href="${assetBase}/teacher/history"`)
          .replace('href="/ntputec/teacher"', `href="${assetBase}/teacher"`);
        if (localPath !== '/teacher' && localPath !== '/teacher/history') {
          html = html
            .replace('<form id="entry">', '<form id="entry" hidden>')
            .replace('id="fixed-wait" class="activity-panel" hidden', 'id="fixed-wait" class="activity-panel"');
        }
      }
      return new Response(html, { status: 200, headers: securityHeaders(contentType) });
    }

    if (request.method === 'POST') {
      const origin = request.headers.get('Origin');
      const allowedOrigin = env.MEETING_PUBLIC_ORIGIN || url.origin;
      if (origin !== allowedOrigin) {
        return new Response(JSON.stringify({ error: '請從會議網頁操作。' }), {
          status: 403,
          headers: securityHeaders('application/json; charset=utf-8'),
        });
      }
    }

    // 統一將 /tec/*、自訂入口前綴與 /ntputec/* 導向 Durable Object 的 /ntputec/* 路徑
    const forwardUrl = new URL(request.url);
    if (isFixed && routePrefix !== fixedPrefix) {
      forwardUrl.pathname = fixedPrefix + url.pathname.slice(routePrefix.length);
    }
    const stub = env.CLASSROOM.get(env.CLASSROOM.idFromName('main'));
    return stub.fetch(new Request(forwardUrl, request));
  },
};
