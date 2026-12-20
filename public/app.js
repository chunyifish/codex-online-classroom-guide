import { download } from './download.js';
import { lessonRecording } from './lesson-recording.js';
import { openActivityDraft, openDraftLibrary } from './teacher-tools.js';
import { classroomResponse, readChatFile } from './attachments.js';
import { renderQrPngBlob, renderQrSvg } from './qrcode.js';

const view = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map(element => [element.id, element]),
);
const CLIENT_BUILD = 'interact-v2-w3';
const entryUrl = new URL(location.href);
const configuredPrefix = document.documentElement.dataset.entryPrefix || '';
const fixedMatch = configuredPrefix && (entryUrl.pathname === configuredPrefix || entryUrl.pathname.startsWith(configuredPrefix + '/'))
  ? [entryUrl.pathname, configuredPrefix.slice(1), entryUrl.pathname.slice(configuredPrefix.length).replace(/^\/+|\/+$/g, '')]
  : entryUrl.pathname.match(/^\/(ntputec|tec|class)(?:\/(teacher)?\/?)?$/);
const fixedPath = fixedMatch && (!fixedMatch[2] || fixedMatch[2] === 'teacher') ? fixedMatch : null;
const fixedEntry = Boolean(fixedPath);
const fixedTeacher = fixedPath?.[2] === 'teacher';
const apiPrefix = fixedEntry ? (configuredPrefix || new URL('.', import.meta.url).pathname.slice(0, -1)) : '';
let roomFromUrl = entryUrl.searchParams.get('room');
const testKey = new URLSearchParams(entryUrl.hash.slice(1)).get('key');
const demo = entryUrl.searchParams.has('demo');
const requestedTheme = entryUrl.searchParams.get('theme');
const lightTheme = !demo && (requestedTheme ?? document.documentElement.dataset.classroomTheme) === 'light';
const lightPreview = lightTheme && requestedTheme === 'light';
if (lightTheme) {
  document.documentElement.classList.add('classroom-light');
  view['light-share-heading'].append(view['full-material']);
  const tools = view['class-tools'];
  const mediaControls = tools.previousElementSibling;
  mediaControls.insertBefore(view['raise-hand'], view['record-lesson']);
  tools.before(view.share);
  tools.append(view['light-tools'], view.leave, view['end-lesson']);
  const menu = view['light-tools-menu'];
  const menuGroups = [
    ['互動出題', ['show-quiz']],
    ['課堂互動', ['show-lottery', 'show-buzzer', 'show-points', 'show-breakouts', 'show-raised-hands']],
    ['即時字幕', ['toggle-captions', 'caption-language-wrap']],
    ['影音裝置', ['live-mic-source-wrap', 'live-camera-source-wrap']],
    ['課堂管理', ['allow-student-attachments', 'live-chat-export']],
  ];
  for (const [heading, ids] of menuGroups) {
    const group = document.createElement('div');
    group.className = 'tools-group';
    const title = document.createElement('p');
    title.className = 'tools-group-title';
    title.textContent = heading;
    const grid = document.createElement('div');
    grid.className = 'tools-group-grid';
    for (const id of ids) grid.append(view[id]);
    group.append(title, grid);
    menu.append(group);
  }
  const footer = document.createElement('div');
  footer.id = 'light-tools-footer';
  footer.className = 'tools-group-footer';
  view['light-tools-footer'] = footer;
  menu.append(footer);
  view['show-breakout-chat'].textContent = '小組聊天';
  view['show-breakout-chat'].setAttribute('aria-label', '小組聊天室');
}
const localStream = new MediaStream();
const devices = { mic: null, camera: null, share: null, shareAudio: null };
const deviceButtons = {
  mic: [view.mic, view['preview-mic']],
  camera: [view.camera, view['preview-camera']],
  share: [view.share],
};
const deviceSourceSelects = {
  mic: [view['preview-mic-source'], view['live-mic-source']].filter(Boolean),
  camera: [view['preview-camera-source'], view['live-camera-source']].filter(Boolean),
};
const DEVICE_STORAGE_KEYS = {
  mic: 'classroom-mic-device-id',
  camera: 'classroom-camera-device-id',
};
const selectedDevices = {
  mic: readSavedDeviceId('mic'),
  camera: readSavedDeviceId('camera'),
};
let micCheck;
let deviceGeneration = 0;
let deviceListRequest = 0;
let recoveringMic;
let session;
let connection;
let classroomEntry = false;
let showShareCamera = true;
let fixedTimer;
let copyConfirmationTimer;
let qrStatusTimer;
let qrCurrent = null;
let statusTimer;
let statusHideTimer;
let statusRemaining = 0;
let statusStartedAt = 0;

const home = new URL(fixedTeacher ? `${apiPrefix}/teacher` : fixedEntry ? apiPrefix : '/', location.href);
if (lightPreview) home.searchParams.set('theme', 'light');
home.hash = entryUrl.hash;
view['return-home'].href = home.href;
view['room-type'].onchange = () => {
  view.enter.textContent = view['room-type'].value === 'group' ? '建立多人房間' : '建立雙人房間';
};

const archivePrefix = apiPrefix === '/tec' ? 'classroom-chat:tec:' : 'classroom-chat:';
const archiveButtons = {
  'closed-chat-export': () => roomFromUrl,
  'live-chat-export': () => roomFromUrl,
};

function configureChatExport(id) {
  const button = view[id];
  let room;
  let resume;
  try {
    room = archiveButtons[id]();
    resume = room && localStorage.getItem(archivePrefix + room);
  } catch { /* An unavailable browser store cannot supply the teacher credential. */ }
  button.hidden = !resume;
  button.onclick = !resume ? null : async () => {
    button.disabled = true;
    try {
      const { title, messages } = await post('/class-chat-export', { room, resume, key: testKey });
      const format = new Intl.DateTimeFormat('zh-TW', {
        dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Taipei', hourCycle: 'h23',
      });
      const lines = messages.map(({ at, name, teacher, announcement, text, attachment }) =>
        format.format(new Date(at)) + ' [' + (announcement ? '老師公告' : teacher ? '老師' : '學生') + '] ' + name + '：' + text +
        (attachment ? `［附件：${attachment.filename}］` : ''));
      download(new Blob([title, '\r\n台灣時間\r\n\r\n', lines.join('\r\n\r\n')],
        { type: 'text/plain;charset=utf-8' }), title, '課堂留言.txt');
    } catch (error) {
      report(error);
    } finally {
      button.disabled = false;
    }
  };
}

function savedClass() {
  try {
    return JSON.parse(sessionStorage.getItem('classroom:' + roomFromUrl));
  } catch {
    return null;
  }
}

function saveClass(record) {
  try {
    if (record) sessionStorage.setItem('classroom:' + roomFromUrl, JSON.stringify(record));
    else sessionStorage.removeItem('classroom:' + roomFromUrl);
  } catch {
    // The classroom still opens when browser storage is unavailable.
  }
}

function showClassEntry(title) {
  classroomEntry = true;
  view.entry.closest('.entry-layout').classList.toggle('teacher-home', !title);
  view['entry-role-badge'].hidden = false;
  view['entry-role-badge'].textContent = title ? '學生入班' : '教師開課';
  view['entry-role-badge'].dataset.role = title ? 'student' : 'teacher';
  view['entry-title'].textContent = title ? '進入課堂' : '建立課堂';
  view.enter.textContent = title ? '進入課堂' : '開始上課';
  view['join-lesson-title'].hidden = !title;
  view['join-lesson-title'].textContent = title ?? '';
  view['lesson-title-field'].hidden = Boolean(title);
  view['lesson-title'].disabled = Boolean(title);
  view['lesson-title'].required = !title;
}

if (view['toggle-teacher-code']) {
  view['toggle-teacher-code'].addEventListener('click', () => {
    const input = view['fixed-teacher-code'];
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    view['toggle-teacher-code'].textContent = showing ? '顯示' : '隱藏';
    view['toggle-teacher-code'].setAttribute('aria-pressed', String(!showing));
    view['toggle-teacher-code'].setAttribute('aria-label', showing ? '顯示密碼' : '隱藏密碼');
  });
}

function buildStudentInviteUrl(room) {
  const cloudRootInvite = fixedEntry && apiPrefix !== '/tec' &&
    document.documentElement.hasAttribute('data-cloud-classroom');
  const url = new URL(cloudRootInvite ? '/' : fixedEntry ? apiPrefix : '/', location.href);
  if (lightPreview) url.searchParams.set('theme', 'light');
  if (!fixedEntry && room) {
    url.searchParams.set('room', room);
    if (testKey) url.hash = new URLSearchParams({ key: testKey }).toString();
  }
  return url.href;
}

function closeInviteQrDialog() {
  clearTimeout(qrStatusTimer);
  const dialog = view['invite-qr-dialog'];
  if (dialog?.open) dialog.close();
}

function openInviteQrDialog({ url, subtitle = '', filenameBase = '' }) {
  const dialog = view['invite-qr-dialog'];
  if (!dialog || !url) return;
  try {
    const svgText = renderQrSvg(url, { label: `學生入班 QR Code：${url}` });
    const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svgNode = parsed.documentElement;
    if (!svgNode || svgNode.nodeName.toLowerCase() !== 'svg') {
      throw new Error('無法建立 QR Code 向量圖。');
    }
    view['invite-qr-code'].replaceChildren(document.importNode(svgNode, true));
  } catch (error) {
    report(error);
    return;
  }
  qrCurrent = { url, filenameBase: filenameBase || view['classroom-brand-unit']?.textContent || 'SOIL Meet' };
  const cleanSubtitle = String(subtitle ?? '').trim();
  view['invite-qr-subtitle'].textContent = cleanSubtitle;
  view['invite-qr-subtitle'].hidden = !cleanSubtitle;
  view['invite-qr-url'].value = url;
  clearTimeout(qrStatusTimer);
  view['invite-qr-status'].textContent = '';
  if (!dialog.open) dialog.showModal();
}

function configureTeacherTools(pollSupported = true) {
  if (!pollSupported) return;
  if (view['prepare-quiz']) {
    view['prepare-quiz'].hidden = false;
    view['prepare-quiz'].onclick = () => openDraftLibrary(view, 'poll', { switchKinds: true });
  }
  view['prepare-breakout'].hidden = false;
  view['prepare-breakout'].onclick = () => openActivityDraft(view, 'breakout', status);
  if (fixedTeacher && view['show-entry-qr']) {
    view['show-entry-qr'].hidden = false;
    view['show-entry-qr'].onclick = () => {
      const lessonName = view['lesson-title'].value.trim();
      openInviteQrDialog({
        url: buildStudentInviteUrl(),
        subtitle: lessonName || 'SOIL Meet 固定學生入口',
        filenameBase: lessonName || view['classroom-brand-unit']?.textContent || 'SOIL Meet',
      });
    };
  }
  if (document.documentElement.hasAttribute('data-cloud-classroom')) {
    const history = view['show-class-history'];
    history.hidden = false;
    history.href = (apiPrefix || '/ntputec') + '/teacher/history';
  }
}

function showClassEnded(title) {
  closeInviteQrDialog();
  if (session) leave();
  else stopDevices();
  saveClass(null);
  if (fixedEntry && !fixedTeacher) {
    void checkFixedEntry();
    return;
  }
  view.entry.hidden = true;
  view['closed-class'].hidden = false;
  view['closed-title'].textContent = title;
  configureChatExport('closed-chat-export');
  status('');
}

function showFixedWaiting(problem = false) {
  view.entry.hidden = true;
  view['fixed-wait'].hidden = false;
  view['fixed-wait-title'].textContent = problem ? '目前無法確認上課狀態' : '老師還沒開始上課';
  view['fixed-wait-detail'].textContent = problem
    ? '請稍候，系統會重新確認。'
    : '老師開課後，這個頁面會顯示入班表單。你可以留在這裡等候。';
  clearTimeout(fixedTimer);
  fixedTimer = setTimeout(checkFixedEntry, 8000);
}

async function checkFixedEntry() {
  if (session || view['fixed-refresh'].disabled) return;
  clearTimeout(fixedTimer);
  view['fixed-refresh'].disabled = true;
  if (fixedTeacher) {
    showClassEntry();
    configureTeacherTools();
    view['fixed-teacher-field'].hidden = false;
    view['fixed-teacher-code'].disabled = false;
    view['fixed-teacher-code'].required = true;
  }
  try {
    const response = await fetch(apiPrefix + '/fixed-class');
    if (!response.ok) throw new Error('無法查詢上課狀態。');
    const serverBuild = response.headers.get('X-Classroom-Build');
    if (serverBuild && serverBuild !== CLIENT_BUILD && !session) {
      try {
        if (sessionStorage.getItem('classroom-reloaded-build') !== serverBuild) {
          sessionStorage.setItem('classroom-reloaded-build', serverBuild);
          location.reload();
          return;
        }
      } catch { /* Continue without reload when sessionStorage is blocked. */ }
    }
    const info = await response.json();
    roomFromUrl = info.room ?? null;
    const saved = roomFromUrl && savedClass();
    if (fixedTeacher) {
      view['fixed-teacher-code'].required = !saved?.teacher;
      if (info.room && !saved?.teacher) {
        view['lesson-title'].value = info.title;
        view['entry-title'].textContent = '返回目前的課堂';
        view.enter.textContent = '返回課堂';
      }
      if (!saved?.teacher) roomFromUrl = null;
    } else if (!info.room) {
      showFixedWaiting();
      return;
    } else {
      showClassEntry(info.title);
    }
    view['fixed-wait'].hidden = true;
    view['closed-class'].hidden = true;
    view.entry.hidden = false;
    status('');
    if (roomFromUrl && saved?.resume && saved.name && Boolean(saved.teacher) === fixedTeacher) {
      view.name.value = saved.name;
      await enterRoom();
    }
  } catch (error) {
    if (fixedTeacher) report(error);
    else showFixedWaiting(true);
  } finally {
    view['fixed-refresh'].disabled = false;
  }
}

view['fixed-refresh'].onclick = () => void checkFixedEntry();

async function configureEntry() {
  view.enter.disabled = true;
  try {
    if (fixedEntry) return await checkFixedEntry();
    if (roomFromUrl) {
      view['entry-title'].textContent = '加入會議';
      view.enter.textContent = '加入會議';
      const info = await post('/class-info', { room: roomFromUrl, key: testKey });
      if (info.ended) return showClassEnded(info.title);
      if (info.title) {
        showClassEntry(info.title);
        const saved = savedClass();
        if (saved?.resume && saved.name) {
          view.name.value = saved.name;
          await enterRoom();
        }
      }
    } else {
      const response = await fetch('/capabilities');
      const { group, classroom, classroomPoll } = await response.json();
      if (classroom && !demo) {
        showClassEntry();
        configureTeacherTools(classroomPoll);
      } else view['room-type-field'].hidden = !group;
    }
  } catch {
    // Earlier testing servers serve only the conversation entry.
  } finally {
    view.enter.disabled = false;
    if (fixedTeacher) document.documentElement.classList.remove('fixed-teacher-loading');
  }
}

const statusWarnPattern = /失敗|無法|錯誤|中斷|未取得|沒有|拒絕|暫停|權限|重試|不支援|靜音|密碼|尚未產生|請先|請輸入|請選擇|請重新|異常/;
const quietConnectionMessages = new Set([
  '已進入課堂。',
  '已連上雲端多人影音伺服器。',
  '已連上多人影音伺服器。',
]);

function hideStatusToast() {
  clearTimeout(statusTimer);
  clearTimeout(statusHideTimer);
  statusTimer = null;
  statusHideTimer = null;
  statusRemaining = 0;
  view.status.classList.remove('is-visible');
  statusHideTimer = setTimeout(() => {
    if (!view.status.classList.contains('is-visible')) {
      view.status.hidden = true;
      view['status-text'].textContent = '';
    }
  }, 240);
}

function scheduleStatusDismiss(duration) {
  clearTimeout(statusTimer);
  statusRemaining = duration;
  statusStartedAt = Date.now();
  statusTimer = setTimeout(() => hideStatusToast(), duration);
}

function positionStatusToast() {
  const heading = view.meeting?.querySelector('.room-heading');
  const bottom = heading ? Math.round(heading.getBoundingClientRect().bottom) : 0;
  const topPx = bottom > 0 ? bottom + 8 : 50;
  view.status.style.setProperty('--status-toast-top', `${topPx}px`);
}

if (view['status-dismiss']) {
  view['status-dismiss'].onclick = () => hideStatusToast();
}
view.status.addEventListener('mouseenter', () => {
  if (!view.status.classList.contains('status-toast') || !statusTimer) return;
  clearTimeout(statusTimer);
  statusTimer = null;
  statusRemaining = Math.max(1500, statusRemaining - (Date.now() - statusStartedAt));
});
view.status.addEventListener('mouseleave', () => {
  if (!view.status.classList.contains('status-toast') || view.status.hidden || statusTimer) return;
  if (view.status.classList.contains('is-visible')) {
    scheduleStatusDismiss(Math.max(1800, statusRemaining || 2500));
  }
});

function status(message, options = {}) {
  clearTimeout(statusTimer);
  clearTimeout(statusHideTimer);
  statusTimer = null;
  statusHideTimer = null;
  const text = String(message ?? '').trim();
  if (!text) {
    view.status.classList.remove('is-visible', 'status-toast');
    view.status.hidden = true;
    view['status-text'].textContent = '';
    if (view['status-dismiss']) view['status-dismiss'].hidden = true;
    return;
  }
  const inLiveRoom = Boolean(session);
  const tone = options.tone || (statusWarnPattern.test(text) ? 'warn' : 'info');
  view['status-text'].textContent = text;
  view.status.dataset.tone = tone;
  view.status.classList.toggle('status-toast', inLiveRoom);
  if (view['status-dismiss']) view['status-dismiss'].hidden = !(inLiveRoom && tone === 'warn');
  view.status.hidden = false;
  if (inLiveRoom) {
    positionStatusToast();
    view.status.classList.remove('is-visible');
    requestAnimationFrame(() => {
      if (!view.status.hidden) view.status.classList.add('is-visible');
    });
    if (!options.persist) {
      scheduleStatusDismiss(options.duration ?? (tone === 'warn' ? 8000 : 3500));
    }
  } else {
    view.status.classList.add('is-visible');
  }
}

function connectionDetail(message) {
  const node = view['connection-detail'];
  if (node.textContent !== message) node.textContent = message;
  const text = String(message ?? '').trim();
  if (!session?.classroom || !text) {
    delete node.dataset.state;
    node.removeAttribute('title');
    return;
  }
  if (quietConnectionMessages.has(text)) {
    node.dataset.state = 'ready';
    node.title = '連線正常：' + text;
  } else if (/失敗|中斷|未接通|未連線|錯誤/.test(text)) {
    node.dataset.state = 'alert';
    node.title = text;
  } else {
    node.dataset.state = 'busy';
    node.title = text;
  }
}

async function post(path, payload, signal) {
  const response = await fetch(apiPrefix + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: path === '/leave',
    signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw Object.assign(new Error(data?.error || '伺服器連線失敗。'), { status: response.status });
  }
  return response.json();
}

function closeConnection() {
  const current = connection;
  connection = null;
  clearTimeout(current?.diagnosticTimer);
  clearInterval(current?.statsTimer);
  current?.pc.close();
  view.remote.srcObject = null;
  view['peer-name'].textContent = '等待另一位參與者';
  connectionDetail('房間已加入，等待另一位參與者。');
}

function leave(message = '已離開會議。') {
  const current = session;
  if (!current) return;
  session = null;
  closeInviteQrDialog();
  clearTimeout(copyConfirmationTimer);
  if (view['copy-confirmation']) view['copy-confirmation'].textContent = '';
  current.recording?.stop();
  view['record-lesson'].hidden = true;
  view['live-chat-export'].hidden = true;
  showShareCamera = true;
  if (view['toggle-share-camera']) view['toggle-share-camera'].hidden = true;
  current.events.abort();
  current.captions?.close();
  current.breakouts?.close();
  current.classroom?.close();
  if (current.classroom) {
    view['local-tile'].classList.remove('shared-content');
    view['local-tiles'].prepend(view['local-tile']);
    view['share-stage'].hidden = true;
  }
  current.group?.close();
  post('/leave', { token: current.token }).catch(() => {});
  closeConnection();
  stopDevices();
  view.meeting.hidden = true;
  view.entry.hidden = false;
  status(message === '已離開會議。' && current.classroom ? '已離開課堂。' : message);
}

function stopDevices() {
  deviceGeneration++;
  for (const key of ['mic', 'camera', 'share']) stopDevice(key);
}

function stopDevice(key) {
  devices[key]?.stop();
  devices[key] = null;
  if (key === 'share') {
    devices.shareAudio?.stop();
    devices.shareAudio = null;
  }
  updateControls();
}

function report(error) {
  status(error instanceof Error ? error.message : '操作失敗，請重試。');
}

function relay(current, signal) {
  return post('/signal', { token: current.token, pair: current.id, signal });
}

function failConnection(current, error) {
  if (connection !== current) return;
  console.error(error);
  closeConnection();
  connectionDetail('房間可用，影音未連線。');
  status('無法建立通話。請離開後重新加入。');
}

async function updateMediaRoute(current) {
  const { pc } = current;
  let stats;
  try {
    stats = await pc.getStats();
  } catch {
    // Some browsers do not expose candidate statistics for every connection.
  }
  if (connection !== current || pc.connectionState !== 'connected') return;
  const pairIds = new Set();
  stats?.forEach(report => {
    if (report.type === 'transport' && report.selectedCandidatePairId) {
      pairIds.add(report.selectedCandidatePairId);
    }
  });
  const routes = [...pairIds].map(id => {
    const pair = stats.get(id);
    const local = stats.get(pair?.localCandidateId)?.candidateType;
    const remote = stats.get(pair?.remoteCandidateId)?.candidateType;
    if (local === 'relay' || remote === 'relay') return 'relay';
    if (local && remote) return 'direct';
    return 'unknown';
  });
  const label = routes.includes('relay') ? '經 TURN 中繼'
    : routes.length && routes.every(route => route === 'direct') ? '裝置直連'
    : '此瀏覽器未回報路徑';
  connectionDetail('影音路徑：' + label);
}

async function connect(event) {
  closeConnection();
  const pc = new RTCPeerConnection(session.rtc);
  const current = { id: event.pair, token: session.token, pc, pendingIce: [] };
  connection = current;
  const remoteStream = new MediaStream();
  view.remote.srcObject = remoteStream;
  view['peer-name'].textContent = event.name;
  status('正在建立通話。');
  connectionDetail('雙方已入房，正在建立影音連線。');
  current.diagnosticTimer = setTimeout(() => {
    if (connection === current && pc.connectionState !== 'connected') {
      connectionDetail('雙方已入房，影音仍未接通。');
    }
  }, 15000);
  pc.ontrack = ({ track }) => {
    remoteStream.addTrack(track);
    view.remote.play().catch(() => {});
  };
  pc.onicecandidate = ({ candidate }) => {
    if (candidate && connection === current) {
      relay(current, { type: 'candidate', candidate: candidate.toJSON() })
        .catch(error => failConnection(current, error));
    }
  };
  pc.onconnectionstatechange = () => {
    if (connection !== current) return;
    clearInterval(current.statsTimer);
    if (pc.connectionState === 'connected') {
      clearTimeout(current.diagnosticTimer);
      status('通話已連線。');
      void updateMediaRoute(current);
      current.statsTimer = setInterval(() => void updateMediaRoute(current), 5000);
    }
    if (pc.connectionState === 'disconnected') {
      connectionDetail('房間仍在線，影音暫時中斷。');
      status('通話暫時中斷，正在等待連線恢復。');
    }
    if (pc.connectionState === 'failed') {
      clearTimeout(current.diagnosticTimer);
      connectionDetail('房間仍在線，影音連線失敗。');
      status('通話中斷。請離開後重新加入。');
    }
  };
  // Reserve one audio and one video slot so either side can enable a device after joining.
  if (event.initiator) {
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    await syncTracks();
    await pc.setLocalDescription(await pc.createOffer());
    await relay(current, pc.localDescription.toJSON());
  }
}

async function handleSignal(event) {
  const current = connection;
  if (!current || current.id !== event.pair) return;
  const { pc, pendingIce } = current;
  const signal = event.signal;
  if (signal.type === 'candidate') {
    if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate);
    else pendingIce.push(signal.candidate);
    return;
  }
  await pc.setRemoteDescription(signal);
  for (const candidate of pendingIce.splice(0)) await pc.addIceCandidate(candidate);
  if (signal.type === 'offer') {
    for (const transceiver of pc.getTransceivers()) transceiver.direction = 'sendrecv';
    await syncTracks();
    await pc.setLocalDescription(await pc.createAnswer());
    await relay(current, pc.localDescription.toJSON());
  }
}

async function receiveEvents(current) {
  let retryDelay = 500;
  while (session === current) {
    let events;
    try {
      ({ events } = await post('/events', { token: current.token }, current.events.signal));
      retryDelay = 500;
    } catch (error) {
      const transient = error instanceof TypeError || [409, 429].includes(error.status) || error.status >= 500;
      if (!current.requiredActivities || current.events.signal.aborted || !transient) throw error;
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(retryDelay * 2, 4000);
      continue;
    }
    for (const update of events) {
      if (session !== current) return;
      try {
        if (update.type === 'peer-ready') await connect(update);
        if (update.type === 'signal') await handleSignal(update);
        if (update.type === 'peer-left') {
          closeConnection();
          status('對方已離開，等待另一位參與者。');
        }
        if (update.type === 'roster' && update.mediaEpoch === current.mediaEpoch) current.group?.update(update);
        if (update.type === 'reaction' && update.mediaEpoch === current.mediaEpoch) current.group?.showReaction(update);
        if (update.type === 'breakout') current.breakouts?.render(update);
        if (update.type === 'breakout-chat' && update.mediaEpoch === current.mediaEpoch) {
          current.breakouts?.message(update.message);
        }
        if (update.type === 'classroom') current.classroom?.render(update);
        if (update.type === 'class-chat') current.classroom?.messageReceived(update.message);
        if (update.type === 'class-chat-attachment') current.classroom?.attachmentChanged(update.attachment);
        if (update.type === 'caption' && update.mediaEpoch === current.mediaEpoch) current.captions?.receive(update);
        if (update.type === 'caption-warning' && update.message) status(update.message);
        if (update.type === 'classroom-ended' && current.classroom) {
          showClassEnded(update.title);
          return;
        }
        if (update.type === 'moderator-muted' && update.mediaEpoch === current.mediaEpoch && devices.mic) {
          devices.mic.stop();
          devices.mic = null;
          updateControls();
          await syncTracks();
          status('主持人已將你的麥克風靜音。');
        }
      } catch (error) {
        if (session === current) {
          if (current.group) report(error);
          else failConnection(connection, error);
        }
      }
    }
  }
}

async function enterRoom() {
  view.enter.disabled = true;
  try {
    const { room, token, rtc, mode, id, capacity, classroom: lesson, resume, name, shareAudio } = await post('/enter', {
      room: roomFromUrl, name: view.name.value, key: testKey,
      mode: classroomEntry ? 'classroom' : view['room-type'].value,
      title: view['lesson-title'].value,
      resume: savedClass()?.resume,
      fixedTeacher,
      teacherCode: fixedTeacher ? view['fixed-teacher-code'].value : undefined,
    });
    const inviteHref = buildStudentInviteUrl(room);
    view.link.value = inviteHref;
    view.link.hidden = true;
    view['invite-label'].hidden = true;
    const events = new AbortController();
    const current = { events, token, rtc, shareAudio: shareAudio === true };
    session = current;
    const grouped = mode === 'group';
    view['direct-remote'].hidden = grouped;
    view['group-panel'].hidden = !grouped;
    if (lesson) {
      current.teacher = lesson.teacher;
      current.requiredActivities = Object.hasOwn(lesson, 'activityResult');
      roomFromUrl = room;
      if (!fixedEntry) {
        try { history.replaceState(null, '', inviteHref); } catch { /* The live room is still available. */ }
      }
      saveClass({ resume, name, teacher: lesson.teacher });
      view['fixed-teacher-code'].value = '';
      if (lesson.archive) {
        try {
          localStorage.setItem(archivePrefix + room, resume);
        } catch { /* The live classroom can continue without browser storage. */ }
        configureChatExport('live-chat-export');
      }
      if (lesson.teacher) {
        current.recording = lessonRecording({
          title: lesson.title, status, button: view['record-lesson'], indicator: view['recording-indicator'],
          compact: lightTheme, mp4Only: document.documentElement.hasAttribute('data-cloud-classroom'),
        });
        view['record-lesson'].hidden = false;
      }
      showClassEntry(lesson.title);
      const { classroom } = await import('./classroom.js');
      if (session !== current) return;
      current.classroom = classroom({
        view, initial: lesson, report, status,
        post: (path, data) => post(path, { ...data, token }),
        readFile: id => readChatFile(apiPrefix, { token }, id, events.signal),
        uploadFile: async (message, file) => {
          const response = await classroomResponse(await fetch(apiPrefix + '/class-chat-file', {
            method: 'POST', body: file, signal: events.signal,
            headers: { 'X-Classroom-Token': token, 'X-Chat-Message': encodeURIComponent(JSON.stringify({
              ...message, filename: file.name, size: file.size,
            })) },
          }));
          return response.json();
        },
        onEnd: title => { if (session === current) showClassEnded(title); },
      });
      const { liveCaptions } = await import('./captions.js');
      if (session !== current) return;
      current.captions = liveCaptions({
        view,
        teacher: lesson.teacher,
        status,
        previewTranslations: lesson.captionPreviewEnabled === true,
        send: data => post('/class-caption', { ...data, token }, events.signal),
        onTogglePopover: () => {
          if (lightTheme && view['light-tools-menu'].matches(':popover-open')) view['light-tools-menu'].hidePopover();
        },
      });
      view['local-avatar'].textContent = Array.from(name)[0];
      view['group-videos'].prepend(view['local-tile']);
      if (view.local.srcObject && !view.local.hidden) ensureVideoPlaying(view.local);
    }
    if (grouped) {
      view['group-settings'].open = !lesson;
      const { groupMeeting } = await import('./group.js');
      if (session !== current) return;
      const setMediaRoom = (mediaId, mediaEpoch, group) => {
        if (current.group && current.mediaEpoch === mediaEpoch) return;
        const switching = Boolean(current.group);
        if (switching) {
          connectionDetail('正在切換教室影音。');
          current.group.close();
          current.recording?.stop();
          current.captions?.resetRoom();
          deviceGeneration++;
          for (const key of ['share', 'mic']) stopDevice(key);
        }
        current.mediaEpoch = mediaEpoch;
        view['record-lesson'].hidden = !current.recording || Boolean(group);
        current.group = groupMeeting({
          id: mediaId, capacity, rtc, view, detail: connectionDetail, lesson: Boolean(lesson), onMaterialChange: updateMaterial,
          awardPoint: lesson?.teacher && Object.hasOwn(lesson, 'interact')
            ? (studentId, button) => current.classroom?.awardPoint(studentId, 1, '舉手回答', button)
            : null,
          request: (path, data) => post(path, { ...data, token, mediaEpoch }, events.signal),
        });
        if (switching) {
          updateControls();
          syncTracks().catch(error => { if (session === current && current.mediaEpoch === mediaEpoch) report(error); });
        }
      };
      if (lesson?.breakout) {
        const { breakoutDiscussion } = await import('./breakout.js');
        if (session !== current) return;
        current.breakouts = breakoutDiscussion({
          view, teacher: lesson.teacher, initial: lesson.breakout, setMediaRoom,
          isRecording: () => current.recording?.active(), report,
          request: data => post('/class-breakout', { ...data, token }, events.signal),
          showBreakout: active => current.classroom.setBreakout(active),
        });
      } else {
        setMediaRoom(id);
      }
    }
    receiveEvents(current).catch(async () => {
      if (session !== current) return;
      if (lesson) {
        const info = await post('/class-info', { room, key: testKey }).catch(() => ({}));
        if (session !== current) return;
        if (info.ended) return showClassEnded(info.title);
      }
      leave('房間連線中斷。請重新加入。');
    });
    view.entry.hidden = true;
    view.meeting.hidden = false;
    updateControls();
    if (grouped) {
      connectionDetail(lesson ? '已進入課堂。' : '已加入多人房間，等待其他參與者開啟影音。');
      status('');
      syncTracks().catch(report);
    } else {
      connectionDetail('房間已加入，等待另一位參與者。');
      status('等待另一位參與者。');
    }
  } catch (error) {
    if (session) leave();
    if (fixedEntry && !fixedTeacher && roomFromUrl) {
      const info = await fetch(apiPrefix + '/fixed-class').then(response => response.ok && response.json()).catch(() => null);
      if (info && info.room !== roomFromUrl) {
        roomFromUrl = null;
        showFixedWaiting();
        return;
      }
    }
    if (roomFromUrl && classroomEntry) {
      const info = await post('/class-info', { room: roomFromUrl, key: testKey }).catch(() => ({}));
      if (info.ended) return showClassEnded(info.title);
    }
    report(error);
  } finally {
    view.enter.disabled = false;
  }
}

view.entry.addEventListener('submit', event => {
  event.preventDefault();
  void enterRoom();
});

function ensureVideoPlaying(videoElement) {
  if (!videoElement) return;
  videoElement.autoplay = true;
  videoElement.muted = true;
  videoElement.playsInline = true;
  videoElement.setAttribute('muted', '');
  videoElement.setAttribute('playsinline', '');
  videoElement.setAttribute('webkit-playsinline', '');
  if (!videoElement.srcObject || videoElement.hidden) return;
  const playNow = () => {
    if (!videoElement.srcObject || videoElement.hidden) return;
    const promise = videoElement.play();
    if (promise && typeof promise.catch === 'function') promise.catch(() => {});
  };
  playNow();
  videoElement.onloadedmetadata = playNow;
}

function resumeVisibleVideos() {
  for (const videoElement of document.querySelectorAll('video')) {
    if (videoElement.hidden || !videoElement.srcObject || !videoElement.paused) continue;
    videoElement.muted = true;
    videoElement.playsInline = true;
    const promise = videoElement.play();
    if (promise && typeof promise.catch === 'function') promise.catch(() => {});
  }
}

function updateControls() {
  const video = devices.share || devices.camera;
  session?.recording?.updateInputs(video, devices.mic);
  session?.captions?.setMicActive(Boolean(devices.mic), devices.mic);
  for (const track of localStream.getTracks()) {
    if (track !== video) localStream.removeTrack(track);
  }
  if (video && !localStream.getTracks().includes(video)) localStream.addTrack(video);
  // 先解除 hidden，再於軌道變動時建立新 MediaStream 並主動呼叫 play()，避免行動瀏覽器對空串流 addTrack 後維持黑畫面。
  const localHidden = Boolean(session?.classroom && !video);
  view.local.hidden = localHidden;
  view['local-avatar'].hidden = !localHidden;
  const currentLocalTrack = view.local.srcObject?.getVideoTracks?.()[0] ?? null;
  if (video) {
    if (currentLocalTrack !== video) view.local.srcObject = new MediaStream([video]);
    ensureVideoPlaying(view.local);
  } else if (view.local.srcObject) {
    view.local.srcObject = null;
  }
  const shareCamera = view['local-share-camera'];
  const hasShareCamera = Boolean(session?.classroom && devices.share && devices.camera);
  if (view['toggle-share-camera']) {
    view['toggle-share-camera'].hidden = !hasShareCamera;
    view['toggle-share-camera'].setAttribute('aria-pressed', String(showShareCamera));
    view['toggle-share-camera'].textContent = showShareCamera ? '隱藏小鏡頭' : '顯示小鏡頭';
  }
  const cameraPreview = (hasShareCamera && showShareCamera) ? devices.camera : null;
  shareCamera.hidden = !cameraPreview;
  if ((shareCamera.srcObject?.getVideoTracks()[0] ?? null) !== cameraPreview) {
    shareCamera.srcObject = cameraPreview ? new MediaStream([cameraPreview]) : null;
  }
  if (cameraPreview) ensureVideoPlaying(shareCamera);
  updateMaterial();
  session?.group?.refreshGallery();
  const previewTrack = session ? null : devices.camera;
  view.preview.hidden = !previewTrack;
  view['preview-placeholder'].hidden = !view.preview.hidden;
  if ((view.preview.srcObject?.getVideoTracks?.()[0] ?? null) !== previewTrack) {
    view.preview.srcObject = previewTrack ? new MediaStream([previewTrack]) : null;
  }
  if (previewTrack) ensureVideoPlaying(view.preview);
  updateMicCheck();
  const labels = {
    mic: ['開啟麥克風', '關閉麥克風'],
    camera: ['開啟相機', '關閉相機'],
    share: ['分享畫面', '停止分享'],
  };
  for (const [key, [off, on]] of Object.entries(labels)) {
    for (const button of deviceButtons[key]) {
      const label = devices[key] ? on : off;
      const compact = lightTheme && session?.classroom &&
        (button === view.mic ? '麥克風' : button === view.camera ? '相機' : null);
      button.textContent = compact || label;
      if (compact) button.setAttribute('aria-label', label);
      else button.removeAttribute('aria-label');
      button.setAttribute('aria-pressed', String(Boolean(devices[key])));
    }
  }
}

function updateMaterial() {
  const grid = view['group-videos'];
  const stage = view['share-stage'];
  const previous = stage.firstElementChild;
  const next = session?.classroom
    ? (devices.share ? view['local-tile'] : stage.querySelector('.presenting') ?? grid.querySelector('.presenting'))
    : null;
  if (previous && previous !== next) {
    previous.classList.remove('shared-content');
    if (document.fullscreenElement === previous) document.exitFullscreen().catch(report);
    if (previous === view['local-tile']) grid.prepend(previous);
    else if (previous.dataset.remoteShare) previous.remove();
    else grid.append(previous);
  }
  if (next && next !== previous) {
    next.hidden = false;
    next.classList.add('shared-content');
    stage.append(next);
    const movedVideo = next.querySelector('video');
    if (movedVideo) ensureVideoPlaying(movedVideo);
  }
  stage.hidden = !next;
  session?.classroom?.material(Boolean(next));
}

function updateMicCheck() {
  const track = session ? null : devices.mic;
  if (micCheck && micCheck.track !== track) {
    clearInterval(micCheck.timer);
    micCheck.context.close().catch(() => {});
    micCheck = null;
  }
  view['mic-check'].hidden = !track || !window.AudioContext;
  if (view['mic-check'].hidden || micCheck) return;
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  const source = context.createMediaStreamSource(new MediaStream([track]));
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const meanSquare = samples.reduce((total, sample) => total + sample ** 2, 0) / samples.length;
    view['mic-level'].value = Math.min(1, Math.sqrt(meanSquare) * 4);
  }, 125);
  micCheck = { track, timer, context };
  view['mic-level'].value = 0;
  context.resume().catch(() => {});
}

async function syncTracks() {
  const tracks = { audio: devices.mic, video: devices.share || devices.camera };
  if (session?.group) {
    return session.group.devices(tracks.audio, tracks.video, Boolean(devices.share), {
      camera: devices.camera,
      share: devices.share,
      shareAudio: devices.shareAudio,
    });
  }
  if (!connection) return;
  await Promise.all(connection.pc.getTransceivers().map(({ sender, receiver }) =>
    sender.replaceTrack(tracks[receiver.track.kind]),
  ));
}

function readSavedDeviceId(key) {
  try {
    return localStorage.getItem(DEVICE_STORAGE_KEYS[key]) ?? '';
  } catch {
    return '';
  }
}

function saveDeviceId(key, deviceId) {
  selectedDevices[key] = deviceId;
  try {
    if (deviceId) localStorage.setItem(DEVICE_STORAGE_KEYS[key], deviceId);
    else localStorage.removeItem(DEVICE_STORAGE_KEYS[key]);
  } catch { /* Continue with in-memory preference when storage is blocked. */ }
}

function buildMediaConstraints(key, deviceId = selectedDevices[key]) {
  if (key === 'mic') {
    return { audio: deviceId ? { deviceId: { exact: deviceId } } : true, video: false };
  }
  return { audio: false, video: deviceId ? { deviceId: { exact: deviceId } } : true };
}

async function captureUserMedia(key, preferredId = selectedDevices[key]) {
  try {
    return await navigator.mediaDevices.getUserMedia(buildMediaConstraints(key, preferredId));
  } catch (error) {
    const canFallback = preferredId && (error?.name === 'OverconstrainedError' || error?.name === 'NotFoundError');
    if (!canFallback) throw error;
    const stream = await navigator.mediaDevices.getUserMedia(buildMediaConstraints(key, ''));
    saveDeviceId(key, '');
    const fallbackLabel = key === 'mic' ? '麥克風' : '相機';
    status(`先前選擇的${fallbackLabel}已無法使用，已改用系統預設裝置。`);
    return stream;
  }
}

async function refreshDeviceLists() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const request = ++deviceListRequest;
  let allDevices = [];
  try {
    allDevices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return;
  }
  if (request !== deviceListRequest) return;
  const kindMap = {
    mic: ['audioinput', '系統預設麥克風', '麥克風'],
    camera: ['videoinput', '系統預設相機', '相機'],
  };
  for (const [key, [kind, defaultLabel, fallbackPrefix]] of Object.entries(kindMap)) {
    const selects = deviceSourceSelects[key];
    if (!selects.length) continue;
    const rawList = allDevices.filter(device => device.kind === kind);
    const seen = new Set();
    const items = [];
    let index = 1;
    for (const device of rawList) {
      if (!device.deviceId || seen.has(device.deviceId)) continue;
      seen.add(device.deviceId);
      const label = device.label?.trim() || `${fallbackPrefix} ${index}（授權後顯示名稱）`;
      items.push({ value: device.deviceId, label });
      index++;
    }
    const activeId = selectedDevices[key];
    const pending = activeId && !seen.has(activeId);
    for (const select of selects) {
      select.replaceChildren(
        new Option(defaultLabel, ''),
        ...items.map(item => new Option(item.label, item.value)),
      );
      if (pending) {
        const option = new Option(`已記住的${fallbackPrefix}（開啟時確認）`, activeId);
        option.disabled = true;
        select.append(option);
      } else if (!items.length) {
        select.options[0].text = rawList.length
          ? `請先開啟${fallbackPrefix}並授權`
          : `尚未偵測到${fallbackPrefix}`;
      }
      select.value = activeId;
    }
  }
  return allDevices;
}

async function recoverTeacherMic(track) {
  if (recoveringMic === track) return;
  recoveringMic = track;
  const current = session;
  const generation = deviceGeneration;
  const active = mic => session === current && deviceGeneration === generation &&
    devices.mic === mic && recoveringMic === track;
  let replacement;
  try {
    status('麥克風已中斷，正在尋找內建麥克風…', { tone: 'warn' });
    const inputs = await navigator.mediaDevices.enumerateDevices();
    if (!active(track)) return;
    const excluded = ['default', 'communications', track.getSettings().deviceId];
    const candidates = inputs.filter(({ kind, deviceId, label }) =>
      kind === 'audioinput' && deviceId && !excluded.includes(deviceId) &&
      !/USB|Bluetooth|藍牙|耳機|headset|webcam|virtual|external|外接/i.test(label));
    const backup = candidates.find(input => /內建|內置|内置|built[ -]?in|internal|integrated/i.test(input.label))
      ?? candidates.find(input => /microphone array|麥克風陣列|麦克风阵列/i.test(input.label));
    if (!backup) throw new Error('找不到內建麥克風');
    const stream = await navigator.mediaDevices.getUserMedia(buildMediaConstraints('mic', backup.deviceId));
    [replacement] = stream.getAudioTracks();
    if (!active(track)) {
      replacement?.stop();
      return;
    }
    if (replacement?.readyState !== 'live') throw new Error('內建麥克風無法使用');
    devices.mic = replacement;
    bindTrackEnded('mic', replacement);
    track.stop();
    await syncTracks();
    if (!active(replacement)) return;
    // Keep the teacher's saved preference for the next page load.
    selectedDevices.mic = backup.deviceId;
    updateControls();
    status(`麥克風已中斷，已自動切換至內建麥克風（${backup.label}）。`, { tone: 'warn', duration: 12000 });
  } catch {
    if (!active(track) && !(replacement && active(replacement))) return;
    stopDevice('mic');
    status('麥克風已中斷，無法自動切換至內建麥克風。請在「課堂工具」選擇來源後重新開啟。', { tone: 'warn', persist: true });
    syncTracks().catch(report);
  } finally {
    if (recoveringMic === track) recoveringMic = null;
    void refreshDeviceLists();
  }
}

function bindTrackEnded(key, track) {
  track.onended = () => {
    if (devices[key] !== track) return;
    if (key === 'mic' && session?.teacher && track.enabled) {
      void recoverTeacherMic(track);
      return;
    }
    stopDevice(key);
    if (key !== 'share') {
      const label = key === 'mic' ? '麥克風' : '相機';
      status(`${label}已中斷，請確認來源後重新開啟。`);
    }
    syncTracks().catch(report);
    void refreshDeviceLists();
  };
}

async function switchDeviceSource(key, nextDeviceId) {
  if (key === 'mic') recoveringMic = null;
  const current = session;
  const generation = deviceGeneration;
  const previousId = selectedDevices[key];
  const oldTrack = devices[key];
  saveDeviceId(key, nextDeviceId);
  for (const select of deviceSourceSelects[key]) select.value = nextDeviceId;
  if (!oldTrack) return;
  const buttons = deviceButtons[key];
  const selects = deviceSourceSelects[key];
  for (const button of buttons) button.disabled = true;
  for (const select of selects) select.disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('請使用 localhost 或受信任的 HTTPS 開啟會議。');
    }
    const stream = await captureUserMedia(key, nextDeviceId);
    const [newTrack] = key === 'mic' ? stream.getAudioTracks() : stream.getVideoTracks();
    if (session !== current || deviceGeneration !== generation || devices[key] !== oldTrack) {
      for (const captured of stream.getTracks()) captured.stop();
      return;
    }
    if (!newTrack) {
      for (const captured of stream.getTracks()) captured.stop();
      throw new Error('未取得所選的影音來源。');
    }
    devices[key] = newTrack;
    bindTrackEnded(key, newTrack);
    try {
      await syncTracks();
    } catch (error) {
      if (devices[key] === newTrack && session === current && deviceGeneration === generation) {
        devices[key] = oldTrack.readyState === 'live' ? oldTrack : null;
        newTrack.stop();
        updateControls();
        await syncTracks();
      }
      throw error;
    } finally {
      if (devices[key] !== oldTrack) oldTrack.stop();
    }
    updateControls();
    if (session === current && deviceGeneration === generation &&
        devices[key] === newTrack && selectedDevices[key] === nextDeviceId) {
      status(key === 'mic' ? '已切換麥克風來源。' : '已切換相機來源。');
    }
  } catch (error) {
    saveDeviceId(key, previousId);
    for (const select of deviceSourceSelects[key]) select.value = previousId;
    if (session === current && deviceGeneration === generation) {
      status(error.name === 'NotAllowedError' ? '未取得新裝置權限，已保留原裝置。' : error.message);
    }
  } finally {
    for (const button of buttons) button.disabled = false;
    for (const select of selects) select.disabled = false;
    void refreshDeviceLists();
  }
}

async function toggleDevice(key) {
  const current = session;
  const generation = deviceGeneration;
  const preferredId = selectedDevices[key];
  if (key === 'share' && !current) return;
  const captureShareAudio = key === 'share' && Boolean(current?.group && current.shareAudio);
  const buttons = deviceButtons[key];
  const selects = deviceSourceSelects[key] ?? [];
  for (const button of buttons) button.disabled = true;
  for (const select of selects) select.disabled = true;
  try {
    if (devices[key]) {
      stopDevice(key);
    } else {
      if (!navigator.mediaDevices) throw new Error('請使用 localhost 或受信任的 HTTPS 開啟會議。');
      if (key === 'share' && !navigator.mediaDevices.getDisplayMedia) {
        throw new Error('此瀏覽器未提供畫面分享，請改用桌面瀏覽器。');
      }
      const displayOptions = captureShareAudio
        ? { video: true, audio: { restrictOwnAudio: true }, windowAudio: 'window', systemAudio: 'include', selfBrowserSurface: 'exclude' }
        : { video: true };
      const stream = key === 'share'
        ? await navigator.mediaDevices.getDisplayMedia(displayOptions)
        : await captureUserMedia(key);
      const [track] = key === 'mic' ? stream.getAudioTracks() : stream.getVideoTracks();
      if (session !== current || deviceGeneration !== generation) {
        for (const captured of stream.getTracks()) captured.stop();
        return;
      }
      if (!track) {
        for (const captured of stream.getTracks()) captured.stop();
        throw new Error('未取得所選的影音來源。');
      }
      devices[key] = track;
      if (captureShareAudio) {
        const [audio] = stream.getAudioTracks();
        devices.shareAudio = audio ?? null;
        if (audio) audio.onended = () => {
          if (devices.shareAudio !== audio) return;
          devices.shareAudio = null;
          syncTracks().then(() => {
            if (session === current && devices.share === track && !devices.shareAudio) {
              status('教材音訊已停止，畫面會繼續分享。');
            }
          }).catch(report);
        };
      }
      bindTrackEnded(key, track);
      if (key !== 'share') void refreshDeviceLists();
    }
    updateControls();
    await syncTracks();
    if (captureShareAudio && devices.share && session === current && deviceGeneration === generation) {
      status(devices.shareAudio ? '正在分享畫面與教材音訊。' : '正在分享畫面。瀏覽器未提供教材音訊。');
    }
    if (!current && preferredId === selectedDevices[key]) status('');
  } catch (error) {
    if (session === current && deviceGeneration === generation) {
      status(error.name === 'NotAllowedError' ? '未取得裝置權限，或已取消分享。' : error.message);
    }
  } finally {
    for (const button of buttons) button.disabled = false;
    for (const select of selects) select.disabled = false;
  }
}

for (const [key, buttons] of Object.entries(deviceButtons)) {
  for (const button of buttons) button.addEventListener('click', () => {
    resumeVisibleVideos();
    void toggleDevice(key);
  });
}
for (const [key, selects] of Object.entries(deviceSourceSelects)) {
  for (const select of selects) {
    select.addEventListener('change', () => {
      void switchDeviceSource(key, select.value);
    });
  }
}
navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  const mic = devices.mic;
  const id = mic?.getSettings().deviceId;
  const inputs = await refreshDeviceLists();
  if (session?.teacher && mic && mic === devices.mic && mic.enabled &&
      id && id !== 'default' && id !== 'communications' &&
      inputs?.some(input => input.kind === 'audioinput' && input.deviceId) &&
      !inputs.some(input => input.deviceId === id)) {
    void recoverTeacherMic(mic);
  }
});
window.addEventListener('focus', refreshDeviceLists);
view['light-tools-menu'].addEventListener('toggle', event => {
  if (event.newState === 'open') void refreshDeviceLists();
});
void refreshDeviceLists();
if (view['group-panel']) {
  view['group-panel'].addEventListener('pointerdown', resumeVisibleVideos, { passive: true });
}
if (view['toggle-share-camera']) {
  view['toggle-share-camera'].addEventListener('click', () => {
    showShareCamera = !showShareCamera;
    updateControls();
  });
}
view.leave.addEventListener('click', () => leave());
view['record-lesson'].addEventListener('click', () => {
  try {
    session?.recording?.toggle(devices.share || devices.camera, devices.mic);
  } catch (error) {
    report(error);
  }
});
window.addEventListener('beforeunload', event => {
  if (!session?.recording?.active()) return;
  event.preventDefault();
  event.returnValue = true;
});
view.copy.addEventListener('click', async () => {
  const current = session;
  try {
    await navigator.clipboard.writeText(view.link.value);
    if (session !== current) return;
    const confirmation = view['copy-confirmation'];
    if (lightTheme && current?.classroom && confirmation) {
      clearTimeout(copyConfirmationTimer);
      confirmation.textContent = '已複製';
      copyConfirmationTimer = setTimeout(() => { confirmation.textContent = ''; }, 2600);
    } else status('已複製邀請連結。');
  } catch {
    if (session !== current) return;
    view.link.hidden = false;
    view['invite-label'].hidden = false;
    view.link.focus();
    view.link.select();
    status('請複製已選取的邀請連結。');
  }
});
if (view['show-qr']) {
  view['show-qr'].addEventListener('click', () => {
    const lessonName = !view['live-lesson-title'].hidden ? view['live-lesson-title'].textContent.trim() : '';
    openInviteQrDialog({
      url: view.link.value,
      subtitle: lessonName || '掃描立即加入會議',
      filenameBase: lessonName || view['classroom-brand-unit']?.textContent || 'SOIL Meet',
    });
  });
}
if (view['invite-qr-dialog']) {
  const dialog = view['invite-qr-dialog'];
  const setQrStatus = text => {
    clearTimeout(qrStatusTimer);
    view['invite-qr-status'].textContent = text;
    if (text) qrStatusTimer = setTimeout(() => { view['invite-qr-status'].textContent = ''; }, 2800);
  };
  view['close-invite-qr'].addEventListener('click', closeInviteQrDialog);
  view['dismiss-invite-qr'].addEventListener('click', closeInviteQrDialog);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) closeInviteQrDialog();
  });
  view['invite-qr-url'].addEventListener('focus', () => view['invite-qr-url'].select());
  view['copy-invite-qr'].addEventListener('click', async () => {
    if (!qrCurrent?.url) return;
    try {
      await navigator.clipboard.writeText(qrCurrent.url);
      setQrStatus('已複製學生入班連結。');
    } catch {
      view['invite-qr-url'].focus();
      view['invite-qr-url'].select();
      setQrStatus('請複製已選取的入班網址。');
    }
  });
  view['download-invite-qr'].addEventListener('click', async () => {
    if (!qrCurrent?.url) return;
    const btn = view['download-invite-qr'];
    btn.disabled = true;
    try {
      const blob = await renderQrPngBlob(qrCurrent.url, { pixelSize: 720, caption: qrCurrent.url });
      download(blob, qrCurrent.filenameBase, '學生入班QR.png');
      setQrStatus('已下載高解析 QR Code 圖檔（PNG）。');
    } catch (error) {
      setQrStatus(error instanceof Error ? error.message : '下載 QR Code 失敗。');
    } finally {
      btn.disabled = false;
    }
  });
}
window.addEventListener('pagehide', () => {
  if (session) leave();
  else stopDevices();
});
void configureEntry();
