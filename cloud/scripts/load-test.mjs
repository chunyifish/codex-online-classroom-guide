#!/usr/bin/env node
/**
 * Cloudflare 雲端版 200 人混合壓測工具（選項 B）
 *
 * 結合：
 *   1. Node.js 虛擬學生（完整執行 /enter、/events 長輪詢、自動回應投票／文字雲／簡答／評分／搶答，並支援聊天／舉手／表情）
 *   2. 無頭 Edge 瀏覽器學生（透過 CDP 建立獨立無痕分頁，真正載入教室前端並建立 WebRTC 影音連線）
 *
 * 用法範例：
 *   # 1) 本機 wrangler dev 自動全套驗收（自己開測試課 → 50→100→150→199 → 全互動驗收 → 收尾）
 *   node cloud/scripts/load-test.mjs --url http://127.0.0.1:8787 --self-test --teacher-code <本機測試密碼> --steps 50,100,150,199 --browsers 5
 *
 *   # 2) 搭配正式雲端站測試課（老師實機開課＋手機入班，終端機互動控制階梯加人）
 *   node cloud/scripts/load-test.mjs --url https://<你的教室網域> --steps 49,99,149,198 --browsers 10
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_DIR = path.resolve(SCRIPT_DIR, '..');

const REACTIONS = ['love', 'like', 'celebrate', 'clap', 'laugh', 'surprise', 'sad', 'think', 'disagree'];
const SAMPLE_WORDS = [
  '專注', '清楚', '有趣', '實用', '互動佳', '收穫滿滿', '想再練習', '案例好懂',
  '節奏剛好', '視覺化', '合作學習', '重點明確', '容易理解', '反思', '延伸應用',
];
const SAMPLE_SHORT_ANSWERS = [
  '剛才的實例說明很清楚，能直接對應到日常教學情境。',
  '我覺得把重點拆成三步驟後更容易記憶與操作。',
  '希望等一下可以再多示範一個常見錯誤的解法。',
  '這個概念和上週教的單元互相呼應，幫助很大。',
  '目前進度剛好，簡報圖表搭配口頭說明很直覺。',
  '實作練習若能先看一次範例，上手速度會更快。',
];
const SAMPLE_CHATS = [
  '老師聲音很清楚！',
  '畫面看得很清楚，謝謝老師。',
  '剛剛那個例子很有幫助。',
  '收到，沒問題！',
  '請問簡報等一下可以存檔複習嗎？',
  '了解，感謝說明！',
  '這個做法很直覺。',
  '這一段重點有記下來了。',
];

function parseArgs(argv) {
  const opts = {
    url: 'http://127.0.0.1:8787',
    prefix: '/ntputec',
    steps: null,
    students: 198,
    browsers: 10,
    rampMs: 50,
    duration: 600,
    responseWindowMs: 2500,
    buzzContenders: 30,
    chatRate: 12,
    handCount: 8,
    reactionRate: 18,
    autoRespond: true,
    autoActivity: true,
    checkOverflow: true,
    selfTest: false,
    localDev: false,
    localPort: 0,
    teacherCode: '',
    lessonTitle: '200人混合壓測驗證課',
    teacherName: '壓測教師',
    edgePath: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`參數 ${arg} 缺少值`);
      return argv[++i];
    };
    const [flag, inlineValue] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null];
    const val = () => (inlineValue !== null ? inlineValue : next());

    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--url':
        opts.url = val().replace(/\/+$/, '');
        break;
      case '--prefix': {
        const raw = val().trim();
        opts.prefix = raw.startsWith('/') ? raw.replace(/\/+$/, '') : '/' + raw.replace(/\/+$/, '');
        break;
      }
      case '--steps':
        opts.steps = val()
          .split(',')
          .map(s => Number.parseInt(s.trim(), 10))
          .filter(n => Number.isInteger(n) && n > 0);
        if (!opts.steps.length) throw new Error('--steps 請提供正整數逗號清單，例如 50,100,150,198');
        opts.students = opts.steps[opts.steps.length - 1];
        break;
      case '--students':
        opts.students = Number.parseInt(val(), 10);
        break;
      case '--browsers':
        opts.browsers = Number.parseInt(val(), 10);
        break;
      case '--ramp-ms':
        opts.rampMs = Number.parseInt(val(), 10);
        break;
      case '--duration':
        opts.duration = Number.parseInt(val(), 10);
        break;
      case '--response-window-ms':
        opts.responseWindowMs = Number.parseInt(val(), 10);
        break;
      case '--buzz-contenders':
        opts.buzzContenders = Number.parseInt(val(), 10);
        break;
      case '--chat-rate':
        opts.chatRate = Number.parseFloat(val());
        break;
      case '--hand-count':
        opts.handCount = Number.parseInt(val(), 10);
        break;
      case '--reaction-rate':
        opts.reactionRate = Number.parseFloat(val());
        break;
      case '--auto-respond':
        opts.autoRespond = true;
        break;
      case '--no-auto-respond':
        opts.autoRespond = false;
        break;
      case '--auto-activity':
        opts.autoActivity = true;
        break;
      case '--no-auto-activity':
        opts.autoActivity = false;
        break;
      case '--check-overflow':
        opts.checkOverflow = true;
        break;
      case '--no-check-overflow':
        opts.checkOverflow = false;
        break;
      case '--self-test':
        opts.selfTest = true;
        break;
      case '--local-dev':
        opts.localDev = true;
        opts.selfTest = true;
        break;
      case '--local-port':
        opts.localPort = Number.parseInt(val(), 10);
        break;
      case '--teacher-code':
        opts.teacherCode = val();
        break;
      case '--lesson-title':
        opts.lessonTitle = val();
        break;
      case '--edge-path':
        opts.edgePath = val();
        break;
      default:
        throw new Error(`不支援的參數：${arg}`);
    }
  }

  if (opts.localDev) {
    if (opts.localPort > 0) opts.url = `http://127.0.0.1:${opts.localPort}`;
    if (!opts.teacherCode) opts.teacherCode = 'local-load-test';
  }
  if (!opts.steps) opts.steps = [opts.students];
  if (!Number.isInteger(opts.students) || opts.students < 1 || opts.students > 250) {
    throw new Error('--students 須為 1 到 250 的整數');
  }
  if (!Number.isInteger(opts.browsers) || opts.browsers < 0 || opts.browsers > opts.students) {
    throw new Error('--browsers 須介於 0 與 --students 之間');
  }
  if (!Number.isInteger(opts.duration) || opts.duration < 15 || opts.duration > 3600) {
    throw new Error('--duration 須介於 15 到 3600 秒之間');
  }
  return opts;
}

function printHelp() {
  console.log(`
Cloudflare 雲端版 200 人混合壓測工具（選項 B）

常用選項：
  --url <網址>                教室基底網址（預設 http://127.0.0.1:8787）
  --prefix <前綴>             入口前綴（預設 /ntputec）
  --steps <逗號數字>          階梯學生人數，例如 49,99,149,198（搭配 1 師＋1 手機 = 200 人）
  --students <人數>           單一步驟目標虛擬學生數（預設 198）
  --browsers <人數>           其中以無頭 Edge 開啟真實瀏覽器的學生數（預設 10，設 0 則純 HTTP）
  --ramp-ms <毫秒>            每位 HTTP 學生入班間隔（預設 50ms）
  --duration <秒>             最長運行保險時間（預設 600 秒）
  --response-window-ms <毫秒> 收到老師出題後的模擬作答分散時間（預設 2500ms）
  --chat-rate <則/分>         背景自動聊天頻率（預設 12）
  --hand-count <人數>         背景自動舉手維持人數（預設 8）
  --reaction-rate <個/分>     背景自動表情頻率（預設 18）
  --no-auto-respond           關閉自動作答老師發出的投票／文字雲／簡答／評分／搶答
  --no-auto-activity          關閉背景聊天／舉手／表情
  --no-check-overflow         跳過滿編後的第 201 人 409 驗證
  --self-test                 本機自動開課並完整跑完所有活動與分組驗證（需搭配 --teacher-code）
  --local-dev                 自動啟動隔離的本機 wrangler dev 並執行 --self-test（結束後自動停機清理）
  --local-port <埠號>         --local-dev 使用的本機埠號（預設 8797）
  --teacher-code <密碼>       僅供 --self-test 開課使用

互動模式指令（非 --self-test）：
  next                        進入下一個人數階梯
  chat <數量>                 立刻觸發一波學生聊天（預設 15 則）
  hand <數量>                 立刻讓多位學生舉手（預設 10 人）
  lower                       放下所有虛擬學生的舉手
  react <數量>                立刻觸發一波表情（預設 25 個）
  overflow                    測試再塞 1 位超額學生（確認滿 200 人回 409）
  status                      印出即時統計與延遲分位數
  quit                        所有虛擬學生優雅離場並輸出最終報告
`.trim());
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const randBetween = (min, max) => min + Math.floor(Math.random() * Math.max(1, max - min + 1));

class Metrics {
  constructor() {
    this.byEndpoint = new Map();
    this.startedAt = Date.now();
  }

  record(name, ms, status, ok, expectedConflict = false) {
    let bucket = this.byEndpoint.get(name);
    if (!bucket) {
      bucket = { count: 0, ok: 0, errors: 0, expected409: 0, statuses: new Map(), samples: [] };
      this.byEndpoint.set(name, bucket);
    }
    bucket.count++;
    bucket.statuses.set(status, (bucket.statuses.get(status) ?? 0) + 1);
    if (ok) bucket.ok++;
    else if (expectedConflict && status === 409) bucket.expected409++;
    else bucket.errors++;
    if (bucket.samples.length < 4000) bucket.samples.push(ms);
  }

  summarize() {
    const rows = [];
    for (const [name, b] of [...this.byEndpoint.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = [...b.samples].sort((a, b) => a - b);
      const pct = p => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]) : 0);
      const statusSummary = [...b.statuses.entries()].map(([code, n]) => `${code}:${n}`).join(' ');
      rows.push({
        endpoint: name,
        total: b.count,
        ok: b.ok,
        expected409: b.expected409,
        errors: b.errors,
        p50: pct(0.5),
        p95: pct(0.95),
        max: sorted.length ? Math.round(sorted[sorted.length - 1]) : 0,
        statuses: statusSummary,
      });
    }
    return rows;
  }

  printTable(title = '端點效能與狀態統計') {
    const elapsedSec = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    console.log(`\n=== ${title}（已運行 ${elapsedSec}s）===`);
    const rows = this.summarize();
    if (!rows.length) {
      console.log('（尚無請求紀錄）');
      return;
    }
    console.log(
      '端點'.padEnd(22) +
      '總數'.padStart(7) +
      '成功'.padStart(7) +
      '異常'.padStart(6) +
      'p50ms'.padStart(8) +
      'p95ms'.padStart(8) +
      'maxms'.padStart(8) +
      '  狀態碼分布',
    );
    console.log('-'.repeat(88));
    for (const r of rows) {
      console.log(
        r.endpoint.padEnd(22) +
        String(r.total).padStart(7) +
        String(r.ok).padStart(7) +
        String(r.errors).padStart(6) +
        String(r.p50).padStart(8) +
        String(r.p95).padStart(8) +
        String(r.max).padStart(8) +
        `  ${r.statuses}`,
      );
    }
  }
}

async function apiCall(baseUrl, prefix, endpoint, body, metrics, metricName, options = {}) {
  const url = `${baseUrl}${prefix}${endpoint}`;
  const origin = new URL(baseUrl).origin;
  const t0 = performance.now();
  const method = options.method ?? 'POST';
  const fetchInit = {
    method,
    headers: method === 'POST' ? { 'Content-Type': 'application/json', Origin: origin } : {},
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 25000),
  };
  if (method === 'POST') fetchInit.body = JSON.stringify(body ?? {});
  try {
    const res = await fetch(url, fetchInit);
    const elapsed = performance.now() - t0;
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (metrics && metricName) {
      metrics.record(metricName, elapsed, res.status, res.ok, Boolean(options.expectedConflict));
    }
    return { ok: res.ok, status: res.status, data: json, ms: elapsed };
  } catch (error) {
    const elapsed = performance.now() - t0;
    const isAbort = error?.name === 'AbortError' || options.signal?.aborted;
    if (metrics && metricName && !isAbort) {
      metrics.record(metricName, elapsed, 'ERR', false);
    }
    return { ok: false, status: isAbort ? 'ABORT' : 'ERR', error, ms: elapsed };
  }
}

class VirtualStudent {
  constructor(index, config, metrics) {
    this.index = index;
    this.name = `壓測生-${String(index).padStart(3, '0')}`;
    this.config = config;
    this.metrics = metrics;
    this.token = null;
    this.id = null;
    this.mediaEpoch = 1;
    this.inBreakout = false;
    this.handRaised = false;
    this.closed = false;
    this.pollAbort = null;
    this.pollLoopPromise = null;
    this.answeredPolls = new Set();
    this.answeredClouds = new Set();
    this.answeredShortAnswers = new Set();
    this.answeredRatings = new Set();
    this.buzzedIds = new Set();
    this.lastRosterCount = 0;
    this.lastTurnProvided = false;
  }

  async join(roomId) {
    const res = await apiCall(
      this.config.url,
      this.config.prefix,
      '/enter',
      { room: roomId, name: this.name },
      this.metrics,
      'enter',
      { expectedConflict: false },
    );
    if (!res.ok || !res.data?.token) {
      return { ok: false, status: res.status, error: res.data?.error ?? res.error?.message ?? '入班失敗' };
    }
    this.token = res.data.token;
    this.id = res.data.id;
    const servers = res.data.rtc?.iceServers ?? [];
    this.lastTurnProvided = servers.some(s => {
      const urls = Array.isArray(s.urls) ? s.urls : s.urls ? [s.urls] : [];
      return urls.some(u => /^turns?:/i.test(String(u)));
    });
    if (res.data.classroom) {
      this.onClassroomSnapshot(res.data.classroom);
    }
    this.pollLoopPromise = this.startPollLoop();
    return { ok: true, status: res.status, ms: res.ms };
  }

  async startPollLoop() {
    while (!this.closed && this.token) {
      this.pollAbort = new AbortController();
      const res = await apiCall(
        this.config.url,
        this.config.prefix,
        '/events',
        { token: this.token },
        this.metrics,
        'events',
        { signal: this.pollAbort.signal, timeoutMs: 25000 },
      );
      if (this.closed) break;
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) {
          this.closed = true;
          break;
        }
        await sleep(randBetween(400, 1200));
        continue;
      }
      const events = res.data?.events ?? [];
      for (const ev of events) {
        this.handleEvent(ev);
      }
    }
  }

  handleEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'classroom-ended') {
      this.closed = true;
      return;
    }
    if (ev.type === 'roster') {
      if (ev.mediaEpoch !== undefined) this.mediaEpoch = ev.mediaEpoch;
      if (Array.isArray(ev.participants)) this.lastRosterCount = ev.participants.length;
      return;
    }
    if (ev.type === 'breakout') {
      if (ev.mediaEpoch !== undefined) this.mediaEpoch = ev.mediaEpoch;
      this.inBreakout = Boolean(ev.round && ev.group);
      return;
    }
    if (ev.type === 'classroom') {
      this.onClassroomSnapshot(ev);
    }
  }

  onClassroomSnapshot(snap) {
    if (!this.config.autoRespond || this.closed || !this.token) return;
    const maxDelay = Math.max(100, this.config.responseWindowMs);

    if (snap.survey?.open && snap.survey.choice === null && !this.answeredPolls.has(snap.survey.id)) {
      const pollId = snap.survey.id;
      const optionCount = snap.survey.options?.length ?? 2;
      this.answeredPolls.add(pollId);
      setTimeout(() => {
        if (this.closed) return;
        const choice = Math.floor(Math.random() * optionCount);
        void apiCall(
          this.config.url,
          this.config.prefix,
          '/class-vote',
          { token: this.token, poll: pollId, choice },
          this.metrics,
          'vote',
          { expectedConflict: true },
        );
      }, randBetween(80, maxDelay));
    }

    if (snap.wordCloud?.open && !snap.wordCloud.submitted && !this.answeredClouds.has(snap.wordCloud.id)) {
      const cloudId = snap.wordCloud.id;
      this.answeredClouds.add(cloudId);
      setTimeout(() => {
        if (this.closed) return;
        void apiCall(
          this.config.url,
          this.config.prefix,
          '/class-poll',
          { token: this.token, activity: 'word-cloud', action: 'submit', cloud: cloudId, word: pick(SAMPLE_WORDS) },
          this.metrics,
          'word-cloud',
          { expectedConflict: true },
        );
      }, randBetween(80, maxDelay));
    }

    if (snap.shortAnswer?.open && !snap.shortAnswer.submitted && !this.answeredShortAnswers.has(snap.shortAnswer.id)) {
      const saId = snap.shortAnswer.id;
      this.answeredShortAnswers.add(saId);
      setTimeout(() => {
        if (this.closed) return;
        void apiCall(
          this.config.url,
          this.config.prefix,
          '/class-poll',
          {
            token: this.token,
            activity: 'short-answer',
            action: 'submit',
            shortAnswer: saId,
            text: `[${this.name}] ${pick(SAMPLE_SHORT_ANSWERS)}`,
          },
          this.metrics,
          'short-answer',
          { expectedConflict: true },
        );
      }, randBetween(100, maxDelay));
    }

    if (snap.rating?.open && snap.rating.score === null && !this.answeredRatings.has(snap.rating.id)) {
      const ratingId = snap.rating.id;
      this.answeredRatings.add(ratingId);
      setTimeout(() => {
        if (this.closed) return;
        const score = randBetween(3, 5);
        void apiCall(
          this.config.url,
          this.config.prefix,
          '/class-poll',
          { token: this.token, activity: 'rating', action: 'submit', rating: ratingId, score },
          this.metrics,
          'rating',
          { expectedConflict: true },
        );
      }, randBetween(80, maxDelay));
    }

    const buzzer = snap.interact?.buzzer;
    if (buzzer?.open && !buzzer.buzzed && !this.buzzedIds.has(buzzer.id)) {
      this.buzzedIds.add(buzzer.id);
      const contenders = Math.max(3, this.config.buzzContenders);
      // 讓前 contenders 位或隨機抽樣參與搶答，同時驗證前 3 名鎖定與後續 409 正確拒絕
      if (this.index <= contenders || Math.random() < contenders / Math.max(contenders, this.config.students)) {
        setTimeout(() => {
          if (this.closed) return;
          void apiCall(
            this.config.url,
            this.config.prefix,
            '/class-interact',
            { token: this.token, tool: 'buzzer', action: 'buzz', id: buzzer.id },
            this.metrics,
            'buzzer',
            { expectedConflict: true },
          );
        }, randBetween(30, 700));
      }
    }
  }

  async sendChat(text = null) {
    if (this.closed || !this.token || this.inBreakout) return null;
    return apiCall(
      this.config.url,
      this.config.prefix,
      '/class-chat',
      { token: this.token, id: crypto.randomUUID(), text: text ?? `${pick(SAMPLE_CHATS)}（#${this.index}）` },
      this.metrics,
      'chat',
      { expectedConflict: true },
    );
  }

  async setHand(raised) {
    if (this.closed || !this.token) return null;
    this.handRaised = raised;
    return apiCall(
      this.config.url,
      this.config.prefix,
      '/media-state',
      { token: this.token, mediaEpoch: this.mediaEpoch, action: 'hand', raised },
      this.metrics,
      'hand',
      { expectedConflict: true },
    );
  }

  async sendReaction(reaction = null) {
    if (this.closed || !this.token) return null;
    return apiCall(
      this.config.url,
      this.config.prefix,
      '/media-state',
      { token: this.token, mediaEpoch: this.mediaEpoch, action: 'reaction', reaction: reaction ?? pick(REACTIONS) },
      this.metrics,
      'reaction',
      { expectedConflict: true },
    );
  }

  async leave() {
    if (this.closed && !this.token) return;
    this.closed = true;
    const token = this.token;
    this.token = null;
    try {
      this.pollAbort?.abort();
    } catch { /* ignore */ }
    if (token) {
      await apiCall(
        this.config.url,
        this.config.prefix,
        '/leave',
        { token },
        this.metrics,
        'leave',
        { timeoutMs: 8000 },
      );
    }
  }
}

function findEdgeExecutable(explicitPath) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  return candidates.find(p => fs.existsSync(p)) ?? null;
}

class HeadlessBrowserPool {
  constructor(config) {
    this.config = config;
    this.proc = null;
    this.userDataDir = null;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessions = [];
  }

  async start() {
    const exe = findEdgeExecutable(this.config.edgePath);
    if (!exe) throw new Error('找不到 Microsoft Edge 或 Google Chrome，請以 --edge-path 指定路徑或將 --browsers 設為 0');
    const debugPort = await pickFreePort();
    this.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classroom-loadtest-edge-'));

    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(this.config.url);
    const args = [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${this.userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--mute-audio',
      ...(isLoopback ? ['--no-proxy-server'] : []),
      'about:blank',
    ];
    this.proc = spawn(exe, args, { stdio: 'ignore', windowsHide: true });

    let wsUrl = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      await sleep(250);
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const info = await res.json();
          wsUrl = info.webSocketDebuggerUrl;
          break;
        }
      } catch { /* wait for browser startup */ }
    }
    if (!wsUrl) throw new Error('無頭瀏覽器啟動逾時，無法取得 DevTools WebSocket');

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', err => reject(err), { once: true });
      ws.addEventListener('message', ev => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: resFn, reject: rejFn } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rejFn(new Error(msg.error.message ?? 'CDP error'));
          else resFn(msg.result);
        }
      });
    });
  }

  sendCdp(method, params = {}, sessionId = undefined) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket 未連線'));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 逾時`));
      }, 20000);
      this.pending.set(id, {
        resolve: val => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async addStudent(index) {
    const name = `影音生-${String(index).padStart(2, '0')}`;
    const targetUrl = `${this.config.url}${this.config.prefix}`;
    const { browserContextId } = await this.sendCdp('Target.createBrowserContext', {});
    const { targetId } = await this.sendCdp('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.sendCdp('Target.attachToTarget', { targetId, flatten: true });
    await this.sendCdp('Page.enable', {}, sessionId);
    await this.sendCdp('Runtime.enable', {}, sessionId);
    await this.sendCdp('Page.navigate', { url: targetUrl }, sessionId);
    await sleep(600);

    const joinScript = `(async () => {
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        const form = document.getElementById('entry');
        const nameInput = document.getElementById('name');
        const btn = document.getElementById('enter');
        if (form && !form.hidden && nameInput && btn && !btn.disabled) {
          nameInput.value = ${JSON.stringify(name)};
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          btn.click();
          break;
        }
        await new Promise(r => setTimeout(r, 200));
      }
      while (Date.now() < deadline) {
        const meeting = document.getElementById('meeting');
        if (meeting && !meeting.hidden) {
          return { joined: true, name: ${JSON.stringify(name)} };
        }
        const status = document.getElementById('status-text')?.textContent?.trim() || '';
        if (status && /已滿|結束|失敗|無法/.test(status)) {
          return { joined: false, error: status };
        }
        await new Promise(r => setTimeout(r, 250));
      }
      return { joined: false, error: '等待進入教室逾時' };
    })()`;

    const evalRes = await this.sendCdp(
      'Runtime.evaluate',
      { expression: joinScript, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    const value = evalRes?.result?.value ?? { joined: false, error: '無法讀取分頁狀態' };
    this.sessions.push({ name, browserContextId, targetId, sessionId, joined: Boolean(value.joined) });
    return value;
  }

  async inspectStats() {
    let joined = 0;
    let videoPlaying = 0;
    let shareVisible = 0;
    for (const s of this.sessions) {
      if (!s.joined) continue;
      joined++;
      try {
        const res = await this.sendCdp(
          'Runtime.evaluate',
          {
            expression: `(() => {
              const videos = [...document.querySelectorAll('video')].filter(v => !v.hidden && v.srcObject);
              const playing = videos.filter(v => v.readyState >= 2).length;
              const share = Boolean(document.getElementById('meeting')?.classList.contains('material-active'));
              return { playing, share };
            })()`,
            returnByValue: true,
          },
          s.sessionId,
        );
        const v = res?.result?.value;
        if (v?.playing > 0) videoPlaying++;
        if (v?.share) shareVisible++;
      } catch { /* ignore transient eval error */ }
    }
    return { total: this.sessions.length, joined, videoPlaying, shareVisible };
  }

  async close() {
    for (const s of this.sessions) {
      try {
        await this.sendCdp(
          'Runtime.evaluate',
          { expression: `document.getElementById('leave')?.click(); true`, returnByValue: true },
          s.sessionId,
        );
      } catch { /* ignore */ }
    }
    if (this.sessions.length) await sleep(500);
    try {
      this.ws?.close();
    } catch { /* ignore */ }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill('SIGTERM');
      } catch { /* ignore */ }
    }
    if (this.userDataDir) {
      await sleep(300);
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      } catch { /* ignore Windows file lock */ }
    }
  }
}

class SelfTestTeacher {
  constructor(config, metrics) {
    this.config = config;
    this.metrics = metrics;
    this.token = null;
    this.room = null;
    this.resume = null;
    this.latestSnapshot = null;
    this.latestBreakout = null;
    this.pollAbort = null;
    this.closed = false;
  }

  async openClass() {
    const res = await apiCall(
      this.config.url,
      this.config.prefix,
      '/enter',
      {
        fixedTeacher: true,
        teacherCode: this.config.teacherCode,
        title: this.config.lessonTitle,
        name: this.config.teacherName,
      },
      this.metrics,
      'teacher-enter',
    );
    if (!res.ok || !res.data?.token) {
      throw new Error(`教師開課失敗（HTTP ${res.status}）：${res.data?.error ?? '未知錯誤'}`);
    }
    this.token = res.data.token;
    this.room = res.data.room;
    this.resume = res.data.resume;
    this.latestSnapshot = res.data.classroom;
    void this.pollLoop();
    return this.room;
  }

  async pollLoop() {
    while (!this.closed && this.token) {
      this.pollAbort = new AbortController();
      const res = await apiCall(
        this.config.url,
        this.config.prefix,
        '/events',
        { token: this.token },
        this.metrics,
        'teacher-events',
        { signal: this.pollAbort.signal, timeoutMs: 25000 },
      );
      if (this.closed) break;
      if (!res.ok) {
        if (res.status === 404 || res.status === 410) break;
        await sleep(300);
        continue;
      }
      for (const ev of res.data?.events ?? []) {
        if (ev.type === 'classroom') this.latestSnapshot = ev;
        if (ev.type === 'breakout') this.latestBreakout = ev;
      }
    }
  }

  async post(endpoint, body, metricName) {
    const res = await apiCall(
      this.config.url,
      this.config.prefix,
      endpoint,
      { token: this.token, ...body },
      this.metrics,
      metricName,
    );
    if (res.ok && res.data?.type === 'classroom') this.latestSnapshot = res.data;
    return res;
  }

  async endClass() {
    this.closed = true;
    try {
      this.pollAbort?.abort();
    } catch { /* ignore */ }
    if (!this.token) return;
    await apiCall(
      this.config.url,
      this.config.prefix,
      '/class-end',
      { token: this.token },
      this.metrics,
      'teacher-end',
    );
    this.token = null;
  }
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 8797;
      srv.close(() => resolve(port));
    });
  });
}

async function startLocalWrangler(port, teacherCode) {
  const wranglerBin = path.join(CLOUD_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!fs.existsSync(wranglerBin)) {
    throw new Error(`找不到本機 Wrangler：${wranglerBin}，請先執行 npm --prefix cloud ci`);
  }
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classroom-loadtest-wrangler-'));
  const xdgDir = path.join(persistDir, 'xdg');
  fs.mkdirSync(xdgDir, { recursive: true });

  const env = {
    ...process.env,
    XDG_CONFIG_HOME: xdgDir,
    WRANGLER_SEND_METRICS: 'false',
    NO_PROXY: '127.0.0.1,localhost',
  };
  delete env.HTTP_PROXY;
  delete env.HTTPS_PROXY;
  delete env.http_proxy;
  delete env.https_proxy;
  delete env.ALL_PROXY;
  const args = [
    wranglerBin,
    'dev',
    '--config', 'wrangler.jsonc',
    '--port', String(port),
    '--ip', '127.0.0.1',
    '--persist-to', persistDir,
    '--var', `MEETING_FIXED_TEACHER_CODE:${teacherCode}`,
    '--var', 'CF_REALTIME_APP_ID:local-test',
    '--var', 'CF_REALTIME_APP_SECRET:local-test',
  ];
  const proc = spawn(process.execPath, args, {
    cwd: CLOUD_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let recentLog = '';
  let sawReadyLine = false;
  const appendLog = chunk => {
    const text = String(chunk);
    recentLog = (recentLog + text).slice(-3000);
    if (text.includes('Ready on')) sawReadyLine = true;
  };
  proc.stdout?.on('data', appendLog);
  proc.stderr?.on('data', appendLog);

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (proc.exitCode !== null) break;
    await sleep(400);
    if (!sawReadyLine && attempt < 15) continue;
    try {
      const res = await fetch(`${baseUrl}/ntputec/fixed-class`, { signal: AbortSignal.timeout(6000) });
      if (res.ok) {
        ready = true;
        break;
      }
    } catch { /* waiting */ }
  }
  if (!ready) {
    try { proc.kill('SIGTERM'); } catch { /* ignore */ }
    throw new Error(`本機 wrangler dev 啟動逾時。\n${recentLog}`);
  }

  return {
    stop: async () => {
      if (!proc.killed) {
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      }
      await sleep(500);
      try { fs.rmSync(persistDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function main() {
  let config;
  try {
    config = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`參數錯誤：${err.message}`);
    process.exit(1);
  }
  if (config.help) {
    printHelp();
    return;
  }

  const metrics = new Metrics();
  const httpStudents = [];
  const browserPool = config.browsers > 0 ? new HeadlessBrowserPool(config) : null;
  let localServer = null;
  let teacher = null;
  let roomId = null;
  let lessonTitle = '';
  let shuttingDown = false;
  const timers = [];

  const cleanup = async (reason = '結束') => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[清理] 正在收尾（${reason}）…`);
    for (const t of timers) clearInterval(t);
    timers.length = 0;

    // 分批離場避免瞬間打滿本機 socket
    const batchSize = 40;
    for (let i = 0; i < httpStudents.length; i += batchSize) {
      await Promise.all(httpStudents.slice(i, i + batchSize).map(s => s.leave()));
    }
    if (browserPool) await browserPool.close();
    if (teacher) await teacher.endClass();
    if (localServer) await localServer.stop();

    metrics.printTable('最終壓測統計報告');
    console.log('\n[完成] 所有模擬學生已離場並釋放資源。');
  };

  process.on('SIGINT', () => {
    void cleanup('收到 Ctrl+C').then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void cleanup('收到終止訊號').then(() => process.exit(0));
  });

  // 安全保險逾時，防止忘記關閉持續耗用 Cloudflare 額度
  const safetyTimer = setTimeout(() => {
    console.log(`\n[安全保險] 已達設定上限 ${config.duration} 秒，自動停止壓測。`);
    void cleanup('安全逾時').then(() => process.exit(0));
  }, config.duration * 1000);
  safetyTimer.unref();

  try {
    if (config.localDev) {
      if (!config.localPort) config.localPort = await pickFreePort();
      config.url = `http://127.0.0.1:${config.localPort}`;
      console.log(`[本機環境] 正在啟動隔離的 wrangler dev（127.0.0.1:${config.localPort}）…`);
      localServer = await startLocalWrangler(config.localPort, config.teacherCode);
      console.log(`[本機環境] wrangler dev 就緒：${config.url}`);
    }
    if (config.selfTest) {
      if (!config.teacherCode) {
        throw new Error('--self-test 模式請透過 --teacher-code 提供測試用教師開課密碼');
      }
      console.log(`[自測] 目標：${config.url}${config.prefix}，建立本機測試課…`);
      teacher = new SelfTestTeacher(config, metrics);
      roomId = await teacher.openClass();
      lessonTitle = config.lessonTitle;
      console.log(`[自測] 已開課：${lessonTitle}（room=${roomId}）`);
    } else {
      console.log(`[連線] 查詢進行中課堂：${config.url}${config.prefix}/fixed-class`);
      const info = await apiCall(config.url, config.prefix, '/fixed-class', null, metrics, 'fixed-class', { method: 'GET' });
      if (!info.ok || !info.data?.room) {
        throw new Error(`目前尚未開課或無法查詢（HTTP ${info.status}）。請先從教師入口開測試課後再執行此腳本。`);
      }
      roomId = info.data.room;
      lessonTitle = info.data.title;
      console.log(`[連線] 偵測到進行中課堂：「${lessonTitle}」（room=${roomId}）`);
    }

    if (browserPool) {
      console.log(`[瀏覽器] 正在啟動無頭 Edge（預計加入 ${config.browsers} 位真實 WebRTC 學生）…`);
      await browserPool.start();
      console.log('[瀏覽器] 無頭 Edge 就緒。');
    }

    let browserJoinedCount = 0;
    const scaleTo = async targetTotal => {
      const targetBrowsers = Math.min(config.browsers, targetTotal);
      if (browserPool && browserJoinedCount < targetBrowsers) {
        console.log(`\n[加人] 先啟動無頭 Edge 學生（${browserJoinedCount} → ${targetBrowsers}）…`);
        while (browserJoinedCount < targetBrowsers) {
          const idx = browserJoinedCount + 1;
          const res = await browserPool.addStudent(idx);
          browserJoinedCount++;
          console.log(`  - 影音生-${String(idx).padStart(2, '0')}：${res.joined ? '已入班' : `失敗（${res.error}）`}`);
        }
      }

      const targetHttp = Math.max(0, targetTotal - browserJoinedCount);
      if (httpStudents.length < targetHttp) {
        const need = targetHttp - httpStudents.length;
        console.log(`\n[加人] 加入虛擬 HTTP 學生（${httpStudents.length} → ${targetHttp}，本次 +${need} 人，間隔 ${config.rampMs}ms）…`);
        const t0 = performance.now();
        let okCount = 0;
        let failCount = 0;
        let turnCount = 0;
        const joinPromises = [];
        const startIdx = httpStudents.length + 1;
        for (let k = 0; k < need; k++) {
          const student = new VirtualStudent(startIdx + k, config, metrics);
          const p = student.join(roomId).then(r => {
            if (r.ok) {
              httpStudents.push(student);
              okCount++;
              if (student.lastTurnProvided) turnCount++;
            } else {
              failCount++;
              if (failCount <= 5) {
                console.warn(`  ! ${student.name} 入班失敗（HTTP ${r.status}）：${r.error}`);
              }
            }
          });
          joinPromises.push(p);
          if (config.rampMs > 0) await sleep(config.rampMs);
        }
        await Promise.all(joinPromises);
        const sec = ((performance.now() - t0) / 1000).toFixed(2);
        console.log(
          `[加人完成] 本波成功 ${okCount}/${need}（失敗 ${failCount}，耗時 ${sec}s，含 TURN 憑證 ${turnCount}/${okCount}）；目前模擬學生合計 ${httpStudents.length + browserJoinedCount} 人（HTTP ${httpStudents.length} + 無頭瀏覽器 ${browserJoinedCount}）。`,
        );
      }
    };

    const runOverflowCheck = async () => {
      console.log('\n[上限測試] 嘗試放入超額學生驗證 200 人滿編保護…');
      const extra = new VirtualStudent(999, config, metrics);
      const res = await apiCall(
        config.url,
        config.prefix,
        '/enter',
        { room: roomId, name: '超額驗證生-201' },
        metrics,
        'enter-overflow',
        { expectedConflict: true },
      );
      if (res.status === 409) {
        console.log(`[上限測試通過] 第 201 人如預期遭拒（HTTP 409：${res.data?.error ?? '已滿'}）。`);
      } else if (res.ok && res.data?.token) {
        console.log(`[上限測試] 尚未達 200 滿編（成功入班，隨即安排離場）。`);
        await apiCall(config.url, config.prefix, '/leave', { token: res.data.token }, metrics, 'leave');
      } else {
        console.log(`[上限測試] 回傳 HTTP ${res.status}：${res.data?.error ?? ''}`);
      }
    };

    const triggerChatWave = async (count = 15) => {
      const pool = httpStudents.filter(s => !s.closed && !s.inBreakout);
      const selected = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
      await Promise.all(selected.map(s => s.sendChat()));
      console.log(`[互動] 已觸發 ${selected.length} 則聊天訊息。`);
    };

    const triggerHandWave = async (count = 10) => {
      const pool = httpStudents.filter(s => !s.closed && !s.handRaised);
      const selected = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
      await Promise.all(selected.map(s => s.setHand(true)));
      console.log(`[互動] 已讓 ${selected.length} 位虛擬學生舉手。`);
    };

    const lowerAllHands = async () => {
      const raised = httpStudents.filter(s => !s.closed && s.handRaised);
      await Promise.all(raised.map(s => s.setHand(false)));
      console.log(`[互動] 已放下 ${raised.length} 位虛擬學生的舉手。`);
    };

    const triggerReactionWave = async (count = 25) => {
      const pool = httpStudents.filter(s => !s.closed);
      const selected = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
      await Promise.all(selected.map(s => s.sendReaction()));
      console.log(`[互動] 已觸發 ${selected.length} 個浮動表情。`);
    };

    // 啟動背景互動排程（若未關閉）
    if (config.autoActivity && !config.selfTest) {
      if (config.chatRate > 0) {
        const intervalMs = Math.max(1000, Math.round(60000 / config.chatRate));
        timers.push(setInterval(() => {
          const pool = httpStudents.filter(s => !s.closed && !s.inBreakout);
          if (!pool.length) return;
          void pick(pool).sendChat();
        }, intervalMs));
      }
      if (config.reactionRate > 0) {
        const intervalMs = Math.max(800, Math.round(60000 / config.reactionRate));
        timers.push(setInterval(() => {
          const pool = httpStudents.filter(s => !s.closed);
          if (!pool.length) return;
          void pick(pool).sendReaction();
        }, intervalMs));
      }
      if (config.handCount > 0) {
        timers.push(setInterval(() => {
          const alive = httpStudents.filter(s => !s.closed);
          if (!alive.length) return;
          const raised = alive.filter(s => s.handRaised);
          const unraised = alive.filter(s => !s.handRaised);
          if (raised.length < Math.min(config.handCount, alive.length) && unraised.length) {
            void pick(unraised).setHand(true);
          } else if (raised.length > 0 && unraised.length > 0) {
            void pick(raised).setHand(false);
            void pick(unraised).setHand(true);
          }
        }, 5000));
      }
    }

    if (config.selfTest) {
      // === 全自動本機階梯驗證流程 ===
      for (const step of config.steps) {
        await scaleTo(step);
        await sleep(600);
      }

      if (config.checkOverflow && httpStudents.length + browserJoinedCount >= 199) {
        await runOverflowCheck();
      }

      const expectedHttpResponders = httpStudents.length;
      const waitUntil = async (label, checkFn, timeoutMs = 15000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const snap = teacher.latestSnapshot;
          if (checkFn(snap)) return true;
          await sleep(250);
        }
        console.warn(`  ! 等待「${label}」達標逾時`);
        return false;
      };

      // 1. 投票
      console.log('\n[自測 1/7] 發布投票並等待所有虛擬 HTTP 學生自動投票…');
      const pollRes = await teacher.post('/class-poll', {
        action: 'publish',
        question: '今天的 200 人壓測順暢嗎？',
        options: ['非常順暢', '偶有微延遲', '需要優化'],
      }, 'teacher-poll-pub');
      const pollId = pollRes.data?.survey?.id;
      await waitUntil('投票作答', s => (s?.survey?.counts?.reduce((a, b) => a + b, 0) ?? 0) >= expectedHttpResponders);
      const pollClose = await teacher.post('/class-poll', { action: 'close', poll: pollId }, 'teacher-poll-close');
      const pollTotal = pollClose.data?.survey?.counts?.reduce((a, b) => a + b, 0) ?? 0;
      console.log(`  -> 投票結果：合計 ${pollTotal} 票（預期 >= ${expectedHttpResponders}），分布 [${pollClose.data?.survey?.counts?.join(', ')}]`);

      // 2. 文字雲
      console.log('[自測 2/7] 發布文字雲並等待自動送詞…');
      const cloudRes = await teacher.post('/class-poll', {
        activity: 'word-cloud',
        action: 'publish',
        question: '用一個詞形容這次壓測感受',
      }, 'teacher-cloud-pub');
      const cloudId = cloudRes.data?.wordCloud?.id;
      await waitUntil('文字雲送詞', s => (s?.wordCloud?.words?.reduce((a, w) => a + w.count, 0) ?? 0) >= expectedHttpResponders);
      const cloudClose = await teacher.post('/class-poll', { activity: 'word-cloud', action: 'close', cloud: cloudId }, 'teacher-cloud-close');
      const cloudTotal = cloudClose.data?.wordCloud?.words?.reduce((a, w) => a + w.count, 0) ?? 0;
      console.log(`  -> 文字雲結果：合計 ${cloudTotal} 筆詞彙（不重複 ${cloudClose.data?.wordCloud?.words?.length ?? 0} 個）`);

      // 3. 簡答題
      console.log('[自測 3/7] 發布簡答題並等待自動繳交…');
      const saRes = await teacher.post('/class-poll', {
        activity: 'short-answer',
        action: 'publish',
        question: '請寫下一句課堂回饋',
      }, 'teacher-sa-pub');
      const saId = saRes.data?.shortAnswer?.id;
      await waitUntil('簡答繳交', s => (s?.shortAnswer?.answers?.length ?? 0) >= expectedHttpResponders);
      const saClose = await teacher.post('/class-poll', { activity: 'short-answer', action: 'close', shortAnswer: saId }, 'teacher-sa-close');
      console.log(`  -> 簡答題結果：收到 ${saClose.data?.shortAnswer?.answers?.length ?? 0} 筆回答`);

      // 4. 1-5 量表評分
      console.log('[自測 4/7] 發布量表評分並等待自動評分…');
      const rtRes = await teacher.post('/class-poll', {
        activity: 'rating',
        action: 'publish',
        question: '目前對本單元掌握度？',
        lowLabel: '還不熟',
        highLabel: '完全掌握',
      }, 'teacher-rating-pub');
      const rtId = rtRes.data?.rating?.id;
      await waitUntil('量表評分', s => (s?.rating?.counts?.reduce((a, b) => a + b, 0) ?? 0) >= expectedHttpResponders);
      const rtClose = await teacher.post('/class-poll', { activity: 'rating', action: 'close', rating: rtId }, 'teacher-rating-close');
      const rtTotal = rtClose.data?.rating?.counts?.reduce((a, b) => a + b, 0) ?? 0;
      console.log(`  -> 量表評分結果：合計 ${rtTotal} 筆，分布 [${rtClose.data?.rating?.counts?.join(', ')}]`);

      // 5. 限時搶答 + 抽籤點名 + 低調加分
      console.log('[自測 5/7] 測試限時搶答（多生併發鎖定前 3 名）、抽籤與加分…');
      await teacher.post('/class-interact', { tool: 'buzzer', action: 'open', prompt: '誰最先搶到？' }, 'teacher-buzz-open');
      await waitUntil('搶答鎖定前 3 名', s => (s?.interact?.buzzer?.entries?.length ?? 0) >= 3, 8000);
      const buzzEntries = teacher.latestSnapshot?.interact?.buzzer?.entries ?? [];
      console.log(`  -> 搶答前 3 名：${buzzEntries.map(e => `#${e.rank} ${e.name}`).join(' / ')}`);

      const drawRes = await teacher.post('/class-interact', { tool: 'lottery', action: 'draw', allowRepeat: false }, 'teacher-lottery');
      const drawn = drawRes.data?.interact?.lottery?.current;
      console.log(`  -> 抽籤抽出：${drawn?.name ?? '無'}（總可抽 ${drawn?.totalEligible ?? 0} 人）`);
      if (drawn?.studentId) {
        const ptRes = await teacher.post('/class-interact', {
          tool: 'points', action: 'adjust', studentId: drawn.studentId, delta: 2, note: '壓測加分驗證',
        }, 'teacher-points');
        console.log(`  -> 低調加分回傳：HTTP ${ptRes.status}`);
      }

      // 6. 聊天、舉手與表情高峰
      console.log('[自測 6/7] 測試一波聊天（25 則）、舉手（15 人）與表情（30 個）…');
      await triggerChatWave(25);
      await triggerHandWave(15);
      await triggerReactionWave(30);
      await sleep(500);
      await lowerAllHands();

      // 7. 分組討論（分成 10 組再召回）
      console.log('[自測 7/7] 測試 200 人分組討論（10 組）與全班召回…');
      const bkStart = await teacher.post('/class-breakout', {
        action: 'start', text: '分組壓測討論', count: 10, minutes: 5, assignments: [],
      }, 'teacher-breakout-start');
      await waitUntil('分組建立', () => Boolean(teacher.latestBreakout?.round?.id), 6000);
      const bkRoundId = teacher.latestBreakout?.round?.id;
      const bkGroupCount = teacher.latestBreakout?.groups?.length ?? 0;
      const bkEnd = bkRoundId
        ? await teacher.post('/class-breakout', { action: 'finish', round: bkRoundId }, 'teacher-breakout-end')
        : { status: 'SKIP' };
      console.log(`  -> 分組啟動 HTTP ${bkStart.status}（建立 ${bkGroupCount} 組），全班召回 HTTP ${bkEnd.status}`);

      if (browserPool) {
        const bStats = await browserPool.inspectStats();
        console.log(`\n[無頭瀏覽器核對] 已入班 ${bStats.joined}/${bStats.total} 位（影片播放中 ${bStats.videoPlaying}，教材畫面 ${bStats.shareVisible}）`);
      }

      await cleanup('本機全自動驗證完成');
      return;
    }

    // === 互動模式（搭配正式站老師實機＋手機）===
    let stepIndex = 0;
    await scaleTo(config.steps[stepIndex]);
    if (config.checkOverflow && stepIndex === config.steps.length - 1 && httpStudents.length + browserJoinedCount >= 198) {
      await runOverflowCheck();
    }

    console.log('\n==============================================================');
    console.log('互動控制指令就緒！您可在老師瀏覽器直接出題／搶答／抽籤／講課：');
    if (stepIndex + 1 < config.steps.length) {
      console.log(`  next       -> 進下一階梯（目前 ${config.steps[stepIndex]} → 下一階 ${config.steps[stepIndex + 1]} 位模擬學生）`);
    }
    console.log('  chat 20    -> 立刻觸發 20 則學生聊天');
    console.log('  hand 12    -> 立刻讓 12 位學生舉手（lower 放下）');
    console.log('  react 30   -> 立刻觸發 30 個浮動表情');
    console.log('  overflow   -> 測試再塞 1 位超額學生（確認 200 人上限）');
    console.log('  status     -> 查看即時延遲與無頭 Edge 影音狀態');
    console.log('  quit       -> 全部學生離場並輸出最終報告');
    console.log('==============================================================\n');

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '壓測> ' });
    rl.prompt();
    rl.on('line', async line => {
      const parts = line.trim().split(/\s+/).filter(Boolean);
      const cmd = (parts[0] ?? '').toLowerCase();
      const num = Number.parseInt(parts[1] ?? '', 10);
      try {
        if (!cmd) {
          rl.prompt();
          return;
        }
        if (cmd === 'next') {
          if (stepIndex + 1 >= config.steps.length) {
            console.log('已到達最後一個人數階梯。');
          } else {
            stepIndex++;
            await scaleTo(config.steps[stepIndex]);
            if (config.checkOverflow && stepIndex === config.steps.length - 1) {
              await runOverflowCheck();
            }
          }
        } else if (cmd === 'chat') {
          await triggerChatWave(Number.isInteger(num) && num > 0 ? num : 15);
        } else if (cmd === 'hand') {
          await triggerHandWave(Number.isInteger(num) && num > 0 ? num : 10);
        } else if (cmd === 'lower') {
          await lowerAllHands();
        } else if (cmd === 'react') {
          await triggerReactionWave(Number.isInteger(num) && num > 0 ? num : 25);
        } else if (cmd === 'overflow') {
          await runOverflowCheck();
        } else if (cmd === 'status') {
          const alive = httpStudents.filter(s => !s.closed).length;
          console.log(`\n[即時狀態] 存活 HTTP 學生：${alive}/${httpStudents.length}，無頭瀏覽器學生：${browserJoinedCount}`);
          if (browserPool) {
            const bStats = await browserPool.inspectStats();
            console.log(`[無頭 Edge] 已入班 ${bStats.joined}/${bStats.total}，收到視訊串流 ${bStats.videoPlaying}，看到簡報 ${bStats.shareVisible}`);
          }
          metrics.printTable('目前累積統計');
        } else if (cmd === 'quit' || cmd === 'exit') {
          rl.close();
          await cleanup('使用者手動結束');
          process.exit(0);
          return;
        } else {
          console.log('未知指令，可用：next / chat [數] / hand [數] / lower / react [數] / overflow / status / quit');
        }
      } catch (err) {
        console.error(`指令執行錯誤：${err.message}`);
      }
      if (!shuttingDown) rl.prompt();
    });
  } catch (err) {
    console.error(`\n[錯誤] ${err.message}`);
    await cleanup('發生錯誤');
    process.exit(1);
  }
}

main();
