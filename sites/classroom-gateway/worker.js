const endpoints = new Set([
  '/enter', '/events', '/signal', '/leave', '/media', '/media-state', '/moderate',
  '/class-info', '/class-chat', '/class-chat-export', '/class-poll', '/class-vote', '/class-end', '/class-breakout', '/class-caption', '/class-interact',
]);
const assets = new Set([
  '/', '/app.js', '/group.js', '/classroom.js', '/captions.js', '/breakout.js', '/download.js', '/lesson-recording.js',
  '/teacher-tools.js', '/interact-tools.js', '/attachments.js', '/qrcode.js', '/style.css', '/soil-meet-logo.svg', '/soil-meet-icon.svg', '/capabilities',
]);
const fixedPrefix = '/ntputec';
const previewPrefix = '/tec';

function hasPrefix(path, prefix) {
  return path === prefix || path.startsWith(prefix + '/');
}

function fixedUnavailable() {
  return new Response(`<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>SOIL Meet</title>
    <style>body{margin:2rem auto;padding:0 1rem;max-width:30rem;background:#131b21;color:#f0f5f6;
      font:1rem/1.6 system-ui,sans-serif}a{color:#a2e8d0}</style>
    <main><p>SOIL Meet</p><h1>目前無法確認上課狀態</h1>
    <p>教室服務暫時無法連線，請稍候再重新確認。</p><a href="">重新確認</a></main></html>`, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

function failure(status, error) {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const previewPath = hasPrefix(url.pathname, previewPrefix);
    const fixed = previewPath || hasPrefix(url.pathname, fixedPrefix);
    const routePrefix = previewPath ? previewPrefix : fixed ? fixedPrefix : '';
    const path = url.pathname.slice(routePrefix.length) || '/';
    const post = request.method === 'POST';
    const fixedPage = fixed && !post && ['/', '/teacher'].includes(path);
    if (request.method === 'GET' && url.pathname === '/' && !env.CLASSROOM_ORIGIN) {
      return Response.redirect(new URL(fixedPrefix + url.search, url), 302);
    }
    // New entry pages load the updated classroom while open legacy tabs can finish on their existing API.
    const preview = previewPath || fixedPage;
    const allowedAsset = assets.has(path) || (fixed && ['/teacher', '/fixed-class'].includes(path));
    if (post ? !endpoints.has(path) : request.method !== 'GET' || !allowedAsset) {
      return failure(404, '找不到頁面。');
    }
    if (post && request.headers.get('Origin') !== url.origin) {
      return failure(403, '請從教室網頁操作。');
    }
    try {
      const alternateOrigin = fixed ? env.FIXED_CLASSROOM_ORIGIN : env.CLASSROOM_ORIGIN;
      const usePrimary = preview || (fixed && !alternateOrigin);
      const configuredOrigin = usePrimary ? env.PREVIEW_CLASSROOM_ORIGIN : alternateOrigin;
      const origin = new URL(configuredOrigin);
      if (origin.protocol !== 'https:' || origin.origin !== configuredOrigin || url.origin === origin.origin) {
        return fixedPage ? fixedUnavailable() : failure(503, '教室入口尚未設定。');
      }
      const requestOrigin = (usePrimary ? env.PREVIEW_CLASSROOM_REQUEST_ORIGIN
        : fixed ? env.FIXED_CLASSROOM_REQUEST_ORIGIN : undefined) ?? origin.origin;
      const acceptedOrigin = new URL(requestOrigin);
      if (acceptedOrigin.protocol !== 'https:' || acceptedOrigin.origin !== requestOrigin) {
        return fixedPage ? fixedUnavailable() : failure(503, '教室入口尚未設定。');
      }
      const upstreamPath = previewPath ? fixedPrefix + url.pathname.slice(previewPrefix.length) : url.pathname;
      const headers = new Headers(post ? { Origin: requestOrigin, 'Content-Type': 'application/json' } : undefined);
      if (configuredOrigin === env.PREVIEW_CLASSROOM_ORIGIN && env.PREVIEW_CLASSROOM_RELAY_KEY) {
        headers.set('Authorization', 'Bearer ' + env.PREVIEW_CLASSROOM_RELAY_KEY);
      }
      const upstream = await fetch(new URL(upstreamPath, origin), {
        method: request.method,
        redirect: 'manual',
        headers,
        body: post ? request.body : undefined,
      });
      if (upstream.status >= 500 || (upstream.status >= 300 && upstream.status < 400) || (fixedPage && !upstream.ok)) {
        return fixedPage ? fixedUnavailable() : failure(502, '教室伺服器暫時無法連線。');
      }
      const body = preview && fixedPage
        ? (await upstream.text()).replace(/((?:href|src)=")\/ntputec\//g, '$1/tec/')
        : upstream.body;
      return new Response(body, {
        status: upstream.status,
        headers: {
          'Content-Type': upstream.headers.get('Content-Type') ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return fixedPage ? fixedUnavailable() : failure(502, '教室伺服器暫時無法連線。');
    }
  },
};
