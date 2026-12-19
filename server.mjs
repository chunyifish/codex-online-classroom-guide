import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { appendChat, chatArchiveInfo, createChatArchive, exportChat } from './chat-archive.mjs';

const files = new Map([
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
  ['/download.js', ['download.js', 'text/javascript; charset=utf-8']],
  ['/qrcode.js', ['qrcode.js', 'text/javascript; charset=utf-8']],
  ['/soil-meet-logo.svg', ['soil-meet-logo.svg', 'image/svg+xml']],
  ['/soil-meet-icon.svg', ['soil-meet-icon.svg', 'image/svg+xml']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);
const rooms = new Map();
const members = new Map();
const endedClasses = new Map();
const classroomMediaRooms = new Set();
let fixedClass;
let fixedClassOpening = false;
const fixedPrefix = '/ntputec';
const fixedTeacherCode = process.env.MEETING_FIXED_TEACHER_CODE;
const digest = value => createHash('sha256').update(value).digest();
let creatingClasses = 0;
const { MEETING_PUBLIC_ORIGIN, MEETING_TEST_KEY } = process.env;
const { MEETING_SFU_URL, MEETING_SFU_KEY } = process.env;
const sfuOrigin = MEETING_SFU_URL && new URL(MEETING_SFU_URL);
const GROUP_CAPACITY = 200;
const TRACK_LIMIT = 6;
const CLASS_TTL = 12 * 60 * 60 * 1000;
const CHAT_LIMIT = 100;
const reactions = new Set(['love', 'like', 'celebrate', 'clap', 'laugh', 'surprise', 'sad', 'think', 'disagree']);
if (sfuOrigin && (sfuOrigin.protocol !== 'http:' || sfuOrigin.hostname !== '127.0.0.1' ||
    sfuOrigin.origin !== MEETING_SFU_URL || !MEETING_SFU_KEY || MEETING_SFU_KEY.length < 32)) {
  throw new Error('多人模式需要本機影音伺服器位址與至少 32 字元的服務金鑰。');
}
const { MEETING_STUN_URL, MEETING_TURN_URL, MEETING_TURN_SECRET, MEETING_ICE_POLICY = 'all' } = process.env;
const publicOrigin = MEETING_PUBLIC_ORIGIN && new URL(MEETING_PUBLIC_ORIGIN);
if (publicOrigin && (publicOrigin.protocol !== 'https:' ||
    publicOrigin.origin !== MEETING_PUBLIC_ORIGIN || !MEETING_TEST_KEY)) {
  throw new Error('公開測試需設定 HTTPS 來源網址與測試金鑰。');
}
if ((MEETING_STUN_URL && !/^stuns?:[^\s]+$/.test(MEETING_STUN_URL)) ||
    (MEETING_TURN_URL && !/^turns?:[^\s]+$/.test(MEETING_TURN_URL)) ||
    Boolean(MEETING_TURN_URL) !== Boolean(MEETING_TURN_SECRET) ||
    !['all', 'relay'].includes(MEETING_ICE_POLICY) ||
    (MEETING_ICE_POLICY === 'relay' && !MEETING_TURN_URL) ||
    (MEETING_TURN_URL && !MEETING_TEST_KEY)) {
  throw new Error('請檢查 STUN／TURN 網址、成對的伺服器金鑰、測試金鑰和 ICE 策略。');
}

function rtcConfiguration() {
  const iceServers = [];
  if (MEETING_STUN_URL) iceServers.push({ urls: MEETING_STUN_URL });
  if (MEETING_TURN_URL) {
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const username = expires + ':' + randomUUID();
    const credential = createHmac('sha1', MEETING_TURN_SECRET).update(username).digest('base64');
    iceServers.push({ urls: MEETING_TURN_URL, username, credential });
  }
  return { iceServers, iceTransportPolicy: MEETING_ICE_POLICY };
}

function mediaRequest(path, body) {
  return fetch(new URL(path, sfuOrigin), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + MEETING_SFU_KEY, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
}

function roster(room) {
  return {
    type: 'roster',
    host: room.host,
    active: room.active,
    participants: [...room.members].map(({ id, mediaId, name, mic, camera, sharing, identity, handRaisedAt }) =>
      ({ id: mediaId ?? id, name, mic, camera, sharing, ...(identity && { handRaisedAt: handRaisedAt ?? null }) })),
  };
}

function publishRoster(room) {
  if (room.mode !== 'group' || room.rosterTimer || !room.members.size) return;
  room.rosterTimer = setTimeout(() => {
    room.rosterTimer = null;
    const update = roster(room);
    for (const member of room.members) {
      if (!member.active) continue;
      // The newest roster replaces any earlier snapshot the participant has not read.
      member.events = member.events.filter(event => event.type !== 'roster');
      send(member, { ...update, mediaEpoch: member.mediaEpoch });
    }
  }, 120);
}

if (sfuOrigin) {
  let checkingActivity = false;
  const activityTimer = setInterval(async () => {
    const groupRooms = [...classroomMediaRooms, ...[...rooms.values()].filter(room => room.mode === 'group' && !room.lesson)];
    if (!groupRooms.length || checkingActivity) return;
    checkingActivity = true;
    try {
      const response = await mediaRequest('/activity');
      if (!response.ok) return;
      const active = await response.json();
      for (const room of groupRooms) {
        const next = (active[room.id] ?? []).filter(id =>
          [...room.members].some(member => (member.mediaId ?? member.id) === id && member.mic));
        if (next.join(',') !== room.active.join(',')) {
          room.active = next;
          publishRoster(room);
        }
      }
    } catch {
      // A media service outage does not invalidate the room or its invitation.
    } finally {
      checkingActivity = false;
    }
  }, 1000);
  activityTimer.unref();
}

function reply(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function send(member, data) {
  member.events.push(data);
  if (member.poll) finishPoll(member);
}

function finishPoll(member) {
  const pending = member.poll;
  if (!pending) return;
  member.poll = null;
  clearTimeout(pending.timeout);
  reply(pending.res, 200, { events: member.events.splice(0) });
}

function renew(member) {
  clearTimeout(member.timeout);
  member.timeout = setTimeout(() => remove(member), 45000);
}

function poll(member, res) {
  if (member.poll) return reply(res, 409, { error: '已有另一個房間連線。' });
  renew(member);
  const firstPoll = !member.active;
  member.active = true;
  const [first, second] = member.room.members;
  if (member.room.mode === 'group') {
    if (firstPoll) {
      send(member, { ...roster(member.mediaRoom ?? member.room), mediaEpoch: member.mediaEpoch });
      if (member.room.lesson) send(member, classroomSnapshot(member));
    }
  } else if (!member.room.pair && first?.active && second?.active) {
    const pair = randomUUID();
    member.room.pair = pair;
    send(first, { type: 'peer-ready', pair, initiator: true, name: second.name });
    send(second, { type: 'peer-ready', pair, initiator: false, name: first.name });
  }
  if (member.events.length) return reply(res, 200, { events: member.events.splice(0) });
  const pending = { res, timeout: setTimeout(() => finishPoll(member), 15000) };
  member.poll = pending;
  res.on('close', () => {
    if (member.poll === pending) {
      clearTimeout(pending.timeout);
      member.poll = null;
    }
  });
}

function remove(member) {
  const { room, token } = member;
  if (!members.delete(token)) return;
  clearTimeout(member.timeout);
  room.members.delete(member);
  if (member.identity?.connection === member) member.identity.connection = null;
  if (room.mode === 'group') {
    if (room.lesson) {
      detachClassroomMedia(member);
      member.identity.mediaDepartures = member.mediaDepartures;
      if (!room.lesson.closing) publishBreakouts(room);
    } else {
      if (room.host === member.id) room.host = room.members.values().next().value?.id;
      publishRoster(room);
      mediaRequest('/leave', { room: room.id, peer: member.id }).catch(() => {});
    }
  } else if (room.pair) {
    room.pair = null;
    for (const other of room.members) send(other, { type: 'peer-left' });
  }
  if (!room.members.size && !room.lesson) rooms.delete(room.id);
  finishPoll(member);
}

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const url = new URL(req.url, 'http://localhost');
  const fixed = url.pathname === fixedPrefix || url.pathname.startsWith(fixedPrefix + '/');
  const localPath = fixed ? url.pathname.slice(fixedPrefix.length) || '/' : url.pathname;
  const path = fixed && localPath === '/teacher' ? '/' : localPath;
  const file = files.get(path);
  if (req.method === 'GET' && file) {
    const [name, contentType] = file;
    let body = await readFile(new URL('./public/' + name, import.meta.url));
    if (fixed && path === '/') {
      body = body.toString().replace('href="/style.css"', 'href="/ntputec/style.css"')
        .replaceAll('"/soil-meet-', '"/ntputec/soil-meet-')
        .replace('src="/app.js"', 'src="/ntputec/app.js"');
      if (localPath !== '/teacher') {
        body = body.replace('<form id="entry">', '<form id="entry" hidden>')
          .replace('id="fixed-wait" class="activity-panel" hidden', 'id="fixed-wait" class="activity-panel"');
      }
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(body);
    return;
  }
  if (req.method === 'GET' && fixed && path === '/fixed-class') {
    return reply(res, 200, fixedClass && !fixedClass.lesson.closing
      ? { room: fixedClass.id, title: fixedClass.lesson.title } : {});
  }
  if (req.method === 'GET' && path === '/capabilities') {
    return reply(res, 200, { group: Boolean(sfuOrigin), classroom: Boolean(sfuOrigin), classroomPoll: Boolean(sfuOrigin) });
  }
  if (req.method !== 'POST' || ![
    '/enter', '/events', '/signal', '/leave', '/media', '/media-state', '/moderate',
    '/class-info', '/class-chat', '/class-chat-export', '/class-poll', '/class-vote', '/class-end', '/class-breakout', '/class-caption',
  ].includes(path)) {
    return reply(res, 404, { error: '找不到頁面。' });
  }
  const protocol = req.socket.encrypted ? 'https:' : 'http:';
  const allowedOrigin = publicOrigin?.origin || protocol + '//' + req.headers.host;
  if (req.headers.origin !== allowedOrigin) {
    return reply(res, 403, { error: '請從會議網頁操作。' });
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 65536) return reply(res, 413, { error: '資料過大。' });
  }
  const data = JSON.parse(body);
  if (!data || typeof data !== 'object') return reply(res, 400, { error: '格式有誤。' });
  if (!fixed && ['/enter', '/class-info', '/class-chat-export'].includes(path)) {
    if (MEETING_TEST_KEY && data.key !== MEETING_TEST_KEY) {
      return reply(res, 403, { error: '請使用完整的測試邀請連結。' });
    }
  }
  if (path === '/class-info') {
    const lesson = rooms.get(data.room)?.lesson;
    if (fixed && lesson && !lesson.fixed) return reply(res, 404, { error: '這間教室目前無法加入。' });
    const ended = !lesson && (endedClasses.get(data.room) ?? (await chatArchiveInfo(data.room))?.title);
    return reply(res, 200, lesson ? { title: lesson.title, ended: false }
      : ended ? { title: ended, ended: true } : {});
  }
  if (path === '/class-chat-export') {
    await rooms.get(data.room)?.lesson?.chatWrites;
    const archive = await exportChat(data.room, data.resume);
    return archive ? reply(res, 200, archive) : reply(res, 403, { error: '只有開課教師可以下載留言。' });
  }
  if (path === '/enter') {
    let fixedTeacher = false;
    if (fixed) {
      if (data.fixedTeacher === true) {
        const saved = fixedClass?.lesson.identities.get(data.resume);
        const resumeTeacher = saved?.teacher && data.room === fixedClass.id && !fixedClass.lesson.closing;
        const validCode = fixedTeacherCode && typeof data.teacherCode === 'string' &&
          timingSafeEqual(digest(fixedTeacherCode), digest(data.teacherCode));
        if (!resumeTeacher && !validCode) return reply(res, 403, { error: '請輸入正確的教師開課密碼。' });
        if (fixedClassOpening || fixedClass?.lesson.closing) {
          return reply(res, 409, { error: '教室正在切換，請稍候再試。' });
        }
        if (fixedClass) {
          data.room = fixedClass.id;
          data.resume = fixedClass.lesson.fixedResume;
        } else {
          data.room = null;
          data.mode = 'classroom';
        }
        fixedTeacher = true;
      } else {
        if (!fixedClass || fixedClass.lesson.closing || data.room !== fixedClass.id) {
          return reply(res, 410, { error: '老師還沒開始上課，或這堂課已結束。' });
        }
        if (fixedClass.lesson.identities.get(data.resume)?.teacher) delete data.resume;
      }
    }
    if (endedClasses.has(data.room)) return reply(res, 410, { error: '課堂已結束。' });
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 32) return reply(res, 400, { error: '請輸入 1 到 32 字的名稱。' });
    if (data.room === null && rooms.size + creatingClasses >= 32) {
      return reply(res, 503, { error: '目前測試房間已達上限。' });
    }
    const creatingClass = data.room === null && data.mode === 'classroom';
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    if (creatingClass && (!title || title.length > 80)) {
      return reply(res, 400, { error: '請輸入 1 到 80 字的課名。' });
    }
    const mode = creatingClass || data.mode === 'group' ? 'group' : 'direct';
    if (data.room === null && mode === 'group' && !sfuOrigin) {
      return reply(res, 503, { error: '此測試站尚未啟用多人影音伺服器。' });
    }
    const room = data.room === null
      ? { id: randomBytes(12).toString('base64url'), members: new Set(), pair: null, mode, active: [] }
      : rooms.get(data.room);
    if (!room) {
      if (await chatArchiveInfo(data.room)) return reply(res, 410, { error: '課堂已結束。' });
      return reply(res, 404, { error: '房間已關閉，請向邀請者索取新連結。' });
    }
    let resume;
    if (creatingClass) {
      resume = randomBytes(24).toString('base64url');
      creatingClasses++;
      if (fixedTeacher) fixedClassOpening = true;
      try {
        await createChatArchive(room.id, title, resume);
      } finally {
        creatingClasses--;
        if (fixedTeacher) fixedClassOpening = false;
      }
      room.lesson = { title, identities: new Map(), version: 0, poll: null, pinnedAnnouncement: null, messages: [], ended: false,
        closing: false, chatWrites: Promise.resolve(), pendingChats: new Map() };
      room.lesson.mainMedia = createClassroomMedia(room.id);
      room.lesson.timeout = setTimeout(() => endClass(room), CLASS_TTL).unref();
      if (fixedTeacher) {
        room.lesson.fixed = true;
        room.lesson.fixedResume = resume;
        fixedClass = room;
      }
    }
    const capacity = room.mode === 'group' ? GROUP_CAPACITY : 2;
    if (room.lesson?.closing) return reply(res, 410, { error: '課堂已結束。' });
    const saved = room.lesson?.identities.get(data.resume);
    if (!saved?.connection && room.members.size >= capacity) {
      return reply(res, 409, { error: '這個房間已滿。' });
    }
    const previousConnection = saved?.connection;
    if (previousConnection) remove(previousConnection);
    const token = randomBytes(24).toString('base64url');
    const id = randomUUID();
    const member = { room, token, id, name, events: [], active: false, poll: null, mic: false, camera: false, sharing: false };
    if (previousConnection) member.mediaDepartures = previousConnection.mediaDepartures;
    if (room.lesson) {
      resume ??= saved ? data.resume : randomBytes(24).toString('base64url');
      const identity = saved ?? { teacher: creatingClass, name, connection: null };
      identity.connection = member;
      member.mediaDepartures ??= identity.mediaDepartures;
      room.lesson.identities.set(resume, identity);
      member.identity = identity;
      member.name = identity.name;
    } else {
      room.host ??= id;
    }
    renew(member);
    members.set(token, member);
    rooms.set(room.id, room);
    room.members.add(member);
    if (room.lesson) {
      const round = room.lesson.breakout;
      if (round && !member.identity.teacher) assignBreakout(round, member.identity);
      moveClassroomMedia(member, breakoutGroup(member) ?? room.lesson.mainMedia);
      publishBreakouts(room, member);
    } else {
      publishRoster(room);
    }
    return reply(res, 200, {
      room: room.id, token, id, mode: room.mode, capacity, rtc: rtcConfiguration(), resume,
      name: member.name, classroom: room.lesson ? {
        ...classroomSnapshot(member), messages: room.lesson.messages, archive: member.identity.teacher,
        breakout: breakoutSnapshot(member),
      } : undefined,
    });
  }
  const member = members.get(data.token);
  if (!member || (fixed && !member.room.lesson?.fixed)) return reply(res, path === '/leave' ? 200 : 404, { error: '房間連線已失效。' });
  if (path === '/events') return poll(member, res);
  if (path === '/leave') {
    remove(member);
    return reply(res, 200, {});
  }
  if (path.startsWith('/class-')) return handleClassroom(res, path, member, data);
  if (member.room.mode === 'group') return handleGroup(res, path, member, data);
  const other = [...member.room.members].find(peer => peer !== member);
  if (!member.room.pair || data.pair !== member.room.pair || !other?.active) {
    return reply(res, 409, { error: '通話對象已離開。' });
  }
  const signal = data.signal;
  if (!signal || !['offer', 'answer', 'candidate'].includes(signal.type)) {
    return reply(res, 400, { error: '無效的通話訊號。' });
  }
  if (other.events.length >= 128) return reply(res, 429, { error: '待收訊號過多，請重新加入。' });
  send(other, { type: 'signal', pair: data.pair, signal });
  return reply(res, 200, {});
}

function classroomSnapshot(member) {
  const { room, identity } = member;
  const { title, poll, wordCloud, pinnedAnnouncement, version } = room.lesson;
  const snapshot = {
    type: 'classroom',
    title,
    teacher: identity.teacher,
    version,
    survey: null,
    wordCloud: null,
    pinnedAnnouncement: pinnedAnnouncement ?? null,
  };
  if (wordCloud) {
    const { id, question, open, words, submissions } = wordCloud;
    snapshot.wordCloud = { id, question, open, words: [...words.values()], submitted: submissions.has(identity) };
  }
  if (poll) {
    const { id, question, options, open, counts, votes } = poll;
    snapshot.survey = { id, question, options, open, choice: votes.get(identity) ?? null };
    if (identity.teacher) snapshot.survey.counts = counts;
  }
  return snapshot;
}

function updateClassroom(room, recipients = room.members) {
  for (const member of recipients) {
    member.events = member.events.filter(event => event.type !== 'classroom');
    send(member, classroomSnapshot(member));
  }
}

function createClassroomMedia(id, number = 0) {
  const media = { id, number, mode: 'group', members: new Set(), active: [], host: null };
  classroomMediaRooms.add(media);
  return media;
}

function disposeClassroomMedia(media) {
  clearTimeout(media.rosterTimer);
  classroomMediaRooms.delete(media);
}

function detachClassroomMedia(member) {
  const media = member.mediaRoom;
  if (!media) return;
  const peer = member.mediaId;
  media.members.delete(member);
  if (media.host === peer) media.host = null;
  publishRoster(media);
  const pending = [...(member.pendingMedia ?? [])];
  const departures = member.mediaDepartures ??= new Set();
  let cleanup;
  const leave = () => {
    cleanup ??= Promise.allSettled(pending).then(async () => {
      const response = await mediaRequest('/leave', { room: media.id, peer });
      if (!response.ok) throw new Error('舊教室的影音尚未斷開。');
      departures.delete(leave);
    }).finally(() => { cleanup = undefined; });
    return cleanup;
  };
  departures.add(leave);
  void leave().catch(() => {});
}

function moveClassroomMedia(member, media) {
  if (member.mediaRoom === media) return;
  detachClassroomMedia(member);
  member.mediaRoom = media;
  member.mediaId = randomUUID();
  member.mediaEpoch = (member.mediaEpoch ?? 0) + 1;
  member.pendingMedia = new Set();
  member.mic = member.camera = member.sharing = member.moderated = member.moderating = false;
  member.handRaisedAt = null;
  member.events = member.events.filter(event => !['roster', 'breakout-chat', 'moderator-muted', 'reaction'].includes(event.type));
  media.members.add(member);
  if (member.identity.teacher) media.host = member.mediaId;
  publishRoster(media);
}

function assignBreakout(round, identity) {
  if (round.assignments.has(identity)) return;
  const counts = round.groups.map(() => 0);
  for (const group of round.assignments.values()) counts[group.number - 1]++;
  const smallest = counts.indexOf(Math.min(...counts));
  round.assignments.set(identity, round.groups[smallest]);
}

function breakoutGroup(member) {
  const round = member.room.lesson.breakout;
  return member.identity.teacher ? round?.groups.includes(member.mediaRoom) && member.mediaRoom
    : round?.assignments.get(member.identity);
}

function breakoutSnapshot(member) {
  const { room, mediaId, mediaEpoch } = member;
  const { breakout: round } = room.lesson;
  const group = breakoutGroup(member);
  const snapshot = { type: 'breakout', mediaId, mediaEpoch, group: group?.number ?? null, round: null };
  if (round) {
    snapshot.round = { id: round.id, deadline: round.deadline, now: Date.now(), topic: round.topic, notice: round.notice };
    if (group) snapshot.messages = group.messages;
  }
  if (member.identity.teacher) {
    snapshot.students = [...room.members].filter(person => !person.identity.teacher)
      .map(({ id, name, identity }) => ({ id, name, group: round?.assignments.get(identity)?.number }));
    if (round) snapshot.groups = round.groups.map(groupMedia => ({
      number: groupMedia.number,
      students: [...round.assignments].filter(([, group]) => group === groupMedia)
        .map(([identity]) => ({ name: identity.name, online: Boolean(identity.connection) })),
    }));
  }
  return snapshot;
}

function publishBreakouts(room, except) {
  for (const member of room.members) {
    if (member === except) continue;
    member.events = member.events.filter(event => event.type !== 'breakout');
    send(member, breakoutSnapshot(member));
  }
}

function finishBreakout(room) {
  const { lesson } = room;
  const round = lesson.breakout;
  clearTimeout(round.timer);
  lesson.breakout = null;
  for (const member of room.members) moveClassroomMedia(member, lesson.mainMedia);
  for (const group of round.groups) disposeClassroomMedia(group);
  publishBreakouts(room);
}

function setBreakoutDeadline(room, round, deadline) {
  clearTimeout(round.timer);
  round.deadline = deadline;
  round.timer = setTimeout(() => {
    if (!room.lesson.closing && room.lesson.breakout === round) finishBreakout(room);
  }, Math.max(0, deadline - Date.now())).unref();
}

function handleBreakout(res, member, data) {
  const { room, identity } = member;
  const { lesson } = room;
  const round = lesson.breakout;
  const { action } = data;
  const text = typeof data.text === 'string' ? data.text.trim() : '';
  if (action === 'message') {
    const group = breakoutGroup(member);
    if (!group || data.round !== round.id || data.mediaEpoch !== member.mediaEpoch) {
      return reply(res, 409, { error: '小組已切換。' });
    }
    if (!text || text.length > 500) return reply(res, 400, { error: '請輸入 1 到 500 字的留言。' });
    const now = Date.now();
    if (now - (identity.lastGroupChat ?? 0) < 400) return reply(res, 429, { error: '請稍候再送出留言。' });
    identity.lastGroupChat = now;
    const message = { id: randomUUID(), name: member.name, teacher: identity.teacher, text };
    group.messages = [...group.messages, message].slice(-CHAT_LIMIT);
    for (const recipient of group.members) {
      const queued = recipient.events.filter(event => event.type === 'breakout-chat');
      if (queued.length >= CHAT_LIMIT) recipient.events.splice(recipient.events.indexOf(queued[0]), 1);
      send(recipient, { type: 'breakout-chat', mediaEpoch: recipient.mediaEpoch, message });
    }
    return reply(res, 200, {});
  }
  if (!identity.teacher) return reply(res, 403, { error: '只有開課教師可以管理分組。' });
  if (action === 'start') {
    if (round) return reply(res, 409, { error: '已有一輪分組進行中。' });
    const { count, minutes, assignments } = data;
    const students = [...room.members].filter(person => !person.identity.teacher);
    if (!Number.isInteger(count) || count < 2 || count > Math.min(30, students.length) ||
        !Number.isInteger(minutes) || minutes < 1 || minutes > 60 || !text || text.length > 300 ||
        !Array.isArray(assignments) || assignments.length > GROUP_CAPACITY) {
      return reply(res, 400, { error: '請確認組數、1 到 60 分鐘的時間與討論題目。' });
    }
    const requested = new Map();
    for (const entry of assignments) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || requested.has(entry[0]) ||
          !Number.isInteger(entry[1]) || entry[1] < 1 || entry[1] > count) {
        return reply(res, 400, { error: '請重新確認分組名單。' });
      }
      requested.set(entry[0], entry[1]);
    }
    const newRound = { id: randomUUID(), topic: text, assignments: new Map(), groups: [] };
    for (let number = 1; number <= count; number++) {
      const group = createClassroomMedia(randomUUID(), number);
      group.messages = [];
      newRound.groups.push(group);
    }
    for (const student of students) {
      if (requested.has(student.id)) newRound.assignments.set(student.identity, newRound.groups[requested.get(student.id) - 1]);
    }
    for (let index = students.length - 1; index > 0; index--) {
      const other = randomInt(index + 1);
      [students[index], students[other]] = [students[other], students[index]];
    }
    for (const student of students) assignBreakout(newRound, student.identity);
    if (new Set(newRound.assignments.values()).size !== count) {
      for (const group of newRound.groups) disposeClassroomMedia(group);
      return reply(res, 400, { error: '請讓每組至少有一位學生。' });
    }
    lesson.breakout = newRound;
    setBreakoutDeadline(room, newRound, Date.now() + minutes * 60000);
    for (const student of students) moveClassroomMedia(student, breakoutGroup(student));
  } else {
    if (!round || data.round !== round.id) return reply(res, 409, { error: '這輪分組已結束。' });
    if (action === 'visit' && Number.isInteger(data.group) && data.group >= 0 && data.group <= round.groups.length) {
      moveClassroomMedia(member, round.groups[data.group - 1] ?? lesson.mainMedia);
    } else if (action === 'announce' && text && text.length <= 300) {
      round.notice = { id: randomUUID(), text };
    } else if (action === 'extend' && Number.isInteger(data.minutes) && data.minutes >= 1 && data.minutes <= 15) {
      setBreakoutDeadline(room, round, Math.min(round.deadline + data.minutes * 60000, Date.now() + 3600000));
    } else if (action === 'wrap') {
      setBreakoutDeadline(room, round, Math.min(round.deadline, Date.now() + 60000));
    } else if (action === 'finish') {
      finishBreakout(room);
      return reply(res, 200, {});
    } else {
      return reply(res, 400, { error: '請確認分組操作與輸入內容。' });
    }
  }
  publishBreakouts(room);
  return reply(res, 200, {});
}

async function endClass(room) {
  if (room.lesson.closing) return;
  room.lesson.closing = true;
  await room.lesson.chatWrites;
  room.lesson.ended = true;
  clearTimeout(room.lesson.timeout);
  clearTimeout(room.lesson.cloudUpdate);
  clearTimeout(room.lesson.breakout?.timer);
  clearTimeout(room.rosterTimer);
  endedClasses.set(room.id, room.lesson.title);
  setTimeout(() => endedClasses.delete(room.id), CLASS_TTL).unref();
  rooms.delete(room.id);
  if (fixedClass === room) fixedClass = undefined;
  for (const member of room.members) {
    send(member, { type: 'classroom-ended', title: room.lesson.title });
    remove(member);
  }
  disposeClassroomMedia(room.lesson.mainMedia);
  for (const group of room.lesson.breakout?.groups ?? []) disposeClassroomMedia(group);
}

async function handleClassroom(res, path, member, data) {
  const { room, identity } = member;
  const lesson = room.lesson;
  if (!lesson || lesson.closing) return reply(res, 410, { error: '課堂已結束。' });
  if (path === '/class-breakout') return handleBreakout(res, member, data);
  if (path === '/class-caption') {
    if (!identity.teacher) return reply(res, 403, { error: '只有開課教師可以發送即時字幕。' });
    const kind = data.kind;
    if (!['interim', 'final', 'clear'].includes(kind)) return reply(res, 400, { error: '無效的字幕操作。' });
    const targetRoom = member.mediaRoom;
    const sendToRoom = payload => {
      for (const recipient of targetRoom?.members ?? []) {
        if (payload.clear) {
          recipient.events = recipient.events.filter(event => event.type !== 'caption');
        } else {
          recipient.events = recipient.events.filter(event => event.type !== 'caption' || event.id !== payload.id);
        }
        send(recipient, { ...payload, mediaEpoch: recipient.mediaEpoch });
      }
    };
    if (kind === 'clear') {
      sendToRoom({ type: 'caption', clear: true });
      return reply(res, 200, { ok: true });
    }
    if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id)) {
      return reply(res, 400, { error: '無效的字幕識別碼。' });
    }
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 500) return reply(res, 400, { error: '請輸入 1 到 500 字的字幕內容。' });
    lesson.captionSeq = (lesson.captionSeq ?? 0) + 1;
    sendToRoom({
      type: 'caption',
      id: data.id,
      seq: lesson.captionSeq,
      revision: kind === 'final' ? 1 : 0,
      speaker: identity.name,
      interim: kind !== 'final',
      refined: false,
      texts: { zh: text },
      at: new Date().toISOString(),
    });
    return reply(res, 200, { ok: true });
  }
  if (member.mediaRoom !== lesson.mainMedia && path !== '/class-end') {
    return reply(res, 409, { error: '請回主教室使用這項功能。' });
  }
  if (path === '/class-chat') {
    if (data.action === 'unpin') {
      if (!identity.teacher) return reply(res, 403, { error: '只有開課教師可以管理教師公告。' });
      lesson.pinnedAnnouncement = null;
      lesson.version++;
      updateClassroom(room);
      return reply(res, 200, classroomSnapshot(member));
    }
    if (data.action !== undefined) {
      return reply(res, 400, { error: '不支援這個聊天室操作。' });
    }
    const announcement = data.announcement === true;
    if (announcement && !identity.teacher) {
      return reply(res, 403, { error: '只有開課教師可以發送公告。' });
    }
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 500) return reply(res, 400, { error: '請輸入 1 到 500 字的留言。' });
    const previous = lesson.messages.find(message => message.id === data.id);
    if (previous) return reply(res, 200, announcement ? classroomSnapshot(member) : {});
    if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id)) {
      return reply(res, 400, { error: '無效的留言。' });
    }
    const pending = lesson.pendingChats.get(data.id);
    if (pending) {
      await pending;
      return reply(res, 200, announcement ? classroomSnapshot(member) : {});
    }
    const now = Date.now();
    if (now - (identity.lastChat ?? 0) < 400) return reply(res, 429, { error: '請稍候再送出留言。' });
    identity.lastChat = now;
    const message = {
      id: data.id,
      name: identity.name,
      teacher: identity.teacher,
      text,
      at: new Date(now).toISOString(),
      ...(announcement ? { announcement: true } : {}),
    };
    const write = lesson.chatWrites.then(async () => {
      await appendChat(room.id, message);
      lesson.messages.push(message);
      if (lesson.messages.length > CHAT_LIMIT) lesson.messages.shift();
      for (const recipient of room.members) {
        const queued = recipient.events.filter(event => event.type === 'class-chat');
        if (queued.length >= CHAT_LIMIT) recipient.events.splice(recipient.events.indexOf(queued[0]), 1);
        send(recipient, { type: 'class-chat', message });
      }
      if (announcement) {
        lesson.pinnedAnnouncement = { id: message.id, name: message.name, text: message.text, at: message.at };
        lesson.version++;
        updateClassroom(room);
      }
    });
    lesson.pendingChats.set(data.id, write);
    lesson.chatWrites = write.catch(() => {});
    try {
      await write;
    } finally {
      lesson.pendingChats.delete(data.id);
    }
    return reply(res, 200, announcement ? classroomSnapshot(member) : {});
  }
  if (path === '/class-vote') {
    if (identity.teacher) return reply(res, 403, { error: '只有學生可以投票。' });
    const poll = lesson.poll;
    if (!poll || data.poll !== poll.id) return reply(res, 409, { error: '這份調查已更新。' });
    if (poll.votes.has(identity)) return reply(res, 200, classroomSnapshot(member));
    if (!poll.open) return reply(res, 409, { error: '調查已結束。' });
    if (!Number.isInteger(data.choice) || data.choice < 0 || data.choice >= poll.options.length) {
      return reply(res, 400, { error: '請選擇一個投票選項。' });
    }
    poll.votes.set(identity, data.choice);
    poll.counts[data.choice]++;
    lesson.version++;
    const teacher = [...room.members].find(person => person.identity.teacher);
    if (teacher) updateClassroom(room, [teacher]);
    return reply(res, 200, classroomSnapshot(member));
  }
  if (path === '/class-poll' && data.activity === 'word-cloud') {
    return handleWordCloud(res, member, data);
  }
  if (!identity.teacher) return reply(res, 403, { error: '只有開課教師可以操作。' });
  if (path === '/class-end') {
    await endClass(room);
    return reply(res, 200, { title: lesson.title });
  }
  if (data.action === 'publish') {
    if (lesson.poll?.open) return reply(res, 409, { error: '請先結束目前的調查。' });
    const question = typeof data.question === 'string' ? data.question.trim() : '';
    const options = Array.isArray(data.options) ? data.options.map(text =>
      typeof text === 'string' ? text.trim() : '') : [];
    if (!question || question.length > 240 || options.length < 2 || options.length > 6 ||
        options.some(text => !text || text.length > 80) || new Set(options).size !== options.length) {
      return reply(res, 400, { error: '請輸入題目與 2 到 6 個不同的選項，每個選項最多 80 字。' });
    }
    lesson.poll = { id: randomUUID(), question, options, open: true, counts: options.map(() => 0), votes: new Map() };
  } else if (data.action === 'close' && lesson.poll?.open && data.poll === lesson.poll.id) {
    lesson.poll.open = false;
  } else {
    return reply(res, 409, { error: '目前沒有可結束的調查。' });
  }
  lesson.version++;
  updateClassroom(room);
  return reply(res, 200, classroomSnapshot(member));
}

function handleWordCloud(res, member, data) {
  const { room, identity } = member;
  const { lesson } = room;
  const cloud = lesson.wordCloud;
  if (data.action === 'submit') {
    if (identity.teacher) return reply(res, 403, { error: '請由學生送出關鍵詞。' });
    if (!cloud || data.cloud !== cloud.id) return reply(res, 409, { error: '這一題文字雲已更新。' });
    if (cloud.submissions.has(identity)) return reply(res, 200, classroomSnapshot(member));
    if (!cloud.open) return reply(res, 409, { error: '已停止收集關鍵詞。' });
    const word = typeof data.word === 'string' ? data.word.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
    if (!word || word.length > 24 || /[\p{Cc}\p{Cf}]/u.test(word)) {
      return reply(res, 400, { error: '請輸入 1 到 24 字的關鍵詞。' });
    }
    const key = word.toLowerCase();
    const previous = cloud.words.get(key);
    cloud.words.set(key, { text: previous?.text ?? word, count: (previous?.count ?? 0) + 1 });
    cloud.submissions.add(identity);
  } else {
    if (!identity.teacher) return reply(res, 403, { error: '只有開課教師可以操作。' });
    if (data.action === 'publish') {
      if (cloud?.open) return reply(res, 409, { error: '請先結束目前的文字雲。' });
      const question = typeof data.question === 'string' ? data.question.trim() : '';
      if (!question || question.length > 240) return reply(res, 400, { error: '請輸入 1 到 240 字的題目。' });
      lesson.wordCloud = { id: randomUUID(), question, open: true, words: new Map(), submissions: new Set() };
    } else if (data.action === 'close' && cloud?.open && data.cloud === cloud.id) {
      cloud.open = false;
    } else {
      return reply(res, 409, { error: '目前沒有可結束的文字雲。' });
    }
  }
  lesson.version++;
  if (data.action === 'submit') {
    lesson.cloudUpdate ??= setTimeout(() => {
      lesson.cloudUpdate = null;
      updateClassroom(room);
    }, 120).unref();
  } else {
    clearTimeout(lesson.cloudUpdate);
    lesson.cloudUpdate = null;
    updateClassroom(room);
  }
  return reply(res, 200, classroomSnapshot(member));
}

async function handleGroup(res, path, member, data) {
  const room = member.mediaRoom ?? member.room;
  const id = member.mediaId ?? member.id;
  const epoch = member.mediaEpoch;
  const current = () => members.get(member.token) === member && member.mediaEpoch === epoch;
  if (epoch !== undefined && data.mediaEpoch !== epoch) {
    return reply(res, 409, { error: '已切換教室，請重新連線。' });
  }
  if (path === '/media-state' && data.action === 'hand') {
    if (!member.identity || typeof data.raised !== 'boolean') return reply(res, 400, { error: '無效的舉手操作。' });
    let target = member;
    if (data.target !== undefined) {
      if (data.raised || room.host !== id || !member.identity.teacher) {
        return reply(res, 403, { error: '只有在場的開課教師可以替其他人放下手。' });
      }
      target = [...room.members].find(person => person.mediaId === data.target);
      if (!target) return reply(res, 404, { error: '這位參與者已離開。' });
    }
    target.handRaisedAt = data.raised ? target.handRaisedAt ?? Date.now() : null;
    publishRoster(room);
    return reply(res, 200, {});
  }
  if (path === '/media-state' && data.action === 'reaction') {
    if (!member.identity || !reactions.has(data.reaction)) return reply(res, 400, { error: '無效的表情。' });
    const now = Date.now();
    if (now - (member.identity.lastReaction ?? 0) < 1000) return reply(res, 429, { error: '請稍候再送出表情。' });
    member.identity.lastReaction = now;
    for (const recipient of room.members) {
      if (!recipient.active) continue;
      recipient.events = recipient.events.filter(event =>
        event.type !== 'reaction' || (event.peer !== id && now - event.at < 3000));
      send(recipient, { type: 'reaction', peer: id, name: member.name, reaction: data.reaction,
        mediaEpoch: recipient.mediaEpoch, at: now });
    }
    return reply(res, 200, {});
  }
  if (member.mediaDepartures?.size) {
    try {
      await Promise.all([...member.mediaDepartures].map(leave => leave()));
    } catch {
      return reply(res, 502, { error: '舊教室的影音尚未斷開，請重試影音。' });
    }
    if (!current()) return reply(res, 409, { error: '已切換教室，請重新連線。' });
  }
  if (path === '/media-state') {
    if (member.moderated && data.mic === true && data.micIntent === true && !member.moderating) {
      try {
        const response = await mediaRequest('/mute', { room: room.id, peer: id, muted: false });
        if (response.ok) member.moderated = false;
      } catch {
        return reply(res, 502, { error: '暫時無法恢復麥克風。' });
      }
      if (!current()) return reply(res, 409, { error: '已切換教室，請重新連線。' });
      if (member.moderated) return reply(res, 502, { error: '暫時無法恢復麥克風。' });
    }
    member.mic = data.mic === true && !member.moderated && !member.moderating;
    member.camera = data.camera === true;
    member.sharing = member.camera && data.sharing === true;
    publishRoster(room);
    return reply(res, 200, {});
  }
  if (path === '/moderate') {
    if (room.host !== id) return reply(res, 403, { error: '只有主持人可以靜音其他參與者。' });
    const target = [...room.members].find(other => (other.mediaId ?? other.id) === data.target && other !== member);
    if (!target) return reply(res, 404, { error: '這位參與者已離開。' });
    if (target.mic && !target.moderating) {
      target.moderating = true;
      try {
        const targetId = target.mediaId ?? target.id;
        const response = await mediaRequest('/mute', { room: room.id, peer: targetId, muted: true });
        if (!current() || (target.mediaId ?? target.id) !== targetId) {
          return reply(res, 409, { error: '已切換教室，請重新連線。' });
        }
        if (!response.ok) return reply(res, 502, { error: '影音伺服器暫時無法靜音。' });
        target.moderated = true;
        target.mic = false;
        send(target, { type: 'moderator-muted', mediaEpoch: target.mediaEpoch });
        publishRoster(room);
      } catch {
        return reply(res, 502, { error: '影音伺服器暫時無法靜音。' });
      } finally {
        if ((target.mediaId ?? target.id) === data.target) target.moderating = false;
      }
    }
    return reply(res, 200, {});
  }
  if (path === '/media' && data.kind === 'unsubscribe') {
    try {
      const response = await mediaRequest('/unsubscribe', { room: room.id, peer: id });
      if (response.ok) return reply(res, 200, {});
    } catch {
      // The next subscription can replace this connection.
    }
    return reply(res, 502, { error: '暫時無法更新多人影音伺服器。' });
  }
  if (path !== '/media' || !['publish', 'subscribe'].includes(data.kind) ||
      data.offer?.type !== 'offer' || typeof data.offer.sdp !== 'string') {
    return reply(res, 400, { error: '無效的多人影音請求。' });
  }
  const validIds = new Set([...room.members].filter(other => other !== member).map(other => other.mediaId ?? other.id));
  const selected = list => Array.isArray(list)
    ? [...new Set(list.filter(value => validIds.has(value)))].slice(0, TRACK_LIMIT)
    : [];
  const audio = data.kind === 'subscribe' ? selected(data.audio) : [];
  const video = data.kind === 'subscribe' ? selected(data.video) : [];
  const mediaLines = [...data.offer.sdp.matchAll(/^m=(\S+)/gm)].map(line => line[1]);
  const audioLines = mediaLines.filter(kind => kind === 'audio').length;
  const videoLines = mediaLines.filter(kind => kind === 'video').length;
  // Race tolerance lets a selection finish when one participant leaves mid-negotiation.
  if (!mediaLines.length || audioLines + videoLines !== mediaLines.length ||
      audioLines > TRACK_LIMIT || videoLines > TRACK_LIMIT ||
      (data.kind === 'publish' && (audioLines !== 1 || videoLines !== 1))) {
    return reply(res, 400, { error: '影音路數超出當前房間支援範圍。' });
  }
  try {
    const pending = member.pendingMedia;
    const exchange = mediaRequest('/answer', { room: room.id, peer: id, kind: data.kind, offer: data.offer, audio, video });
    pending?.add(exchange);
    const answer = await exchange.finally(() => pending?.delete(exchange));
    if (!current()) {
      mediaRequest('/leave', { room: room.id, peer: id }).catch(() => {});
      return reply(res, 409, { error: '參與者已離開房間。' });
    }
    if (answer.ok) return reply(res, 200, await answer.json());
  } catch {
    // Keep the lobby alive so the participant can explicitly retry media.
  }
  return reply(res, 502, { error: '暫時無法接通多人影音伺服器。' });
}

function listener(req, res) {
  handle(req, res).catch(error => {
    if (res.headersSent) return res.end();
    if (error instanceof SyntaxError) return reply(res, 400, { error: '格式有誤。' });
    console.error(error);
    reply(res, 500, { error: '伺服器暫時無法處理要求。' });
  });
}

const { TLS_CERT, TLS_KEY, MEETING_HOST = '127.0.0.1', MEETING_PORT = 8787 } = process.env;
if (Boolean(TLS_CERT) !== Boolean(TLS_KEY)) throw new Error('TLS_CERT 與 TLS_KEY 必須一起設定。');
const server = TLS_CERT
  ? createHttpsServer({ cert: await readFile(TLS_CERT), key: await readFile(TLS_KEY) }, listener)
  : createServer(listener);
server.listen(Number(MEETING_PORT), MEETING_HOST, () => {
  console.log('SOIL Meet：' + (TLS_CERT ? 'https' : 'http') + '://' + MEETING_HOST + ':' + server.address().port);
});
