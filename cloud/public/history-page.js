import { attachmentCard, classroomResponse, readChatFile } from './attachments.js';
import { download } from './download.js';

const view = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const prefix = document.documentElement.dataset.entryPrefix
  || (location.pathname.startsWith('/tec/') ? '/tec' : '/ntputec');
if (view['back-to-teacher']) view['back-to-teacher'].href = prefix + '/teacher';
const credentialsPrefix = prefix === '/tec' ? 'classroom-chat:tec:' : 'classroom-chat:';
const historyTokenKey = 'classroom-history-token:' + prefix;
const zone = 'Asia/Taipei';
const time = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone });
const day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zone });
const tabs = [...view['lesson-tabs'].querySelectorAll('button')];
const categories = {
  messages: '留言', poll: '投票', 'word-cloud': '文字雲', 'short-answer': '簡答題', rating: '量表評分',
  breakout: '分組討論', points: '課堂加分', attachments: '附件', captions: '字幕逐字稿',
};
const captionLanguages = [
  ['all', '全部語言'],
  ['zh', '繁體中文'],
  ['en', 'English'],
  ['ja', '日本語'],
  ['vi', 'Tiếng Việt'],
  ['th', 'ภาษาไทย'],
];
const captionLangLabels = Object.fromEntries(captionLanguages.slice(1));
let localLessons = [];
let lessons = [];
let selected;
let archive;
let tab = 'overview';
let request;
let showingTrash = false;
let managing = false;
let pendingPurge;
let historyToken = '';
let allLessonsLoaded = false;

view['back-to-teacher'].href = prefix + '/teacher';

function readSavedHistoryToken() {
  try { return sessionStorage.getItem(historyTokenKey) || ''; }
  catch { return ''; }
}

function saveHistoryToken(token) {
  historyToken = token || '';
  try {
    if (historyToken) sessionStorage.setItem(historyTokenKey, historyToken);
    else sessionStorage.removeItem(historyTokenKey);
  } catch { /* Continue with in-memory token when sessionStorage is unavailable. */ }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, callback) {
  const button = element('button', label);
  button.type = 'button';
  button.onclick = callback;
  return button;
}

async function post(path, data, signal) {
  const response = await classroomResponse(await fetch(prefix + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal,
  }));
  return response.json();
}

function credential(lesson = selected) {
  return {
    room: lesson.room,
    ...(lesson.resume ? { resume: lesson.resume } : {}),
    ...(historyToken ? { historyToken } : {}),
  };
}

function mergeLessons(localList, remoteList = []) {
  const byRoom = new Map();
  for (const item of localList) byRoom.set(item.room, { ...item });
  for (const item of remoteList) {
    const existing = byRoom.get(item.room);
    byRoom.set(item.room, { ...(existing ?? {}), ...item });
  }
  return [...byRoom.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function updateUnlockUi() {
  view['all-lessons-badge'].hidden = !allLessonsLoaded;
  view['toggle-all-lessons'].hidden = allLessonsLoaded;
  view['lock-all-lessons'].hidden = !allLessonsLoaded;
  view['history-scope-note'].hidden = allLessonsLoaded;
}

function openUnlockForm() {
  view['unlock-error'].hidden = true;
  view['unlock-error'].textContent = '';
  view['teacher-unlock-form'].hidden = false;
  view['history-teacher-code'].focus();
}

function closeUnlockForm() {
  view['teacher-unlock-form'].hidden = true;
  view['history-teacher-code'].value = '';
  view['history-teacher-code'].type = 'password';
  view['toggle-history-code'].textContent = '顯示';
  view['toggle-history-code'].setAttribute('aria-pressed', 'false');
  view['unlock-error'].hidden = true;
  view['unlock-error'].textContent = '';
}

function exportText(name, text, type = 'text/plain') {
  download(new Blob([text], { type: type + ';charset=utf-8' }), archive.title, name);
}

function exportCsv(name, rows) {
  const cell = value => {
    const text = String(value);
    const safe = typeof value === 'string' && /^\s*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  exportText(name, '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n'), 'text/csv');
}

function renderLessons() {
  const query = view['lesson-search'].value.trim().toLocaleLowerCase('zh-TW');
  const date = view['lesson-date'].value;
  const activeCount = lessons.filter(lesson => !lesson.trashedAt).length;
  const trashCount = lessons.length - activeCount;
  const poolCount = showingTrash ? trashCount : activeCount;
  const visible = lessons.filter(lesson => {
    if (Boolean(lesson.trashedAt) !== showingTrash) return false;
    if (!lesson.title.toLocaleLowerCase('zh-TW').includes(query)) return false;
    if (!date) return true;
    const parts = Object.fromEntries(day.formatToParts(lesson.createdAt).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}` === date;
  });
  const filtering = Boolean(query || date);
  view['clear-lesson-filters'].hidden = !filtering;
  view['show-history-trash'].textContent = trashCount > 0 ? `垃圾桶 (${trashCount})` : '垃圾桶';
  view['lesson-count'].textContent = poolCount === 0
    ? ''
    : filtering
      ? `${visible.length} / ${poolCount} 堂`
      : `共 ${poolCount} 堂`;
  view.lessons.replaceChildren(...visible.map(lesson => {
    const item = element('li');
    const formattedTime = time.format(lesson.createdAt);
    const button = action('', () => selectLesson(lesson, true));
    button.setAttribute('aria-current', String(lesson === selected));
    button.title = `${lesson.title} · ${formattedTime}`;
    button.append(element('strong', lesson.title), element('small', formattedTime));
    item.append(button);
    return item;
  }));
  view['lesson-list-status'].textContent = visible.length ? '' : filtering ? '找不到符合條件的課堂。'
    : showingTrash ? '垃圾桶目前沒有課堂。'
      : allLessonsLoaded ? '目前尚無任何課堂紀錄。'
        : '此瀏覽器尚無開課紀錄，可按「載入全部課堂」查詢其他裝置的紀錄。';
  return visible;
}

function updateHistoryActions() {
  const trashed = Boolean(selected?.trashedAt);
  view['export-lesson'].hidden = trashed;
  view['lesson-tabs'].hidden = trashed;
  view['trash-lesson'].hidden = trashed;
  view['trash-lesson'].disabled = managing || Boolean(archive?.active);
  view['restore-lesson'].hidden = !trashed;
  view['restore-lesson'].disabled = managing;
  view['purge-lesson'].hidden = !trashed;
  view['purge-lesson'].disabled = managing;
}

function showLessonHeader(lesson, focus) {
  view['lesson-title'].textContent = lesson.title;
  view['lesson-time'].textContent = time.format(lesson.createdAt);
  view['lesson-time'].dateTime = new Date(lesson.createdAt).toISOString();
  view['lesson-detail'].hidden = false;
  updateHistoryActions();
  if (focus) {
    view['lesson-title'].tabIndex = -1;
    view['lesson-title'].focus();
  }
}

async function selectLesson(lesson, showOnMobile = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  selected = lesson;
  archive = null;
  tab = 'overview';
  view['history-layout'].classList.toggle('show-detail', showOnMobile);
  renderLessons();
  view['lesson-detail'].hidden = true;
  if (lesson.trashedAt) {
    view['lesson-status'].textContent = '';
    view['lesson-content'].replaceChildren(element('p', '已移到垃圾桶 · ' + time.format(lesson.trashedAt)));
    showLessonHeader(lesson, showOnMobile);
    return;
  }
  view['lesson-status'].textContent = '正在讀取課堂紀錄…';
  try {
    const result = await post('/class-chat-export', { ...credential(), scope: 'history' }, controller.signal);
    if (request !== controller) return;
    archive = result;
    view['lesson-status'].textContent = archive.active ? '課堂正在進行，結束後可移到垃圾桶。' : '';
    showLessonHeader(archive, showOnMobile);
    showTab(tab);
  } catch (error) {
    if (request === controller) view['lesson-status'].textContent = error.message;
  }
}

function selectFirstLesson() {
  const first = renderLessons()[0];
  if (first) {
    void selectLesson(first);
  } else {
    request?.abort();
    request = null;
    selected = null;
    archive = null;
    view['history-layout'].classList.remove('show-detail');
    view['lesson-detail'].hidden = true;
    view['lesson-status'].textContent = '';
  }
}

function feedback(message) {
  view['lesson-feedback'].hidden = !message;
  view['lesson-feedback'].textContent = message;
}

async function changeArchive(operation, lesson = selected) {
  if (!lesson || managing) return;
  managing = true;
  updateHistoryActions();
  feedback('');
  try {
    const result = await post('/class-history-manage', {
      ...credential(lesson), action: operation, confirm: operation === 'purge',
    });
    if (operation === 'purge') {
      lessons = lessons.filter(item => item !== lesson);
      localLessons = localLessons.filter(item => item.room !== lesson.room);
      try { localStorage.removeItem(credentialsPrefix + lesson.room); }
      catch { /* The server already deleted the record. */ }
    } else {
      lesson.trashedAt = result.trashedAt;
      const localMatch = localLessons.find(item => item.room === lesson.room);
      if (localMatch) localMatch.trashedAt = result.trashedAt;
    }
    if (selected === lesson) selectFirstLesson();
    else renderLessons();
    feedback(operation === 'trash' ? '課堂已移到垃圾桶。' : operation === 'restore' ? '課堂已還原。' : '課堂已永久刪除。');
  } catch (error) {
    feedback(error.message);
  } finally {
    managing = false;
    updateHistoryActions();
  }
}

function fileCard(attachment) {
  const access = credential();
  const signal = request.signal;
  return attachmentCard(attachment, {
    read: id => readChatFile(prefix, access, id, signal),
    remove: id => post('/class-chat-file-remove', { ...access, id }, signal),
    changed(updated) {
      if (signal.aborted) return;
      const message = archive.messages.find(item => item.attachment?.id === updated.id);
      if (message) message.attachment = updated;
      showTab(tab);
    },
  });
}

function showMessages(container, focusId) {
  const controls = element('div', undefined, 'history-actions');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜尋發言人、留言或檔名';
  search.setAttribute('aria-label', search.placeholder);
  controls.append(search, action('下載留言 TXT', () => exportText('課堂留言.txt',
    archive.messages.map(message => `${time.format(new Date(message.at))} ${message.announcement ? '［教師公告］' : ''}${message.name}：${message.text}` +
      (message.attachment ? ` ［附件：${message.attachment.filename}］` : '')).join('\r\n\r\n'))));
  const list = element('div');
  container.append(controls, list);
  function render() {
    const query = search.value.trim().toLocaleLowerCase('zh-TW');
    const filtered = archive.messages.filter(message => `${message.name} ${message.text} ${message.attachment?.filename ?? ''}`
      .toLocaleLowerCase('zh-TW').includes(query));
    list.replaceChildren(...filtered.map(message => {
      const row = element('article', undefined, 'history-record');
      row.dataset.message = message.id;
      row.append(element('strong', (message.announcement ? '［教師公告］' : '') + message.name),
        element('small', time.format(new Date(message.at))));
      if (message.text) row.append(element('p', message.text));
      if (message.attachment) row.append(fileCard(message.attachment));
      return row;
    }));
    if (!filtered.length) list.append(element('p', query ? '找不到符合的留言。' : '這堂課沒有留言。'));
  }
  search.oninput = render;
  render();
  if (focusId) {
    const message = list.querySelector(`[data-message="${CSS.escape(focusId)}"]`);
    if (message) { message.tabIndex = -1; message.focus(); }
  }
}

function showActivity(container, kind) {
  const activities = archive.activities.filter(item => item.kind === kind);
  if (!activities.length) { container.append(element('p', '這堂課沒有已儲存的活動資料。')); return; }
  const select = element('select');
  select.setAttribute('aria-label', `選擇${categories[kind]}`);
  select.append(...activities.map((item, index) => new Option(`${index + 1}．${item.question ?? item.topic}`, index)));
  const result = element('section', undefined, 'history-record');
  container.append(select, result);
  select.onchange = () => {
    const item = activities[Number(select.value)];
    result.replaceChildren(element('h3', item.question ?? item.topic));
    if (kind === 'poll') {
      const total = item.counts.reduce((sum, count) => sum + count, 0);
      result.append(element('p', `總票數 ${total} 票`));
      const rows = item.options.map((option, index) => [option, item.counts[index], (total ? item.counts[index] / total * 100 : 0).toFixed(1) + '%']);
      for (const [option, votes, percent] of rows) {
        const bar = element('meter');
        bar.max = Math.max(1, total);
        bar.value = votes;
        bar.setAttribute('aria-label', option);
        const row = element('div', undefined, 'history-vote');
        row.append(element('span', option), bar, element('span', `${votes} 票 · ${percent}`));
        result.append(row);
      }
      result.append(action('下載投票 CSV', () => exportCsv('投票統計.csv', [['題目', item.question], ['選項', '票數', '比例'], ...rows])));
    } else if (kind === 'word-cloud') {
      const words = [...item.words].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, 'zh-TW'));
      const cloud = element('div', undefined, 'history-cloud');
      cloud.setAttribute('aria-hidden', 'true');
      for (const word of words) {
        const tag = element('span', word.text);
        tag.style.fontSize = `${0.9 + 1.15 * word.count / words[0].count}rem`;
        cloud.append(tag);
      }
      const list = element('ol');
      list.append(...words.map(word => element('li', `${word.text} · ${word.count} 次`)));
      result.append(words.length ? cloud : element('p', '尚無關鍵詞。'), list,
        action('下載詞頻 CSV', () => exportCsv('文字雲詞頻.csv', [['題目', item.question], ['關鍵詞', '次數'],
          ...words.map(word => [word.text, word.count])])));
    } else if (kind === 'short-answer') {
      const answers = item.answers ?? [];
      result.append(element('p', `共收到 ${answers.length} 則匿名回答`));
      if (answers.length) {
        const list = element('ol', undefined, 'history-sa-list');
        for (const ans of answers) {
          const li = element('li');
          li.append(element('p', ans.text), element('small', time.format(new Date(ans.at))));
          list.append(li);
        }
        result.append(list);
      } else {
        result.append(element('p', '尚無回答。'));
      }
      result.append(action('下載簡答 CSV', () => exportCsv('簡答紀錄.csv', [
        ['題目', item.question],
        ['序號', '匿名回答', '時間'],
        ...answers.map((ans, idx) => [idx + 1, ans.text, time.format(new Date(ans.at))]),
      ])));
    } else if (kind === 'rating') {
      const counts = item.counts ?? [0, 0, 0, 0, 0];
      const total = counts.reduce((sum, count) => sum + count, 0);
      const weighted = counts.reduce((sum, count, idx) => sum + count * (idx + 1), 0);
      const average = total ? (weighted / total).toFixed(1) : '—';
      const scaleNote = (item.lowLabel || item.highLabel)
        ? ` · 1：${item.lowLabel || '最低'} ～ 5：${item.highLabel || '最高'}`
        : '';
      result.append(element('p', `平均 ${average} 分 · 共 ${total} 人評分${scaleNote}`));
      const rows = [5, 4, 3, 2, 1].map(score => {
        const count = counts[score - 1] ?? 0;
        const pct = (total ? count / total * 100 : 0).toFixed(1) + '%';
        const label = score === 1 && item.lowLabel ? `1 分（${item.lowLabel}）`
          : score === 5 && item.highLabel ? `5 分（${item.highLabel}）`
          : `${score} 分`;
        return [label, count, pct];
      });
      for (const [label, count, pct] of rows) {
        const bar = element('meter');
        bar.max = Math.max(1, total);
        bar.value = count;
        bar.setAttribute('aria-label', label);
        const row = element('div', undefined, 'history-vote');
        row.append(element('span', label), bar, element('span', `${count} 人 · ${pct}`));
        result.append(row);
      }
      result.append(action('下載評分 CSV', () => exportCsv('量表評分.csv', [
        ['題目', item.question],
        ['平均分', average],
        ['分數', '人數', '比例'],
        ...rows,
      ])));
    } else {
      result.append(element('p', `開始 ${time.format(item.startedAt)} · 設定 ${item.minutes} 分鐘`));
      if (item.endedAt) result.append(element('p', `結束 ${time.format(item.endedAt)}`));
      const list = element('ul', undefined, 'history-groups');
      list.append(...item.groups.map(group => element('li', `第 ${group.number} 組　${group.students.join('、') || '尚無成員'}`)));
      result.append(list);
    }
  };
  select.onchange();
}

function formatSrtTime(ms) {
  const safe = Math.max(0, Math.floor(ms));
  const hours = String(Math.floor(safe / 3600000)).padStart(2, '0');
  const minutes = String(Math.floor((safe % 3600000) / 60000)).padStart(2, '0');
  const seconds = String(Math.floor((safe % 60000) / 1000)).padStart(2, '0');
  const millis = String(safe % 1000).padStart(3, '0');
  return `${hours}:${minutes}:${seconds},${millis}`;
}

function showCaptions(container) {
  const captions = archive.captions ?? [];
  if (!captions.length) {
    container.append(element('p', '這堂課沒有即時字幕紀錄。'));
    return;
  }
  const controls = element('div', undefined, 'history-actions');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜尋逐字稿關鍵字';
  search.setAttribute('aria-label', search.placeholder);
  const langSelect = element('select');
  langSelect.setAttribute('aria-label', '選擇字幕逐字稿語言');
  langSelect.append(...captionLanguages.map(([code, label]) => new Option(label, code)));

  const captionTextFor = (item, lang) => {
    const texts = item.texts ?? {};
    if (lang === 'all') {
      const parts = [];
      for (const [code, label] of captionLanguages.slice(1)) {
        if (texts[code]) parts.push(`[${label}] ${texts[code]}`);
      }
      return parts.length ? parts.join('\r\n') : (item.rawText ?? '');
    }
    return texts[lang] || texts.zh || item.rawText || '';
  };

  controls.append(
    search,
    langSelect,
    action('下載逐字稿 TXT', () => {
      const lang = langSelect.value;
      const suffix = lang === 'all' ? '全部語言' : captionLangLabels[lang];
      const body = captions.map(item =>
        `${time.format(new Date(item.at))} ${item.speaker}：\r\n${captionTextFor(item, lang)}`,
      ).join('\r\n\r\n');
      exportText(`字幕逐字稿-${suffix}.txt`, body);
    }),
    action('下載字幕 SRT', () => {
      const lang = langSelect.value === 'all' ? 'zh' : langSelect.value;
      const originMs = Math.min(archive.createdAt ?? captions[0].startedAt, captions[0].startedAt);
      const blocks = captions.map((item, index) => {
        const startMs = Math.max(0, item.startedAt - originMs);
        const nextStart = captions[index + 1] ? Math.max(startMs + 800, captions[index + 1].startedAt - originMs - 100) : startMs + 4000;
        const endMs = Math.min(nextStart, startMs + 6000);
        const text = captionTextFor(item, lang);
        return `${index + 1}\r\n${formatSrtTime(startMs)} --> ${formatSrtTime(endMs)}\r\n${text}`;
      });
      exportText(`字幕-${lang}.srt`, blocks.join('\r\n\r\n') + '\r\n');
    }),
  );

  const list = element('div');
  container.append(controls, list);

  function render() {
    const query = search.value.trim().toLocaleLowerCase('zh-TW');
    const lang = langSelect.value;
    const filtered = captions.filter(item => {
      if (!query) return true;
      const pool = [item.speaker, item.rawText, ...Object.values(item.texts ?? {})].join(' ').toLocaleLowerCase('zh-TW');
      return pool.includes(query);
    });
    list.replaceChildren(...filtered.map(item => {
      const row = element('article', undefined, 'history-record');
      row.append(element('strong', item.speaker), element('small', time.format(new Date(item.at))));
      const texts = item.texts ?? {};
      if (lang === 'all') {
        row.append(element('p', texts.zh || item.rawText || ''));
        const translations = element('div', undefined, 'history-caption-translations');
        for (const [code, label] of captionLanguages.slice(2)) {
          if (texts[code]) translations.append(element('p', `${label}：${texts[code]}`));
        }
        if (translations.children.length) row.append(translations);
      } else {
        row.append(element('p', texts[lang] || texts.zh || item.rawText || ''));
      }
      return row;
    }));
    if (!filtered.length) list.append(element('p', '找不到符合的字幕逐字稿。'));
  }
  search.oninput = render;
  langSelect.onchange = render;
  render();
}

function showPoints(container) {
  const record = archive.activities.find(item => item.kind === 'points');
  const students = [...(record?.students ?? [])].sort((a, b) =>
    b.score - a.score || a.name.localeCompare(b.name, 'zh-TW'),
  );
  if (!students.length) {
    container.append(element('p', '這堂課沒有課堂加分紀錄。'));
    return;
  }
  const totalScore = students.reduce((sum, item) => sum + (item.score ?? 0), 0);
  const actions = element('div', undefined, 'history-actions');
  actions.append(
    element('p', `共 ${students.length} 位學生有加分紀錄 · 累計 ${totalScore} 分`),
    action('下載加分 CSV', () => exportCsv('課堂加分.csv', [
      ['學生姓名', '總分', '紀錄次數', '明細'],
      ...students.map(student => {
        const events = student.events ?? [];
        const detail = events.map(ev => {
          const sign = ev.delta > 0 ? `+${ev.delta}` : String(ev.delta);
          return `${time.format(new Date(ev.at))} ${sign}${ev.note ? '（' + ev.note + '）' : ''}`;
        }).join('；');
        return [student.name, student.score ?? 0, events.length, detail];
      }),
    ])),
  );
  container.append(actions);
  for (const student of students) {
    const row = element('article', undefined, 'history-record history-points-row');
    const head = element('div', undefined, 'history-points-head');
    head.append(element('strong', student.name), element('span', `${student.score ?? 0} 分`, 'history-points-badge'));
    row.append(head);
    const events = student.events ?? [];
    if (events.length) {
      const list = element('ul', undefined, 'history-points-events');
      for (const ev of events) {
        const sign = ev.delta > 0 ? `+${ev.delta}` : String(ev.delta);
        const label = `${time.format(new Date(ev.at))}　${sign} 分${ev.note ? ' · ' + ev.note : ''}`;
        list.append(element('li', label));
      }
      row.append(list);
    }
    container.append(row);
  }
}

function showTab(next, focusId) {
  if (!archive) return;
  tab = next;
  for (const button of tabs) {
    if (button.dataset.tab === next) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const content = view['lesson-content'];
  content.replaceChildren(element('h3', categories[next] ?? '本堂課總覽'));
  const files = archive.messages.filter(message => message.attachment);
  const captions = archive.captions ?? [];
  if (next === 'overview') {
    const summary = element('div', undefined, 'history-summary');
    for (const [section, label] of Object.entries(categories)) {
      const count = section === 'messages' ? archive.messages.length
        : section === 'attachments' ? files.filter(message =>
          message.attachment.status === 'ready' && message.attachment.expiresAt > Date.now()).length
        : section === 'captions' ? captions.length
        : section === 'points' ? (archive.activities.find(item => item.kind === 'points')?.students?.filter(s => s.score > 0).length ?? 0)
        : archive.activities.filter(item => item.kind === section).length;
      const button = action('', () => showTab(section));
      button.append(element('strong', String(count)), element('span', label));
      summary.append(button);
    }
    content.append(summary);
  } else if (next === 'messages') {
    showMessages(content, focusId);
  } else if (next === 'points') {
    showPoints(content);
  } else if (next === 'attachments') {
    if (!files.length) content.append(element('p', '這堂課沒有附件。'));
    for (const message of [...files].reverse()) {
      const row = element('article', undefined, 'history-record');
      row.append(element('small', `${message.name} · ${time.format(new Date(message.at))}`),
        fileCard(message.attachment), action('查看原留言', () => showTab('messages', message.id)));
      content.append(row);
    }
  } else if (next === 'captions') {
    showCaptions(content);
  } else {
    showActivity(content, next);
  }
}

for (const button of tabs) button.onclick = () => showTab(button.dataset.tab);
view['lesson-search'].oninput = renderLessons;
view['lesson-date'].onchange = renderLessons;
view['clear-lesson-filters'].onclick = () => {
  view['lesson-search'].value = '';
  view['lesson-date'].value = '';
  renderLessons();
  view['lesson-search'].focus();
};
view['toggle-all-lessons'].onclick = () => {
  if (view['teacher-unlock-form'].hidden) openUnlockForm();
  else closeUnlockForm();
};
view['scope-unlock-btn'].onclick = openUnlockForm;
view['cancel-unlock'].onclick = closeUnlockForm;
view['toggle-history-code'].onclick = () => {
  const input = view['history-teacher-code'];
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  view['toggle-history-code'].textContent = showing ? '顯示' : '隱藏';
  view['toggle-history-code'].setAttribute('aria-pressed', String(!showing));
};
view['lock-all-lessons'].onclick = () => {
  saveHistoryToken('');
  allLessonsLoaded = false;
  updateUnlockUi();
  lessons = mergeLessons(localLessons);
  feedback('已切回僅顯示此瀏覽器的開課紀錄。');
  const retained = selected && lessons.find(item => item.room === selected.room);
  if (retained) void selectLesson(retained);
  else selectFirstLesson();
};
view['teacher-unlock-form'].onsubmit = async event => {
  event.preventDefault();
  const teacherCode = view['history-teacher-code'].value;
  if (!teacherCode) return;
  view['unlock-all-lessons'].disabled = true;
  view['unlock-error'].hidden = true;
  try {
    await loadAllLessons({ teacherCode });
    closeUnlockForm();
    feedback(`已載入全部課堂紀錄（共 ${lessons.length} 堂）。`);
  } catch (error) {
    view['unlock-error'].textContent = error.message;
    view['unlock-error'].hidden = false;
    view['history-teacher-code'].select();
  } finally {
    view['unlock-all-lessons'].disabled = false;
  }
};

async function loadAllLessons({ teacherCode, token } = {}) {
  const payload = token ? { historyToken: token } : { teacherCode };
  const result = await post('/class-history-list', payload);
  saveHistoryToken(result.historyToken);
  allLessonsLoaded = true;
  updateUnlockUi();
  const previousRoom = selected?.room;
  lessons = mergeLessons(localLessons, result.lessons ?? []);
  const nextSelected = previousRoom && lessons.find(item => item.room === previousRoom && Boolean(item.trashedAt) === showingTrash);
  if (nextSelected) {
    selected = nextSelected;
    renderLessons();
  } else {
    selectFirstLesson();
  }
}
view['show-history-trash'].onclick = () => {
  showingTrash = !showingTrash;
  view['show-history-trash'].setAttribute('aria-pressed', String(showingTrash));
  view['history-list-title'].textContent = showingTrash ? '已移到垃圾桶' : '歷次課堂';
  view['lesson-search'].value = '';
  view['lesson-date'].value = '';
  feedback('');
  selectFirstLesson();
};
view['trash-lesson'].onclick = () => void changeArchive('trash');
view['restore-lesson'].onclick = () => void changeArchive('restore');
view['purge-lesson'].onclick = () => {
  pendingPurge = selected;
  view['purge-lesson-name'].textContent = `${pendingPurge.title} · ${time.format(pendingPurge.createdAt)}`;
  view['purge-lesson-dialog'].returnValue = '';
  view['purge-lesson-dialog'].showModal();
};
view['purge-lesson-dialog'].onclose = event => {
  if (event.currentTarget.returnValue === 'delete') void changeArchive('purge', pendingPurge);
  pendingPurge = null;
};
view['show-lesson-list'].onclick = () => {
  view['history-layout'].classList.remove('show-detail');
  view['lesson-search'].focus();
};
view['export-lesson'].onclick = () => exportText('課堂紀錄.json', JSON.stringify(archive, null, 2), 'application/json');

async function loadLessons() {
  let unavailable = 0;
  localLessons = [];
  try {
    const saved = Object.keys(localStorage).filter(key => key.startsWith(credentialsPrefix))
      .map(key => ({ room: key.slice(credentialsPrefix.length), resume: localStorage.getItem(key) }))
      .filter(item => /^[\w-]{16}$/.test(item.room) && /^[\w-]{32}$/.test(item.resume ?? ''));
    for (let index = 0; index < saved.length; index += 8) {
      const batch = saved.slice(index, index + 8);
      const results = await Promise.allSettled(batch.map(item => post('/class-chat-export', { ...item, scope: 'library' })));
      results.forEach((result, position) => {
        if (result.status === 'fulfilled') localLessons.push({ ...batch[position], ...result.value });
        else unavailable++;
      });
    }
  } catch {
    view['lesson-list-status'].textContent = '無法讀取此瀏覽器的開課紀錄。';
    view['lesson-status'].textContent = '';
  }
  lessons = mergeLessons(localLessons);
  const savedToken = readSavedHistoryToken();
  if (savedToken) {
    try {
      await loadAllLessons({ token: savedToken });
      return;
    } catch {
      saveHistoryToken('');
      allLessonsLoaded = false;
    }
  }
  updateUnlockUi();
  if (lessons.length) selectFirstLesson();
  else {
    renderLessons();
    if (unavailable) view['lesson-list-status'].textContent = '課堂紀錄暫時無法讀取。';
    view['lesson-status'].textContent = '此瀏覽器尚無開課紀錄。若要查詢其他裝置或瀏覽器開過的課，請按上方「查看全部課堂」並輸入教師開課密碼。';
  }
}

void loadLessons();
