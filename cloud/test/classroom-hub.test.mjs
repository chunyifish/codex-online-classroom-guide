import assert from 'node:assert/strict';
import test from 'node:test';
import { ClassroomHub } from '../src/classroom-hub.js';
import { createRealtimeSession, generateIceServers } from '../src/realtime.js';
import worker from '../src/worker.js';

function createMockSql() {
  const archives = new Map();
  const messages = [];
  return {
    exec(query, ...params) {
      const q = query.trim();
      if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX') || q.startsWith('ALTER TABLE')) {
        return { toArray: () => [] };
      }
      if (q.startsWith('INSERT INTO chat_archives')) {
        const [room, title, teacher_hash, created_at] = params;
        if (archives.has(room)) throw new Error('UNIQUE constraint failed');
        archives.set(room, { room, title, teacher_hash, created_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT title, teacher_hash FROM chat_archives')) {
        const row = archives.get(params[0]);
        return { toArray: () => (row ? [row] : []) };
      }
      if (q.startsWith('INSERT OR IGNORE INTO chat_messages')) {
        const [id, room, name, teacher, text, at, kind = 'message'] = params;
        if (!messages.some(m => m.id === id)) {
          messages.push({ seq: messages.length + 1, id, room, name, teacher, text, at, kind });
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT id, name, teacher, text, at')) {
        const room = params[0];
        return { toArray: () => messages.filter(m => m.room === room) };
      }
      throw new Error('Unhandled SQL in mock: ' + q);
    },
  };
}

function createMockRealtime() {
  let seq = 0;
  const closed = [];
  const renegotiated = [];
  return {
    closed,
    renegotiated,
    realtimeEnabled: env => Boolean(env.CF_REALTIME_APP_ID && env.CF_REALTIME_APP_SECRET),
    async createRealtimeSession() {
      return `cf-session-${++seq}`;
    },
    async publishRealtimeTracks(_env, sessionId, offer, tracks) {
      return {
        sessionId,
        sessionDescription: { type: 'answer', sdp: 'v=0\r\nmock-pub-answer\r\n' },
        tracks,
      };
    },
    async subscribeRealtimeTracks(_env, sessionId, tracks) {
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

function createHarness() {
  const sql = createMockSql();
  const rt = createMockRealtime();
  const env = {
    MEETING_FIXED_TEACHER_CODE: 'secret-pass',
    CF_REALTIME_APP_ID: 'app-123',
    CF_REALTIME_APP_SECRET: 'secret-456',
  };
  const hub = new ClassroomHub({ storage: { sql } }, env, rt);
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
  return { hub, rt, env, call };
}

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
});

test('Worker 透過選用環境變數注入自訂單位抬頭與標誌', async () => {
  const sampleHtml = [
    '<!doctype html><html><head><script>document.title = \'同步教室｜線上同步教學平台\';</script>',
    '<link href="/style.css"><script src="/app.js"></script></head><body>',
    '<span class="classroom-brand brand-fallback" id="classroom-brand" hidden>',
    '<span id="classroom-brand-unit">同步教室</span></span>',
    '<form id="entry"></form><section id="fixed-wait" class="activity-panel" hidden>',
    '<p id="fixed-wait-detail">這是同步教室的固定學生入口。</p></section></body></html>',
  ].join('');
  const env = {
    CLASSROOM_DEFAULT_THEME: 'light',
    CLASSROOM_BRAND_UNIT: '國立臺北大學師培中心',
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
  assert.match(html, /國立臺北大學師培中心｜線上同步教學平台/);
  assert.match(html, /id="classroom-brand-unit">國立臺北大學師培中心</);
  assert.match(html, /這是國立臺北大學師培中心的固定學生入口。/);
  assert.match(html, /<span class="classroom-brand" id="classroom-brand" hidden><img src="https:\/\/example\.edu\.tw\/logo\.png"/);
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

test('教師專屬公告與置頂權限驗證：學生無法發送或管理公告，晚進學生可看到置頂公告', async () => {
  const { call } = createHarness();
  const teacher = (await call('/ntputec/enter', 'POST', {
    fixedTeacher: true, teacherCode: 'secret-pass', name: '李老師', title: '公告測試課',
  })).json;
  const student = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生甲' })).json;

  // 學生不能發送教師公告或置頂
  let res = await call('/ntputec/class-chat', 'POST', {
    token: student.token, id: crypto.randomUUID(), text: '冒充公告', announcement: true,
  });
  assert.equal(res.status, 403);

  res = await call('/ntputec/class-chat', 'POST', {
    token: student.token, action: 'unpin',
  });
  assert.equal(res.status, 403);

  // 教師發送公告（預設同時置頂）
  const annId = crypto.randomUUID();
  res = await call('/ntputec/class-chat', 'POST', {
    token: teacher.token, id: annId, text: '簡報連結：https://example.edu.tw/slides', announcement: true, pin: true,
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.pinnedAnnouncement.id, annId);
  assert.equal(res.json.pinnedAnnouncement.text, '簡報連結：https://example.edu.tw/slides');

  // 學生即時收到公告訊息與置頂狀態更新
  const studentEvents = (await call('/ntputec/events', 'POST', { token: student.token })).json.events;
  const chatEvent = studentEvents.find(e => e.type === 'class-chat');
  const classroomEvent = studentEvents.find(e => e.type === 'classroom');
  assert.equal(chatEvent.message.announcement, true);
  assert.equal(classroomEvent.pinnedAnnouncement.id, annId);

  // 晚進教室的學生一進入就看到置頂公告
  const lateStudent = (await call('/ntputec/enter', 'POST', { room: teacher.room, name: '學生乙' })).json;
  assert.equal(lateStudent.classroom.pinnedAnnouncement.id, annId);

  // 學生不能取消置頂，也不能重新置頂
  res = await call('/ntputec/class-chat', 'POST', { token: student.token, action: 'pin', messageId: annId });
  assert.equal(res.status, 403);

  // 教師可以取消置頂，再重新置頂原訊息
  res = await call('/ntputec/class-chat', 'POST', { token: teacher.token, action: 'unpin' });
  assert.equal(res.status, 200);
  assert.equal(res.json.pinnedAnnouncement, null);

  res = await call('/ntputec/class-chat', 'POST', { token: teacher.token, action: 'pin', messageId: annId });
  assert.equal(res.status, 200);
  assert.equal(res.json.pinnedAnnouncement.id, annId);

  // 匯出留言保留公告標記
  const exported = await call('/ntputec/class-chat-export', 'POST', { room: teacher.room, resume: teacher.resume });
  assert.equal(exported.status, 200);
  assert.equal(exported.json.messages.length, 1);
  assert.equal(exported.json.messages[0].announcement, true);

  await call('/ntputec/class-end', 'POST', { token: teacher.token });
});
