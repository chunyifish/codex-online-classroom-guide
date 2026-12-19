import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ClassroomHub } from '../src/classroom-hub.js';
import { CAPTION_LANGUAGES, captionPreviewFragment, refineCaption } from '../src/caption.js';
import { issueHistoryToken, verifyHistoryToken } from '../src/chat-store.js';
import { createRealtimeSession, generateIceServers } from '../src/realtime.js';
import worker, { resolveEntryPrefix } from '../src/worker.js';
import { loadLocalConfig, stripJsonc } from '../scripts/deploy-local.mjs';
import { encodeQrMatrix, renderQrSvg } from '../public/qrcode.js';

function createSqliteStorage() {
  const database = new DatabaseSync(':memory:');
  let alarmTime = null;
  return {
    sql: {
      exec(query, ...params) {
        if (/^\s*(?:CREATE|ALTER)\b/i.test(query)) {
          database.exec(query);
          return { toArray: () => [] };
        }
        const statement = database.prepare(query);
        if (/^\s*SELECT\b/i.test(query)) return { toArray: () => statement.all(...params) };
        statement.run(...params);
        return { toArray: () => [] };
      },
    },
    transactionSync(callback) {
      database.exec('BEGIN');
      try {
        const result = callback();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    async getAlarm() { return alarmTime; },
    async setAlarm(value) { alarmTime = value; },
  };
}

function createMockRealtime() {
  let seq = 0;
  const closed = [];
  const renegotiated = [];
  const publications = [];
  const subscriptions = [];
  return {
    closed,
    renegotiated,
    publications,
    subscriptions,
    realtimeEnabled: env => Boolean(env.CF_REALTIME_APP_ID && env.CF_REALTIME_APP_SECRET),
    async createRealtimeSession() {
      return `cf-session-${++seq}`;
    },
    async publishRealtimeTracks(_env, sessionId, offer, tracks) {
      publications.push({ sessionId, tracks });
      return {
        sessionId,
        sessionDescription: { type: 'answer', sdp: 'v=0\r\nmock-pub-answer\r\n' },
        tracks,
      };
    },
    async subscribeRealtimeTracks(_env, sessionId, tracks) {
      subscriptions.push({ sessionId, tracks });
      return {
        sessionId,
        requiresImmediateRenegotiation: true,
        sessionDescription: { type: 'offer', sdp: 'v=0\r\nmock-sub-offer\r\n' },
        tracks: tracks.map((track, idx) => ({ ...track, mid: String(idx) })),
      };
    },
    async renegotiateRealtimeSession(_env, sessionId, answer) {
      renegotiated.push({ sessionId, answer });
      return { ok: true };
    },
    async closeRealtimeTracks(_env, sessionId, mids) {
      closed.push({ sessionId, mids });
    },
    async generateIceServers() {
      return { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], iceTransportPolicy: 'all' };
    },
  };
}

function createHarness(bucket, { envOverrides = {}, captionRefiner } = {}) {
  const storage = createSqliteStorage();
  const rt = createMockRealtime();
  const pending = [];
  const env = {
    MEETING_FIXED_TEACHER_CODE: 'secret-pass',
    CF_REALTIME_APP_ID: 'app-123',
    CF_REALTIME_APP_SECRET: 'secret-456',
    CHAT_ATTACHMENTS: bucket,
    ...envOverrides,
  };
  const ctx = {
    storage,
    waitUntil(promise) { pending.push(promise); },
  };
  const hub = new ClassroomHub(ctx, env, rt, captionRefiner);
  const flush = async () => {
    while (pending.length) await pending.shift();
  };
  const call = async (path, method = 'GET', body) => {
    const req = new Request(`https://example.workers.dev${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json', Origin: 'https://example.workers.dev' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await hub.fetch(req);
    const json = await res.json();
    return { status: res.status, json };
  };
  return { hub, rt, env, call, storage, flush };
}

test('必填活動互斥，結束後同步匿名結果並保留學生的作答狀態', async () => {
  const { call } = createHarness();
  const post = (path, body) => call('/ntputec/' + path, 'POST', body);
  const teacher = (await post('enter', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '教師', title: '必填互動',
  })).json;
  const teacherAction = (activity, action, fields) => post('class-poll', { token: teacher.token, activity, action, ...fields });
  const join = (name, resume) => post('enter', { room: teacher.room, name, resume });
  const classroomEvent = async token => {
    const { json } = await post('events', { token });
    return json.events.findLast(event => event.type === 'classroom');
  };

  const alice = (await join('學生甲')).json;
  const poll = (await teacherAction(undefined, 'publish', { question: '同意嗎？', options: ['同意', '不同意'] })).json.survey;
  assert.equal(poll.participants, 1);
  assert.equal((await teacherAction('word-cloud', 'publish', { question: '一個關鍵詞？' })).status, 409);
  assert.equal((await post('class-breakout', { token: teacher.token, action: 'start' })).status, 409);

  const bob = (await join('遲到學生')).json;
  assert.equal(bob.classroom.survey.id, poll.id);
  assert.equal(bob.classroom.survey.choice, null);
  assert.equal(bob.classroom.survey.counts, undefined);
  assert.equal((await classroomEvent(teacher.token)).survey.participants, 2);

  assert.equal((await post('class-vote', { token: alice.token, poll: poll.id, choice: 0 })).json.survey.choice, 0);
  const rejoined = (await join('學生甲', alice.resume)).json;
  assert.equal(rejoined.classroom.survey.choice, 0);
  assert.equal(rejoined.classroom.survey.counts, undefined);
  assert.equal((await post('class-poll', { token: bob.token, action: 'show-result', id: poll.id })).status, 403);

  await teacherAction(undefined, 'close', { poll: poll.id });
  const originalResults = await classroomEvent(bob.token);
  assert.deepEqual(originalResults.survey.counts, [1, 0]);
  assert.equal(originalResults.survey.participants, 2);
  assert.equal(originalResults.survey.choice, null);
  assert.equal(originalResults.activityResult.kind, 'poll');
  assert.equal((await post('class-vote', { token: bob.token, poll: poll.id, choice: 1 })).status, 409);

  await teacherAction(undefined, 'show-result', { id: poll.id });
  const replay = await classroomEvent(bob.token);
  assert.deepEqual(replay.survey.counts, originalResults.survey.counts);
  assert.ok(replay.activityResult.sequence > originalResults.activityResult.sequence);
  assert.equal((await teacherAction(undefined, 'show-result', { id: 'old-id' })).status, 409);

  const cloud = (await teacherAction('word-cloud', 'publish', { question: '一個關鍵詞？' })).json.wordCloud;
  assert.equal((await teacherAction(undefined, 'publish', { question: '下一題？', options: ['甲', '乙'] })).status, 409);
  assert.equal((await teacherAction(undefined, 'show-result', { id: poll.id })).status, 409);
  const submitWord = await post('class-poll', {
    token: rejoined.token, activity: 'word-cloud', action: 'submit', cloud: cloud.id, word: '遷移',
  });
  assert.equal(submitWord.json.wordCloud.submitted, true);
  assert.equal(submitWord.json.wordCloud.words, undefined);
  assert.deepEqual((await classroomEvent(teacher.token)).wordCloud.words, [{ text: '遷移', count: 1 }]);
  assert.equal((await classroomEvent(bob.token)).activityResult, null);
  await teacherAction('word-cloud', 'close', { cloud: cloud.id });
  const words = await classroomEvent(bob.token);
  assert.equal(words.activityResult.kind, 'cloud');
  assert.deepEqual(words.wordCloud.words, [{ text: '遷移', count: 1 }]);
  assert.equal(words.wordCloud.participants, 2);
  assert.equal(words.wordCloud.submitted, false);
  await post('class-end', { token: teacher.token });
});

test('完整固定課堂流程：開課、入班、互動、分組隔離、Cloudflare Realtime 影音與留言匯出', async () => {
  const { call, rt } = createHarness();

  // 1. 尚未開課
  let res = await call('/ntputec/fixed-class');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {});

  // 2. 錯誤密碼不得開課
  res = await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'wrong', name: '李老師', title: '教學實務',
  });
  assert.equal(res.status, 403);

  // 3. 正確密碼開課
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '李老師', title: '教學實務',
  })).json;
  assert.ok(teacher.room);
  assert.equal(teacher.classroom.teacher, true);

  // 4. 固定入口可查到目前課堂
  res = await call('/ntputec/fixed-class');
  assert.equal(res.json.room, teacher.room);
  assert.equal(res.json.title, '教學實務');

  // 5. 兩位學生入班
  const s1 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;
  const s2 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;
  assert.equal(s1.classroom.teacher, false);
  assert.equal(s2.classroom.teacher, false);

  // 6. 教師發布影音 + 學生訂閱 Cloudflare Realtime SFU
  const pub = await call('/ntputec/media', 'POST', {
    token: teacher.token,
    mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish',
    offer: { type: 'offer', sdp: 'v=0\r\nm=audio 9\r\nm=video 9\r\n' },
    mids: { audio: '0', video: '1' },
  });
  assert.equal(pub.status, 200);
  assert.equal(pub.json.answer.type, 'answer');

  const sub = await call('/ntputec/media', 'POST', {
    token: s1.token,
    mediaEpoch: s1.classroom.breakout.mediaEpoch,
    kind: 'subscribe',
    audio: [teacher.classroom.breakout.mediaId],
    video: [teacher.classroom.breakout.mediaId],
  });
  assert.equal(sub.status, 200);
  assert.equal(sub.json.offer.type, 'offer');
  assert.equal(sub.json.trackMap['0'].peer, teacher.classroom.breakout.mediaId);
  assert.equal(sub.json.trackMap['0'].kind, 'audio');
  assert.equal(sub.json.trackMap['1'].kind, 'video');

  const subAns = await call('/ntputec/media', 'POST', {
    token: s1.token,
    mediaEpoch: s1.classroom.breakout.mediaEpoch,
    kind: 'subscribe-answer',
    sessionId: sub.json.sessionId,
    answer: { type: 'answer', sdp: 'v=0\r\nclient-answer\r\n' },
  });
  assert.equal(subAns.status, 200);
  assert.equal(rt.renegotiated.length, 1);

  // 7. 課堂聊天與 SQLite 匯出權限驗證
  const msgId = crypto.randomUUID();
  res = await call('/ntputec/class-chat', 'POST', { token: s1.token, id: msgId, text: '老師好！' });
  assert.equal(res.status, 200);

  // 學生不能匯出
  res = await call('/ntputec/class-chat-export', 'POST', { room: teacher.room, resume: s1.resume });
  assert.equal(res.status, 403);

  // 教師可匯出
  res = await call('/ntputec/class-chat-export', 'POST', { room: teacher.room, resume: teacher.resume });
  assert.equal(res.status, 200);
  assert.equal(res.json.title, '教學實務');
  assert.equal(res.json.messages.length, 1);
  assert.equal(res.json.messages[0].text, '老師好！');

  // 8. 單題投票與學生不能看統計
  const pollRes = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', question: '今天聽得清楚嗎？', options: ['清楚', '略小聲'],
  });
  assert.equal(pollRes.status, 200);
  const pollId = pollRes.json.survey.id;

  const voteRes = await call('/ntputec/class-vote', 'POST', {
    token: s1.token, poll: pollId, choice: 0,
  });
  assert.equal(voteRes.status, 200);
  assert.equal(voteRes.json.survey.choice, 0);
  assert.equal(voteRes.json.survey.counts, undefined);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'close', poll: pollId,
  })).status, 200);

  const firstCloud = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', activity: 'word-cloud', question: '關鍵概念？',
  });
  assert.equal(firstCloud.status, 200);
  const firstCloudId = firstCloud.json.wordCloud.id;
  for (const student of [s1, s2]) {
    res = await call('/ntputec/class-poll', 'POST', {
      token: student.token, action: 'submit', activity: 'word-cloud', cloud: firstCloudId, word: '遷移',
    });
    assert.equal(res.status, 200);
  }
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'close', activity: 'word-cloud', cloud: firstCloudId,
  })).status, 200);
  const nextCloudRes = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', activity: 'word-cloud', question: '課後印象？',
  });
  assert.equal(nextCloudRes.status, 200);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'close', activity: 'word-cloud', cloud: nextCloudRes.json.wordCloud.id,
  })).status, 200);

  // 9. 分組討論：分成 2 組並檢查跨組訂閱隔離
  const startBr = await call('/ntputec/class-breakout', 'POST', {
    token: teacher.token, action: 'start', count: 2, minutes: 5, text: '請討論教案重點',
    assignments: [[s1.id, 1], [s2.id, 2]],
  });
  assert.equal(startBr.status, 200);

  // 取得學生最新 mediaEpoch
  const s1Events = (await call('/ntputec/events', 'POST', { token: s1.token })).json.events;
  const s2Events = (await call('/ntputec/events', 'POST', { token: s2.token })).json.events;
  const s1Br = s1Events.find(e => e.type === 'breakout');
  const s2Br = s2Events.find(e => e.type === 'breakout');
  assert.equal(s1Br.group, 1);
  assert.equal(s2Br.group, 2);

  // s2 在第 2 組發布影音，s1 在第 1 組嘗試訂閱 s2 應回傳 empty: true（隔離成功）
  await call('/ntputec/media', 'POST', {
    token: s2.token, mediaEpoch: s2Br.mediaEpoch, kind: 'publish',
    offer: { type: 'offer', sdp: 'v=0\r\n' }, mids: { audio: '0', video: '1' },
  });
  const crossSub = await call('/ntputec/media', 'POST', {
    token: s1.token, mediaEpoch: s1Br.mediaEpoch, kind: 'subscribe',
    audio: [s2Br.mediaId], video: [s2Br.mediaId],
  });
  assert.equal(crossSub.status, 200);
  assert.equal(crossSub.json.empty, true);

  // 10. 結束課堂後固定入口回到空狀態，但教師仍可匯出歷史留言
  const endRes = await call('/ntputec/class-end', 'POST', { token: teacher.token });
  assert.equal(endRes.status, 200);

  res = await call('/ntputec/fixed-class');
  assert.deepEqual(res.json, {});

  res = await call('/ntputec/class-chat-export', 'POST', { room: teacher.room, resume: teacher.resume });
  assert.equal(res.status, 200);
  assert.equal(res.json.messages.length, 1);
  assert.ok(rt.closed.length >= 1);

  const archived = (scope, resume = teacher.resume) => call('/ntputec/class-chat-export', 'POST', {
    room: teacher.room, resume, scope,
  });
  assert.equal((await archived('summary', s1.resume)).status, 403);
  assert.equal((await archived('history', s1.resume)).status, 403);
  const summary = await archived('summary');
  assert.deepEqual(Object.keys(summary.json), ['title', 'createdAt']);
  const history = await archived('history');
  assert.equal(history.status, 200);
  assert.equal(history.json.messages[0].text, '老師好！');
  const [poll, cloud, nextCloud, breakout] = history.json.activities;
  assert.deepEqual(history.json.activities.map(activity => activity.kind), ['poll', 'word-cloud', 'word-cloud', 'breakout']);
  assert.deepEqual(poll.counts, [1, 0]);
  assert.equal(poll.open, false);
  assert.deepEqual(cloud.words, [{ text: '遷移', count: 2 }]);
  assert.equal(nextCloud.open, false);
  assert.equal(breakout.topic, '請討論教案重點');
  assert.deepEqual(breakout.groups, [{ number: 1, students: ['學生甲'] }, { number: 2, students: ['學生乙'] }]);
  assert.ok(breakout.endedAt >= breakout.startedAt);
});

test('Worker 靜態 HTML 注入明亮主題與固定入口路徑改寫', async () => {
  const sampleHtml = '<!doctype html><html><head><link href="/style.css"><script src="/app.js"></script></head><body><form id="entry"></form><section id="fixed-wait" class="activity-panel" hidden></section></body></html>';
  const env = {
    CLASSROOM_DEFAULT_THEME: 'light',
    ASSETS: {
      async fetch() {
        return new Response(sampleHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      },
    },
    CLASSROOM: {
      idFromName: () => 'main',
      get: () => ({ fetch: () => new Response('{}') }),
    },
  };
  const studentRes = await worker.fetch(new Request('https://classroom.workers.dev/ntputec'), env);
  const studentHtml = await studentRes.text();
  assert.match(studentHtml, /data-classroom-theme="light"/);
  assert.match(studentHtml, /href="\/ntputec\/style\.css"/);
  assert.match(studentHtml, /src="\/ntputec\/app\.js"/);
  assert.match(studentHtml, /<form id="entry" hidden>/);

  const teacherRes = await worker.fetch(new Request('https://classroom.workers.dev/ntputec/teacher'), env);
  const teacherHtml = await teacherRes.text();
  assert.match(teacherHtml, /data-classroom-theme="light"/);
  assert.match(teacherHtml, /<form id="entry">/);

  // 短路徑轉址：/、/s、/t、/h 各自導向對應固定入口，同時保留 /?demo=1 與 /?room=...
  const rootRedirect = await worker.fetch(new Request('https://classroom.workers.dev/'), env);
  assert.equal(rootRedirect.status, 302);
  assert.equal(rootRedirect.headers.get('Location'), '/ntputec');

  const teacherRedirect = await worker.fetch(new Request('https://classroom.workers.dev/t'), env);
  assert.equal(teacherRedirect.status, 302);
  assert.equal(teacherRedirect.headers.get('Location'), '/ntputec/teacher');

  const historyRedirect = await worker.fetch(new Request('https://classroom.workers.dev/h'), env);
  assert.equal(historyRedirect.status, 302);
  assert.equal(historyRedirect.headers.get('Location'), '/ntputec/teacher/history');

  const studentRedirect = await worker.fetch(new Request('https://classroom.workers.dev/s?theme=light'), env);
  assert.equal(studentRedirect.status, 302);
  assert.equal(studentRedirect.headers.get('Location'), '/ntputec?theme=light');

  const demoRes = await worker.fetch(new Request('https://classroom.workers.dev/?demo=1'), env);
  assert.equal(demoRes.status, 200);
  const roomRes = await worker.fetch(new Request('https://classroom.workers.dev/?room=testroom12345678'), env);
  assert.equal(roomRes.status, 200);
});

test('SOIL Meet 師生與紀錄頁即使有舊站設定也不載入校名或校徽', async () => {
  const env = {
    CLASSROOM_BRAND_UNIT: '國立臺北大學師培中心',
    CLASSROOM_BRAND_LOGO: 'https://example.edu.tw/legacy.png',
    ASSETS: {
      async fetch(request) {
        return new Response(await readFile(new URL('../public' + new URL(request.url).pathname, import.meta.url)));
      },
    },
  };
  for (const path of ['/ntputec', '/ntputec/teacher', '/ntputec/teacher/history']) {
    const response = await worker.fetch(new Request('https://example.org' + path), env);
    const html = await response.text();
    assert.doesNotMatch(html, /臺北大學|師培中心|legacy.png/);
    assert.match(html, /<title>(課堂紀錄｜)?SOIL Meet<\/title>/);
    for (const name of ['logo', 'icon']) {
      const url = '/ntputec/soil-meet-' + name + '.svg';
      assert.ok(html.includes('"' + url + '"'));
      const image = await worker.fetch(new Request('https://example.org' + url), env);
      assert.equal(image.headers.get('Content-Type'), 'image/svg+xml');
      assert.match(await image.text(), /<svg .*aria-label="SOIL Meet"/);
    }
  }
  const logoOnly = await worker.fetch(new Request('https://example.org/ntputec/teacher'), {
    ASSETS: env.ASSETS,
    CLASSROOM_BRAND_LOGO: 'https://www.ntpu.edu.tw/logo.png',
  });
  assert.doesNotMatch(await logoOnly.text(), /ntpu\.edu\.tw/);
});

test('Worker 透過選用環境變數注入自訂單位抬頭與標誌', async () => {
  const sampleHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const env = {
    CLASSROOM_DEFAULT_THEME: 'light',
    CLASSROOM_BRAND_UNIT: '示範教室',
    CLASSROOM_BRAND_LOGO: 'https://example.edu.tw/logo.png',
    ASSETS: {
      async fetch() {
        return new Response(sampleHtml, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      },
    },
    CLASSROOM: {
      idFromName: () => 'main',
      get: () => ({ fetch: () => new Response('{}') }),
    },
  };
  const res = await worker.fetch(new Request('https://classroom.workers.dev/ntputec/teacher'), env);
  const html = await res.text();
  assert.match(html, /示範教室｜SOIL Meet/);
  assert.match(html, /class="soil-logo"[^>]+alt="SOIL Meet"/);
  assert.match(html, /id="classroom-brand-unit">示範教室</);
  assert.match(html, /這是示範教室的固定學生入口。/);
  assert.match(html, /<span class="classroom-brand" id="classroom-brand"><img src="https:\/\/example\.edu\.tw\/logo\.png"/);
});

test('建立 Realtime 影音工作階段時送出無主體的 POST，並清除憑證尾端換行', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ sessionId: 'test-session' }));

  const session = await createRealtimeSession({
    CF_REALTIME_APP_ID: 'test-app\r\n',
    CF_REALTIME_APP_SECRET: 'test-sfu-token\r\n',
  });

  assert.equal(session, 'test-session');
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://rtc.live.cloudflare.com/v1/apps/test-app/sessions/new');
  assert.equal(options.method, 'POST');
  assert.equal(options.body, undefined);
  assert.deepEqual(options.headers, { Authorization: 'Bearer test-sfu-token' });
});

test('申請 TURN 憑證時清除 Key ID 和權杖尾端換行，並保留 JSON 主體', async t => {
  const iceServers = [{ urls: ['turn:turn.cloudflare.com:3478'] }];
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ iceServers }, { status: 201 }));

  assert.deepEqual(await generateIceServers({
    CF_TURN_KEY_ID: 'test-key\r\n',
    CF_TURN_API_TOKEN: 'test-turn-token\r\n',
  }), { iceServers, iceTransportPolicy: 'all' });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://rtc.live.cloudflare.com/v1/turn/keys/test-key/credentials/generate-ice-servers');
  assert.equal(options.method, 'POST');
  assert.deepEqual(options.headers, {
    Authorization: 'Bearer test-turn-token',
    'Content-Type': 'application/json',
  });
  assert.deepEqual(JSON.parse(options.body), { ttl: 86400 });
});

test('教師公告列權限、替換、帶圖附件、撤下、晚入班同步與課後紀錄驗證', async () => {
  const objects = new Map();
  const bucket = {
    async put(key, bytes) { objects.set(key, bytes.slice()); return {}; },
    async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
    async delete(key) { objects.delete(key); },
  };
  const { call, hub } = createHarness(bucket);
  const origin = 'https://example.workers.dev';
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '李老師', title: '公告測試課',
  })).json;
  const student = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;

  // 學生不能發送教師公告或撤下公告
  let res = await call('/ntputec/class-chat', 'POST', {
    token: student.token, id: crypto.randomUUID(), text: '冒充公告', announcement: true,
  });
  assert.equal(res.status, 403);

  res = await call('/ntputec/class-chat', 'POST', {
    token: student.token, action: 'unpin',
  });
  assert.equal(res.status, 403);

  // 教師發布第一則公告：自動顯示於聊天室最上方
  const ann1Id = crypto.randomUUID();
  res = await call('/ntputec/class-chat', 'POST', {
    token: teacher.token, id: ann1Id, text: '第一則公告：https://example.edu.tw/slides', announcement: true,
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.pinnedAnnouncement.id, ann1Id);
  assert.equal(res.json.pinnedAnnouncement.text, '第一則公告：https://example.edu.tw/slides');
  assert.equal(res.json.pinnedAnnouncement.attachment, undefined);

  // 學生即時收到公告訊息與上方公告列狀態
  const studentEvents = (await call('/ntputec/events', 'POST', { token: student.token })).json.events;
  const chatEvent = studentEvents.find(e => e.type === 'class-chat');
  const classroomEvent = studentEvents.find(e => e.type === 'classroom');
  assert.equal(chatEvent.message.announcement, true);
  assert.equal(classroomEvent.pinnedAnnouncement.id, ann1Id);

  // 學生送出一般留言：依時間排列，不會取代上方公告；也不支援手動置頂一般留言
  const studentMsgId = crypto.randomUUID();
  res = await call('/ntputec/class-chat', 'POST', {
    token: student.token, id: studentMsgId, text: '老師好，已開啟簡報',
  });
  assert.equal(res.status, 200);
  res = await call('/ntputec/class-chat', 'POST', { token: teacher.token, action: 'pin', messageId: studentMsgId });
  assert.equal(res.status, 400);
  res = await call('/ntputec/class-chat', 'POST', { token: student.token, action: 'pin', messageId: studentMsgId });
  assert.equal(res.status, 400);

  // 超過發言節流後，教師發布第二則帶圖公告：取代上方公告，並附帶圖片附件資訊
  await new Promise(resolve => setTimeout(resolve, 420));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZXDsAAAAASUVORK5CYII=', 'base64');
  const ann2Id = crypto.randomUUID();
  const uploadRes = await hub.fetch(new Request(origin + '/ntputec/class-chat-file', {
    method: 'POST',
    body: png,
    headers: {
      'X-Classroom-Token': teacher.token,
      'X-Chat-Message': encodeURIComponent(JSON.stringify({
        id: ann2Id, text: '第二則帶圖公告', filename: '示意圖.png', size: png.length, announcement: true,
      })),
    },
  }));
  assert.equal(uploadRes.status, 200);
  const ann2Snapshot = await uploadRes.json();
  assert.equal(ann2Snapshot.pinnedAnnouncement.id, ann2Id);
  assert.equal(ann2Snapshot.pinnedAnnouncement.text, '第二則帶圖公告');
  assert.equal(ann2Snapshot.pinnedAnnouncement.attachment.filename, '示意圖.png');
  assert.equal(ann2Snapshot.pinnedAnnouncement.attachment.status, 'ready');

  // 晚進教室的學生只會在上方看到最新公告（含附件），同時留言串依原時間保留舊公告與一般留言
  const lateStudent = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;
  assert.equal(lateStudent.classroom.pinnedAnnouncement.id, ann2Id);
  assert.equal(lateStudent.classroom.pinnedAnnouncement.attachment.id, ann2Id);
  assert.deepEqual(lateStudent.classroom.messages.map(m => m.id), [ann1Id, studentMsgId, ann2Id]);

  // 撤下公告附件後，晚入班快照的上方公告附件狀態同步變為 removed
  res = await call('/ntputec/class-chat-file-remove', 'POST', { token: teacher.token, id: ann2Id });
  assert.equal(res.status, 200);
  assert.equal(res.json.status, 'removed');
  const lateStudentAfterRemove = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生丙' })).json;
  assert.equal(lateStudentAfterRemove.classroom.pinnedAnnouncement.attachment.status, 'removed');

  // 教師可撤下上方公告；撤下後晚入班看不到上方公告列，但原時間軸留言仍在
  res = await call('/ntputec/class-chat', 'POST', { token: teacher.token, action: 'unpin' });
  assert.equal(res.status, 200);
  assert.equal(res.json.pinnedAnnouncement, null);
  const lateAfterDismiss = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生丁' })).json;
  assert.equal(lateAfterDismiss.classroom.pinnedAnnouncement, null);
  assert.deepEqual(lateAfterDismiss.classroom.messages.map(m => m.id), [ann1Id, studentMsgId, ann2Id]);

  // 下課後匯出與課堂紀錄仍保留新舊公告標記與附件資訊
  await call('/ntputec/class-end', 'POST', { token: teacher.token });
  const exported = await call('/ntputec/class-chat-export', 'POST', {
    room: teacher.room, resume: teacher.resume, scope: 'history',
  });
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.json.messages.map(m => m.id), [ann1Id, studentMsgId, ann2Id]);
  assert.equal(exported.json.messages[0].announcement, true);
  assert.equal(exported.json.messages[1].announcement, undefined);
  assert.equal(exported.json.messages[2].announcement, true);
  assert.equal(exported.json.messages[2].attachment.filename, '示意圖.png');
});

test('全班聊天室附件具備教師控制、重試去重、歷史權限與撤下狀態', async () => {
  const objects = new Map();
  const bucket = {
    async put(key, bytes) { objects.set(key, bytes.slice()); return {}; },
    async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
    async delete(key) { objects.delete(key); },
  };
  const { call, hub, storage, env, rt } = createHarness(bucket);
  const origin = 'https://example.workers.dev';
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '老師', title: '附件測試',
  })).json;
  const student = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生' })).json;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZXDsAAAAASUVORK5CYII=', 'base64');
  const id = crypto.randomUUID();
  const postFile = (token, received = png, fields = {}) => hub.fetch(new Request(origin + '/ntputec/class-chat-file', {
    method: 'POST', body: received, headers: {
      'X-Classroom-Token': token,
      'X-Chat-Message': encodeURIComponent(JSON.stringify({ id, text: '', filename: '圖片.png', size: received.length, ...fields })),
    },
  }));
  assert.equal((await postFile(student.token)).status, 403);
  assert.equal((await call('/ntputec/class-chat', 'POST', { token: student.token, action: 'student-attachments', allowed: true })).status, 403);
  assert.equal((await call('/ntputec/class-chat', 'POST', { token: teacher.token, action: 'student-attachments', allowed: true })).status, 200);
  assert.equal((await postFile(student.token, Buffer.from('not an image'))).status, 415);
  assert.equal((await postFile(student.token, png, { size: 10 * 1024 ** 2 + 1 })).status, 413);
  assert.equal((await postFile(student.token)).status, 200);
  assert.equal((await postFile(student.token)).status, 200);
  assert.equal(objects.size, 1);

  const read = (service, access) => service.fetch(new Request(origin + '/ntputec/class-chat-file-read', {
    method: 'POST', body: JSON.stringify({ ...access, id }),
  }));
  const live = await read(hub, { token: student.token });
  assert.equal(live.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await live.arrayBuffer()), png);
  assert.equal((await read(hub, { token: 'invalid' })).status, 403);
  assert.equal((await call('/ntputec/class-chat-file-remove', 'POST', { id, token: student.token })).status, 403);
  const messages = (await call('/ntputec/class-chat-export', 'POST', { room: teacher.room, resume: teacher.resume, scope: 'history' })).json.messages;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].attachment.filename, '圖片.png');
  assert.equal(messages[0].attachment.status, 'ready');

  const expiring = crypto.randomUUID();
  const pdf = Buffer.from('%PDF-1.7\n%%EOF');
  assert.equal((await postFile(teacher.token, pdf, { id: expiring, filename: '教材.pdf' })).status, 200);
  storage.sql.exec('UPDATE chat_attachments SET expires_at = ?, cleanup_at = ? WHERE id = ?', Date.now() - 1, Date.now() - 1, expiring);
  await hub.alarm();
  assert.equal(storage.sql.exec('SELECT * FROM chat_attachments WHERE id = ?', expiring).toArray()[0].status, 'expired');
  assert.equal(objects.size, 1);

  await call('/ntputec/class-end', 'POST', { token: teacher.token });
  const restarted = new ClassroomHub({ storage }, env, rt);
  assert.equal((await read(restarted, { token: student.token })).status, 403);
  assert.equal((await read(restarted, { room: teacher.room, resume: student.resume })).status, 403);
  const archiveCredential = { room: teacher.room, resume: teacher.resume };
  assert.equal((await read(restarted, archiveCredential)).status, 200);
  const nextTeacher = await restarted.fetch(new Request(origin + '/ntputec/enter', {
    method: 'POST', body: JSON.stringify({ fixedTeacher: true, teacherCode: 'secret-pass', name: '另一堂的老師', title: '另一堂' }),
  })).then(response => response.json());
  assert.equal((await read(restarted, { token: nextTeacher.token })).status, 403);
  const withdrawn = await restarted.fetch(new Request(origin + '/ntputec/class-chat-file-remove', {
    method: 'POST', body: JSON.stringify({ ...archiveCredential, id }),
  }));
  assert.equal((await withdrawn.json()).status, 'removed');
  assert.equal((await read(restarted, archiveCredential)).status, 410);
  await restarted.alarm();
  assert.equal(objects.size, 0);
  await restarted.fetch(new Request(origin + '/ntputec/class-end', { method: 'POST', body: JSON.stringify({ token: nextTeacher.token }) }));
});

test('教師可還原已結束的課堂，永久刪除會清除紀錄及 R2 附件', async () => {
  const objects = new Map();
  const bucket = {
    async put(key, bytes) { objects.set(key, bytes); return {}; },
    async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
    async delete(key) { objects.delete(key); },
  };
  const { call, hub, storage } = createHarness(bucket);
  const origin = 'https://example.workers.dev';
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', title: '預計清除的課堂', name: '教師',
  })).json;
  const student = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生' })).json;
  const credential = { room: teacher.room, resume: teacher.resume };
  const manage = (action, options = {}) => call('/ntputec/class-history-manage', 'POST', { ...credential, action, ...options });
  const history = (scope = 'history') => call('/ntputec/class-chat-export', 'POST', { ...credential, scope });
  assert.equal((await manage('trash')).status, 409);
  assert.equal((await manage('trash', { resume: student.resume })).status, 403);
  assert.equal((await history('library')).json.active, true);
  const poll = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', question: '試教進度', options: ['完成', '未完成'],
  });
  assert.equal(poll.status, 200);
  const id = crypto.randomUUID();
  const pdf = Buffer.from('%PDF-1.7\n%%EOF');
  const upload = await hub.fetch(new Request(origin + '/ntputec/class-chat-file', {
    method: 'POST', body: pdf, headers: {
      'X-Classroom-Token': teacher.token,
      'X-Chat-Message': encodeURIComponent(JSON.stringify({ id, text: '課堂講義', filename: '講義.pdf', size: pdf.length })),
    },
  }));
  assert.equal(upload.status, 200);
  await call('/ntputec/class-end', 'POST', { token: teacher.token });
  assert.equal((await manage('purge', { confirm: true })).status, 409);
  const trashed = await manage('trash');
  assert.ok(trashed.json.trashedAt > 0);
  assert.equal((await history('library')).json.trashedAt, trashed.json.trashedAt);
  assert.equal((await history()).status, 403);
  assert.equal((await history()).json.messages, undefined);
  const read = () => hub.fetch(new Request(origin + '/ntputec/class-chat-file-read', {
    method: 'POST', body: JSON.stringify({ ...credential, id }),
  }));
  assert.equal((await read()).status, 403);
  assert.equal((await manage('restore')).json.trashedAt, null);
  const restored = await history();
  assert.equal(restored.json.messages[0].text, '課堂講義');
  assert.equal(restored.json.activities[0].question, '試教進度');
  assert.equal((await read()).status, 200);

  const separate = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', title: '要保留的課堂', name: '教師',
  })).json;
  await call('/ntputec/class-end', 'POST', { token: separate.token });
  await manage('trash');
  assert.equal((await manage('purge')).status, 409);
  assert.equal((await manage('purge', { confirm: true })).json.deleted, true);
  assert.equal((await history('library')).status, 403);
  assert.equal((await manage('restore')).status, 403);
  assert.equal((await read()).status, 403);
  assert.deepEqual(storage.sql.exec('SELECT id FROM chat_messages WHERE room = ?', teacher.room).toArray(), []);
  assert.deepEqual(storage.sql.exec('SELECT id FROM classroom_activities WHERE room = ?', teacher.room).toArray(), []);
  const cleanup = storage.sql.exec('SELECT status, filename FROM chat_attachments WHERE id = ?', id).toArray()[0];
  assert.equal(cleanup.status, 'purging');
  assert.equal(cleanup.filename, '');
  await hub.alarm();
  assert.equal(objects.size, 0);
  assert.deepEqual(storage.sql.exec('SELECT id FROM chat_attachments WHERE id = ?', id).toArray(), []);
  assert.equal((await call('/ntputec/class-chat-export', 'POST', { room: separate.room, resume: separate.resume, scope: 'history' })).json.title,
    '要保留的課堂');
});

test('refineCaption 清除金鑰換行、透過標頭送出並回傳五語校對，失敗或限流自動降級', async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{ thought: true, text: 'internal reasoning...' }, {
            text: JSON.stringify({
              zh: '今天我們來討論數位教學設計。',
              en: 'Today we will discuss digital instructional design.',
              ja: '今日はデジタル教材設計について議論します。',
              vi: 'Hôm nay chúng ta sẽ thảo luận về thiết kế giảng dạy số.',
              th: 'วันนี้เราจะมาพูดคุยเรื่องการออกแบบการสอนดิจิทัล',
            }),
          }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const ok = await refineCaption(
    { GEMINI_API_KEY: '  gemini-secret-key\r\n', GEMINI_CAPTION_MODEL: 'gemini-2.5-flash-lite' },
    { lessonTitle: '數位教學', recentContext: ['大家好'], rawText: '今天我們來討論數位教學設計', languages: CAPTION_LANGUAGES },
    mockFetch,
  );
  assert.equal(ok.fallback, false);
  assert.equal(ok.refined, true);
  assert.equal(ok.texts.zh, '今天我們來討論數位教學設計。');
  assert.equal(ok.texts.en, 'Today we will discuss digital instructional design.');
  assert.equal(ok.texts.ja, '今日はデジタル教材設計について議論します。');
  assert.equal(ok.texts.vi, 'Hôm nay chúng ta sẽ thảo luận về thiết kế giảng dạy số.');
  assert.equal(ok.texts.th, 'วันนี้เราจะมาพูดคุยเรื่องการออกแบบการสอนดิจิทัล');
  assert.equal(seen[0].headers['x-goog-api-key'], 'gemini-secret-key');
  assert.ok(!seen[0].url.includes('gemini-secret-key'));
  assert.deepEqual(seen[0].body.generationConfig.responseSchema.required, ['zh', 'en', 'ja', 'vi', 'th']);

  // 未設金鑰自動降級
  const noKey = await refineCaption({}, { rawText: '未設金鑰測試' }, mockFetch);
  assert.equal(noKey.fallback, true);
  assert.equal(noKey.texts.zh, '未設金鑰測試');

  // 模型 404 時自動探測可用 Flash 模型並切換成功
  const urls = [];
  const switched = await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'missing-model' },
    { rawText: '測試備援' },
    async url => {
      urls.push(url);
      if (url.includes('missing-model')) return new Response('not found', { status: 404 });
      if (url.includes('/v1beta/models?')) {
        return new Response(JSON.stringify({
          models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          zh: '測試備援。', en: 'Test fallback.', ja: 'テスト。', vi: 'Thử.', th: 'ทดสอบ',
        }) }] } }],
      }), { status: 200 });
    },
  );
  assert.equal(urls.length, 3);
  assert.ok(urls[1].includes('/v1beta/models?'));
  assert.equal(switched.fallback, false);
  assert.equal(switched.texts.en, 'Test fallback.');
  assert.equal(switched.model, 'gemini-3.8-flash');

  // HTTP 429 標記限流並降級原文
  const limited = await refineCaption(
    { GEMINI_API_KEY: 'key' },
    { rawText: '限流降級測試' },
    async () => new Response('rate limit', { status: 429 }),
  );
  assert.equal(limited.fallback, true);
  assert.equal(limited.rateLimited, true);
  assert.equal(limited.texts.zh, '限流降級測試');
});

test('refineCaption 動態放大 maxOutputTokens，JSON 截斷時加碼重試、局部救援且不誤報 network', async () => {
  // 1. 長句定稿自動放大 maxOutputTokens，且依模型選用正確 thinkingLevel
  const longText = '今天我們要一步一步檢視教學設計的核心流程，包含學習目標拆解、前測診斷、課堂互動活動與課後評量回饋，請同學特別留意每個階段如何彼此呼應，並且在分組討論時記錄下最關鍵的觀察重點與改進建議。'.repeat(2);
  const configs = [];
  await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.8-flash' },
    { rawText: longText, languages: CAPTION_LANGUAGES },
    async (_url, init) => {
      configs.push(JSON.parse(init.body).generationConfig);
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify({ zh: '長句。', en: 'Long.', ja: '長い。', vi: 'Dài.', th: 'ยาว' }) }] },
        }],
      });
    },
  );
  assert.ok(configs[0].maxOutputTokens >= 2000);
  assert.equal(configs[0].thinkingConfig.thinkingLevel, 'LOW');

  const liteConfigs = [];
  await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.1-flash-lite' },
    { rawText: '測試輕量模型', languages: CAPTION_LANGUAGES },
    async (_url, init) => {
      liteConfigs.push(JSON.parse(init.body).generationConfig);
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify({ zh: '測試。', en: 'Test.', ja: 'テスト。', vi: 'Thử.', th: 'ทดสอบ' }) }] },
        }],
      });
    },
  );
  assert.ok(liteConfigs[0].maxOutputTokens >= 1200);
  assert.equal(liteConfigs[0].thinkingConfig.thinkingLevel, 'MINIMAL');

  // 2. MAX_TOKENS 截斷時對同一模型加碼重試一次即成功，不浪費多模型備援
  const retryCalls = [];
  const retriedOk = await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.8-flash' },
    { rawText: '測試截斷重試', languages: CAPTION_LANGUAGES },
    async (url, init) => {
      const cfg = JSON.parse(init.body).generationConfig;
      retryCalls.push({ url, maxOutputTokens: cfg.maxOutputTokens });
      if (retryCalls.length === 1) {
        return Response.json({
          candidates: [{
            finishReason: 'MAX_TOKENS',
            content: { parts: [{ text: '{\n  "zh": "測試截斷重試。",\n  "en": "Test retry.",\n  "th": "การทดสอ' }] },
          }],
        });
      }
      return Response.json({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify({ zh: '測試截斷重試。', en: 'Test retry.', ja: '再試行。', vi: 'Thử lại.', th: 'ลองใหม่' }) }] },
        }],
      });
    },
  );
  assert.equal(retryCalls.length, 2);
  assert.equal(retryCalls[0].url, retryCalls[1].url);
  assert.ok(retryCalls[1].maxOutputTokens > retryCalls[0].maxOutputTokens);
  assert.equal(retriedOk.fallback, false);
  assert.equal(retriedOk.texts.th, 'ลองใหม่');

  // 3. 重試後仍於第 5 語截斷時，安全救回前 4 語完整譯文（含跳脫引號）不整句報錯
  let partialAttempts = 0;
  const partialRecovered = await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.8-flash' },
    { rawText: '請點選「提交」按鈕', languages: CAPTION_LANGUAGES },
    async () => {
      partialAttempts++;
      return Response.json({
        candidates: [{
          finishReason: 'MAX_TOKENS',
          content: {
            parts: [{
              text: '{\n  "zh": "請點選\\"提交\\"按鈕。",\n  "en": "Click the \\"Submit\\" button.",\n  "ja": "「送信」をクリックしてください。",\n  "vi": "Nhấn nút \\"Gửi\\".",\n  "th": "กรุณากดปุ่มส่งที่',
            }],
          },
        }],
      });
    },
  );
  assert.equal(partialAttempts, 2);
  assert.equal(partialRecovered.fallback, false);
  assert.equal(partialRecovered.partial, true);
  assert.equal(partialRecovered.texts.zh, '請點選"提交"按鈕。');
  assert.equal(partialRecovered.texts.en, 'Click the "Submit" button.');
  assert.equal(partialRecovered.texts.ja, '「送信」をクリックしてください。');
  assert.equal(partialRecovered.texts.vi, 'Nhấn nút "Gửi".');
  assert.equal(partialRecovered.texts.th, undefined);

  // 4. 完全無法救回的 MAX_TOKENS 截斷立即停止，標示 truncated 而非誤報 network
  let failedTruncAttempts = 0;
  const failedTrunc = await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.8-flash' },
    { rawText: '極端截斷測試', languages: CAPTION_LANGUAGES },
    async () => {
      failedTruncAttempts++;
      return Response.json({
        candidates: [{
          finishReason: 'MAX_TOKENS',
          content: { parts: [{ text: '{\n  "zh": "還沒寫完就被切' }] },
        }],
      });
    },
  );
  assert.equal(failedTruncAttempts, 2);
  assert.equal(failedTrunc.fallback, true);
  assert.equal(failedTrunc.errorStatus, 'truncated');

  // 5. 非截斷的壞 JSON 標示為 invalid-json，不誤報為 network
  const badJson = await refineCaption(
    { GEMINI_API_KEY: 'key', GEMINI_CAPTION_MODEL: 'gemini-3.8-flash' },
    { rawText: '壞掉 JSON 測試', languages: CAPTION_LANGUAGES },
    async () => Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: 'not valid json at all' }] },
      }],
    }),
  );
  assert.equal(badJson.fallback, true);
  assert.equal(badJson.errorStatus, 'invalid-json');
});

test('Gemini 暫譯請求僅產生課堂使用的外語', async () => {
  const result = await refineCaption({ GEMINI_API_KEY: 'test-key' }, {
    rawText: '今天我們先來討論學習目標與課程安排，',
    preview: true,
    languages: ['en', 'vi'],
  }, async (_url, request) => {
    const body = JSON.parse(request.body);
    assert.deepEqual(body.generationConfig.responseSchema.required, ['en', 'vi']);
    assert.match(body.systemInstruction.parts[0].text, /provisional/);
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ en: 'Lesson goals', vi: 'Mục tiêu học tập' }) }] } }] });
  });
  assert.deepEqual(result.texts, { en: 'Lesson goals', vi: 'Mục tiêu học tập' });
});

test('外語暫譯在長句定稿前發送，僅翻需要的語言，定稿仍保留五語逐字稿', async t => {
  const fragment = '今天我們先來討論學習目標與課程安排，';
  const raw = fragment + '接下來是分組的實作活動';
  assert.equal(captionPreviewFragment(raw), fragment);
  assert.equal(captionPreviewFragment('大家好'), '');
  assert.equal(captionPreviewFragment('首先討論課程目標以及整體安排然後', '首先討論課程目標以及整體安排接著'),
    '首先討論課程目標以及整體安排');
  let releasePreview;
  let previewStarted;
  const started = new Promise(resolve => { previewStarted = resolve; });
  const preview = new Promise(resolve => { releasePreview = resolve; });
  const calls = [];
  const { call, storage, hub } = createHarness(undefined, {
    envOverrides: { GEMINI_API_KEY: 'test-gemini-key' },
    async captionRefiner(_env, payload) {
      calls.push(payload);
      if (payload.preview) { previewStarted(); return preview; }
      return { texts: Object.fromEntries(payload.languages.map(code => [code, code + ' 完整結果'])) };
    },
  });
  const post = (path, data) => call('/ntputec/' + path, 'POST', data);
  const host = (await post('enter', { fixedTeacher: true, teacherCode: 'secret-pass', name: '教師', title: '字幕延遲驗收' })).json;
  assert.equal(host.classroom.captionPreviewEnabled, true);
  t.after(async () => {
    releasePreview({ fallback: true });
    await post('class-end', { token: host.token });
  });
  const student = (await post('enter', { room: host.room, name: '學生' })).json;
  const studentCaption = async id => (await post('events', { token: student.token })).json.events.find(e => e.id === id);
  const send = (id, kind, text, update) => post('class-caption', { token: host.token, id, kind, text, update });
  const id = crypto.randomUUID();

  await send(id, 'interim', fragment, 1);
  assert.equal(calls.length, 0);
  assert.equal((await studentCaption(id)).texts.zh, fragment);
  assert.equal((await post('class-caption', { token: student.token, kind: 'language', language: 'en' })).status, 200);
  assert.equal((await post('class-caption', { token: student.token, kind: 'language', language: 'invalid' })).status, 400);

  const pending = send(id, 'interim', raw, 2);
  await started;
  assert.equal((await studentCaption(id)).texts.zh, raw);
  assert.deepEqual(calls[0].languages, ['en']);
  assert.equal(calls[0].rawText, fragment);
  const latest = raw + '請大家先找自己的小組';
  await send(id, 'interim', latest, 4);
  await send(id, 'interim', fragment, 3);
  releasePreview({ texts: { en: 'A provisional translation.', ja: '忽略未請求的語言' } });
  await pending;
  const draft = await studentCaption(id);
  assert.equal(draft.preview, true);
  assert.equal(draft.interim, true);
  assert.deepEqual(draft.texts, { zh: latest, en: 'A provisional translation.' });
  assert.equal(storage.sql.exec('SELECT id FROM class_captions').toArray().length, 0);

  await send(id, 'final', latest + '。');
  const final = await studentCaption(id);
  assert.equal(final.seq, draft.seq);
  assert.equal(final.revision, 2);
  assert.equal(final.texts.en, 'en 完整結果');
  assert.deepEqual(Object.keys(final.texts), CAPTION_LANGUAGES);
  assert.equal(storage.sql.exec('SELECT id FROM class_captions').toArray().length, 1);
  assert.equal(calls.length, 2);
  assert.equal(hub.members.get(student.token).captionLanguage, 'en');
});

test('正在翻譯的舊暫稿在定稿或關閉字幕後不會再廣播', async t => {
  for (const action of ['final', 'clear']) {
    await t.test(action, async t => {
      let started;
      let finish;
      const pendingStart = new Promise(resolve => { started = resolve; });
      const pendingTranslation = new Promise(resolve => { finish = resolve; });
      const { call, hub } = createHarness(undefined, {
        envOverrides: { GEMINI_API_KEY: 'test-gemini-key' },
        async captionRefiner(_env, payload) {
          if (payload.preview) { started(); return pendingTranslation; }
          return { texts: { zh: payload.rawText, en: 'This is final.' } };
        },
      });
      const post = (path, data) => call('/ntputec/' + path, 'POST', data);
      const host = (await post('enter', { fixedTeacher: true, teacherCode: 'secret-pass', name: '教師', title: '字幕順序' })).json;
      t.after(async () => {
        finish({ fallback: true });
        await post('class-end', { token: host.token });
      });
      const student = (await post('enter', { room: host.room, name: '學生' })).json;
      await post('class-caption', { token: student.token, kind: 'language', language: 'en' });
      const data = { token: host.token, id: crypto.randomUUID(), text: '我們一起來討論這堂課的教學目標，接著是課堂實作' };
      const preview = post('class-caption', { ...data, kind: 'interim' });
      await pendingStart;
      await post('class-caption', { ...data, kind: action });
      finish({ texts: { en: 'Late provisional result.' } });
      await preview;
      const captions = hub.members.get(student.token).events.filter(event => event.type === 'caption');
      assert.equal(captions.length, 1);
      if (action === 'final') assert.equal(captions[0].texts.en, 'This is final.');
      else assert.equal(captions[0].clear, true);
    });
  }
});

test('即時字幕權限、草稿到五語精修、失敗降級、分組隔離與課後逐字稿清理', async () => {
  const refinerCalls = [];
  let shouldFail = false;
  const mockRefiner = async (_env, payload) => {
    refinerCalls.push(payload);
    if (shouldFail) return { texts: { zh: payload.rawText }, fallback: true, refined: false };
    return {
      fallback: false,
      refined: true,
      texts: {
        zh: payload.rawText + '。',
        en: 'English: ' + payload.rawText,
        ja: '日本語: ' + payload.rawText,
        vi: 'Tiếng Việt: ' + payload.rawText,
        th: 'ภาษาไทย: ' + payload.rawText,
      },
    };
  };

  const { call, flush, storage, hub } = createHarness(undefined, {
    envOverrides: { GEMINI_API_KEY: 'test-gemini-key' },
    captionRefiner: mockRefiner,
  });

  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '李老師', title: '多語字幕課',
  })).json;
  assert.equal(teacher.classroom.captionsRefinementEnabled, true);
  const s1 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;
  const s2 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;

  // 學生不能發送字幕
  const forbidden = await call('/ntputec/class-caption', 'POST', {
    token: s1.token, id: crypto.randomUUID(), kind: 'interim', text: '學生嘗試送字幕',
  });
  assert.equal(forbidden.status, 403);

  // 清掉初始事件
  await call('/ntputec/events', 'POST', { token: s1.token });
  await call('/ntputec/events', 'POST', { token: s2.token });

  // 1. 教師發送 interim 草稿
  const cap1Id = crypto.randomUUID();
  let res = await call('/ntputec/class-caption', 'POST', {
    token: teacher.token, id: cap1Id, kind: 'interim', text: '各位同學早安',
  });
  assert.equal(res.status, 200);
  let events1 = (await call('/ntputec/events', 'POST', { token: s1.token })).json.events;
  const draftEvt = events1.find(e => e.type === 'caption');
  assert.equal(draftEvt.id, cap1Id);
  assert.equal(draftEvt.interim, true);
  assert.equal(draftEvt.revision, 0);
  assert.equal(draftEvt.texts.zh, '各位同學早安');

  // 2. 教師送出 final：先秒發原文 (revision 1)，待背景 Gemini 精修完成再覆蓋 (revision 2, 含五語)
  res = await call('/ntputec/class-caption', 'POST', {
    token: teacher.token, id: cap1Id, kind: 'final', text: '各位同學早安我們開始上課',
  });
  assert.equal(res.status, 200);
  await flush();

  events1 = (await call('/ntputec/events', 'POST', { token: s1.token })).json.events;
  const refinedEvt = events1.find(e => e.type === 'caption');
  assert.equal(refinedEvt.id, cap1Id);
  assert.equal(refinedEvt.interim, false);
  assert.equal(refinedEvt.revision, 2);
  assert.equal(refinedEvt.refined, true);
  assert.equal(refinedEvt.texts.zh, '各位同學早安我們開始上課。');
  assert.equal(refinedEvt.texts.en, 'English: 各位同學早安我們開始上課');
  assert.equal(refinedEvt.texts.ja, '日本語: 各位同學早安我們開始上課');
  assert.equal(refinedEvt.texts.vi, 'Tiếng Việt: 各位同學早安我們開始上課');
  assert.equal(refinedEvt.texts.th, 'ภาษาไทย: 各位同學早安我們開始上課');
  assert.equal(refinerCalls[0].lessonTitle, '多語字幕課');

  // 3. Gemini 失敗時仍自動降級廣播原文且不報錯
  shouldFail = true;
  const cap2Id = crypto.randomUUID();
  res = await call('/ntputec/class-caption', 'POST', {
    token: teacher.token, id: cap2Id, kind: 'final', text: '這一句走降級路徑',
  });
  assert.equal(res.status, 200);
  await flush();
  events1 = (await call('/ntputec/events', 'POST', { token: s1.token })).json.events;
  const fallbackEvt = events1.find(e => e.type === 'caption');
  assert.equal(fallbackEvt.id, cap2Id);
  assert.equal(fallbackEvt.revision, 1);
  assert.equal(fallbackEvt.texts.zh, '這一句走降級路徑');
  shouldFail = false;

  // 4. 分組隔離：教師巡第 1 組發字幕，第 2 組學生不應收到
  const breakout = await call('/ntputec/class-breakout', 'POST', {
    token: teacher.token, action: 'start', count: 2, minutes: 5, text: '小組討論',
    assignments: [[s1.id, 1], [s2.id, 2]],
  });
  assert.equal(breakout.status, 200);
  await call('/ntputec/class-breakout', 'POST', {
    token: teacher.token, action: 'visit', round: (await call('/ntputec/events', 'POST', { token: teacher.token })).json.events.find(e => e.type === 'breakout').round.id, group: 1,
  });
  await call('/ntputec/events', 'POST', { token: s1.token });
  await call('/ntputec/events', 'POST', { token: s2.token });

  const cap3Id = crypto.randomUUID();
  await call('/ntputec/class-caption', 'POST', {
    token: teacher.token, id: cap3Id, kind: 'final', text: '第一組專屬提示',
  });
  await flush();
  const s1GroupEvents = (await call('/ntputec/events', 'POST', { token: s1.token })).json.events;
  assert.ok(s1GroupEvents.some(e => e.type === 'caption' && e.id === cap3Id));
  // 確認第 2 組學生沒有待收的字幕事件（未阻塞 poll，檢查記憶體事件由另一個不阻塞的查詢或下課前確認）
  assert.ok(!hub.members.get(s2.token).events.some(e => e.type === 'caption' && e.id === cap3Id));
  await call('/ntputec/class-end', 'POST', { token: teacher.token });

  // 5. 課後紀錄保留全部確認字幕與五語譯文，永久刪除時一併清除
  const history = await call('/ntputec/class-chat-export', 'POST', {
    room: teacher.room, resume: teacher.resume, scope: 'history',
  });
  assert.equal(history.status, 200);
  assert.equal(history.json.captions.length, 3);
  assert.equal(history.json.captions[0].texts.th, 'ภาษาไทย: 各位同學早安我們開始上課');
  assert.equal(history.json.captions[1].texts.zh, '這一句走降級路徑');

  await call('/ntputec/class-history-manage', 'POST', { room: teacher.room, resume: teacher.resume, action: 'trash' });
  const purged = await call('/ntputec/class-history-manage', 'POST', {
    room: teacher.room, resume: teacher.resume, action: 'purge', confirm: true,
  });
  assert.equal(purged.json.deleted, true);
  assert.deepEqual(storage.sql.exec('SELECT id FROM class_captions WHERE room = ?', teacher.room).toArray(), []);
});

test('教師開課密碼可跨裝置列出所有歷史課堂，並以短期權杖檢視、讀檔與管理', async () => {
  const objects = new Map();
  const bucket = {
    async put(key, bytes) { objects.set(key, bytes.slice()); return {}; },
    async get(key) { return objects.has(key) ? { body: objects.get(key) } : null; },
    async delete(key) { objects.delete(key); },
  };
  const { call, hub } = createHarness(bucket);
  const origin = 'https://example.workers.dev';

  // 開設第一堂課、學生發言與教師上傳附件後下課
  const lesson1 = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '張老師', title: '第一堂教育心理學',
  })).json;
  const student1 = (await call('/ntputec/enter', 'POST', {
    room: lesson1.room, name: '學生甲',
  })).json;
  await call('/ntputec/class-chat', 'POST', {
    token: student1.token, id: crypto.randomUUID(), text: '第一堂留言內容',
  });
  const fileMsgId = crypto.randomUUID();
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZXDsAAAAASUVORK5CYII=', 'base64');
  const uploadRes = await hub.fetch(new Request(origin + '/ntputec/class-chat-file', {
    method: 'POST',
    body: pngBytes,
    headers: {
      'X-Classroom-Token': lesson1.token,
      'X-Chat-Message': encodeURIComponent(JSON.stringify({
        id: fileMsgId, text: '第一堂附圖', filename: 'slide.png', size: pngBytes.length,
      })),
    },
  }));
  assert.equal(uploadRes.status, 200);
  await call('/ntputec/class-end', 'POST', { token: lesson1.token });

  // 開設第二堂課（保持進行中）
  const lesson2 = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '張老師', title: '第二堂教學評量',
  })).json;

  // 錯誤密碼與非固定入口皆被拒絕
  const wrongPass = await call('/ntputec/class-history-list', 'POST', { teacherCode: 'wrong-pass' });
  assert.equal(wrongPass.status, 403);
  const nonFixed = await call('/class-history-list', 'POST', { teacherCode: 'secret-pass' });
  assert.equal(nonFixed.status, 403);

  // 正確教師密碼取得短期權杖與所有歷次課堂
  const listed = await call('/ntputec/class-history-list', 'POST', { teacherCode: 'secret-pass' });
  assert.equal(listed.status, 200);
  assert.ok(listed.json.historyToken);
  assert.equal(listed.json.lessons.length, 2);
  const rooms = listed.json.lessons.map(item => item.room);
  assert.ok(rooms.includes(lesson1.room));
  assert.ok(rooms.includes(lesson2.room));
  assert.equal(listed.json.lessons.find(item => item.room === lesson2.room).active, true);
  assert.equal(listed.json.lessons.find(item => item.room === lesson1.room).active, false);

  const historyToken = listed.json.historyToken;

  // 用有效 historyToken 可再次刷新清單
  const refreshed = await call('/ntputec/class-history-list', 'POST', { historyToken });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.json.lessons.length, 2);

  // 跨裝置不帶單堂 resume，只靠 historyToken 即可查看歷史明細與下載附件
  const detail = await call('/ntputec/class-chat-export', 'POST', {
    room: lesson1.room, scope: 'history', historyToken,
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.title, '第一堂教育心理學');
  assert.equal(detail.json.messages.length, 2);

  const readAttachment = await hub.fetch(new Request(origin + '/ntputec/class-chat-file-read', {
    method: 'POST',
    body: JSON.stringify({ room: lesson1.room, id: fileMsgId, historyToken }),
  }));
  assert.equal(readAttachment.status, 200);
  assert.equal(readAttachment.headers.get('Content-Type'), 'image/png');
  assert.equal(objects.size, 1);

  // 偽造與過期 historyToken 一律被拒
  const forged = await call('/ntputec/class-chat-export', 'POST', {
    room: lesson1.room, scope: 'history', historyToken: '9999999999999.' + '0'.repeat(64),
  });
  assert.equal(forged.status, 403);

  const expiredToken = await issueHistoryToken('secret-pass', Date.now() - 10_000, 1_000);
  assert.equal(await verifyHistoryToken('secret-pass', expiredToken), false);
  const expiredRes = await call('/ntputec/class-history-list', 'POST', { historyToken: expiredToken });
  assert.equal(expiredRes.status, 403);

  // 使用 historyToken 管理已結束課堂（垃圾桶 → 還原），且保護進行中課堂回 409
  const activeTrash = await call('/ntputec/class-history-manage', 'POST', {
    room: lesson2.room, action: 'trash', historyToken,
  });
  assert.equal(activeTrash.status, 409);

  const trashed = await call('/ntputec/class-history-manage', 'POST', {
    room: lesson1.room, action: 'trash', historyToken,
  });
  assert.equal(trashed.status, 200);
  assert.ok(trashed.json.trashedAt);

  const restored = await call('/ntputec/class-history-manage', 'POST', {
    room: lesson1.room, action: 'restore', historyToken,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.trashedAt, null);

  await call('/ntputec/class-end', 'POST', { token: lesson2.token });
});

test('Cloudflare SFU 獨立轉送教材畫面及音訊，教師關麥時仍可分享，並相容只分享畫面', async t => {
  const { call, rt } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '李老師', title: '雙軌教材課',
  })).json;
  t.after(() => call('/ntputec/class-end', 'POST', { token: teacher.token }));
  const presenter = teacher.classroom.breakout.mediaId;
  const student = (await call('/ntputec/enter', 'POST', {
    room: teacher.room, name: '學生甲',
  })).json;
  assert.equal(teacher.shareAudio, true);

  // 先清空初始事件
  await call('/ntputec/events', 'POST', { token: student.token });

  // 1. 教師發布相機與音訊（既有主通道）
  const pubCam = await call('/ntputec/media', 'POST', {
    token: teacher.token,
    mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish',
    offer: { type: 'offer', sdp: 'v=0\r\nmock-cam-offer\r\n' },
    mids: { audio: '0', video: '1' },
  });
  assert.equal(pubCam.status, 200);

  // 2. 教師透過獨立共享通道發布兩軌教材。音訊 MID 必須與畫面不同。
  const publishShare = (audioMid) => call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch, kind: 'publish-share',
    offer: { type: 'offer', sdp: 'v=0\r\nmock-share-offer\r\n' }, mid: '0', audioMid,
  });
  assert.equal((await publishShare('0')).status, 400);
  const pubShare = await publishShare('1');
  assert.equal(pubShare.status, 200);
  assert.ok(pubShare.json.sessionId);
  assert.deepEqual(rt.publications.find(p => p.sessionId === pubShare.json.sessionId).tracks, [
    { location: 'local', mid: '0', trackName: `${presenter}-share` },
    { location: 'local', mid: '1', trackName: `${presenter}-share-audio` },
  ]);

  // 即使關相機只分享畫面，sharing 仍應維持 true（回歸驗證）
  await call('/ntputec/media-state', 'POST', {
    token: teacher.token,
    mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    mic: false,
    camera: false,
    sharing: true,
  });
  const shareOnlyRoster = (await call('/ntputec/events', 'POST', { token: student.token })).json.events
    .findLast(e => e.type === 'roster');
  const teacherShareOnly = shareOnlyRoster.participants.find(p => p.id === teacher.classroom.breakout.mediaId);
  assert.equal(teacherShareOnly.mic, false);
  assert.equal(teacherShareOnly.camera, false);
  assert.equal(teacherShareOnly.sharing, true);
  assert.equal(teacherShareOnly.sharePublished, true);
  assert.equal(teacherShareOnly.sharePub, 1);

  const subscribeShare = () => call('/ntputec/media', 'POST', {
    token: student.token, mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe-share', peer: teacher.classroom.breakout.mediaId,
  });
  const subShare = await subscribeShare();
  assert.equal(subShare.status, 200);
  assert.equal(subShare.json.peer, teacher.classroom.breakout.mediaId);
  assert.ok(subShare.json.offer);
  assert.deepEqual(rt.subscriptions.find(p => p.sessionId === subShare.json.sessionId).tracks.map(track => track.trackName), [
    `${presenter}-share`, `${presenter}-share-audio`,
  ]);

  // 教師同時開相機＋分享畫面
  await call('/ntputec/media-state', 'POST', {
    token: teacher.token,
    mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    mic: true,
    camera: true,
    sharing: true,
  });

  // 3. 學生同時透過主通道訂鏡頭＋聲音，透過獨立共享通道訂教材畫面
  const subCam = await call('/ntputec/media', 'POST', {
    token: student.token,
    mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe',
    audio: [teacher.classroom.breakout.mediaId],
    video: [teacher.classroom.breakout.mediaId],
  });
  assert.equal(subCam.status, 200);
  assert.deepEqual(Object.values(subCam.json.trackMap).map(entry => entry.kind).sort(), ['audio', 'video']);

  const subShareAns = await call('/ntputec/media', 'POST', {
    token: student.token,
    mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe-share-answer',
    sessionId: subShare.json.sessionId,
    answer: { type: 'answer', sdp: 'v=0\r\nmock-share-answer\r\n' },
  });
  assert.equal(subShareAns.status, 200);

  // 4. 瀏覽器只留下畫面時，舊教材音軌隨舊通道關閉。
  const videoOnly = await publishShare();
  assert.equal(videoOnly.status, 200);
  assert.deepEqual(rt.closed.find(item => item.sessionId === pubShare.json.sessionId).mids, ['0', '1']);
  const videoSubscription = await subscribeShare();
  assert.equal(videoSubscription.status, 200);
  assert.deepEqual(rt.subscriptions.find(p => p.sessionId === videoSubscription.json.sessionId).tracks.map(track => track.trackName), [
    `${presenter}-share`,
  ]);

  // 5. 再分享含聲教材，停止時只關閉教材雙軌，麥克風及相機仍在主通道。
  const sharedAgain = await publishShare('1');
  assert.equal(sharedAgain.status, 200);
  assert.deepEqual(rt.closed.find(item => item.sessionId === videoOnly.json.sessionId).mids, ['0']);
  const unpubShare = await call('/ntputec/media', 'POST', {
    token: teacher.token,
    mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'unpublish-share',
  });
  assert.equal(unpubShare.status, 200);
  assert.deepEqual(rt.closed.find(item => item.sessionId === sharedAgain.json.sessionId).mids, ['0', '1']);
  assert.equal(rt.closed.some(item => item.sessionId === pubCam.json.sessionId), false);
  assert.equal((await subscribeShare()).json.empty, true);
});

test('先開相機再開麥克風可重新發布有效音軌、遞增 pub 版本號並支援 unpublish 清理', async t => {
  const { call, rt } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '張老師', title: '單軌重發測試',
  })).json;
  t.after(() => call('/ntputec/class-end', 'POST', { token: teacher.token }));
  const teacherId = teacher.classroom.breakout.mediaId;
  const student = (await call('/ntputec/enter', 'POST', {
    room: teacher.room, name: '學生乙',
  })).json;

  // 清空初始事件
  await call('/ntputec/events', 'POST', { token: student.token });

  // 無效 mids 應被拒絕
  const invalidEmpty = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\n' }, mids: {},
  });
  assert.equal(invalidEmpty.status, 400);
  const invalidDup = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\n' }, mids: { audio: '0', video: '0' },
  });
  assert.equal(invalidDup.status, 400);

  // 1. 教師先只開相機（不送空 audio mid）
  const pubVideoOnly = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\nm=video 9\r\n' }, mids: { video: '0' },
  });
  assert.equal(pubVideoOnly.status, 200);
  assert.equal(pubVideoOnly.json.pub, 1);
  assert.deepEqual(rt.publications.find(p => p.sessionId === pubVideoOnly.json.sessionId).tracks, [
    { location: 'local', mid: '0', trackName: `${teacherId}-video` },
  ]);

  await call('/ntputec/media-state', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    mic: false, camera: true, sharing: false,
  });
  const roster1 = (await call('/ntputec/events', 'POST', { token: student.token })).json.events
    .findLast(e => e.type === 'roster');
  const p1 = roster1.participants.find(p => p.id === teacherId);
  assert.equal(p1.published, true);
  assert.equal(p1.pub, 1);
  assert.equal(p1.audioPublished, false);
  assert.equal(p1.videoPublished, true);

  // 學生即使同時請求 audio 與 video，後端只向 SFU 訂閱實際已發布的 video 軌道
  const sub1 = await call('/ntputec/media', 'POST', {
    token: student.token, mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe', audio: [teacherId], video: [teacherId],
  });
  assert.equal(sub1.status, 200);
  assert.deepEqual(
    rt.subscriptions.find(s => s.sessionId === sub1.json.sessionId).tracks.map(track => track.trackName),
    [`${teacherId}-video`],
  );

  // 2. 教師補開麥克風並重新發布雙軌，舊 session 自動關閉、pub 版本號遞增
  const pubBoth = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\nm=audio 9\r\nm=video 9\r\n' }, mids: { audio: '0', video: '1' },
  });
  assert.equal(pubBoth.status, 200);
  assert.equal(pubBoth.json.pub, 2);
  assert.deepEqual(rt.closed.find(item => item.sessionId === pubVideoOnly.json.sessionId).mids, ['0']);

  await call('/ntputec/media-state', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    mic: true, camera: true, sharing: false,
  });
  const roster2 = (await call('/ntputec/events', 'POST', { token: student.token })).json.events
    .findLast(e => e.type === 'roster');
  const p2 = roster2.participants.find(p => p.id === teacherId);
  assert.equal(p2.pub, 2);
  assert.equal(p2.audioPublished, true);
  assert.equal(p2.videoPublished, true);

  const sub2 = await call('/ntputec/media', 'POST', {
    token: student.token, mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe', audio: [teacherId], video: [teacherId],
  });
  assert.equal(sub2.status, 200);
  assert.equal(sub2.json.partial, false);
  assert.deepEqual(Object.values(sub2.json.trackMap).map(entry => entry.kind).sort(), ['audio', 'video']);

  // 3. 教師全關麥克風與相機，呼叫 unpublish 釋放 SFU session
  const unpub = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'unpublish',
  });
  assert.equal(unpub.status, 200);
  assert.deepEqual(rt.closed.find(item => item.sessionId === pubBoth.json.sessionId).mids, ['0', '1']);
  const roster3 = (await call('/ntputec/events', 'POST', { token: student.token })).json.events
    .findLast(e => e.type === 'roster');
  const p3 = roster3.participants.find(p => p.id === teacherId);
  assert.equal(p3.published, false);
  assert.equal(p3.audioPublished, false);
  assert.equal(p3.videoPublished, false);
});

test('SFU publish 與 subscribe 回傳軌道 errorCode 時會攔截失敗或標記 partial 觸發補連', async t => {
  const { call, rt } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '林老師', title: '錯誤檢查課',
  })).json;
  t.after(() => call('/ntputec/class-end', 'POST', { token: teacher.token }));
  const teacherId = teacher.classroom.breakout.mediaId;
  const student = (await call('/ntputec/enter', 'POST', {
    room: teacher.room, name: '學生丙',
  })).json;

  // 1. publish 回傳 track errorCode 時應回 502 並關閉失敗 session
  const origPublish = rt.publishRealtimeTracks;
  rt.publishRealtimeTracks = async (_env, sessionId, _offer, tracks) => ({
    sessionId,
    sessionDescription: { type: 'answer', sdp: 'v=0\r\n' },
    tracks: tracks.map(track => ({ ...track, errorCode: 'track_error', errorDescription: 'missing ssrc' })),
  });
  const badPub = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\n' }, mids: { audio: '0' },
  });
  assert.equal(badPub.status, 502);
  assert.equal(rt.closed.length, 1);

  // 恢復正常 publish 雙軌
  rt.publishRealtimeTracks = origPublish;
  const okPub = await call('/ntputec/media', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    kind: 'publish', offer: { type: 'offer', sdp: 'v=0\r\n' }, mids: { audio: '0', video: '1' },
  });
  assert.equal(okPub.status, 200);

  // 2. subscribe 全部 track 失敗回 502
  const origSub = rt.subscribeRealtimeTracks;
  rt.subscribeRealtimeTracks = async (_env, sessionId, tracks) => ({
    sessionId,
    sessionDescription: { type: 'offer', sdp: 'v=0\r\n' },
    tracks: tracks.map(track => ({ ...track, errorCode: 'session_not_ready' })),
  });
  const allFailSub = await call('/ntputec/media', 'POST', {
    token: student.token, mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe', audio: [teacherId],
  });
  assert.equal(allFailSub.status, 502);

  // 3. subscribe 部分 track 失敗回 200 且標記 partial: true，只映射成功軌道
  rt.subscribeRealtimeTracks = async (_env, sessionId, tracks) => ({
    sessionId,
    sessionDescription: { type: 'offer', sdp: 'v=0\r\n' },
    tracks: tracks.map((track, idx) => (idx === 0
      ? { ...track, errorCode: 'track_not_found' }
      : { ...track, mid: '0' })),
  });
  const partialSub = await call('/ntputec/media', 'POST', {
    token: student.token, mediaEpoch: student.classroom.breakout.mediaEpoch,
    kind: 'subscribe', audio: [teacherId], video: [teacherId],
  });
  assert.equal(partialSub.status, 200);
  assert.equal(partialSub.json.partial, true);
  assert.deepEqual(Object.keys(partialSub.json.trackMap), ['0']);
  assert.equal(partialSub.json.trackMap['0'].kind, 'video');
  rt.subscribeRealtimeTracks = origSub;
});

test('QR Code 編碼符合 ISO/IEC 18004 規格，RS 症候群為零且可獨立解碼還原網址', () => {
  // 獨立的 GF(256) 與 QR 解碼驗證器，不共享 qrcode.js 內部實作
  const gfMul = (a, b) => {
    let p = 0;
    for (let i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      const hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1d;
      b >>>= 1;
    }
    return p;
  };
  const gfPow = (base, exp) => {
    let res = 1;
    for (let i = 0; i < exp; i++) res = gfMul(res, base);
    return res;
  };
  const verifyRsSyndromes = (block, ecCount) => {
    for (let i = 0; i < ecCount; i++) {
      const root = gfPow(2, i);
      let evalVal = 0;
      for (const coeff of block) evalVal = gfMul(evalVal, root) ^ coeff;
      assert.equal(evalVal, 0, `RS syndrome[${i}] 應為 0`);
    }
  };
  const alignTable = [
    null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58],
  ];
  const blockTable = [
    null,
    [10, [[1, 16]]],
    [16, [[1, 28]]],
    [26, [[1, 44]]],
    [18, [[2, 32]]],
    [24, [[2, 43]]],
    [16, [[4, 27]]],
    [18, [[4, 31]]],
    [22, [[2, 38], [2, 39]]],
    [22, [[3, 36], [2, 37]]],
    [26, [[4, 43], [1, 44]]],
    [30, [[1, 50], [4, 51]]],
    [22, [[6, 36], [2, 37]]],
  ];
  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];
  const decodeAndVerify = text => {
    const { version, size, mask, matrix } = encodeQrMatrix(text);
    assert.equal(size, version * 4 + 17);
    assert.equal(matrix[size - 8][8], 1, 'Dark module 必須為深色');

    // 驗證兩份 Format Information 一致且對應 Level M (00) + mask
    const copy1Coords = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    let fmt1 = 0;
    for (const [r, c] of copy1Coords) fmt1 = (fmt1 << 1) | matrix[r][c];
    let fmt2 = 0;
    for (let i = 0; i < 7; i++) fmt2 = (fmt2 << 1) | matrix[size - 1 - i][8];
    for (let i = 0; i < 8; i++) fmt2 = (fmt2 << 1) | matrix[8][size - 8 + i];
    assert.equal(fmt1, fmt2, '兩份 Format Information 必須一致');
    const unmaskedFmt = fmt1 ^ 0x5412;
    assert.equal((unmaskedFmt >>> 13) & 0b11, 0b00, '糾錯等級必須為 Level M');
    assert.equal((unmaskedFmt >>> 10) & 0b111, mask, 'Format mask 必須相符');

    // 驗證 Version >= 7 的 Version Information
    if (version >= 7) {
      let v1 = 0;
      let v2 = 0;
      for (let i = 17; i >= 0; i--) {
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        v1 = (v1 << 1) | matrix[a][b];
        v2 = (v2 << 1) | matrix[b][a];
      }
      assert.equal(v1, v2, '兩份 Version Information 必須一致');
      assert.equal(v1 >>> 12, version, 'Version Information 應對應正確版本');
    }

    // 標記保留區域以反讀資料位元
    const reserved = Array.from({ length: size }, () => new Uint8Array(size));
    const markRect = (r0, c0, r1, c1) => {
      for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
        for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) reserved[r][c] = 1;
      }
    };
    markRect(0, 0, 8, 8);
    markRect(0, size - 8, 8, size - 1);
    markRect(size - 8, 0, size - 1, 8);
    for (let i = 0; i < size; i++) {
      reserved[6][i] = 1;
      reserved[i][6] = 1;
    }
    const centers = alignTable[version];
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) continue;
        markRect(centers[i] - 2, centers[j] - 2, centers[i] + 2, centers[j] + 2);
      }
    }
    if (version >= 7) {
      markRect(size - 11, 0, size - 9, 5);
      markRect(0, size - 11, 5, size - 9);
    }

    const rawBits = [];
    const fn = maskFns[mask];
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const row = upward ? size - 1 - step : step;
        for (let offset = 0; offset < 2; offset++) {
          const col = right - offset;
          if (reserved[row][col]) continue;
          rawBits.push(matrix[row][col] ^ (fn(row, col) ? 1 : 0));
        }
      }
      upward = !upward;
    }

    const [ecCount, groups] = blockTable[version];
    const blockSpecs = [];
    for (const [count, dataLen] of groups) {
      for (let i = 0; i < count; i++) blockSpecs.push(dataLen);
    }
    const totalCodewords = blockSpecs.reduce((sum, len) => sum + len + ecCount, 0);
    const codewords = [];
    for (let i = 0; i < totalCodewords; i++) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | rawBits[i * 8 + b];
      codewords.push(byte);
    }

    const dataBlocks = blockSpecs.map(() => []);
    const ecBlocks = blockSpecs.map(() => []);
    let cursor = 0;
    const maxDataLen = Math.max(...blockSpecs);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < blockSpecs.length; b++) {
        if (i < blockSpecs[b]) dataBlocks[b].push(codewords[cursor++]);
      }
    }
    for (let i = 0; i < ecCount; i++) {
      for (let b = 0; b < blockSpecs.length; b++) ecBlocks[b].push(codewords[cursor++]);
    }

    const allDataBytes = [];
    for (let b = 0; b < blockSpecs.length; b++) {
      verifyRsSyndromes([...dataBlocks[b], ...ecBlocks[b]], ecCount);
      allDataBytes.push(...dataBlocks[b]);
    }

    const dataBits = [];
    for (const byte of allDataBytes) {
      for (let i = 7; i >= 0; i--) dataBits.push((byte >>> i) & 1);
    }
    let pos = 0;
    const readBits = n => {
      let val = 0;
      for (let i = 0; i < n; i++) val = (val << 1) | dataBits[pos++];
      return val;
    };
    assert.equal(readBits(4), 0b0100, '應為 Byte Mode');
    const charCount = readBits(version <= 9 ? 8 : 16);
    const decodedBytes = new Uint8Array(charCount);
    for (let i = 0; i < charCount; i++) decodedBytes[i] = readBits(8);
    assert.equal(new TextDecoder().decode(decodedBytes), text);
    return version;
  };

  const samples = [
    'https://a.co/', // Version 1
    'https://class.example.workers.dev/', // Version 2
    'http://127.0.0.1:8794/ntputec', // Version 2
    'https://example.workers.dev/?room=abc12345-def6-7890&theme=light#key=test-secret-01', // Version 4/5
    'https://example.workers.dev/ntputec?lesson=' + encodeURIComponent('教育心理學（三）') + '&pad=' + 'x'.repeat(85), // Version 7+ (測試 Version Info + 多區塊交錯)
    'https://example.workers.dev/?room=' + 'a'.repeat(165), // Version 10 (16-bit char count)
  ];
  const versions = samples.map(decodeAndVerify);
  assert.equal(versions[0], 1);
  assert.ok(versions[4] >= 7, '應涵蓋 Version 7+ 以驗證 Version Information');
  assert.ok(versions[5] >= 10, '應涵蓋 Version 10+ 以驗證 16-bit 字元計數');

  const svg = renderQrSvg('https://class.example.workers.dev/', { label: '學生入班 "QR"' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /aria-label="學生入班 &quot;QR&quot;"/);
  assert.match(svg, /<path d="M/);

  assert.throws(() => encodeQrMatrix(''), /網址/);
  assert.throws(() => encodeQrMatrix('x'.repeat(300)), /過長/);
});

test('Worker 靜態路由正確提供 /qrcode.js 與 /ntputec/qrcode.js', async () => {
  const env = {
    ASSETS: {
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/qrcode.js') return new Response('export function encodeQrMatrix() {}', { status: 200 });
        return new Response('Not Found', { status: 404 });
      },
    },
  };
  for (const path of ['/qrcode.js', '/ntputec/qrcode.js', '/tec/qrcode.js']) {
    const res = await worker.fetch(new Request(`https://example.workers.dev${path}`), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type') ?? '', /text\/javascript/);
    assert.match(await res.text(), /encodeQrMatrix/);
  }
});

test('第 1 波：教師端進度膠囊分母隨出席與繳交即時更新，且前後端具備舉手徽章與 4 區工具選單', async t => {
  const { call, hub } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '林老師', title: '進度膠囊測試課',
  })).json;
  t.after(() => call('/ntputec/class-end', 'POST', { token: teacher.token }));
  const s1 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;
  const s2 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;

  // 1. 發布投票後，教師立即收到 participants = 2、counts = [0, 0]
  const launched = (await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', question: '今天聽得清楚嗎？', options: ['清楚', '需要重講'],
  })).json;
  assert.equal(launched.survey.open, true);
  assert.equal(launched.survey.participants, 2);
  assert.deepEqual(launched.survey.counts, [0, 0]);

  // 清空初始事件，驗證學生投票後教師即時收到已繳交 1 / 2
  await call('/ntputec/events', 'POST', { token: teacher.token });
  await call('/ntputec/class-vote', 'POST', { token: s1.token, poll: launched.survey.id, choice: 0 });
  const afterVote1 = (await call('/ntputec/events', 'POST', { token: teacher.token })).json.events
    .find(event => event.type === 'classroom');
  assert.equal(afterVote1.survey.participants, 2);
  assert.deepEqual(afterVote1.survey.counts, [1, 0]);

  // 學生丙中途入班，分母即時變成 3
  const s3 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生丙' })).json;
  const afterJoin = (await call('/ntputec/events', 'POST', { token: teacher.token })).json.events
    .find(event => event.type === 'classroom');
  assert.equal(afterJoin.survey.participants, 3);
  assert.deepEqual(afterJoin.survey.counts, [1, 0]);

  // 學生甲與學生丙都完成投票並關閉投票
  await call('/ntputec/class-vote', 'POST', { token: s3.token, poll: launched.survey.id, choice: 1 });
  const closed = (await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'close', poll: launched.survey.id,
  })).json;
  assert.equal(closed.survey.open, false);
  assert.equal(closed.survey.participants, 3);
  assert.deepEqual(closed.survey.counts, [1, 1]);

  // 2. 舉手名單資料在 roster 內正確記錄 handRaisedAt 並可由教師放下
  const hand1 = await call('/ntputec/media-state', 'POST', {
    token: s1.token, mediaEpoch: s1.classroom.breakout.mediaEpoch, action: 'hand', raised: true,
  });
  const hand2 = await call('/ntputec/media-state', 'POST', {
    token: s2.token, mediaEpoch: s2.classroom.breakout.mediaEpoch, action: 'hand', raised: true,
  });
  assert.equal(hand1.status, 200);
  assert.equal(hand2.status, 200);
  const room = hub.rooms.get(teacher.room);
  const raisedBefore = hub.roster(room.lesson.mainMedia).participants.filter(person => person.handRaisedAt);
  assert.equal(raisedBefore.length, 2);
  const lowered = await call('/ntputec/media-state', 'POST', {
    token: teacher.token, mediaEpoch: teacher.classroom.breakout.mediaEpoch,
    action: 'hand', target: raisedBefore[0].id, raised: false,
  });
  assert.equal(lowered.status, 200);
  const raisedAfter = hub.roster(room.lesson.mainMedia).participants.filter(person => person.handRaisedAt);
  assert.equal(raisedAfter.length, 1);

  // 3. 檢查共用與雲端前端檔案已同步具備進度膠囊、舉手膠囊與 4 分區選單
  const [html, appJs, classroomJs, cloudGroupJs, localGroupJs, styleCss] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/classroom.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/group.js', import.meta.url), 'utf8'),
    readFile(new URL('../../public/group.js', import.meta.url), 'utf8'),
    readFile(new URL('../public/style.css', import.meta.url), 'utf8'),
  ]);
  for (const id of ['live-status-dock', 'activity-progress-capsule', 'activity-progress-action', 'raised-hands-capsule']) {
    assert.ok(html.includes(`id="${id}"`), `index.html 應包含 #${id}`);
  }
  assert.match(appJs, /\['互動出題',\s*\['show-quiz'\]\]/);
  assert.match(classroomJs, /renderActivityCapsule/);
  assert.match(cloudGroupJs, /raised-hands-capsule/);
  assert.match(localGroupJs, /raised-hands-capsule/);
  assert.match(styleCss, /#light-tools\[data-hands\]::after/);
});

test('第 2 波：抽籤不重複／重設、搶答伺服器判時前 3 名、低調加分隱私隔離與課堂紀錄持久化', async t => {
  const { call, storage } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '周老師', title: '第 2 波互動課',
  })).json;
  t.after(async () => {
    await call('/ntputec/class-end', 'POST', { token: teacher.token }).catch(() => {});
  });
  const s1 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;
  const s2 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;
  const s3 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生丙' })).json;
  const s4 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生丁' })).json;

  // 學生不能操作抽籤、開搶答或加分
  assert.equal((await call('/ntputec/class-interact', 'POST', { token: s1.token, tool: 'lottery', action: 'draw' })).status, 403);
  assert.equal((await call('/ntputec/class-interact', 'POST', { token: s1.token, tool: 'buzzer', action: 'open' })).status, 403);
  assert.equal((await call('/ntputec/class-interact', 'POST', { token: s1.token, tool: 'points', action: 'adjust', studentId: 'x', delta: 1 })).status, 403);

  // 1. 抽籤點名：4 人不重複抽出 4 次後第 5 次回 409，重設後可再抽
  const drawnIds = new Set();
  for (let i = 0; i < 4; i++) {
    const draw = await call('/ntputec/class-interact', 'POST', {
      token: teacher.token, tool: 'lottery', action: 'draw', allowRepeat: false,
    });
    assert.equal(draw.status, 200);
    const current = draw.json.interact.lottery.current;
    assert.ok(current.studentId);
    assert.equal(drawnIds.has(current.studentId), false, '不重複抽籤不可抽到同一位學生');
    drawnIds.add(current.studentId);
  }
  const exhausted = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'lottery', action: 'draw', allowRepeat: false,
  });
  assert.equal(exhausted.status, 409);

  // 允許重複時可直接抽出，重設與關閉揭曉卡皆生效
  const repeatDraw = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'lottery', action: 'draw', allowRepeat: true,
  });
  assert.equal(repeatDraw.status, 200);
  const dismissed = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'lottery', action: 'dismiss',
  });
  assert.equal(dismissed.json.interact.lottery.current, null);
  const reset = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'lottery', action: 'reset',
  });
  assert.deepEqual(reset.json.interact.lottery.pickedIds, []);

  // 2. 限時搶答：伺服器依接收順序紀錄前 3 名並自動鎖定，第 4 名回 409
  const opened = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'buzzer', action: 'open', prompt: '請說出操作制約的代表人物',
  });
  assert.equal(opened.status, 200);
  const buzzerId = opened.json.interact.buzzer.id;
  assert.equal(opened.json.interact.buzzer.open, true);

  // 教師不可按搶答
  assert.equal((await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'buzzer', action: 'buzz', id: buzzerId,
  })).status, 403);

  const b1 = await call('/ntputec/class-interact', 'POST', { token: s2.token, tool: 'buzzer', action: 'buzz', id: buzzerId });
  assert.equal(b1.status, 200);
  assert.equal(b1.json.interact.buzzer.entries[0].name, '學生乙');
  assert.equal(b1.json.interact.buzzer.entries[0].rank, 1);
  assert.equal(b1.json.interact.buzzer.entries[0].isSelf, true);
  // 重複送出具備冪等性
  const b1Dup = await call('/ntputec/class-interact', 'POST', { token: s2.token, tool: 'buzzer', action: 'buzz', id: buzzerId });
  assert.equal(b1Dup.status, 200);
  assert.equal(b1Dup.json.interact.buzzer.entries.length, 1);

  await call('/ntputec/class-interact', 'POST', { token: s1.token, tool: 'buzzer', action: 'buzz', id: buzzerId });
  const b3 = await call('/ntputec/class-interact', 'POST', { token: s3.token, tool: 'buzzer', action: 'buzz', id: buzzerId });
  assert.equal(b3.status, 200);
  assert.equal(b3.json.interact.buzzer.open, false, '滿 3 名自動結束搶答');
  assert.deepEqual(b3.json.interact.buzzer.entries.map(e => e.name), ['學生乙', '學生甲', '學生丙']);

  const b4 = await call('/ntputec/class-interact', 'POST', { token: s4.token, tool: 'buzzer', action: 'buzz', id: buzzerId });
  assert.equal(b4.status, 409);

  // 3. 課堂加分：低調隱私隔離（學生看不到他人的分數）＋ SQLite 持久化與清理
  const synced = (await call('/ntputec/class-interact', 'POST', { token: teacher.token, tool: 'sync' })).json;
  const studentA = synced.interact.points.students.find(s => s.name === '學生乙');
  assert.ok(studentA?.studentId);
  // 0 分時不可再扣分
  assert.equal((await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'points', action: 'adjust', studentId: studentA.studentId, delta: -1,
  })).status, 409);

  // 清空學生事件以驗證點對點推播隱私
  await call('/ntputec/events', 'POST', { token: s2.token });
  await call('/ntputec/events', 'POST', { token: s1.token });

  const plus1 = await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'points', action: 'adjust', studentId: studentA.studentId, delta: 1, note: '搶答成功',
  });
  assert.equal(plus1.status, 200);
  assert.equal(plus1.json.interact.points.students.find(s => s.studentId === studentA.studentId).score, 1);
  await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'points', action: 'adjust', studentId: studentA.studentId, delta: 1, note: '補充完整',
  });
  await call('/ntputec/class-interact', 'POST', {
    token: teacher.token, tool: 'points', action: 'adjust', studentId: studentA.studentId, delta: -1, note: '分數更正',
  });

  // 被加分學生收到個人 selfPoints，且快照不含他人分數
  const s2Snap = (await call('/ntputec/class-interact', 'POST', { token: s2.token, tool: 'sync' })).json;
  assert.equal(s2Snap.interact.points, undefined);
  assert.equal(s2Snap.interact.selfPoints.score, 1);
  assert.equal(s2Snap.interact.selfPoints.lastAward.delta, -1);

  // 其他學生快照看不到他人分數，自己仍為 0
  const s1Snap = (await call('/ntputec/class-interact', 'POST', { token: s1.token, tool: 'sync' })).json;
  assert.equal(s1Snap.interact.points, undefined);
  assert.equal(s1Snap.interact.selfPoints.score, 0);

  // 結課後課堂紀錄保留 points 活動，永久刪除時一併清除
  await call('/ntputec/class-end', 'POST', { token: teacher.token });
  const history = await call('/ntputec/class-chat-export', 'POST', {
    room: teacher.room, resume: teacher.resume, scope: 'history',
  });
  assert.equal(history.status, 200);
  const pointsActivity = history.json.activities.find(item => item.kind === 'points');
  assert.ok(pointsActivity, '課堂紀錄應包含 points 活動');
  assert.equal(pointsActivity.students.length, 1);
  assert.equal(pointsActivity.students[0].name, '學生乙');
  assert.equal(pointsActivity.students[0].score, 1);
  assert.equal(pointsActivity.students[0].events.length, 3);

  await call('/ntputec/class-history-manage', 'POST', { room: teacher.room, resume: teacher.resume, action: 'trash' });
  const purged = await call('/ntputec/class-history-manage', 'POST', {
    room: teacher.room, resume: teacher.resume, action: 'purge', confirm: true,
  });
  assert.equal(purged.json.deleted, true);
  assert.deepEqual(storage.sql.exec('SELECT id FROM classroom_activities WHERE room = ?', teacher.room).toArray(), []);

  // 驗證 Worker 靜態路由支援 /interact-tools.js
  const assetEnv = {
    ASSETS: {
      async fetch(request) {
        if (new URL(request.url).pathname === '/interact-tools.js') {
          return new Response('export function interactTools() {}', { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      },
    },
  };
  for (const path of ['/interact-tools.js', '/ntputec/interact-tools.js']) {
    const res = await worker.fetch(new Request(`https://example.workers.dev${path}`), assetEnv);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('Content-Type') ?? '', /text\/javascript/);
  }
});

test('第 3 波：簡答題與量表評分具備活動互斥、匿名作答與公布、課後紀錄保存與永久刪除', async t => {
  const { call, storage } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '吳老師', title: '第 3 波多題型課',
  })).json;
  t.after(async () => {
    await call('/ntputec/class-end', 'POST', { token: teacher.token }).catch(() => {});
  });
  const s1 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;
  const s2 = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;

  // 1. 簡答題：發布、互斥、驗證長度、匿名收集與關閉公布
  const saPub = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'short-answer', action: 'publish', question: '請簡述今天印象最深的概念？',
  });
  assert.equal(saPub.status, 200);
  const saId = saPub.json.shortAnswer.id;
  assert.equal(saPub.json.shortAnswer.open, true);
  assert.equal(saPub.json.shortAnswer.participants, 2);

  // 進行中互斥保護：不能同時發布投票、文字雲、評分或分組
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, action: 'publish', question: '互斥投票', options: ['A', 'B'],
  })).status, 409);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'rating', action: 'publish', question: '互斥評分',
  })).status, 409);
  assert.equal((await call('/ntputec/class-breakout', 'POST', {
    token: teacher.token, action: 'start', count: 2, minutes: 5, text: '互斥分組',
    assignments: [[s1.id, 1], [s2.id, 2]],
  })).status, 409);

  // 長度檢查與權限檢查
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'short-answer', action: 'submit', shortAnswer: saId, text: '老師不可作答',
  })).status, 403);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: s1.token, activity: 'short-answer', action: 'submit', shortAnswer: saId, text: '字'.repeat(201),
  })).status, 400);

  // 學生作答（含冪等重送），進行中學生快照不洩漏他人回答
  const saSub1 = await call('/ntputec/class-poll', 'POST', {
    token: s1.token, activity: 'short-answer', action: 'submit', shortAnswer: saId, text: '鷹架理論強調近側發展區。',
  });
  assert.equal(saSub1.status, 200);
  assert.equal(saSub1.json.shortAnswer.submitted, true);
  assert.equal(saSub1.json.shortAnswer.answers, undefined);
  const saSub1Dup = await call('/ntputec/class-poll', 'POST', {
    token: s1.token, activity: 'short-answer', action: 'submit', shortAnswer: saId, text: '重複送出應忽略',
  });
  assert.equal(saSub1Dup.status, 200);
  await call('/ntputec/class-poll', 'POST', {
    token: s2.token, activity: 'short-answer', action: 'submit', shortAnswer: saId, text: '學習遷移需要真實情境練習。',
  });

  // 教師結束並公布結果：匿名卡片不含學生姓名，並設定 activityResult
  const saClosed = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'short-answer', action: 'close', shortAnswer: saId,
  });
  assert.equal(saClosed.status, 200);
  assert.equal(saClosed.json.shortAnswer.open, false);
  assert.equal(saClosed.json.shortAnswer.answers.length, 2);
  assert.equal('name' in saClosed.json.shortAnswer.answers[0], false);
  assert.equal(saClosed.json.activityResult.kind, 'short-answer');

  // 再次公布結果
  const saAgain = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'short-answer', action: 'show-result', id: saId,
  });
  assert.equal(saAgain.status, 200);
  assert.equal(saAgain.json.activityResult.kind, 'short-answer');

  // 2. 量表評分（1-5 分＋兩端標籤）
  const rtPub = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'rating', action: 'publish',
    question: '對剛才單元的掌握程度？', lowLabel: '不太熟悉', highLabel: '非常熟悉',
  });
  assert.equal(rtPub.status, 200);
  const rtId = rtPub.json.rating.id;
  assert.equal(rtPub.json.rating.lowLabel, '不太熟悉');
  assert.equal(rtPub.json.rating.highLabel, '非常熟悉');

  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: s1.token, activity: 'rating', action: 'submit', rating: rtId, score: 6,
  })).status, 400);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: s1.token, activity: 'rating', action: 'submit', rating: rtId, score: 5,
  })).status, 200);
  assert.equal((await call('/ntputec/class-poll', 'POST', {
    token: s2.token, activity: 'rating', action: 'submit', rating: rtId, score: 3,
  })).status, 200);

  const rtClosed = await call('/ntputec/class-poll', 'POST', {
    token: teacher.token, activity: 'rating', action: 'close', rating: rtId,
  });
  assert.equal(rtClosed.status, 200);
  assert.equal(rtClosed.json.rating.open, false);
  assert.deepEqual(rtClosed.json.rating.counts, [0, 0, 1, 0, 1]);
  assert.equal(rtClosed.json.activityResult.kind, 'rating');

  // 3. 結課紀錄保存與垃圾桶永久刪除
  await call('/ntputec/class-end', 'POST', { token: teacher.token });
  const history = await call('/ntputec/class-chat-export', 'POST', {
    room: teacher.room, resume: teacher.resume, scope: 'history',
  });
  assert.equal(history.status, 200);
  const saHist = history.json.activities.find(item => item.kind === 'short-answer');
  const rtHist = history.json.activities.find(item => item.kind === 'rating');
  assert.equal(saHist.answers.length, 2);
  assert.deepEqual(rtHist.counts, [0, 0, 1, 0, 1]);
  assert.equal(rtHist.highLabel, '非常熟悉');

  await call('/ntputec/class-history-manage', 'POST', { room: teacher.room, resume: teacher.resume, action: 'trash' });
  const purged = await call('/ntputec/class-history-manage', 'POST', {
    room: teacher.room, resume: teacher.resume, action: 'purge', confirm: true,
  });
  assert.equal(purged.json.deleted, true);
  assert.deepEqual(storage.sql.exec('SELECT id FROM classroom_activities WHERE room = ?', teacher.room).toArray(), []);

  // 空堂 /fixed-class 維持 {} 主體並附帶 X-Classroom-Build 標頭供等候頁自動更新偵測
  const emptyFixed = await call('/ntputec/fixed-class');
  assert.equal(emptyFixed.status, 200);
  assert.deepEqual(emptyFixed.json, {});
});

test('Worker 支援自訂 CLASSROOM_ENTRY_PREFIX 中性入口，並保持 /ntputec 向下相容', async () => {
  assert.equal(resolveEntryPrefix({}), '/ntputec');
  assert.equal(resolveEntryPrefix({ CLASSROOM_ENTRY_PREFIX: 'class' }), '/class');
  assert.equal(resolveEntryPrefix({ CLASSROOM_ENTRY_PREFIX: '/Bio-101/' }), '/bio-101');
  assert.equal(resolveEntryPrefix({ CLASSROOM_ENTRY_PREFIX: '/t' }), '/ntputec');
  assert.equal(resolveEntryPrefix({ CLASSROOM_ENTRY_PREFIX: '../bad' }), '/ntputec');

  const forwarded = [];
  const sampleHtml = '<!doctype html><html lang="zh-Hant-TW"><head><link rel="stylesheet" href="/style.css"><script type="module" src="/app.js"></script></head><body><form id="entry"></form><a href="/ntputec/teacher/history">紀錄</a><div id="fixed-wait" class="activity-panel" hidden></div></body></html>';
  const sampleHistory = '<!doctype html><html lang="zh-Hant-TW"><head><link rel="stylesheet" href="/style.css"><script type="module" src="/history-page.js"></script></head><body><a id="back-to-teacher" href="/ntputec/teacher">回教師頁</a></body></html>';
  const env = {
    CLASSROOM_ENTRY_PREFIX: '/class',
    CLASSROOM_DEFAULT_THEME: 'light',
    ASSETS: {
      async fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (pathname === '/index.html') return new Response(sampleHtml, { status: 200 });
        if (pathname === '/history.html') return new Response(sampleHistory, { status: 200 });
        return new Response('ok', { status: 200 });
      },
    },
    CLASSROOM: {
      idFromName: name => name,
      get: () => ({
        async fetch(req) {
          forwarded.push(new URL(req.url).pathname);
          return Response.json({});
        },
      }),
    },
  };

  // 短路徑轉址至自訂入口 /class
  for (const [from, to] of [['/', '/class'], ['/s', '/class'], ['/t', '/class/teacher'], ['/h', '/class/teacher/history']]) {
    const res = await worker.fetch(new Request('https://demo.example' + from), env);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('Location'), to);
  }

  // /class 學生頁與 /class/teacher/history 紀錄頁正確改寫資源與連結
  const studentPage = await (await worker.fetch(new Request('https://demo.example/class'), env)).text();
  assert.match(studentPage, /data-entry-prefix="\/class"/);
  assert.match(studentPage, /href="\/class\/style\.css"/);
  assert.match(studentPage, /src="\/class\/app\.js"/);
  assert.match(studentPage, /href="\/class\/teacher\/history"/);

  const historyPage = await (await worker.fetch(new Request('https://demo.example/class/teacher/history'), env)).text();
  assert.match(historyPage, /data-entry-prefix="\/class"/);
  assert.match(historyPage, /src="\/class\/history-page\.js"/);
  assert.match(historyPage, /href="\/class\/teacher"/);

  // /class/fixed-class 內部轉發至 Durable Object 的 /ntputec/fixed-class
  const fc = await worker.fetch(new Request('https://demo.example/class/fixed-class'), env);
  assert.equal(fc.status, 200);
  assert.equal(forwarded.at(-1), '/ntputec/fixed-class');

  // 既有 /ntputec 入口仍完全向下相容
  const legacyPage = await (await worker.fetch(new Request('https://demo.example/ntputec/teacher'), env)).text();
  assert.match(legacyPage, /data-entry-prefix="\/ntputec"/);
  assert.match(legacyPage, /src="\/ntputec\/app\.js"/);
});

test('deploy-local 腳本正確解析含 URL 與註解的 JSONC 本機組態並驗證欄位', async () => {
  const sample = `{
    // 註解不影響字串內的網址
    "name": "prof-lin-class",
    "vars": {
      "CLASSROOM_BRAND_LOGO": "https://example.edu.tw/logo.png", // 行尾註解
    },
  }`;
  const parsed = JSON.parse(stripJsonc(sample));
  assert.equal(parsed.name, 'prof-lin-class');
  assert.equal(parsed.vars.CLASSROOM_BRAND_LOGO, 'https://example.edu.tw/logo.png');

  const examplePath = fileURLToPath(new URL('../wrangler.local.example.jsonc', import.meta.url));
  const summary = loadLocalConfig(examplePath);
  assert.equal(summary.name, 'my-online-classroom');
  assert.equal(summary.isPlaceholderName, true);
  assert.equal(summary.entryPrefix, '/class');
  assert.equal(summary.brandUnit, '我的線上教室');
});
