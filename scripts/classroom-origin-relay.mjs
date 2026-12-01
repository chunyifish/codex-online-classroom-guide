import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';

const {
  CLASSROOM_ORIGIN_RELAY_KEY: key,
  CLASSROOM_ORIGIN_RELAY_PORT = '8822',
  CLASSROOM_ORIGIN_SERVICE_PORT = '8820',
} = process.env;
if (!key || !/^[0-9a-f]{64}$/i.test(key)) {
  throw new Error('請先設定教室上游轉送金鑰。');
}

const digest = value => createHash('sha256').update(value).digest();
const expected = digest('Bearer ' + key);

const relay = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
    res.writeHead(401).end();
    return;
  }

  const url = new URL(req.url, 'http://127.0.0.1');
  const fixedRoute = url.pathname === '/ntputec' || url.pathname.startsWith('/ntputec/');
  if (!fixedRoute || !['GET', 'POST'].includes(req.method)) {
    res.writeHead(404).end();
    return;
  }

  const headers = {};
  for (const name of ['origin', 'content-type', 'content-length']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  const upstream = request({
    hostname: '127.0.0.1', port: Number(CLASSROOM_ORIGIN_SERVICE_PORT),
    path: url.pathname + url.search, method: req.method, headers,
  }, response => {
    if (response.headers['content-type']) res.setHeader('Content-Type', response.headers['content-type']);
    res.writeHead(response.statusCode);
    response.on('error', () => res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(45_000, () => upstream.destroy());
  upstream.on('error', () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
  req.pipe(upstream);
});

relay.listen(Number(CLASSROOM_ORIGIN_RELAY_PORT), '127.0.0.1', () => {
  console.log(`教室上游轉送已啟動，回環連接埠 ${relay.address().port}。`);
});
