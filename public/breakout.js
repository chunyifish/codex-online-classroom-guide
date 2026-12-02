import { readActivityDraft } from './teacher-tools.js';

export function breakoutDiscussion({ view, teacher, initial, request, setMediaRoom, isRecording, report, showBreakout }) {
  const dialog = view['breakout-dialog'];
  const countInput = view['breakout-count'];
  const draft = teacher && readActivityDraft('breakout');
  if (draft) {
    countInput.value = draft.count;
    view['breakout-minutes'].value = draft.minutes;
    view['breakout-setup-topic'].value = draft.topic;
  }
  const chat = view['breakout-chat'];
  const chatText = view['breakout-chat-text'];
  const messages = view['breakout-messages'];
  const seen = new Set();
  const assignments = new Map();
  let current;
  let draftKey = '';
  let syncedAt;
  let busy = false;
  let closed = false;

  function clock() {
    if (!current.round) return;
    const remaining = current.round.deadline - current.round.now - (performance.now() - syncedAt);
    const seconds = Math.max(0, Math.ceil(remaining / 1000));
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    view['breakout-clock'].textContent = (seconds <= 60 ? '收尾 ' : '剩餘 ') + time;
  }

  function toggleChat(open) {
    chat.hidden = !open;
    view['show-breakout-chat'].setAttribute('aria-pressed', String(open));
    view.meeting.classList.toggle('discussion-visible', open);
    if (open) {
      messages.scrollTop = messages.scrollHeight;
      if (matchMedia('(max-width: 780px)').matches) chat.scrollIntoView({ block: 'start' });
    }
  }

  function message(entry) {
    if (closed || !current.group || seen.has(entry.id)) return;
    seen.add(entry.id);
    const row = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = entry.name + (entry.teacher ? '（教師）' : '');
    const text = document.createElement('p');
    text.textContent = entry.text;
    row.dataset.message = entry.id;
    row.append(name, text);
    messages.append(row);
    if (messages.children.length > 100) {
      seen.delete(messages.firstElementChild.dataset.message);
      messages.firstElementChild.remove();
    }
    if (!chat.hidden) messages.scrollTop = messages.scrollHeight;
  }

  async function send(action, button, data = {}) {
    if (closed || busy) return false;
    busy = true;
    button.disabled = true;
    view['breakout-error'].textContent = '';
    try {
      await request({ action, round: current.round?.id, mediaEpoch: current.mediaEpoch, ...data });
      return !closed;
    } catch (error) {
      if (!closed) {
        if (action === 'message') report(error);
        else view['breakout-error'].textContent = error.message;
      }
      return false;
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  function renderDraft(reset = false) {
    const students = current.students ?? [];
    countInput.max = Math.max(2, Math.min(30, students.length));
    const count = countInput.valueAsNumber;
    const valid = countInput.validity.valid && count <= students.length;
    const key = JSON.stringify([count, students.map(({ id, name }) => [id, name])]);
    if (!reset && key === draftKey) return;
    draftKey = key;
    if (reset) assignments.clear();
    if (!valid) {
      view['breakout-draft'].textContent = '至少需要兩位學生，組數須在目前入班的學生人數內。';
      return;
    }
    for (const id of assignments.keys()) {
      if (!students.some(student => student.id === id) || assignments.get(id) > count) assignments.delete(id);
    }
    const counts = Array(count).fill(0);
    for (const group of assignments.values()) counts[group - 1]++;
    const unassigned = students.filter(student => !assignments.has(student.id));
    for (let index = unassigned.length - 1; index > 0; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      [unassigned[index], unassigned[other]] = [unassigned[other], unassigned[index]];
    }
    for (const student of unassigned) {
      const group = counts.indexOf(Math.min(...counts));
      counts[group]++;
      assignments.set(student.id, group + 1);
    }
    const rows = students.map(student => {
      const row = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = student.name;
      const select = document.createElement('select');
      for (let group = 1; group <= count; group++) select.add(new Option('第 ' + group + ' 組', group));
      select.value = assignments.get(student.id);
      select.onchange = () => assignments.set(student.id, Number(select.value));
      row.append(name, select);
      return row;
    });
    view['breakout-draft'].replaceChildren(...rows);
  }

  function groupRow(number, label) {
    const row = document.createElement('div');
    row.className = 'breakout-group';
    const names = document.createElement('span');
    names.textContent = label;
    const visit = document.createElement('button');
    visit.type = 'button';
    visit.disabled = (current.group ?? 0) === number;
    visit.textContent = visit.disabled ? '目前位置' : number ? '進入第 ' + number + ' 組' : '回主教室';
    visit.onclick = async () => {
      if (await send('visit', visit, { group: number }) && dialog.open) dialog.close();
    };
    row.append(names, visit);
    return row;
  }

  function render(snapshot) {
    if (closed || snapshot.mediaEpoch < (current?.mediaEpoch ?? 0)) return;
    const switched = current?.mediaEpoch !== snapshot.mediaEpoch;
    const ended = current?.round && !snapshot.round;
    const groupsChanged = switched || JSON.stringify(current?.groups) !== JSON.stringify(snapshot.groups);
    current = snapshot;
    syncedAt = performance.now();
    if (switched) {
      if (!chat.hidden) toggleChat(false);
      showBreakout(Boolean(snapshot.group));
      setMediaRoom(snapshot.mediaId, snapshot.mediaEpoch, snapshot.group);
      chatText.value = '';
      seen.clear();
      messages.replaceChildren();
    }
    for (const entry of snapshot.messages ?? []) message(entry);
    view['breakout-summary'].hidden = !snapshot.round;
    view['show-breakout-chat'].hidden = !snapshot.group;
    view['breakout-location'].textContent = snapshot.group ? '第 ' + snapshot.group + ' 組' : '主教室';
    view['breakout-topic'].textContent = snapshot.round?.topic ?? '';
    view['breakout-notice'].hidden = !snapshot.round?.notice;
    view['breakout-notice'].textContent = snapshot.round?.notice ? '教師提醒：' + snapshot.round.notice.text : '';
    view['breakout-setup'].hidden = Boolean(snapshot.round);
    view['breakout-management'].hidden = !snapshot.round;
    if (teacher && snapshot.round && groupsChanged) {
      const rows = snapshot.groups.map(group => {
        const students = group.students.map(person => person.name + (person.online ? '' : '（離線）')).join('、');
        return groupRow(group.number, '第 ' + group.number + ' 組｜' + students);
      });
      view['breakout-groups'].replaceChildren(groupRow(0, '主教室'), ...rows);
    }
    if (teacher && !snapshot.round) renderDraft(Boolean(ended));
    clock();
  }

  view['show-breakouts'].hidden = !teacher;
  view['show-breakouts'].onclick = () => {
    view['breakout-error'].textContent = '';
    dialog.showModal();
  };
  view['close-breakouts'].onclick = () => dialog.close();
  view['show-breakout-chat'].onclick = () => toggleChat(chat.hidden);
  countInput.onchange = () => renderDraft(true);
  view['breakout-balance'].onclick = () => renderDraft(true);
  view['breakout-setup'].onsubmit = async event => {
    event.preventDefault();
    if (isRecording()) {
      view['breakout-error'].textContent = '請先停止本機錄影並下載，再開始分組。';
      return;
    }
    renderDraft();
    await send('start', view['breakout-start'], {
      count: countInput.valueAsNumber,
      minutes: view['breakout-minutes'].valueAsNumber,
      text: view['breakout-setup-topic'].value,
      assignments: [...assignments],
    });
  };
  view['breakout-announce'].onsubmit = async event => {
    event.preventDefault();
    const input = view['breakout-announce-text'];
    const text = input.value;
    if (await send('announce', view['breakout-send-notice'], { text }) && input.value === text) input.value = '';
  };
  view['breakout-chat-form'].onsubmit = async event => {
    event.preventDefault();
    const text = chatText.value;
    if (await send('message', view['send-breakout-chat'], { text }) && chatText.value === text) chatText.value = '';
  };
  view['breakout-extend'].onclick = event => send('extend', event.currentTarget, { minutes: 1 });
  view['breakout-wrap'].onclick = event => send('wrap', event.currentTarget);
  view['breakout-finish'].onclick = async event => {
    if (await send('finish', event.currentTarget) && dialog.open) dialog.close();
  };
  render(initial);
  const timer = setInterval(clock, 500);

  return {
    render,
    message,
    close() {
      closed = true;
      clearInterval(timer);
      if (dialog.open) dialog.close();
      toggleChat(false);
      view['breakout-summary'].hidden = true;
      view['show-breakouts'].hidden = true;
      view['show-breakout-chat'].hidden = true;
      view['breakout-setup-topic'].value = '';
      view['breakout-announce-text'].value = '';
      chatText.value = '';
      messages.replaceChildren();
    },
  };
}
