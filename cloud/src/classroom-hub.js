import {
  appendChat,
  authorizedArchive,
  chatArchiveInfo,
  createChatArchive,
  ensureChatSchema,
  exportChat,
  issueHistoryToken,
  listChatArchives,
  saveActivity,
  saveCaption,
  timingSafeEqualStrings,
  verifyHistoryToken,
} from './chat-store.js';
import {
  attachmentIdPattern, attachmentKey, attachmentLimit, attachmentRetention, classroomAttachmentLimit,
  getAttachment, publicAttachment, readAttachmentBytes, recognizeAttachment, uploadWindow,
} from './chat-attachments.js';
import {
  CAPTION_LANGUAGES,
  captionPreviewFragment,
  isFillerCaption,
  normalizeCaptionLanguages,
  refineCaption as defaultRefineCaption,
} from './caption.js';
import * as defaultRealtime from './realtime.js';

const fixedPrefix = '/ntputec';
const GROUP_CAPACITY = 200;
const TRACK_LIMIT = 6;
const CLASS_TTL = 12 * 60 * 60 * 1000;
const CHAT_LIMIT = 100;
const CAPTION_PREVIEW_INTERVAL_MS = 1400;
export const CLIENT_BUILD = 'interact-v2-w3';
const reactions = new Set(['love', 'like', 'celebrate', 'clap', 'laugh', 'surprise', 'sad', 'think', 'disagree']);

function randomBase64Url(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomInt(max) {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Classroom-Build': CLIENT_BUILD,
    },
  });
}

export class ClassroomHub {
  constructor(ctx, env, realtime = defaultRealtime, captionRefiner = defaultRefineCaption) {
    this.ctx = ctx;
    this.env = env;
    this.rt = realtime;
    this.refineCaption = captionRefiner;
    this.sql = ctx.storage.sql;
    ensureChatSchema(this.sql);

    this.rooms = new Map();
    this.members = new Map();
    this.endedClasses = new Map();
    this.classroomMediaRooms = new Set();
    this.fixedClass = undefined;
    this.fixedClassOpening = false;
    this.creatingClasses = 0;
    this.attachmentUploads = new Set();
  }

  roster(room) {
    return {
      type: 'roster',
      host: room.host,
      active: room.active,
      participants: [...room.members].map(({
        id, mediaId, name, mic, camera, sharing, identity, handRaisedAt,
        sfuPublish, sfuPublishVersion, sfuSharePublish, sfuShareVersion,
      }) => ({
        id: mediaId ?? id,
        name,
        mic,
        camera,
        sharing,
        published: Boolean(sfuPublish?.sessionId),
        pub: sfuPublishVersion ?? 0,
        audioPublished: Boolean(sfuPublish?.audioTrack),
        videoPublished: Boolean(sfuPublish?.videoTrack),
        sharePublished: Boolean(sfuSharePublish?.sessionId),
        sharePub: sfuShareVersion ?? 0,
        ...(identity && { handRaisedAt: handRaisedAt ?? null }),
        ...(identity && !identity.teacher && identity.studentId && { studentId: identity.studentId }),
      })),
    };
  }

  publishRoster(room) {
    if (room.mode !== 'group' || room.rosterTimer || !room.members.size) return;
    room.rosterTimer = setTimeout(() => {
      room.rosterTimer = null;
      const update = this.roster(room);
      for (const member of room.members) {
        if (!member.active) continue;
        member.events = member.events.filter(event => event.type !== 'roster');
        this.send(member, { ...update, mediaEpoch: member.mediaEpoch });
      }
    }, 120);
  }

  send(member, data) {
    member.events.push(data);
    if (member.poll) this.finishPoll(member);
  }

  finishPoll(member) {
    const pending = member.poll;
    if (!pending) return;
    member.poll = null;
    clearTimeout(pending.timeout);
    if (pending.cleanupAbort) pending.cleanupAbort();
    pending.resolve(jsonResponse(200, { events: member.events.splice(0) }));
  }

  renew(member) {
    clearTimeout(member.timeout);
    member.timeout = setTimeout(() => this.remove(member), 45000);
  }

  poll(member, signal) {
    if (member.poll) return jsonResponse(409, { error: '已有另一個房間連線。' });
    this.renew(member);
    const firstPoll = !member.active;
    member.active = true;
    const [first, second] = member.room.members;
    if (member.room.mode === 'group') {
      if (firstPoll) {
        this.send(member, { ...this.roster(member.mediaRoom ?? member.room), mediaEpoch: member.mediaEpoch });
        if (member.room.lesson) this.send(member, this.classroomSnapshot(member));
      }
    } else if (!member.room.pair && first?.active && second?.active) {
      const pair = crypto.randomUUID();
      member.room.pair = pair;
      this.send(first, { type: 'peer-ready', pair, initiator: true, name: second.name });
      this.send(second, { type: 'peer-ready', pair, initiator: false, name: first.name });
    }
    if (member.events.length) return jsonResponse(200, { events: member.events.splice(0) });
    return new Promise(resolve => {
      const pending = {
        resolve,
        timeout: setTimeout(() => this.finishPoll(member), 15000),
        cleanupAbort: null,
      };
      if (signal) {
        const onAbort = () => {
          if (member.poll === pending) {
            clearTimeout(pending.timeout);
            member.poll = null;
            resolve(jsonResponse(200, { events: [] }));
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        pending.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }
      member.poll = pending;
    });
  }

  closeMemberMedia(member) {
    const pub = member.sfuPublish;
    const sharePub = member.sfuSharePublish;
    member.sfuPublish = null;
    member.sfuSharePublish = null;
    member.sfuSubscribe = null;
    member.sfuShareSubscribe = null;
    if (pub?.sessionId) {
      const mids = [pub.audioMid, pub.videoMid].filter(Boolean);
      this.rt.closeRealtimeTracks(this.env, pub.sessionId, mids, true).catch(() => {});
    }
    this.closeSharePublication(sharePub);
  }

  closeSharePublication(publication) {
    if (!publication?.sessionId) return;
    const mids = [publication.shareMid, publication.audioMid].filter(Boolean);
    this.rt.closeRealtimeTracks(this.env, publication.sessionId, mids, true).catch(() => {});
  }

  remove(member) {
    const { room, token } = member;
    if (!this.members.delete(token)) return;
    clearTimeout(member.timeout);
    room.members.delete(member);
    if (member.identity?.connection === member) member.identity.connection = null;
    if (room.mode === 'group') {
      if (room.lesson) {
        this.detachClassroomMedia(member);
        if (!room.lesson.closing) {
          this.publishBreakouts(room);
          if (!member.identity.teacher) this.updateActivityAttendance(room);
        }
      } else {
        this.closeMemberMedia(member);
        if (room.host === member.id) room.host = room.members.values().next().value?.id;
        this.publishRoster(room);
      }
    } else if (room.pair) {
      room.pair = null;
      for (const other of room.members) this.send(other, { type: 'peer-left' });
    }
    if (!room.members.size && !room.lesson) this.rooms.delete(room.id);
    this.finishPoll(member);
  }

  classroomSnapshot(member) {
    const { room, identity } = member;
    const { title, poll, wordCloud, shortAnswer, rating, pinnedAnnouncement, version, activityResult } = room.lesson;
    const captionsRefinementEnabled = Boolean(typeof this.env.GEMINI_API_KEY === 'string' && this.env.GEMINI_API_KEY.trim());
    const snapshot = {
      type: 'classroom',
      title,
      teacher: identity.teacher,
      version,
      survey: null,
      wordCloud: null,
      shortAnswer: null,
      rating: null,
      activityResult: activityResult ?? null,
      pinnedAnnouncement: pinnedAnnouncement ?? null,
      attachmentsEnabled: Boolean(this.env.CHAT_ATTACHMENTS),
      studentAttachments: Boolean(room.lesson.studentAttachments),
      captionsRefinementEnabled,
      captionPreviewEnabled: captionsRefinementEnabled,
    };
    if (wordCloud) {
      const { id, question, open, words, submissions } = wordCloud;
      snapshot.wordCloud = { id, question, open, submitted: submissions.has(identity) };
      if (identity.teacher || !open) {
        snapshot.wordCloud.words = [...words.values()];
        snapshot.wordCloud.participants = wordCloud.participants ?? this.activityAttendance(room, submissions);
      }
    }
    if (poll) {
      const { id, question, options, open, counts, votes } = poll;
      snapshot.survey = { id, question, options, open, choice: votes.get(identity) ?? null };
      if (identity.teacher || !open) {
        snapshot.survey.counts = [...counts];
        snapshot.survey.participants = poll.participants ?? this.activityAttendance(room, votes.keys());
      }
    }
    if (shortAnswer) {
      const { id, question, open, answers, submissions } = shortAnswer;
      snapshot.shortAnswer = { id, question, open, submitted: submissions.has(identity) };
      if (identity.teacher || !open) {
        snapshot.shortAnswer.answers = [...answers];
        snapshot.shortAnswer.participants = shortAnswer.participants ?? this.activityAttendance(room, submissions);
      }
    }
    if (rating) {
      const { id, question, lowLabel, highLabel, open, counts, votes } = rating;
      snapshot.rating = { id, question, lowLabel, highLabel, open, score: votes.get(identity) ?? null };
      if (identity.teacher || !open) {
        snapshot.rating.counts = [...counts];
        snapshot.rating.participants = rating.participants ?? this.activityAttendance(room, votes.keys());
      }
    }
    snapshot.interact = this.interactSnapshot(member);
    return snapshot;
  }

  ensureInteractState(lesson) {
    lesson.lottery ??= { round: 0, pickedIds: new Set(), current: null, history: [] };
    lesson.points ??= new Map();
    if (!Object.hasOwn(lesson, 'buzzer')) lesson.buzzer = null;
    return lesson;
  }

  interactSnapshot(member) {
    const { room, identity } = member;
    const lesson = this.ensureInteractState(room.lesson);
    const lottery = lesson.lottery;
    const currentDraw = lottery.current ? {
      ...lottery.current,
      isSelf: !identity.teacher && lottery.current.studentId === identity.studentId,
    } : null;
    const buzzer = lesson.buzzer ? {
      id: lesson.buzzer.id,
      prompt: lesson.buzzer.prompt,
      open: lesson.buzzer.open,
      openedAt: lesson.buzzer.openedAt,
      closedAt: lesson.buzzer.closedAt,
      maxEntries: 3,
      entries: lesson.buzzer.entries.map(entry => ({
        ...entry,
        isSelf: !identity.teacher && entry.studentId === identity.studentId,
      })),
      buzzed: !identity.teacher && lesson.buzzer.buzzedIds.has(identity.studentId),
    } : null;
    const result = {
      lottery: identity.teacher ? {
        current: currentDraw,
        pickedIds: [...lottery.pickedIds],
        history: lottery.history.slice(-20),
      } : {
        current: currentDraw,
      },
      buzzer,
    };
    if (identity.teacher) {
      const students = [];
      for (const person of lesson.identities.values()) {
        if (person.teacher || !person.studentId) continue;
        const record = lesson.points.get(person.studentId);
        students.push({
          studentId: person.studentId,
          name: person.name,
          online: Boolean(person.connection),
          score: record?.score ?? 0,
          handRaised: Boolean(person.connection?.handRaisedAt),
        });
      }
      students.sort((a, b) => Number(b.online) - Number(a.online) || b.score - a.score || a.name.localeCompare(b.name, 'zh-TW'));
      result.points = { students };
    } else {
      const own = identity.studentId ? lesson.points.get(identity.studentId) : null;
      result.selfPoints = {
        score: own?.score ?? 0,
        lastAward: own?.events.length ? own.events[own.events.length - 1] : null,
      };
    }
    return result;
  }

  archivePoints(room) {
    const lesson = this.ensureInteractState(room.lesson);
    const students = [...lesson.points.values()].map(({ studentId, name, score, events }) => ({
      studentId, name, score, events,
    }));
    saveActivity(this.sql, room.id, 'points', {
      id: 'points',
      updatedAt: Date.now(),
      students,
    });
  }

  handleInteract(member, data) {
    const { room, identity } = member;
    const lesson = this.ensureInteractState(room.lesson);
    const { tool, action } = data;
    if (tool === 'sync') {
      return jsonResponse(200, this.classroomSnapshot(member));
    }
    if (tool === 'lottery') {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以操作抽籤點名。' });
      if (lesson.breakout) return jsonResponse(409, { error: '請先召回全班，再進行抽籤點名。' });
      const lottery = lesson.lottery;
      if (action === 'draw') {
        const allowRepeat = data.allowRepeat === true;
        const onlineStudents = [...room.members].filter(person => !person.identity.teacher && person.identity.studentId);
        if (!onlineStudents.length) return jsonResponse(409, { error: '目前沒有在線學生可供抽籤。' });
        const pool = allowRepeat
          ? onlineStudents
          : onlineStudents.filter(person => !lottery.pickedIds.has(person.identity.studentId));
        if (!pool.length) {
          return jsonResponse(409, { error: '所有在線學生皆已抽過，請先按「重設名單」再抽。' });
        }
        const chosen = pool[randomInt(pool.length)];
        lottery.pickedIds.add(chosen.identity.studentId);
        lottery.round++;
        const remaining = onlineStudents.filter(person => !lottery.pickedIds.has(person.identity.studentId)).length;
        const entry = {
          id: crypto.randomUUID(),
          studentId: chosen.identity.studentId,
          name: chosen.identity.name,
          drawnAt: Date.now(),
          round: lottery.round,
          remaining,
          totalEligible: onlineStudents.length,
        };
        lottery.current = entry;
        lottery.history.push(entry);
        if (lottery.history.length > 50) lottery.history.shift();
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (action === 'reset') {
        lottery.pickedIds.clear();
        lottery.current = null;
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (action === 'dismiss') {
        lottery.current = null;
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      return jsonResponse(400, { error: '不支援這個抽籤操作。' });
    }
    if (tool === 'buzzer') {
      if (lesson.breakout) return jsonResponse(409, { error: '請先召回全班，再進行搶答。' });
      if (action === 'buzz') {
        if (identity.teacher) return jsonResponse(403, { error: '請由學生按下搶答。' });
        const buzzer = lesson.buzzer;
        if (!buzzer || data.id !== buzzer.id) return jsonResponse(409, { error: '這一輪搶答已更新。' });
        if (buzzer.buzzedIds.has(identity.studentId)) return jsonResponse(200, this.classroomSnapshot(member));
        if (!buzzer.open) return jsonResponse(409, { error: '本輪搶答已結束。' });
        const at = Date.now();
        buzzer.buzzedIds.add(identity.studentId);
        buzzer.entries.push({
          studentId: identity.studentId,
          name: identity.name,
          at,
          rank: buzzer.entries.length + 1,
        });
        if (buzzer.entries.length >= 3) {
          buzzer.open = false;
          buzzer.closedAt = at;
        }
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以管理搶答。' });
      if (action === 'open') {
        const prompt = typeof data.prompt === 'string' ? data.prompt.trim() : '';
        if (prompt.length > 120) return jsonResponse(400, { error: '搶答題目最多 120 字。' });
        lesson.buzzer = {
          id: crypto.randomUUID(),
          prompt,
          open: true,
          openedAt: Date.now(),
          closedAt: null,
          entries: [],
          buzzedIds: new Set(),
        };
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (action === 'close') {
        if (!lesson.buzzer) return jsonResponse(409, { error: '目前沒有進行中的搶答。' });
        lesson.buzzer.open = false;
        lesson.buzzer.closedAt = Date.now();
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (action === 'clear') {
        lesson.buzzer = null;
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      return jsonResponse(400, { error: '不支援這個搶答操作。' });
    }
    if (tool === 'points') {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以紀錄課堂加分。' });
      if (action !== 'adjust') return jsonResponse(400, { error: '不支援這個加分操作。' });
      const studentId = typeof data.studentId === 'string' ? data.studentId.trim() : '';
      const delta = data.delta;
      const note = typeof data.note === 'string' ? data.note.trim() : '';
      if (!studentId || !Number.isInteger(delta) || delta === 0 || delta < -5 || delta > 5 || note.length > 60) {
        return jsonResponse(400, { error: '請確認加分對象、加減分數（-5 到 +5）與備註內容。' });
      }
      let targetIdentity = null;
      for (const person of lesson.identities.values()) {
        if (!person.teacher && person.studentId === studentId) {
          targetIdentity = person;
          break;
        }
      }
      if (!targetIdentity) return jsonResponse(404, { error: '找不到這位學生。' });
      const current = lesson.points.get(studentId) ?? {
        studentId,
        name: targetIdentity.name,
        score: 0,
        events: [],
      };
      const nextScore = current.score + delta;
      if (nextScore < 0) return jsonResponse(409, { error: '該學生目前分數已為 0 分，無法再扣分。' });
      current.name = targetIdentity.name;
      current.score = nextScore;
      current.events.push({
        id: crypto.randomUUID(),
        delta,
        note,
        at: Date.now(),
      });
      lesson.points.set(studentId, current);
      this.archivePoints(room);
      lesson.version++;
      const recipients = [...room.members].filter(person =>
        person.identity.teacher || person.identity === targetIdentity,
      );
      this.updateClassroom(room, recipients);
      return jsonResponse(200, this.classroomSnapshot(member));
    }
    return jsonResponse(400, { error: '不支援這個課堂互動工具。' });
  }

  updateClassroom(room, recipients = room.members) {
    for (const member of recipients) {
      member.events = member.events.filter(event => event.type !== 'classroom');
      this.send(member, this.classroomSnapshot(member));
    }
  }

  activityAttendance(room, submissions) {
    const participants = new Set(submissions);
    for (const { identity } of room.members) {
      if (!identity.teacher) participants.add(identity);
    }
    return participants.size;
  }

  updateActivityAttendance(room) {
    const { poll, wordCloud, shortAnswer, rating } = room.lesson;
    if (!poll?.open && !wordCloud?.open && !shortAnswer?.open && !rating?.open) return;
    room.lesson.version++;
    this.updateClassroom(room, [...room.members].filter(({ identity }) => identity.teacher));
  }

  activityPublicationError(lesson) {
    if (lesson.breakout) return '請先召回全班，再發布課堂活動。';
    if (lesson.poll?.open) return '請先結束目前的調查。';
    if (lesson.wordCloud?.open) return '請先結束目前的文字雲。';
    if (lesson.shortAnswer?.open) return '請先結束目前的簡答題。';
    if (lesson.rating?.open) return '請先結束目前的量表評分。';
    return null;
  }

  presentActivityResult(lesson, kind, id) {
    lesson.activityResult = { kind, id, sequence: lesson.version + 1 };
  }

  archivePoll(room) {
    const { id, question, options, counts, open } = room.lesson.poll;
    saveActivity(this.sql, room.id, 'poll', { id, question, options, counts, open });
  }

  archiveWordCloud(room) {
    const { id, question, words, open } = room.lesson.wordCloud;
    saveActivity(this.sql, room.id, 'word-cloud', { id, question, words: [...words.values()], open });
  }

  archiveShortAnswer(room) {
    const { id, question, answers, open, participants } = room.lesson.shortAnswer;
    saveActivity(this.sql, room.id, 'short-answer', { id, question, answers, open, participants });
  }

  archiveRating(room) {
    const { id, question, lowLabel, highLabel, counts, open, participants } = room.lesson.rating;
    saveActivity(this.sql, room.id, 'rating', { id, question, lowLabel, highLabel, counts, open, participants });
  }

  archiveBreakout(room) {
    const { id, topic, groups, assignments, minutes, startedAt, deadline, endedAt } = room.lesson.breakout;
    saveActivity(this.sql, room.id, 'breakout', {
      id, topic, minutes, startedAt, deadline, endedAt,
      groups: groups.map(group => ({ number: group.number, students: [...assignments]
        .filter(([, assigned]) => assigned === group).map(([identity]) => identity.name) })),
    });
  }

  createClassroomMedia(id, number = 0) {
    const media = { id, number, mode: 'group', members: new Set(), active: [], host: null };
    this.classroomMediaRooms.add(media);
    return media;
  }

  disposeClassroomMedia(media) {
    clearTimeout(media.rosterTimer);
    this.classroomMediaRooms.delete(media);
  }

  detachClassroomMedia(member) {
    const media = member.mediaRoom;
    this.closeMemberMedia(member);
    if (!media) return;
    const peer = member.mediaId;
    media.members.delete(member);
    if (media.host === peer) media.host = null;
    this.publishRoster(media);
  }

  moveClassroomMedia(member, media) {
    if (member.mediaRoom === media) return;
    this.detachClassroomMedia(member);
    member.mediaRoom = media;
    member.mediaId = crypto.randomUUID();
    member.mediaEpoch = (member.mediaEpoch ?? 0) + 1;
    member.mic = member.camera = member.sharing = member.moderated = member.moderating = false;
    member.handRaisedAt = null;
    member.events = member.events.filter(event => !['roster', 'breakout-chat', 'moderator-muted', 'reaction', 'caption'].includes(event.type));
    media.members.add(member);
    if (member.identity.teacher) media.host = member.mediaId;
    this.publishRoster(media);
  }

  assignBreakout(round, identity) {
    if (round.assignments.has(identity)) return;
    const counts = round.groups.map(() => 0);
    for (const group of round.assignments.values()) counts[group.number - 1]++;
    const smallest = counts.indexOf(Math.min(...counts));
    round.assignments.set(identity, round.groups[smallest]);
  }

  breakoutGroup(member) {
    const round = member.room.lesson.breakout;
    return member.identity.teacher ? round?.groups.includes(member.mediaRoom) && member.mediaRoom
      : round?.assignments.get(member.identity);
  }

  breakoutSnapshot(member) {
    const { room, mediaId, mediaEpoch } = member;
    const { breakout: round } = room.lesson;
    const group = this.breakoutGroup(member);
    const snapshot = { type: 'breakout', mediaId, mediaEpoch, group: group?.number ?? null, round: null };
    if (round) {
      snapshot.round = { id: round.id, deadline: round.deadline, now: Date.now(), topic: round.topic, notice: round.notice };
      if (group) snapshot.messages = group.messages;
    }
    if (member.identity.teacher) {
      snapshot.students = [...room.members].filter(person => !person.identity.teacher)
        .map(({ id, name, identity }) => ({ id, name, group: round?.assignments.get(identity)?.number }));
      if (round) {
        snapshot.groups = round.groups.map(groupMedia => ({
          number: groupMedia.number,
          students: [...round.assignments].filter(([, g]) => g === groupMedia)
            .map(([identity]) => ({ name: identity.name, online: Boolean(identity.connection) })),
        }));
      }
    }
    return snapshot;
  }

  publishBreakouts(room, except) {
    for (const member of room.members) {
      if (member === except) continue;
      member.events = member.events.filter(event => event.type !== 'breakout');
      this.send(member, this.breakoutSnapshot(member));
    }
  }

  finishBreakout(room) {
    const { lesson } = room;
    const round = lesson.breakout;
    if (!round) return;
    round.endedAt = Date.now();
    this.archiveBreakout(room);
    clearTimeout(round.timer);
    lesson.breakout = null;
    for (const member of room.members) this.moveClassroomMedia(member, lesson.mainMedia);
    for (const group of round.groups) this.disposeClassroomMedia(group);
    this.publishBreakouts(room);
  }

  setBreakoutDeadline(room, round, deadline) {
    clearTimeout(round.timer);
    round.deadline = deadline;
    round.timer = setTimeout(() => {
      if (!room.lesson.closing && room.lesson.breakout === round) this.finishBreakout(room);
    }, Math.max(0, deadline - Date.now()));
  }

  handleBreakout(member, data) {
    const { room, identity } = member;
    const { lesson } = room;
    const round = lesson.breakout;
    const { action } = data;
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (action === 'message') {
      const group = this.breakoutGroup(member);
      if (!group || data.round !== round.id || data.mediaEpoch !== member.mediaEpoch) {
        return jsonResponse(409, { error: '小組已切換。' });
      }
      if (!text || text.length > 500) return jsonResponse(400, { error: '請輸入 1 到 500 字的留言。' });
      const now = Date.now();
      if (now - (identity.lastGroupChat ?? 0) < 400) return jsonResponse(429, { error: '請稍候再送出留言。' });
      identity.lastGroupChat = now;
      const message = { id: crypto.randomUUID(), name: member.name, teacher: identity.teacher, text };
      group.messages = [...group.messages, message].slice(-CHAT_LIMIT);
      for (const recipient of group.members) {
        const queued = recipient.events.filter(event => event.type === 'breakout-chat');
        if (queued.length >= CHAT_LIMIT) recipient.events.splice(recipient.events.indexOf(queued[0]), 1);
        this.send(recipient, { type: 'breakout-chat', mediaEpoch: recipient.mediaEpoch, message });
      }
      return jsonResponse(200, {});
    }
    if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以管理分組。' });
    if (action === 'start') {
      if (round) return jsonResponse(409, { error: '已有一輪分組進行中。' });
      if (lesson.poll?.open || lesson.wordCloud?.open || lesson.shortAnswer?.open || lesson.rating?.open) {
        return jsonResponse(409, { error: '請先結束目前的課堂活動，再開始分組。' });
      }
      const { count, minutes, assignments } = data;
      const students = [...room.members].filter(person => !person.identity.teacher);
      if (!Number.isInteger(count) || count < 2 || count > Math.min(30, students.length) ||
          !Number.isInteger(minutes) || minutes < 1 || minutes > 60 || !text || text.length > 300 ||
          !Array.isArray(assignments) || assignments.length > GROUP_CAPACITY) {
        return jsonResponse(400, { error: '請確認組數、1 到 60 分鐘的時間與討論題目。' });
      }
      const requested = new Map();
      for (const entry of assignments) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string' || requested.has(entry[0]) ||
            !Number.isInteger(entry[1]) || entry[1] < 1 || entry[1] > count) {
          return jsonResponse(400, { error: '請重新確認分組名單。' });
        }
        requested.set(entry[0], entry[1]);
      }
      const newRound = { id: crypto.randomUUID(), topic: text, minutes, startedAt: Date.now(), assignments: new Map(), groups: [] };
      for (let number = 1; number <= count; number++) {
        const group = this.createClassroomMedia(crypto.randomUUID(), number);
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
      for (const student of students) this.assignBreakout(newRound, student.identity);
      if (new Set(newRound.assignments.values()).size !== count) {
        for (const group of newRound.groups) this.disposeClassroomMedia(group);
        return jsonResponse(400, { error: '請讓每組至少有一位學生。' });
      }
      if (lesson.buzzer?.open) {
        lesson.buzzer.open = false;
        lesson.buzzer.closedAt = Date.now();
      }
      lesson.breakout = newRound;
      this.setBreakoutDeadline(room, newRound, Date.now() + minutes * 60000);
      for (const student of students) this.moveClassroomMedia(student, this.breakoutGroup(student));
    } else {
      if (!round || data.round !== round.id) return jsonResponse(409, { error: '這輪分組已結束。' });
      if (action === 'visit' && Number.isInteger(data.group) && data.group >= 0 && data.group <= round.groups.length) {
        this.moveClassroomMedia(member, round.groups[data.group - 1] ?? lesson.mainMedia);
      } else if (action === 'announce' && text && text.length <= 300) {
        round.notice = { id: crypto.randomUUID(), text };
      } else if (action === 'extend' && Number.isInteger(data.minutes) && data.minutes >= 1 && data.minutes <= 15) {
        this.setBreakoutDeadline(room, round, Math.min(round.deadline + data.minutes * 60000, Date.now() + 3600000));
      } else if (action === 'wrap') {
        this.setBreakoutDeadline(room, round, Math.min(round.deadline, Date.now() + 60000));
      } else if (action === 'finish') {
        this.finishBreakout(room);
        return jsonResponse(200, {});
      } else {
        return jsonResponse(400, { error: '請確認分組操作與輸入內容。' });
      }
    }
    if (action === 'start' || action === 'extend' || action === 'wrap') this.archiveBreakout(room);
    this.publishBreakouts(room);
    return jsonResponse(200, {});
  }

  async endClass(room) {
    if (room.lesson.closing) return;
    if (room.lesson.poll?.open) {
      room.lesson.poll.open = false;
      this.archivePoll(room);
    }
    if (room.lesson.wordCloud?.open) {
      room.lesson.wordCloud.open = false;
      this.archiveWordCloud(room);
    }
    if (room.lesson.breakout) {
      room.lesson.breakout.endedAt = Date.now();
      this.archiveBreakout(room);
    }
    room.lesson.closing = true;
    room.lesson.ended = true;
    clearTimeout(room.lesson.timeout);
    clearTimeout(room.lesson.breakout?.timer);
    clearTimeout(room.rosterTimer);
    this.endedClasses.set(room.id, room.lesson.title);
    setTimeout(() => this.endedClasses.delete(room.id), CLASS_TTL)?.unref?.();
    this.rooms.delete(room.id);
    if (this.fixedClass === room) this.fixedClass = undefined;
    for (const member of [...room.members]) {
      this.send(member, { type: 'classroom-ended', title: room.lesson.title });
      this.remove(member);
    }
    this.disposeClassroomMedia(room.lesson.mainMedia);
    for (const group of room.lesson.breakout?.groups ?? []) this.disposeClassroomMedia(group);
  }

  handleWordCloud(member, data) {
    const { room, identity } = member;
    const { lesson } = room;
    const cloud = lesson.wordCloud;
    if (data.action === 'submit') {
      if (identity.teacher) return jsonResponse(403, { error: '請由學生送出關鍵詞。' });
      if (!cloud || data.cloud !== cloud.id) return jsonResponse(409, { error: '這一題文字雲已更新。' });
      if (cloud.submissions.has(identity)) return jsonResponse(200, this.classroomSnapshot(member));
      if (!cloud.open) return jsonResponse(409, { error: '已停止收集關鍵詞。' });
      const word = typeof data.word === 'string' ? data.word.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
      if (!word || word.length > 24 || /[\p{Cc}\p{Cf}]/u.test(word)) {
        return jsonResponse(400, { error: '請輸入 1 到 24 字的關鍵詞。' });
      }
      const key = word.toLowerCase();
      const previous = cloud.words.get(key);
      cloud.words.set(key, { text: previous?.text ?? word, count: (previous?.count ?? 0) + 1 });
      cloud.submissions.add(identity);
    } else {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以操作。' });
      if (data.action === 'publish') {
        const error = this.activityPublicationError(lesson);
        if (error) return jsonResponse(409, { error });
        const question = typeof data.question === 'string' ? data.question.trim() : '';
        if (!question || question.length > 240) return jsonResponse(400, { error: '請輸入 1 到 240 字的題目。' });
        lesson.wordCloud = { id: crypto.randomUUID(), question, open: true, words: new Map(), submissions: new Set() };
        lesson.activityResult = null;
      } else if (data.action === 'close' && cloud?.open && data.cloud === cloud.id) {
        cloud.open = false;
        cloud.participants = this.activityAttendance(room, cloud.submissions);
        this.presentActivityResult(lesson, 'cloud', cloud.id);
      } else {
        return jsonResponse(409, { error: '目前沒有可結束的文字雲。' });
      }
    }
    this.archiveWordCloud(room);
    lesson.version++;
    if (data.action === 'submit') {
      const teachers = [...room.members].filter(person => person.identity.teacher);
      this.updateClassroom(room, teachers);
    } else this.updateClassroom(room);
    return jsonResponse(200, this.classroomSnapshot(member));
  }

  handleShortAnswer(member, data) {
    const { room, identity } = member;
    const { lesson } = room;
    const sa = lesson.shortAnswer;
    if (data.action === 'submit') {
      if (identity.teacher) return jsonResponse(403, { error: '請由學生送出簡答內容。' });
      if (!sa || data.shortAnswer !== sa.id) return jsonResponse(409, { error: '這一題簡答題已更新。' });
      if (sa.submissions.has(identity)) return jsonResponse(200, this.classroomSnapshot(member));
      if (!sa.open) return jsonResponse(409, { error: '已停止收集簡答。' });
      const text = typeof data.text === 'string'
        ? data.text.replace(/\r\n?/g, '\n').trim()
        : '';
      if (!text || text.length > 200 || /[\p{Cc}\p{Cf}]/u.test(text.replaceAll('\n', ' '))) {
        return jsonResponse(400, { error: '請輸入 1 到 200 字的回答內容。' });
      }
      sa.submissions.add(identity);
      sa.answers.push({ id: crypto.randomUUID(), text, at: Date.now() });
    } else {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以操作。' });
      if (data.action === 'publish') {
        const error = this.activityPublicationError(lesson);
        if (error) return jsonResponse(409, { error });
        const question = typeof data.question === 'string' ? data.question.trim() : '';
        if (!question || question.length > 240) return jsonResponse(400, { error: '請輸入 1 到 240 字的題目。' });
        lesson.shortAnswer = { id: crypto.randomUUID(), question, open: true, answers: [], submissions: new Set() };
        lesson.activityResult = null;
      } else if (data.action === 'close' && sa?.open && data.shortAnswer === sa.id) {
        sa.open = false;
        sa.participants = this.activityAttendance(room, sa.submissions);
        this.presentActivityResult(lesson, 'short-answer', sa.id);
      } else {
        return jsonResponse(409, { error: '目前沒有可結束的簡答題。' });
      }
    }
    this.archiveShortAnswer(room);
    lesson.version++;
    if (data.action === 'submit') {
      const teachers = [...room.members].filter(person => person.identity.teacher);
      this.updateClassroom(room, teachers);
    } else this.updateClassroom(room);
    return jsonResponse(200, this.classroomSnapshot(member));
  }

  handleRating(member, data) {
    const { room, identity } = member;
    const { lesson } = room;
    const rt = lesson.rating;
    if (data.action === 'submit') {
      if (identity.teacher) return jsonResponse(403, { error: '請由學生送出評分。' });
      if (!rt || data.rating !== rt.id) return jsonResponse(409, { error: '這一題量表評分已更新。' });
      if (rt.votes.has(identity)) return jsonResponse(200, this.classroomSnapshot(member));
      if (!rt.open) return jsonResponse(409, { error: '已停止收集評分。' });
      if (!Number.isInteger(data.score) || data.score < 1 || data.score > 5) {
        return jsonResponse(400, { error: '請選擇 1 到 5 分。' });
      }
      rt.votes.set(identity, data.score);
      rt.counts[data.score - 1]++;
    } else {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以操作。' });
      if (data.action === 'publish') {
        const error = this.activityPublicationError(lesson);
        if (error) return jsonResponse(409, { error });
        const question = typeof data.question === 'string' ? data.question.trim() : '';
        const lowLabel = typeof data.lowLabel === 'string' ? data.lowLabel.trim() : '';
        const highLabel = typeof data.highLabel === 'string' ? data.highLabel.trim() : '';
        if (!question || question.length > 240 || lowLabel.length > 30 || highLabel.length > 30) {
          return jsonResponse(400, { error: '請輸入 1 到 240 字的題目，兩端標籤各最多 30 字。' });
        }
        lesson.rating = {
          id: crypto.randomUUID(),
          question,
          lowLabel,
          highLabel,
          open: true,
          counts: [0, 0, 0, 0, 0],
          votes: new Map(),
        };
        lesson.activityResult = null;
      } else if (data.action === 'close' && rt?.open && data.rating === rt.id) {
        rt.open = false;
        rt.participants = this.activityAttendance(room, rt.votes.keys());
        this.presentActivityResult(lesson, 'rating', rt.id);
      } else {
        return jsonResponse(409, { error: '目前沒有可結束的量表評分。' });
      }
    }
    this.archiveRating(room);
    lesson.version++;
    if (data.action === 'submit') {
      const teachers = [...room.members].filter(person => person.identity.teacher);
      this.updateClassroom(room, teachers);
    } else this.updateClassroom(room);
    return jsonResponse(200, this.classroomSnapshot(member));
  }

  async scheduleAttachmentCleanup() {
    const next = this.sql.exec('SELECT MIN(cleanup_at) AS next FROM chat_attachments').toArray()[0]?.next;
    if (next == null) return;
    const at = Math.max(next, Date.now() + 1000);
    const scheduled = await this.ctx.storage.getAlarm();
    if (scheduled == null || scheduled > at) await this.ctx.storage.setAlarm(at);
  }

  async alarm() {
    if (!this.env.CHAT_ATTACHMENTS) return;
    const due = this.sql.exec('SELECT * FROM chat_attachments WHERE cleanup_at <= ? ORDER BY cleanup_at LIMIT 100', Date.now()).toArray();
    for (const row of due) {
      if (this.attachmentUploads.has(row.id)) {
        this.sql.exec('UPDATE chat_attachments SET cleanup_at = ? WHERE id = ?', Date.now() + 60000, row.id);
        continue;
      }
      this.attachmentUploads.add(row.id);
      try {
        await this.env.CHAT_ATTACHMENTS.delete(attachmentKey(row.room, row.id));
        const current = getAttachment(this.sql, row.id);
        if (!current) continue;
        if (current.status === 'pending' || current.status === 'purging') {
          this.sql.exec('DELETE FROM chat_attachments WHERE id = ?', row.id);
        } else {
          this.sql.exec('UPDATE chat_attachments SET status = ?, cleanup_at = NULL WHERE id = ?',
            current.status === 'removed' ? 'removed' : 'expired', row.id);
        }
      } catch (error) {
        console.error('Classroom attachment cleanup failed', error);
        this.sql.exec('UPDATE chat_attachments SET cleanup_at = ? WHERE id = ?', Date.now() + 60000, row.id);
      } finally {
        this.attachmentUploads.delete(row.id);
      }
    }
    await this.scheduleAttachmentCleanup();
  }

  async uploadAttachment(request, fixed) {
    if (!this.env.CHAT_ATTACHMENTS) return jsonResponse(503, { error: '這個教室尚未開放附件。' });
    const token = request.headers.get('X-Classroom-Token');
    const member = this.members.get(token);
    const lesson = member?.room.lesson;
    if (!lesson || lesson.closing || (fixed && !lesson.fixed) || member.mediaRoom !== lesson.mainMedia) {
      return jsonResponse(403, { error: '請在主教室上傳附件。' });
    }
    const { room, identity } = member;
    if (!identity.teacher && !lesson.studentAttachments) return jsonResponse(403, { error: '教師尚未開放學生上傳附件。' });
    const canSend = () => !request.signal.aborted && this.members.get(token) === member && !lesson.closing &&
      member.mediaRoom === lesson.mainMedia && (identity.teacher || lesson.studentAttachments);
    const roomChanged = () => jsonResponse(409, { error: '課堂狀態已變更。附件尚未送出。' });
    let data;
    try {
      data = JSON.parse(decodeURIComponent(request.headers.get('X-Chat-Message') ?? ''));
    } catch {
      return jsonResponse(400, { error: '附件資料格式有誤。' });
    }
    if (typeof data?.id !== 'string' || !attachmentIdPattern.test(data.id)) return jsonResponse(400, { error: '無效的留言。' });
    const { id, size } = data;
    const filename = typeof data.filename === 'string' ? data.filename.trim() : '';
    if (!filename || filename.length > 180 || /[\/\\\p{Cc}\p{Cf}]/u.test(filename)) {
      return jsonResponse(400, { error: '請確認附件檔名。' });
    }
    if (!Number.isInteger(size) || size < 1 || size > attachmentLimit) return jsonResponse(413, { error: '附件必須介於 1 位元組與 10 MB。' });
    if (data.announcement && !identity.teacher) return jsonResponse(403, { error: '只有開課教師可以發送公告。' });
    if (typeof data.text !== 'string' || data.text.trim().length > 500) return jsonResponse(400, { error: '留言最多 500 字。' });
    const owner = identity.attachmentOwner ??= crypto.randomUUID();
    const previous = getAttachment(this.sql, id);
    if (previous && (previous.room !== room.id || previous.owner !== owner || previous.filename !== filename || previous.size !== size)) {
      return jsonResponse(409, { error: '這筆附件已存在，請重新選擇檔案。' });
    }
    if (previous && previous.status !== 'pending') return jsonResponse(200, this.classroomSnapshot(member));
    if (this.sql.exec('SELECT id FROM chat_messages WHERE id = ?', id).toArray().length) {
      return jsonResponse(409, { error: '這筆留言已存在。' });
    }
    if (identity.attachmentUploading || this.attachmentUploads.size >= 3 || this.attachmentUploads.has(id)) {
      return jsonResponse(429, { error: '附件正在上傳，請稍候再試。' });
    }
    identity.attachmentUploading = true;
    this.attachmentUploads.add(id);
    try {
      const bytes = await readAttachmentBytes(request, size);
      const mime = bytes && recognizeAttachment(filename, bytes);
      if (!mime) return jsonResponse(415, { error: '請上傳支援的圖片、PDF 或 Office 文件，並確認檔案完整。' });
      if (!canSend()) return roomChanged();
      const now = Date.now();
      const charge = this.sql.exec('SELECT COALESCE(SUM(size), 0) AS total FROM chat_attachments WHERE room = ?', room.id).toArray()[0].total;
      if (!previous && charge + size > classroomAttachmentLimit) return jsonResponse(413, { error: '這堂課的附件已達 200 MB 上限。' });
      if (!previous) {
        this.sql.exec(`INSERT INTO chat_attachments (id, room, owner, filename, mime, size, status, expires_at, cleanup_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`, id, room.id, owner, filename, mime, size, now + attachmentRetention, now + uploadWindow);
      } else if (mime !== previous.mime) {
        return jsonResponse(415, { error: '重試時請選擇原先的檔案。' });
      }
      await this.scheduleAttachmentCleanup();
      if (!canSend()) return roomChanged();
      const stored = await this.env.CHAT_ATTACHMENTS.put(attachmentKey(room.id, id), bytes);
      if (!stored) return jsonResponse(503, { error: '附件暫時無法儲存，請重試。' });
      if (!canSend()) return roomChanged();
      const row = getAttachment(this.sql, id);
      const attachment = publicAttachment({ ...row, status: 'ready' });
      return await this.handleClassroom('/class-chat', member, data, attachment);
    } catch (error) {
      console.error('Classroom attachment upload failed', error);
      return jsonResponse(503, { error: '附件暫時無法上傳，請重試。' });
    } finally {
      identity.attachmentUploading = false;
      this.attachmentUploads.delete(id);
    }
  }

  async authorizedHistoryAdmin(data, fixed) {
    if (!fixed || !this.env.MEETING_FIXED_TEACHER_CODE || !data?.historyToken) return false;
    return verifyHistoryToken(this.env.MEETING_FIXED_TEACHER_CODE, data.historyToken);
  }

  async listArchives(data, fixed) {
    const secret = this.env.MEETING_FIXED_TEACHER_CODE;
    if (!fixed || !secret) {
      return jsonResponse(403, { error: '此教室未啟用教師密碼查詢全部紀錄。' });
    }
    let historyToken = null;
    if (typeof data.historyToken === 'string' && await verifyHistoryToken(secret, data.historyToken)) {
      historyToken = data.historyToken;
    } else if (typeof data.teacherCode === 'string' && await timingSafeEqualStrings(secret, data.teacherCode)) {
      historyToken = await issueHistoryToken(secret);
    } else {
      return jsonResponse(403, { error: '請輸入正確的教師開課密碼。' });
    }
    const lessons = listChatArchives(this.sql).map(item => ({
      ...item,
      active: Boolean(this.rooms.get(item.room)?.lesson),
    }));
    return jsonResponse(200, { historyToken, lessons });
  }

  async accessAttachment(data, fixed, withdraw = false) {
    if (!this.env.CHAT_ATTACHMENTS) return jsonResponse(503, { error: '附件服務尚未開放。' });
    const row = getAttachment(this.sql, data.id);
    const member = this.members.get(data.token);
    const live = member && member.room.id === row?.room && member.room.lesson && !member.room.lesson.closing &&
      (!fixed || member.room.lesson.fixed);
    const admin = row && row.room === data.room && await this.authorizedHistoryAdmin(data, fixed);
    const archive = row && row.room === data.room && (admin
      ? chatArchiveInfo(this.sql, data.room)
      : await authorizedArchive(this.sql, data.room, data.resume));
    if (!row || row.status === 'pending' || row.status === 'purging' ||
        ((!archive || archive.trashedAt) && (!live || (withdraw && !member.identity.teacher)))) {
      return jsonResponse(403, { error: '無法存取這個附件。' });
    }
    if (withdraw) {
      if (row.status === 'ready' && row.expires_at > Date.now()) {
        this.sql.exec("UPDATE chat_attachments SET status = 'removed', cleanup_at = ? WHERE id = ?", Date.now(), row.id);
        const attachment = publicAttachment({ ...row, status: 'removed' });
        const room = this.rooms.get(row.room);
        const message = room?.lesson.messages.find(message => message.id === row.id);
        if (message) message.attachment = attachment;
        if (room?.lesson.pinnedAnnouncement?.id === row.id) {
          room.lesson.pinnedAnnouncement = { ...room.lesson.pinnedAnnouncement, attachment };
        }
        for (const recipient of room?.members ?? []) this.send(recipient, { type: 'class-chat-attachment', attachment });
        await this.scheduleAttachmentCleanup();
        return jsonResponse(200, attachment);
      }
      return jsonResponse(200, publicAttachment(row));
    }
    if (publicAttachment(row).status !== 'ready') return jsonResponse(410, { error: '附件已撤下或到期。' });
    const object = await this.env.CHAT_ATTACHMENTS.get(attachmentKey(row.room, row.id));
    const current = getAttachment(this.sql, row.id);
    if (!object || !current || publicAttachment(current).status !== 'ready' ||
        (!live && chatArchiveInfo(this.sql, row.room)?.trashedAt)) {
      return jsonResponse(410, { error: '附件已撤下或到期。' });
    }
    return new Response(object.body, { headers: {
      'Content-Type': row.mime,
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(row.filename).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16)),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
    } });
  }

  async manageArchive(data, fixed = false) {
    const { room, resume, action } = data;
    if (!['trash', 'restore', 'purge'].includes(action)) return jsonResponse(400, { error: '無效的課堂紀錄操作。' });
    const admin = await this.authorizedHistoryAdmin(data, fixed);
    const archive = admin ? chatArchiveInfo(this.sql, room) : await authorizedArchive(this.sql, room, resume);
    if (!archive) return jsonResponse(403, { error: '只有開課教師可以管理課堂紀錄。' });
    if (this.rooms.get(room)?.lesson) return jsonResponse(409, { error: '請先結束課堂，再管理這筆紀錄。' });
    if (action === 'trash') {
      const trashedAt = archive.trashedAt ?? Date.now();
      this.sql.exec('INSERT OR IGNORE INTO classroom_archive_trash (room, trashed_at) VALUES (?, ?)', room, trashedAt);
      return jsonResponse(200, { trashedAt });
    }
    if (action === 'restore') {
      this.sql.exec('DELETE FROM classroom_archive_trash WHERE room = ?', room);
      return jsonResponse(200, { trashedAt: null });
    }
    if (!archive.trashedAt || data.confirm !== true) {
      return jsonResponse(409, { error: '請在垃圾桶確認要永久刪除這堂課。' });
    }
    const files = this.sql.exec('SELECT id FROM chat_attachments WHERE room = ? AND cleanup_at IS NOT NULL LIMIT 1', room).toArray();
    if (files.length && !this.env.CHAT_ATTACHMENTS) return jsonResponse(503, { error: '附件儲存暫時無法使用，請稍後再試。' });
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM chat_attachments WHERE room = ? AND cleanup_at IS NULL', room);
      this.sql.exec(`UPDATE chat_attachments SET status = 'purging', cleanup_at = ?, owner = '',
        filename = '', mime = '', size = 0, expires_at = 0 WHERE room = ?`, Date.now(), room);
      this.sql.exec('DELETE FROM chat_messages WHERE room = ?', room);
      this.sql.exec('DELETE FROM class_captions WHERE room = ?', room);
      this.sql.exec('DELETE FROM classroom_activities WHERE room = ?', room);
      this.sql.exec('DELETE FROM classroom_archive_trash WHERE room = ?', room);
      this.sql.exec('DELETE FROM chat_archives WHERE room = ?', room);
    });
    this.endedClasses.delete(room);
    if (files.length) await this.scheduleAttachmentCleanup();
    return jsonResponse(200, { deleted: true });
  }

  broadcastCaption(mediaRoom, payload) {
    if (!mediaRoom || !this.classroomMediaRooms.has(mediaRoom)) return;
    for (const recipient of mediaRoom.members) {
      if (payload.clear) {
        recipient.events = recipient.events.filter(event => event.type !== 'caption');
      } else {
        recipient.events = recipient.events.filter(event => event.type !== 'caption' || event.id !== payload.id);
        const queued = recipient.events.filter(event => event.type === 'caption');
        if (queued.length >= 20) recipient.events.splice(recipient.events.indexOf(queued[0]), 1);
      }
      this.send(recipient, { ...payload, mediaEpoch: recipient.mediaEpoch });
    }
  }

  async translateCaptionPreview(lesson, mediaRoom, meta, fragment, isCurrent, publish) {
    const now = Date.now();
    if (isFillerCaption(fragment) || typeof this.env.GEMINI_API_KEY !== 'string' || !this.env.GEMINI_API_KEY.trim() ||
        lesson.captionInFlight || lesson.captionPreviewPending ||
        now < (lesson.captionBackoffUntil ?? 0) || now < (lesson.captionPreviewBackoffUntil ?? 0) ||
        now - (lesson.captionPreviewStartedAt ?? -Infinity) < CAPTION_PREVIEW_INTERVAL_MS) return;
    const selected = new Set([...mediaRoom.members].map(member => member.captionLanguage));
    const languages = CAPTION_LANGUAGES.filter(code => code !== 'zh' && selected.has(code));
    if (!languages.length) return;
    const newLanguage = languages.some(code => !meta.previewLanguages?.includes(code));
    if (!newLanguage && meta.previewFragment && fragment.startsWith(meta.previewFragment) &&
        fragment.length < meta.previewFragment.length + 8) return;

    meta.previewFragment = fragment;
    meta.previewLanguages = languages;
    lesson.captionPreviewStartedAt = now;
    lesson.captionPreviewPending = true;
    try {
      const result = await this.refineCaption(this.env, {
        lessonTitle: lesson.title,
        recentContext: lesson.recentCaptions.slice(-1).map(entry => entry.text),
        rawText: fragment,
        languages,
        preferredModel: lesson.captionModel,
        preview: true,
      });
      if (result?.rateLimited) lesson.captionPreviewBackoffUntil = Date.now() + 15000;
      if (!result || result.fallback || meta.finalSent || !isCurrent() || !meta.interimText.startsWith(fragment)) return;
      const translations = Object.fromEntries(languages.filter(code => result.texts?.[code])
        .map(code => [code, result.texts[code]]));
      if (!Object.keys(translations).length) return;
      if (result.model) lesson.captionModel = result.model;
      meta.previewTexts = { ...meta.previewTexts, ...translations };
      publish();
    } catch { /* Original captions and the final translation continue independently. */ }
    finally { lesson.captionPreviewPending = false; }
  }

  async handleCaption(member, data) {
    const { room, identity, mediaRoom } = member;
    const { lesson } = room;
    const kind = data.kind;
    if (kind === 'language') {
      if (data.language !== 'off' && !CAPTION_LANGUAGES.includes(data.language)) {
        return jsonResponse(400, { error: '無效的字幕語言。' });
      }
      member.captionLanguage = data.language;
      return jsonResponse(200, { ok: true });
    }
    if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以發送即時字幕。' });
    if (!['interim', 'final', 'clear'].includes(kind)) {
      return jsonResponse(400, { error: '無效的字幕操作。' });
    }
    if (kind === 'clear') {
      mediaRoom.captionGeneration = (mediaRoom.captionGeneration ?? 0) + 1;
      this.broadcastCaption(mediaRoom, { type: 'caption', clear: true });
      return jsonResponse(200, { ok: true });
    }
    if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id)) {
      return jsonResponse(400, { error: '無效的字幕識別碼。' });
    }
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 500) {
      return jsonResponse(400, { error: '請輸入 1 到 500 字的字幕內容。' });
    }
    const languages = normalizeCaptionLanguages(data.languages);
    lesson.captionSeq ??= 0;
    lesson.captionMeta ??= new Map();
    lesson.recentCaptions ??= [];
    lesson.captionInFlight ??= 0;

    const now = Date.now();
    const generation = mediaRoom.captionGeneration ?? 0;
    const epoch = member.mediaEpoch;
    const isCurrent = () => !lesson.closing && this.members.get(member.token) === member &&
      member.mediaEpoch === epoch && (mediaRoom.captionGeneration ?? 0) === generation;
    let meta = lesson.captionMeta.get(data.id);
    if (!meta) {
      meta = { seq: ++lesson.captionSeq, startedAt: now, at: new Date(now).toISOString(), finalSent: false, mediaRoom, generation };
      lesson.captionMeta.set(data.id, meta);
      if (lesson.captionMeta.size > 60) {
        const oldestKey = lesson.captionMeta.keys().next().value;
        lesson.captionMeta.delete(oldestKey);
      }
    }
    if (meta.mediaRoom !== mediaRoom || meta.generation !== generation || meta.finalSent) {
      return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq });
    }

    if (kind === 'interim') {
      if (Number.isSafeInteger(data.update)) {
        if (data.update <= (meta.interimUpdate ?? 0)) return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq });
        meta.interimUpdate = data.update;
      }
      const fragment = captionPreviewFragment(text, meta.interimText);
      meta.interimText = text;
      const publish = () => this.broadcastCaption(mediaRoom, {
        type: 'caption',
        id: data.id,
        seq: meta.seq,
        revision: 0,
        speaker: identity.name,
        interim: true,
        preview: Boolean(meta.previewTexts),
        texts: { zh: meta.interimText, ...meta.previewTexts },
        at: meta.at,
      });
      publish();
      await this.translateCaptionPreview(lesson, mediaRoom, meta, fragment, isCurrent, publish);
      return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq });
    }

    meta.finalSent = true;
    const contextBefore = lesson.recentCaptions.slice(-2);
    const contextEntry = { id: data.id, text };
    lesson.recentCaptions.push(contextEntry);
    if (lesson.recentCaptions.length > 4) lesson.recentCaptions.shift();

    const initialTexts = { zh: text };
    saveCaption(this.sql, room.id, {
      id: data.id,
      speaker: identity.name,
      rawText: text,
      texts: initialTexts,
      startedAt: meta.startedAt,
      at: meta.at,
    });
    this.broadcastCaption(mediaRoom, {
      type: 'caption',
      id: data.id,
      seq: meta.seq,
      revision: 1,
      speaker: identity.name,
      interim: false,
      preview: Boolean(meta.previewTexts),
      refined: false,
      texts: { ...initialTexts, ...meta.previewTexts },
      at: meta.at,
    });

    const hasGeminiKey = Boolean(typeof this.env.GEMINI_API_KEY === 'string' && this.env.GEMINI_API_KEY.trim());
    if (!hasGeminiKey) {
      return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq, refined: false, errorStatus: 'missing-key' });
    }
    if (isFillerCaption(text)) {
      return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq, refined: false, skipped: 'filler' });
    }
    if (lesson.captionInFlight >= 2 || now < (lesson.captionBackoffUntil ?? 0)) {
      return jsonResponse(200, { ok: true, id: data.id, seq: meta.seq, refined: false, skipped: 'busy' });
    }

    lesson.captionInFlight++;
    let result;
    try {
      result = await this.refineCaption(this.env, {
        lessonTitle: lesson.title,
        recentContext: contextBefore.map(entry => entry.text),
        rawText: text,
        languages,
        preferredModel: lesson.captionModel,
      });
      if (result?.rateLimited) {
        lesson.captionBackoffUntil = Date.now() + 15000;
        if (isCurrent()) {
          this.send(member, { type: 'caption-warning', message: 'Gemini 翻譯達到頻率上限（HTTP 429），暫時保留可用字幕。' });
        }
      } else if (!result || result.fallback || !result.texts) {
        if (isCurrent() && result?.errorStatus) {
          this.send(member, {
            type: 'caption-warning',
            message: `Gemini 翻譯失敗（${result.errorStatus}${result.errorDetail ? '：' + result.errorDetail : ''}），暫時保留可用字幕。`,
          });
        }
      } else {
        if (result.model) lesson.captionModel = result.model;
        if (result.texts.zh) contextEntry.text = result.texts.zh;
        if (chatArchiveInfo(this.sql, room.id)) {
          saveCaption(this.sql, room.id, {
            id: data.id,
            speaker: identity.name,
            rawText: text,
            texts: result.texts,
            startedAt: meta.startedAt,
            at: meta.at,
          });
        }
        if (isCurrent()) {
          this.broadcastCaption(mediaRoom, {
            type: 'caption',
            id: data.id,
            seq: meta.seq,
            revision: 2,
            speaker: identity.name,
            interim: false,
            refined: true,
            texts: result.texts,
            at: meta.at,
          });
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'unknown-error';
      result = { fallback: true, errorStatus: 'exception', errorDetail: detail };
      if (isCurrent()) {
        this.send(member, { type: 'caption-warning', message: `Gemini 翻譯例外（${detail}），暫時保留可用字幕。` });
      }
    } finally {
      lesson.captionInFlight = Math.max(0, (lesson.captionInFlight ?? 1) - 1);
    }

    return jsonResponse(200, {
      ok: true,
      id: data.id,
      seq: meta.seq,
      refined: Boolean(result && !result.fallback),
      model: result?.model ?? null,
      errorStatus: result?.errorStatus ?? null,
      errorDetail: result?.errorDetail ?? null,
    });
  }

  async handleClassroom(path, member, data, attachment) {
    const { room, identity } = member;
    const lesson = room.lesson;
    if (!lesson || lesson.closing) return jsonResponse(410, { error: '課堂已結束。' });
    if (path === '/class-breakout') return this.handleBreakout(member, data);
    if (path === '/class-caption') return this.handleCaption(member, data);
    if (member.mediaRoom !== lesson.mainMedia && path !== '/class-end') {
      return jsonResponse(409, { error: '請回主教室使用這項功能。' });
    }
    if (path === '/class-interact') return this.handleInteract(member, data);
    if (path === '/class-chat') {
      if (data.action === 'student-attachments') {
        if (!identity.teacher || !this.env.CHAT_ATTACHMENTS) return jsonResponse(403, { error: '只有開課教師可以設定附件。' });
        lesson.studentAttachments = data.allowed === true;
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (data.action === 'unpin') {
        if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以管理教師公告。' });
        lesson.pinnedAnnouncement = null;
        lesson.version++;
        this.updateClassroom(room);
        return jsonResponse(200, this.classroomSnapshot(member));
      }
      if (data.action !== undefined) {
        return jsonResponse(400, { error: '不支援這個聊天室操作。' });
      }
      const announcement = data.announcement === true;
      if (announcement && !identity.teacher) {
        return jsonResponse(403, { error: '只有開課教師可以發送公告。' });
      }
      const text = typeof data.text === 'string' ? data.text.trim() : '';
      if ((!text && !attachment) || text.length > 500) return jsonResponse(400, { error: '請輸入 1 到 500 字的留言，或選擇附件。' });
      const previous = lesson.messages.find(message => message.id === data.id);
      if (previous) return jsonResponse(200, announcement ? this.classroomSnapshot(member) : {});
      if (typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.id)) {
        return jsonResponse(400, { error: '無效的留言。' });
      }
      if (!attachment && this.attachmentUploads.has(data.id)) return jsonResponse(409, { error: '附件仍在上傳。' });
      const now = Date.now();
      if (now - (identity.lastChat ?? 0) < 400) return jsonResponse(429, { error: '請稍候再送出留言。' });
      identity.lastChat = now;
      const message = {
        id: data.id,
        name: identity.name,
        teacher: identity.teacher,
        text,
        at: new Date(now).toISOString(),
        ...(announcement ? { announcement: true } : {}),
        ...(attachment ? { attachment } : {}),
      };
      if (attachment) {
        this.ctx.storage.transactionSync(() => {
          appendChat(this.sql, room.id, message);
          this.sql.exec("UPDATE chat_attachments SET status = 'ready', cleanup_at = expires_at WHERE id = ?", data.id);
        });
      } else {
        appendChat(this.sql, room.id, message);
      }
      lesson.messages.push(message);
      if (lesson.messages.length > CHAT_LIMIT) lesson.messages.shift();
      for (const recipient of room.members) {
        const queued = recipient.events.filter(event => event.type === 'class-chat');
        if (queued.length >= CHAT_LIMIT) recipient.events.splice(recipient.events.indexOf(queued[0]), 1);
        this.send(recipient, { type: 'class-chat', message });
      }
      if (announcement) {
        lesson.pinnedAnnouncement = {
          id: message.id,
          name: message.name,
          text: message.text,
          at: message.at,
          ...(attachment ? { attachment } : {}),
        };
        lesson.version++;
        this.updateClassroom(room);
      }
      return jsonResponse(200, announcement || attachment ? this.classroomSnapshot(member) : {});
    }
    if (path === '/class-vote') {
      if (identity.teacher) return jsonResponse(403, { error: '只有學生可以投票。' });
      const poll = lesson.poll;
      if (!poll || data.poll !== poll.id) return jsonResponse(409, { error: '這份調查已更新。' });
      if (poll.votes.has(identity)) return jsonResponse(200, this.classroomSnapshot(member));
      if (!poll.open) return jsonResponse(409, { error: '調查已結束。' });
      if (!Number.isInteger(data.choice) || data.choice < 0 || data.choice >= poll.options.length) {
        return jsonResponse(400, { error: '請選擇一個投票選項。' });
      }
      poll.votes.set(identity, data.choice);
      poll.counts[data.choice]++;
      this.archivePoll(room);
      lesson.version++;
      const teacher = [...room.members].find(person => person.identity.teacher);
      if (teacher) this.updateClassroom(room, [teacher]);
      return jsonResponse(200, this.classroomSnapshot(member));
    }
    if (path === '/class-poll' && data.action === 'show-result') {
      if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以公布結果。' });
      const error = this.activityPublicationError(lesson);
      if (error) return jsonResponse(409, { error });
      const kindMap = {
        'word-cloud': ['cloud', lesson.wordCloud],
        'short-answer': ['short-answer', lesson.shortAnswer],
        rating: ['rating', lesson.rating],
      };
      const [kind, activity] = kindMap[data.activity] ?? ['poll', lesson.poll];
      if (!activity || activity.id !== data.id) return jsonResponse(409, { error: '活動結果已更新。' });
      this.presentActivityResult(lesson, kind, activity.id);
      lesson.version++;
      this.updateClassroom(room);
      return jsonResponse(200, this.classroomSnapshot(member));
    }
    if (path === '/class-poll' && data.activity === 'word-cloud') {
      return this.handleWordCloud(member, data);
    }
    if (path === '/class-poll' && data.activity === 'short-answer') {
      return this.handleShortAnswer(member, data);
    }
    if (path === '/class-poll' && data.activity === 'rating') {
      return this.handleRating(member, data);
    }
    if (!identity.teacher) return jsonResponse(403, { error: '只有開課教師可以操作。' });
    if (path === '/class-end') {
      await this.endClass(room);
      return jsonResponse(200, { title: lesson.title });
    }
    if (data.action === 'publish') {
      const error = this.activityPublicationError(lesson);
      if (error) return jsonResponse(409, { error });
      const question = typeof data.question === 'string' ? data.question.trim() : '';
      const options = Array.isArray(data.options) ? data.options.map(text =>
        typeof text === 'string' ? text.trim() : '') : [];
      if (!question || question.length > 240 || options.length < 2 || options.length > 6 ||
          options.some(text => !text || text.length > 80) || new Set(options).size !== options.length) {
        return jsonResponse(400, { error: '請輸入題目與 2 到 6 個不同的選項，每個選項最多 80 字。' });
      }
      lesson.poll = { id: crypto.randomUUID(), question, options, open: true, counts: options.map(() => 0), votes: new Map() };
      lesson.activityResult = null;
    } else if (data.action === 'close' && lesson.poll?.open && data.poll === lesson.poll.id) {
      lesson.poll.open = false;
      lesson.poll.participants = this.activityAttendance(room, lesson.poll.votes.keys());
      this.presentActivityResult(lesson, 'poll', lesson.poll.id);
    } else {
      return jsonResponse(409, { error: '目前沒有可結束的調查。' });
    }
    this.archivePoll(room);
    lesson.version++;
    this.updateClassroom(room);
    return jsonResponse(200, this.classroomSnapshot(member));
  }

  async handleGroup(path, member, data) {
    const room = member.mediaRoom ?? member.room;
    const id = member.mediaId ?? member.id;
    const epoch = member.mediaEpoch;
    const current = () => this.members.get(member.token) === member && member.mediaEpoch === epoch;
    if (epoch !== undefined && data.mediaEpoch !== epoch) {
      return jsonResponse(409, { error: '已切換教室，請重新連線。' });
    }
    if (path === '/media-state' && data.action === 'hand') {
      if (!member.identity || typeof data.raised !== 'boolean') return jsonResponse(400, { error: '無效的舉手操作。' });
      let target = member;
      if (data.target !== undefined) {
        if (data.raised || room.host !== id || !member.identity.teacher) {
          return jsonResponse(403, { error: '只有在場的開課教師可以替其他人放下手。' });
        }
        target = [...room.members].find(person => person.mediaId === data.target);
        if (!target) return jsonResponse(404, { error: '這位參與者已離開。' });
      }
      target.handRaisedAt = data.raised ? target.handRaisedAt ?? Date.now() : null;
      this.publishRoster(room);
      return jsonResponse(200, {});
    }
    if (path === '/media-state' && data.action === 'reaction') {
      if (!member.identity || !reactions.has(data.reaction)) return jsonResponse(400, { error: '無效的表情。' });
      const now = Date.now();
      if (now - (member.identity.lastReaction ?? 0) < 1000) return jsonResponse(429, { error: '請稍候再送出表情。' });
      member.identity.lastReaction = now;
      for (const recipient of room.members) {
        if (!recipient.active) continue;
        recipient.events = recipient.events.filter(event =>
          event.type !== 'reaction' || (event.peer !== id && now - event.at < 3000));
        this.send(recipient, {
          type: 'reaction', peer: id, name: member.name, reaction: data.reaction,
          mediaEpoch: recipient.mediaEpoch, at: now,
        });
      }
      return jsonResponse(200, {});
    }
    if (path === '/media-state') {
      if (member.moderated && data.mic === true && data.micIntent === true && !member.moderating) {
        member.moderated = false;
      }
      member.mic = data.mic === true && !member.moderated && !member.moderating;
      member.camera = data.camera === true;
      member.sharing = data.sharing === true;
      this.publishRoster(room);
      return jsonResponse(200, {});
    }
    if (path === '/moderate') {
      if (room.host !== id) return jsonResponse(403, { error: '只有主持人可以靜音其他參與者。' });
      const target = [...room.members].find(other => (other.mediaId ?? other.id) === data.target && other !== member);
      if (!target) return jsonResponse(404, { error: '這位參與者已離開。' });
      if (target.mic && !target.moderating) {
        target.moderated = true;
        target.mic = false;
        this.send(target, { type: 'moderator-muted', mediaEpoch: target.mediaEpoch });
        this.publishRoster(room);
      }
      return jsonResponse(200, {});
    }
    if (path === '/media' && data.kind === 'unsubscribe') {
      member.sfuSubscribe = null;
      return jsonResponse(200, {});
    }
    if (path === '/media' && data.kind === 'subscribe-answer') {
      if (typeof data.sessionId !== 'string' || !data.sessionId ||
          data.answer?.type !== 'answer' || typeof data.answer.sdp !== 'string') {
        return jsonResponse(400, { error: '無效的訂閱回應。' });
      }
      if (member.sfuSubscribe?.sessionId !== data.sessionId) {
        return jsonResponse(409, { error: '訂閱已更新，請重試。' });
      }
      try {
        await this.rt.renegotiateRealtimeSession(this.env, data.sessionId, data.answer);
        if (!current()) return jsonResponse(409, { error: '參與者已離開房間。' });
        return jsonResponse(200, { ok: true });
      } catch {
        return jsonResponse(502, { error: '暫時無法完成影音訂閱協商。' });
      }
    }
    if (path === '/media' && data.kind === 'publish-share') {
      if (data.offer?.type !== 'offer' || typeof data.offer.sdp !== 'string') {
        return jsonResponse(400, { error: '無效的共享畫面發布請求。' });
      }
      const shareMid = typeof data.mid === 'string' && data.mid ? data.mid : '0';
      const audioMid = data.audioMid;
      if (audioMid !== undefined && (typeof audioMid !== 'string' || !audioMid || audioMid === shareMid)) {
        return jsonResponse(400, { error: '無效的教材音訊軌道。' });
      }
      const shareTrack = `${id}-share`;
      const audioTrack = audioMid ? `${id}-share-audio` : null;
      let publication;
      try {
        const sessionId = await this.rt.createRealtimeSession(this.env);
        publication = { sessionId, shareTrack, shareMid, audioTrack, audioMid };
        const tracks = [{ location: 'local', mid: shareMid, trackName: shareTrack }];
        if (audioTrack) tracks.push({ location: 'local', mid: audioMid, trackName: audioTrack });
        const result = await this.rt.publishRealtimeTracks(this.env, sessionId, data.offer, tracks);
        const trackErr = (result.tracks ?? []).find(t => t.errorCode);
        if (trackErr) {
          throw new Error(`Cloudflare Realtime share publish error: ${trackErr.errorCode} ${trackErr.errorDescription ?? ''}`);
        }
        if (!current()) {
          this.closeSharePublication(publication);
          return jsonResponse(409, { error: '參與者已離開房間。' });
        }
        this.closeSharePublication(member.sfuSharePublish);
        member.sfuSharePublish = publication;
        member.sfuShareVersion = (member.sfuShareVersion ?? 0) + 1;
        this.publishRoster(room);
        return jsonResponse(200, { answer: result.sessionDescription, sessionId });
      } catch (error) {
        this.closeSharePublication(publication);
        console.error('publish-share failed:', error?.message ?? error);
        return jsonResponse(502, { error: '暫時無法發送共享畫面至雲端影音伺服器。' });
      }
    }
    if (path === '/media' && data.kind === 'unpublish-share') {
      const oldShare = member.sfuSharePublish;
      member.sfuSharePublish = null;
      this.closeSharePublication(oldShare);
      this.publishRoster(room);
      return jsonResponse(200, { ok: true });
    }
    if (path === '/media' && data.kind === 'unsubscribe-share') {
      member.sfuShareSubscribe = null;
      return jsonResponse(200, {});
    }
    if (path === '/media' && data.kind === 'subscribe-share-answer') {
      if (typeof data.sessionId !== 'string' || !data.sessionId ||
          data.answer?.type !== 'answer' || typeof data.answer.sdp !== 'string') {
        return jsonResponse(400, { error: '無效的共享畫面訂閱回應。' });
      }
      if (member.sfuShareSubscribe?.sessionId !== data.sessionId) {
        return jsonResponse(409, { error: '共享畫面訂閱已更新，請重試。' });
      }
      try {
        await this.rt.renegotiateRealtimeSession(this.env, data.sessionId, data.answer);
        if (!current()) return jsonResponse(409, { error: '參與者已離開房間。' });
        return jsonResponse(200, { ok: true });
      } catch (error) {
        console.error('subscribe-share-answer failed:', error?.message ?? error);
        return jsonResponse(502, { error: '暫時無法完成共享畫面訂閱協商。' });
      }
    }
    if (path === '/media' && data.kind === 'subscribe-share') {
      const peerId = typeof data.peer === 'string' ? data.peer : '';
      const target = [...room.members].find(other => other !== member && (other.mediaId ?? other.id) === peerId && other.sfuSharePublish?.sessionId);
      if (!target) {
        member.sfuShareSubscribe = null;
        return jsonResponse(200, { empty: true });
      }
      try {
        const pub = target.sfuSharePublish;
        const sessionId = await this.rt.createRealtimeSession(this.env);
        const tracks = [{ location: 'remote', sessionId: pub.sessionId, trackName: pub.shareTrack }];
        if (pub.audioTrack) tracks.push({ location: 'remote', sessionId: pub.sessionId, trackName: pub.audioTrack });
        const result = await this.rt.subscribeRealtimeTracks(this.env, sessionId, tracks);
        const trackErr = (result.tracks ?? []).find(t => t.errorCode);
        if (trackErr) {
          throw new Error(`Cloudflare Realtime share subscribe error: ${trackErr.errorCode} ${trackErr.errorDescription ?? ''}`);
        }
        if (!current()) return jsonResponse(409, { error: '參與者已離開房間。' });
        member.sfuShareSubscribe = { sessionId, peer: peerId };
        return jsonResponse(200, {
          sessionId,
          offer: result.sessionDescription,
          peer: peerId,
        });
      } catch (error) {
        console.error('subscribe-share failed:', error?.message ?? error);
        return jsonResponse(502, { error: '暫時無法訂閱共享畫面。' });
      }
    }
    if (path === '/media' && data.kind === 'unpublish') {
      const oldPub = member.sfuPublish;
      member.sfuPublish = null;
      if (oldPub?.sessionId) {
        const mids = [oldPub.audioMid, oldPub.videoMid].filter(Boolean);
        this.rt.closeRealtimeTracks(this.env, oldPub.sessionId, mids, true).catch(() => {});
      }
      this.publishRoster(room);
      return jsonResponse(200, { ok: true });
    }
    if (path === '/media' && data.kind === 'publish') {
      if (data.offer?.type !== 'offer' || typeof data.offer.sdp !== 'string') {
        return jsonResponse(400, { error: '無效的多人影音發布請求。' });
      }
      const hasMids = data.mids !== undefined;
      if (hasMids && (!data.mids || typeof data.mids !== 'object')) {
        return jsonResponse(400, { error: '無效的多人影音軌道設定。' });
      }
      const audioMid = hasMids
        ? (typeof data.mids.audio === 'string' && data.mids.audio ? data.mids.audio : null)
        : '0';
      const videoMid = hasMids
        ? (typeof data.mids.video === 'string' && data.mids.video ? data.mids.video : null)
        : '1';
      if ((!audioMid && !videoMid) || (audioMid && videoMid && audioMid === videoMid)) {
        return jsonResponse(400, { error: '無效的多人影音軌道設定。' });
      }
      const audioTrack = audioMid ? `${id}-audio` : null;
      const videoTrack = videoMid ? `${id}-video` : null;
      let sessionId;
      try {
        sessionId = await this.rt.createRealtimeSession(this.env);
        const tracks = [];
        if (audioMid) tracks.push({ location: 'local', mid: audioMid, trackName: audioTrack });
        if (videoMid) tracks.push({ location: 'local', mid: videoMid, trackName: videoTrack });
        const result = await this.rt.publishRealtimeTracks(this.env, sessionId, data.offer, tracks);
        const trackErr = (result.tracks ?? []).find(track => track.errorCode);
        if (trackErr) {
          throw new Error(`Cloudflare Realtime publish error: ${trackErr.errorCode} ${trackErr.errorDescription ?? ''}`);
        }
        if (!current()) {
          this.rt.closeRealtimeTracks(this.env, sessionId, [audioMid, videoMid].filter(Boolean), true).catch(() => {});
          return jsonResponse(409, { error: '參與者已離開房間。' });
        }
        const oldPub = member.sfuPublish;
        if (oldPub?.sessionId && oldPub.sessionId !== sessionId) {
          const oldMids = [oldPub.audioMid, oldPub.videoMid].filter(Boolean);
          this.rt.closeRealtimeTracks(this.env, oldPub.sessionId, oldMids, true).catch(() => {});
        }
        member.sfuPublish = { sessionId, audioTrack, videoTrack, audioMid, videoMid };
        member.sfuPublishVersion = (member.sfuPublishVersion ?? 0) + 1;
        this.publishRoster(room);
        return jsonResponse(200, { answer: result.sessionDescription, sessionId, pub: member.sfuPublishVersion });
      } catch (error) {
        if (sessionId) {
          this.rt.closeRealtimeTracks(this.env, sessionId, [audioMid, videoMid].filter(Boolean), true).catch(() => {});
        }
        console.error('publish failed:', error?.message ?? error);
        return jsonResponse(502, { error: '暫時無法接通 Cloudflare Realtime 影音伺服器。' });
      }
    }
    if (path === '/media' && data.kind === 'subscribe') {
      const peerById = new Map(
        [...room.members]
          .filter(other => other !== member && other.sfuPublish?.sessionId)
          .map(other => [other.mediaId ?? other.id, other]),
      );
      const selected = list => Array.isArray(list)
        ? [...new Set(list.filter(value => peerById.has(value)))].slice(0, TRACK_LIMIT)
        : [];
      const audioPeers = selected(data.audio);
      const videoPeers = selected(data.video);
      const remoteTracks = [];
      const metaByTrackName = new Map();
      for (const peerId of audioPeers) {
        const pub = peerById.get(peerId).sfuPublish;
        if (!pub.audioTrack) continue;
        remoteTracks.push({ location: 'remote', sessionId: pub.sessionId, trackName: pub.audioTrack });
        metaByTrackName.set(pub.audioTrack, { peer: peerId, kind: 'audio' });
      }
      for (const peerId of videoPeers) {
        const pub = peerById.get(peerId).sfuPublish;
        if (!pub.videoTrack) continue;
        remoteTracks.push({ location: 'remote', sessionId: pub.sessionId, trackName: pub.videoTrack });
        metaByTrackName.set(pub.videoTrack, { peer: peerId, kind: 'video' });
      }
      if (!remoteTracks.length) {
        member.sfuSubscribe = null;
        return jsonResponse(200, { empty: true });
      }
      try {
        const sessionId = await this.rt.createRealtimeSession(this.env);
        const result = await this.rt.subscribeRealtimeTracks(this.env, sessionId, remoteTracks);
        if (!current()) return jsonResponse(409, { error: '參與者已離開房間。' });
        const trackMap = {};
        let failedTracks = 0;
        for (const track of result.tracks ?? []) {
          if (track.errorCode) {
            failedTracks++;
            console.error('subscribe track error:', track.trackName, track.errorCode, track.errorDescription ?? '');
            continue;
          }
          const meta = metaByTrackName.get(track.trackName);
          if (meta && track.mid != null) trackMap[String(track.mid)] = meta;
        }
        if (!Object.keys(trackMap).length && failedTracks > 0) {
          return jsonResponse(502, { error: '暫時無法訂閱 Cloudflare Realtime 影音。' });
        }
        member.sfuSubscribe = { sessionId };
        return jsonResponse(200, {
          sessionId,
          offer: result.sessionDescription,
          trackMap,
          partial: failedTracks > 0,
          requiresImmediateRenegotiation: Boolean(result.requiresImmediateRenegotiation),
        });
      } catch (error) {
        console.error('subscribe failed:', error?.message ?? error);
        return jsonResponse(502, { error: '暫時無法訂閱 Cloudflare Realtime 影音。' });
      }
    }
    return jsonResponse(400, { error: '無效的多人影音請求。' });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const fixed = url.pathname === fixedPrefix || url.pathname.startsWith(fixedPrefix + '/');
    const path = fixed ? url.pathname.slice(fixedPrefix.length) || '/' : url.pathname;

    if (request.method === 'GET' && fixed && path === '/fixed-class') {
      return jsonResponse(200, this.fixedClass && !this.fixedClass.lesson.closing
        ? { room: this.fixedClass.id, title: this.fixedClass.lesson.title } : {});
    }
    if (request.method === 'GET' && path === '/capabilities') {
      const enabled = this.rt.realtimeEnabled(this.env);
      return jsonResponse(200, { group: enabled, classroom: enabled, classroomPoll: enabled });
    }
    if (request.method === 'POST' && path === '/class-chat-file') return this.uploadAttachment(request, fixed);
    if (request.method !== 'POST' || ![
      '/enter', '/events', '/signal', '/leave', '/media', '/media-state', '/moderate',
      '/class-info', '/class-chat', '/class-chat-export', '/class-poll', '/class-vote', '/class-interact', '/class-end', '/class-breakout', '/class-caption',
      '/class-chat-file-read', '/class-chat-file-remove',
      '/class-history-list', '/class-history-manage',
    ].includes(path)) {
      return jsonResponse(404, { error: '找不到頁面。' });
    }

    let raw;
    try {
      raw = await request.text();
    } catch {
      return jsonResponse(400, { error: '格式有誤。' });
    }
    if (raw.length > 65536) return jsonResponse(413, { error: '資料過大。' });
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return jsonResponse(400, { error: '格式有誤。' });
    }
    if (!data || typeof data !== 'object') return jsonResponse(400, { error: '格式有誤。' });

    if (!fixed && ['/enter', '/class-info', '/class-chat-export'].includes(path)) {
      if (this.env.MEETING_TEST_KEY && data.key !== this.env.MEETING_TEST_KEY) {
        return jsonResponse(403, { error: '請使用完整的測試邀請連結。' });
      }
    }
    if (path === '/class-info') {
      const lesson = this.rooms.get(data.room)?.lesson;
      if (fixed && lesson && !lesson.fixed) return jsonResponse(404, { error: '這間教室目前無法加入。' });
      const ended = !lesson && (this.endedClasses.get(data.room) ?? chatArchiveInfo(this.sql, data.room)?.title);
      return jsonResponse(200, lesson ? { title: lesson.title, ended: false }
        : ended ? { title: ended, ended: true } : {});
    }
    if (path === '/class-history-list') return this.listArchives(data, fixed);
    if (path === '/class-chat-export') {
      const admin = await this.authorizedHistoryAdmin(data, fixed);
      const archive = await exportChat(this.sql, data.room, data.resume, data.scope, { authorized: admin });
      if (archive && (data.scope === 'library' || data.scope === 'history')) {
        archive.active = Boolean(this.rooms.get(data.room)?.lesson);
      }
      return archive ? jsonResponse(200, archive) : jsonResponse(403, { error: '只有開課教師可以查看課堂紀錄。' });
    }
    if (path === '/class-history-manage') return this.manageArchive(data, fixed);
    if (path === '/class-chat-file-read' || path === '/class-chat-file-remove') {
      return this.accessAttachment(data, fixed, path === '/class-chat-file-remove');
    }
    if (path === '/enter') {
      let fixedTeacher = false;
      if (fixed) {
        if (data.fixedTeacher === true) {
          const saved = this.fixedClass?.lesson.identities.get(data.resume);
          const resumeTeacher = saved?.teacher && data.room === this.fixedClass.id && !this.fixedClass.lesson.closing;
          const validCode = Boolean(this.env.MEETING_FIXED_TEACHER_CODE) &&
            await timingSafeEqualStrings(this.env.MEETING_FIXED_TEACHER_CODE, data.teacherCode);
          if (!resumeTeacher && !validCode) return jsonResponse(403, { error: '請輸入正確的教師開課密碼。' });
          if (this.fixedClassOpening || this.fixedClass?.lesson.closing) {
            return jsonResponse(409, { error: '教室正在切換，請稍候再試。' });
          }
          if (this.fixedClass) {
            data.room = this.fixedClass.id;
            data.resume = this.fixedClass.lesson.fixedResume;
          } else {
            data.room = null;
            data.mode = 'classroom';
          }
          fixedTeacher = true;
        } else {
          if (!this.fixedClass || this.fixedClass.lesson.closing || data.room !== this.fixedClass.id) {
            return jsonResponse(410, { error: '老師還沒開始上課，或這堂課已結束。' });
          }
          if (this.fixedClass.lesson.identities.get(data.resume)?.teacher) delete data.resume;
        }
      }
      if (this.endedClasses.has(data.room)) return jsonResponse(410, { error: '課堂已結束。' });
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!name || name.length > 32) return jsonResponse(400, { error: '請輸入 1 到 32 字的名稱。' });
      if (data.room === null && this.rooms.size + this.creatingClasses >= 32) {
        return jsonResponse(503, { error: '目前測試房間已達上限。' });
      }
      const creatingClass = data.room === null && data.mode === 'classroom';
      const title = typeof data.title === 'string' ? data.title.trim() : '';
      if (creatingClass && (!title || title.length > 80)) {
        return jsonResponse(400, { error: '請輸入 1 到 80 字的課名。' });
      }
      const mode = creatingClass || data.mode === 'group' ? 'group' : 'direct';
      if (data.room === null && mode === 'group' && !this.rt.realtimeEnabled(this.env)) {
        return jsonResponse(503, { error: '此站尚未設定 Cloudflare Realtime 影音服務。' });
      }
      const room = data.room === null
        ? { id: randomBase64Url(12), members: new Set(), pair: null, mode, active: [] }
        : this.rooms.get(data.room);
      if (!room) {
        if (chatArchiveInfo(this.sql, data.room)) return jsonResponse(410, { error: '課堂已結束。' });
        return jsonResponse(404, { error: '房間已關閉，請向邀請者索取新連結。' });
      }
      let resume;
      if (creatingClass) {
        resume = randomBase64Url(24);
        this.creatingClasses++;
        if (fixedTeacher) this.fixedClassOpening = true;
        try {
          await createChatArchive(this.sql, room.id, title, resume);
        } finally {
          this.creatingClasses--;
          if (fixedTeacher) this.fixedClassOpening = false;
        }
        room.lesson = {
          title, identities: new Map(), version: 0, poll: null, pinnedAnnouncement: null, messages: [], ended: false, closing: false,
        };
        room.lesson.mainMedia = this.createClassroomMedia(room.id);
        room.lesson.timeout = setTimeout(() => void this.endClass(room), CLASS_TTL);
        room.lesson.timeout?.unref?.();
        if (fixedTeacher) {
          room.lesson.fixed = true;
          room.lesson.fixedResume = resume;
          this.fixedClass = room;
        }
      }
      const capacity = room.mode === 'group' ? GROUP_CAPACITY : 2;
      if (room.lesson?.closing) return jsonResponse(410, { error: '課堂已結束。' });
      const saved = room.lesson?.identities.get(data.resume);
      if (!saved?.connection && room.members.size >= capacity) {
        return jsonResponse(409, { error: '這個房間已滿。' });
      }
      const previousConnection = saved?.connection;
      if (previousConnection) this.remove(previousConnection);
      const token = randomBase64Url(24);
      const id = crypto.randomUUID();
      const member = {
        room, token, id, name, events: [], active: false, poll: null,
        mic: false, camera: false, sharing: false, sfuPublish: null, sfuSubscribe: null,
      };
      if (room.lesson) {
        resume ??= saved ? data.resume : randomBase64Url(24);
        const identity = saved ?? {
          teacher: creatingClass,
          name,
          connection: null,
          ...(!creatingClass && { studentId: crypto.randomUUID() }),
        };
        identity.connection = member;
        room.lesson.identities.set(resume, identity);
        member.identity = identity;
        member.name = identity.name;
      } else {
        room.host ??= id;
      }
      this.renew(member);
      this.members.set(token, member);
      this.rooms.set(room.id, room);
      room.members.add(member);
      if (room.lesson) {
        const round = room.lesson.breakout;
        if (round && !member.identity.teacher && !round.assignments.has(member.identity)) {
          this.assignBreakout(round, member.identity);
          this.archiveBreakout(room);
        }
        this.moveClassroomMedia(member, this.breakoutGroup(member) ?? room.lesson.mainMedia);
        this.publishBreakouts(room, member);
        if (!member.identity.teacher) this.updateActivityAttendance(room);
      } else {
        this.publishRoster(room);
      }
      const rtc = await this.rt.generateIceServers(this.env);
      return jsonResponse(200, {
        room: room.id, token, id, mode: room.mode, capacity, rtc, resume,
        shareAudio: room.mode === 'group',
        name: member.name,
        classroom: room.lesson ? {
          ...this.classroomSnapshot(member),
          messages: room.lesson.messages,
          archive: member.identity.teacher,
          breakout: this.breakoutSnapshot(member),
        } : undefined,
      });
    }

    const member = this.members.get(data.token);
    if (!member || (fixed && !member.room.lesson?.fixed)) {
      return jsonResponse(path === '/leave' ? 200 : 404, { error: '房間連線已失效。' });
    }
    if (path === '/events') return this.poll(member, request.signal);
    if (path === '/leave') {
      this.remove(member);
      return jsonResponse(200, {});
    }
    if (path.startsWith('/class-')) return this.handleClassroom(path, member, data);
    if (member.room.mode === 'group') return this.handleGroup(path, member, data);

    const other = [...member.room.members].find(peer => peer !== member);
    if (!member.room.pair || data.pair !== member.room.pair || !other?.active) {
      return jsonResponse(409, { error: '通話對象已離開。' });
    }
    const signal = data.signal;
    if (!signal || !['offer', 'answer', 'candidate'].includes(signal.type)) {
      return jsonResponse(400, { error: '無效的通話訊號。' });
    }
    if (other.events.length >= 128) return jsonResponse(429, { error: '待收訊號過多，請重新加入。' });
    this.send(other, { type: 'signal', pair: data.pair, signal });
    return jsonResponse(200, {});
  }
}
