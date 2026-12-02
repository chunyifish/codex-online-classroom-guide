import { readActivityDraft } from './teacher-tools.js';
import { announcementAttachment, attachmentCard, fileSize } from './attachments.js';

const draftKey = 'classroom-poll-draft';
const pastedImageExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
]);
let temporaryDraft;

const chatTimeFormat = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Taipei',
  hourCycle: 'h23',
});

function formatChatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : chatTimeFormat.format(date);
}

function appendLinkedText(container, text) {
  container.replaceChildren();
  const urlPattern = /https?:\/\/[^\s<>]+/g;
  let lastIndex = 0;
  for (const match of text.matchAll(urlPattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) container.append(document.createTextNode(text.slice(lastIndex, start)));
    let raw = match[0];
    let trailing = '';
    while (raw.length > 1 && /[.,!?;:)\]}，。！？；：）】》」』]$/.test(raw)) {
      trailing = raw.slice(-1) + trailing;
      raw = raw.slice(0, -1);
    }
    let validUrl = null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') validUrl = parsed.href;
    } catch { /* Treat malformed URLs as plain text. */ }
    if (validUrl) {
      const link = document.createElement('a');
      link.href = validUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = raw;
      container.append(link);
    } else {
      container.append(document.createTextNode(raw));
    }
    if (trailing) container.append(document.createTextNode(trailing));
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) container.append(document.createTextNode(text.slice(lastIndex)));
}

function readDraft() {
  if (temporaryDraft !== undefined) return temporaryDraft;
  try {
    return JSON.parse(localStorage.getItem(draftKey));
  } catch {
    return null;
  }
}

export function openDraftEditor(view, onSave) {
  const draft = readDraft();
  view['draft-question'].value = draft?.question ?? '';
  const optionFields = view['draft-options'];
  optionFields.replaceChildren();
  function updateOptionButtons() {
    view['add-draft-option'].disabled = optionFields.children.length >= 6;
    view['remove-draft-option'].hidden = optionFields.children.length <= 2;
  }
  function addOption(value = '') {
    const label = document.createElement('label');
    const input = document.createElement('input');
    const number = optionFields.children.length + 1;
    label.append('選項 ' + number, input);
    input.type = 'text';
    input.maxLength = 80;
    input.required = true;
    input.value = value;
    optionFields.append(label);
    updateOptionButtons();
    return input;
  }
  for (const option of draft?.options ?? ['', '']) addOption(option);
  view['add-draft-option'].onclick = () => addOption().focus();
  view['remove-draft-option'].onclick = () => {
    optionFields.lastElementChild.remove();
    updateOptionButtons();
    optionFields.lastElementChild.querySelector('input').focus();
  };
  view['draft-state'].textContent = '';
  const dialog = view['poll-draft'];
  view['cancel-draft'].onclick = () => dialog.close();
  view['clear-draft'].hidden = !draft;
  view['clear-draft'].onclick = () => {
    try {
      localStorage.removeItem(draftKey);
      temporaryDraft = undefined;
    } catch {
      temporaryDraft = null;
    }
    dialog.close();
    onSave('已清除投票草稿。');
  };
  view['poll-draft-form'].onsubmit = event => {
    event.preventDefault();
    const question = view['draft-question'].value.trim();
    const options = [...optionFields.querySelectorAll('input')].map(input => input.value.trim());
    if (!question || question.length > 240 || options.length < 2 || options.length > 6 ||
        options.some(text => !text || text.length > 80) || new Set(options).size !== options.length) {
      view['draft-state'].textContent = '請輸入題目與 2 到 6 個不同的選項，每個選項最多 80 字。';
      return;
    }
    const next = { question, options };
    let saved = true;
    try {
      localStorage.setItem(draftKey, JSON.stringify(next));
      temporaryDraft = undefined;
    } catch {
      temporaryDraft = next;
      saved = false;
    }
    dialog.close();
    onSave(saved ? '已儲存投票草稿。' : '草稿已暫存在此頁，請在關閉前開始調查。');
  };
  dialog.showModal();
}

export function classroom({ view, initial, post, readFile, uploadFile, onEnd, report, status }) {
  let current = initial;
  let closed = false;
  let panel = 'chat';
  let material = false;
  let inBreakout = false;
  let exportWasHidden;
  let restorePanel;
  let unread = 0;
  let chatRequest;
  let renderedPinnedKey = null;
  let selectedFile;
  let selectedUrl;
  let displayedPoll;
  let displayedCloud;
  const seen = new Set();
  const teacher = initial.teacher;
  const supported = Object.hasOwn(initial, 'survey');
  const main = view.meeting.closest('main');
  const brandHeader = main.querySelector(':scope > header');
  const roomHeading = view.meeting.querySelector('.room-heading');
  const controls = view.meeting.querySelector('.room-controls');
  const stage = view['share-stage'];
  const gallery = view['group-videos'];
  const light = document.documentElement.classList.contains('classroom-light');
  view.meeting.classList.add('classroom-active');
  main.classList.add('teaching-wide');
  view['class-tools'].hidden = false;
  if (light) {
    brandHeader.classList.add('room-brand');
    roomHeading.prepend(brandHeader);
    view['invite-box'].before(view['group-settings']);
    view['light-tools'].hidden = false;
    if (teacher) (view['light-tools-footer'] ?? view['light-tools-menu']).append(view.leave);
    view['light-participants-toggle'].onclick = () => {
      const collapsed = view.meeting.classList.toggle('gallery-collapsed');
      view['light-participants-toggle'].setAttribute('aria-expanded', String(!collapsed));
      view['light-participants-toggle'].textContent = collapsed ? '顯示參與者' : '收合參與者';
      fitShare();
    };
  }
  view['show-chat'].hidden = !supported;
  view['poll-heading'].textContent = teacher ? '單題投票' : '課堂調查';
  view['live-lesson-title'].textContent = initial.title;
  view['live-lesson-title'].hidden = false;
  view['invite-box'].hidden = !teacher;
  view['invite-label'].textContent = '學生入班連結';
  view.copy.textContent = light ? '複製入班連結' : '複製學生入班連結';
  if (light) view.copy.setAttribute('aria-label', '複製學生入班連結');
  view['end-lesson'].hidden = !teacher;
  view['chat-text'].value = '';
  view['cloud-topic'].value = '';
  view['cloud-word'].value = '';
  view['chat-messages'].replaceChildren();
  if (view['chat-announcement-bar']) {
    view['chat-announcement-bar'].hidden = !teacher;
    view['chat-as-announcement'].checked = false;
  }

  function syncComposerMode() {
    const announcing = teacher && Boolean(view['chat-as-announcement']?.checked);
    view['chat-form'].classList.toggle('is-announcement-mode', announcing);
    view['send-chat'].textContent = announcing ? '發布公告' : '送出';
    view['chat-text'].placeholder = announcing
      ? '輸入教師公告…（將顯示於聊天室最上方）'
      : '輸入留言…（可貼圖片，Enter 送出）';
  }
  syncComposerMode();
  if (view['chat-as-announcement']) {
    view['chat-as-announcement'].onchange = syncComposerMode;
  }

  function pinnedKey(pinned) {
    if (!pinned) return '';
    const attachment = pinned.attachment;
    return [pinned.id, pinned.text, attachment?.id ?? '', attachment?.status ?? '', attachment?.expiresAt ?? ''].join('\0');
  }

  function renderPinnedAnnouncement(pinned) {
    const box = view['pinned-announcement'];
    if (!box) return;
    const key = pinnedKey(pinned);
    if (key === renderedPinnedKey) return;
    renderedPinnedKey = key;
    box.hidden = !pinned;
    const textEl = view['pinned-announcement-text'];
    const attachmentEl = view['pinned-announcement-attachment'];
    if (!pinned) {
      view['pinned-announcement-meta'].textContent = '';
      textEl.replaceChildren();
      textEl.hidden = true;
      if (attachmentEl) {
        attachmentEl.replaceChildren();
        attachmentEl.hidden = true;
      }
      view['unpin-announcement'].hidden = true;
      return;
    }
    const time = formatChatTime(pinned.at);
    view['pinned-announcement-meta'].textContent = pinned.name + (time ? ' · ' + time : '');
    if (pinned.text) {
      appendLinkedText(textEl, pinned.text);
      textEl.hidden = false;
    } else {
      textEl.replaceChildren();
      textEl.hidden = true;
    }
    if (attachmentEl) {
      attachmentEl.replaceChildren();
      if (pinned.attachment) {
        attachmentEl.append(announcementAttachment(pinned.attachment, { read: readFile }));
        attachmentEl.hidden = false;
      } else {
        attachmentEl.hidden = true;
      }
    }
    view['unpin-announcement'].hidden = !teacher;
  }

  function panelLabels() {
    view['show-chat'].hidden = inBreakout || !supported;
    view['show-chat'].textContent = !light && unread ? '聊天室（' + unread + '）' : '聊天室';
    const running = Boolean(current.survey?.open);
    if (light) {
      if (unread) {
        view['show-chat'].dataset.unread = unread === 100 ? '99+' : String(unread);
        view['show-chat'].setAttribute('aria-label', '聊天室，' + unread + ' 則未讀留言');
      } else {
        view['show-chat'].removeAttribute('data-unread');
        view['show-chat'].removeAttribute('aria-label');
      }
      const pollAvailable = !inBreakout && running;
      view['light-tools'].toggleAttribute('data-poll-open', pollAvailable);
      if (pollAvailable) view['light-tools'].setAttribute('aria-label', '課堂工具，有投票進行中');
      else view['light-tools'].removeAttribute('aria-label');
    }
    view['show-poll'].hidden = inBreakout || !supported || (!teacher && !running && panel !== 'poll');
    view['show-poll'].textContent = teacher
      ? (running ? '單題投票（進行中）' : '單題投票')
      : (running ? '填寫調查' : '查看投票狀態');
    view['show-cloud'].hidden = inBreakout || !Object.hasOwn(current, 'wordCloud') || (!teacher && !current.wordCloud);
    view['show-cloud'].textContent = current.wordCloud?.open && !teacher && !current.wordCloud.submitted
      ? '參與文字雲' : '文字雲';
  }

  function showPanel(next) {
    panel = supported && !inBreakout ? next : null;
    view['lesson-activity'].hidden = !panel;
    view.meeting.classList.toggle('discussion-visible', Boolean(panel));
    view['chat-panel'].hidden = panel !== 'chat';
    view['poll-panel'].hidden = panel !== 'poll';
    view['cloud-panel'].hidden = panel !== 'cloud';
    view['show-chat'].setAttribute('aria-pressed', String(panel === 'chat'));
    view['show-poll'].setAttribute('aria-pressed', String(panel === 'poll'));
    view['show-cloud'].setAttribute('aria-pressed', String(panel === 'cloud'));
    if (panel === 'chat') {
      unread = 0;
      view['chat-messages'].scrollTop = view['chat-messages'].scrollHeight;
    }
    panelLabels();
  }

  function fitShare() {
    const captionBar = view['caption-bar'];
    const captionVisible = Boolean(captionBar && !captionBar.hidden && captionBar.offsetHeight > 0);
    const captionHeight = captionVisible ? captionBar.offsetHeight : 0;
    const bottom = captionVisible ? captionBar.getBoundingClientRect().top : controls.getBoundingClientRect().top;
    view.meeting.style.setProperty('--controls-height', controls.offsetHeight + 'px');
    view.meeting.style.setProperty('--caption-height', captionHeight + 'px');
    if (!material || !bottom) return;
    const stageBounds = stage.getBoundingClientRect();
    const top = Math.max(0, stageBounds.top);
    const sideGallery = light && matchMedia('(min-width: 1000px)').matches;
    const stripHeight = sideGallery ? 0 : gallery.offsetHeight;
    const gap = stripHeight ? parseFloat(getComputedStyle(gallery).marginTop) : 0;
    const shareHeight = Math.max(180, Math.floor(bottom - top - stripHeight - gap - 6)) + 'px';
    (light ? view.meeting : stage).style.setProperty('--share-height', shareHeight);
    if (gallery.scrollWidth > gallery.clientWidth || (sideGallery && gallery.scrollHeight > gallery.clientHeight)) gallery.tabIndex = 0;
    else gallery.removeAttribute('tabindex');
  }

  const layoutObserver = new ResizeObserver(fitShare);
  for (const element of [controls, roomHeading, brandHeader,
    view['breakout-summary'], gallery, view['caption-bar']].filter(Boolean)) layoutObserver.observe(element);
  window.addEventListener('resize', fitShare);
  window.visualViewport?.addEventListener('resize', fitShare);

  function messageReceived(message, notify = true) {
    if (closed || seen.has(message.id)) return;
    seen.add(message.id);
    const list = view['chat-messages'];
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    const item = document.createElement('li');
    item.className = 'chat-item';
    if (message.teacher) item.classList.add('is-teacher');
    if (message.announcement) item.classList.add('is-announcement');
    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    const author = document.createElement('strong');
    author.textContent = message.name;
    meta.append(author);
    if (message.announcement) {
      const badge = document.createElement('span');
      badge.className = 'chat-badge chat-badge-announcement';
      badge.textContent = '教師公告';
      meta.append(badge);
    } else if (message.teacher) {
      const badge = document.createElement('span');
      badge.className = 'chat-badge chat-badge-teacher';
      badge.textContent = '教師';
      meta.append(badge);
    }
    const timeText = formatChatTime(message.at);
    if (timeText) {
      const time = document.createElement('time');
      time.className = 'chat-time';
      time.dateTime = message.at;
      time.textContent = timeText;
      meta.append(time);
    }
    const text = document.createElement('p');
    text.className = 'chat-text';
    appendLinkedText(text, message.text);
    item.dataset.message = message.id;
    item.append(meta);
    if (message.text) item.append(text);
    if (message.attachment) item.append(makeAttachment(message.attachment));
    list.append(item);
    if (list.children.length > 100) {
      seen.delete(list.firstElementChild.dataset.message);
      list.firstElementChild.remove();
    }
    if (atEnd) list.scrollTop = list.scrollHeight;
    if (notify && panel !== 'chat') unread = Math.min(unread + 1, 100);
    panelLabels();
  }

  function attachmentChanged(attachment) {
    if (closed) return;
    const before = view['chat-messages'].querySelector(`[data-attachment="${CSS.escape(attachment.id)}"]`);
    before?.replaceWith(makeAttachment(attachment));
    if (current.pinnedAnnouncement?.attachment?.id === attachment.id) {
      current = {
        ...current,
        pinnedAnnouncement: { ...current.pinnedAnnouncement, attachment },
      };
      renderPinnedAnnouncement(current.pinnedAnnouncement);
    }
  }

  function makeAttachment(attachment) {
    return attachmentCard(attachment, {
      read: readFile, changed: attachmentChanged,
      remove: teacher ? id => post('/class-chat-file-remove', { id }) : null,
    });
  }

  function chooseFile(file) {
    if (selectedUrl) URL.revokeObjectURL(selectedUrl);
    selectedUrl = null;
    selectedFile = file;
    if (!file) view['chat-file'].value = '';
    view['chat-text'].required = !file;
    view['chat-file-selection'].hidden = !file;
    const image = view['chat-file-preview'];
    image.removeAttribute('src');
    image.hidden = !file || !/\.(jpe?g|png|webp)$/i.test(file.name);
    if (!image.hidden) image.src = selectedUrl = URL.createObjectURL(file);
    view['chat-file-name'].textContent = file ? `${file.name} · ${fileSize(file.size)}` : '';
    view['chat-file-status'].textContent = '';
  }

  function refreshDraft() {
    const draft = readDraft();
    view['saved-poll'].textContent = draft ? '已儲存：' + draft.question : '先編輯並儲存一題投票。';
    view['draft-option-preview'].replaceChildren(...(draft?.options ?? []).map(option => {
      const item = document.createElement('li');
      item.textContent = option;
      return item;
    }));
    view['launch-poll'].disabled = !draft || Boolean(current.survey?.open);
  }

  function render(snapshot) {
    if (closed || snapshot.version < current.version) return;
    current = snapshot;
    const mayAttach = snapshot.attachmentsEnabled && (teacher || snapshot.studentAttachments);
    view['chat-file-tools'].hidden = !mayAttach;
    if (!mayAttach && selectedFile) chooseFile();
    const toggleAttachment = view['allow-student-attachments'];
    toggleAttachment.hidden = !teacher || !snapshot.attachmentsEnabled || inBreakout;
    toggleAttachment.setAttribute('aria-pressed', String(Boolean(snapshot.studentAttachments)));
    toggleAttachment.textContent = snapshot.studentAttachments ? '學生附件：開啟' : '學生附件：關閉';
    renderPinnedAnnouncement(snapshot.pinnedAnnouncement ?? null);
    renderCloud(snapshot.wordCloud);
    const survey = snapshot.survey;
    const running = Boolean(survey?.open);
    view['poll-question'].hidden = !survey;
    view['poll-question'].textContent = survey?.question ?? '';
    view['vote-form'].hidden = teacher || !running || survey.choice !== null;
    view['close-poll'].hidden = !teacher || !running;
    view['poll-tools'].hidden = !teacher || running;
    const counts = teacher ? survey?.counts : undefined;
    view['poll-results'].hidden = !counts;
    const total = counts?.reduce((sum, count) => sum + count, 0) ?? 0;
    view['poll-state'].dataset.state = !running ? 'idle' : !teacher && survey.choice !== null ? 'voted' : 'open';
    if (!survey) {
      view['poll-state'].textContent = '';
    } else if (counts) {
      view['poll-state'].textContent = (running ? '調查進行中' : '調查已結束') + ' · ' + total + ' 票';
    } else if (!running) {
      view['poll-state'].textContent = '教師已結束調查。';
    } else {
      view['poll-state'].textContent = survey.choice === null ? '請選擇一個選項。' : '已投票：' + survey.options[survey.choice];
    }

    const newPoll = survey?.id !== displayedPoll;
    if (newPoll) {
      displayedPoll = survey?.id;
      view['poll-options'].replaceChildren(...(survey?.options ?? []).map((option, index) => {
        const label = document.createElement('label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'poll-choice';
        radio.value = String(index);
        radio.required = true;
        label.append(radio, option);
        return label;
      }));
    }
    view['poll-results'].replaceChildren(...(counts ?? []).map((count, index) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = survey.options[index];
      const tally = document.createElement('strong');
      tally.textContent = count + ' 票';
      if (light) row.append(label, tally);
      else row.textContent = label.textContent + '　' + tally.textContent;
      row.style.setProperty('--poll-share', (total ? count / total * 100 : 0) + '%');
      return row;
    }));
    refreshDraft();
    if (newPoll && running && !teacher && panel && !view['chat-text'].value.trim()) showPanel('poll');
    else panelLabels();
  }

  function renderCloud(cloud) {
    if (cloud?.id !== displayedCloud) {
      displayedCloud = cloud?.id;
      view['cloud-word'].value = '';
    }
    view['cloud-publish'].hidden = !teacher || Boolean(cloud?.open);
    view['cloud-question'].hidden = !cloud;
    view['cloud-question'].textContent = cloud?.question ?? '';
    view['cloud-response'].hidden = teacher || !cloud?.open || cloud.submitted;
    view['close-cloud'].hidden = !teacher || !cloud?.open;
    const words = [...(cloud?.words ?? [])].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, 'zh-TW'));
    const total = words.reduce((sum, word) => sum + word.count, 0);
    view['cloud-status'].textContent = !cloud ? '' : [
      cloud.open ? '收集中' : '收集已結束',
      total + ' 則回覆',
      !teacher && cloud.submitted ? '已送出' : '',
    ].filter(Boolean).join(' · ');
    const largest = words[0]?.count ?? 1;
    view['cloud-words'].hidden = !words.length;
    view['cloud-words'].replaceChildren(...words.map(({ text, count }) => {
      const item = document.createElement('li');
      item.style.setProperty('--word-size', (largest === 1 ? 1.2 : 1 + 1.2 * Math.log(count) / Math.log(largest)) + 'rem');
      item.append(text);
      const frequency = document.createElement('small');
      frequency.textContent = count + ' 次';
      item.append(frequency);
      return item;
    }));
  }

  function run(button, action) {
    button.disabled = true;
    Promise.resolve().then(action).catch(error => {
      if (!closed) report(error);
    }).finally(() => {
      button.disabled = false;
      if (button === view['launch-poll']) refreshDraft();
    });
  }

  for (const next of ['chat', 'poll', 'cloud']) {
    view['show-' + next].onclick = () => {
      if (light && view['light-tools-menu'].matches(':popover-open')) view['light-tools-menu'].hidePopover();
      restorePanel = undefined;
      showPanel(panel === next ? null : next);
      if (panel && matchMedia('(max-width: 780px)').matches) {
        view['lesson-activity'].scrollIntoView({ block: 'start' });
      }
    };
  }

  view['full-material'].onclick = () => {
    const tile = view.meeting.querySelector('.shared-content');
    if (!tile) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(report);
    } else if (tile.requestFullscreen) {
      tile.requestFullscreen().catch(report);
    } else {
      tile.querySelector('video').webkitEnterFullscreen?.();
    }
  };

  view['edit-poll'].onclick = () => openDraftEditor(view, message => {
    refreshDraft();
    status(message);
  });
  view['launch-poll'].onclick = () => run(view['launch-poll'], async () => {
    const draft = readDraft();
    if (!draft) return;
    render(await post('/class-poll', { ...draft, action: 'publish' }));
  });
  view['close-poll'].onclick = () => run(view['close-poll'], async () =>
    render(await post('/class-poll', { action: 'close', poll: current.survey.id })),
  );
  view['vote-form'].onsubmit = event => {
    event.preventDefault();
    const selected = new FormData(event.currentTarget).get('poll-choice');
    if (selected === null) return;
    run(view['send-vote'], async () => render(await post('/class-vote', { poll: current.survey.id, choice: Number(selected) })));
  };
  function wordCloudAction(data) {
    return post('/class-poll', { ...data, activity: 'word-cloud' });
  }
  if (teacher) view['cloud-topic'].value = readActivityDraft('word-cloud')?.topic ?? '';
  view['cloud-publish'].onsubmit = event => {
    event.preventDefault();
    const question = view['cloud-topic'].value.trim();
    run(view['launch-cloud'], async () => {
      render(await wordCloudAction({ action: 'publish', question }));
      if (view['cloud-topic'].value.trim() === question) view['cloud-topic'].value = '';
    });
  };
  view['cloud-response'].onsubmit = event => {
    event.preventDefault();
    const word = view['cloud-word'].value.trim();
    run(view['send-cloud'], async () => render(await wordCloudAction({
      action: 'submit', cloud: current.wordCloud.id, word,
    })));
  };
  view['close-cloud'].onclick = () => run(view['close-cloud'], async () => render(await wordCloudAction({
    action: 'close', cloud: current.wordCloud.id,
  })));
  for (const closeId of ['close-chat', 'close-poll-panel', 'close-cloud-panel']) {
    if (view[closeId]) view[closeId].onclick = () => showPanel(null);
  }
  if (view['unpin-announcement']) {
    view['unpin-announcement'].onclick = () => run(view['unpin-announcement'], async () => {
      const result = await post('/class-chat', { action: 'unpin' });
      if (result?.type === 'classroom') render(result);
    });
  }
  view['chat-text'].onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      view['chat-form'].requestSubmit();
    }
  };
  view['allow-student-attachments'].onclick = () => run(view['allow-student-attachments'], async () => {
    render(await post('/class-chat', { action: 'student-attachments', allowed: !current.studentAttachments }));
  });
  view['choose-chat-file'].onclick = () => view['chat-file'].click();
  view['remove-chat-file'].onclick = () => chooseFile();
  view['chat-text'].onpaste = event => {
    if (view['chat-file-tools'].hidden || view['chat-file'].disabled) return;
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const image = Array.from(clipboard.files).find(file => file.type.startsWith('image/')) ??
      Array.from(clipboard.items).find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
    if (!image) return;
    const extension = pastedImageExtensions.get(image.type);
    if (!extension && clipboard.types.includes('text/plain')) return;
    event.preventDefault();
    if (!extension || image.size < 1 || image.size > 10 * 1024 ** 2) {
      view['chat-file-status'].textContent = '請貼上 10 MB 以內的 JPG、PNG 或 WebP 圖片。';
      return;
    }
    view['chat-file'].value = '';
    chooseFile(new File([image], '貼上的圖片.' + extension, { type: image.type }));
  };
  view['chat-file'].onchange = event => {
    const file = event.target.files[0];
    if (file && (file.size < 1 || file.size > 10 * 1024 ** 2 || !/\.(jpe?g|png|webp|pdf|docx|pptx|xlsx)$/i.test(file.name))) {
      chooseFile();
      view['chat-file-status'].textContent = '請選擇 10 MB 以內的 JPG、PNG、WebP、PDF、DOCX、PPTX 或 XLSX。';
      return;
    }
    chooseFile(file);
  };
  view['chat-form'].onsubmit = event => {
    event.preventDefault();
    const text = view['chat-text'].value.trim();
    if ((!text && !selectedFile) || view['send-chat'].disabled) return;
    const announcement = teacher && Boolean(view['chat-as-announcement']?.checked);
    if (chatRequest?.text !== text || Boolean(chatRequest?.announcement) !== announcement || chatRequest?.file !== selectedFile) {
      chatRequest = {
        id: crypto.randomUUID(),
        text,
        file: selectedFile,
        ...(announcement ? { announcement: true } : {}),
      };
    }
    run(view['send-chat'], async () => {
      const { file, ...message } = chatRequest;
      let result;
      if (file) {
        const controls = ['chat-file', 'choose-chat-file', 'remove-chat-file'].map(id => view[id]);
        controls.forEach(control => { control.disabled = true; });
        view['chat-file-status'].textContent = '正在上傳附件…';
        try {
          result = await uploadFile(message, file);
          if (!closed) chooseFile();
        } catch (error) {
          if (!closed) view['chat-file-status'].textContent = error.message + ' 可再次按送出重試。';
          return;
        } finally {
          controls.forEach(control => { control.disabled = false; });
        }
      } else {
        result = await post('/class-chat', message);
      }
      if (closed) return;
      if (result?.type === 'classroom') render(result);
      if (view['chat-text'].value.trim() === text) view['chat-text'].value = '';
      if (announcement && view['chat-as-announcement']) {
        view['chat-as-announcement'].checked = false;
        syncComposerMode();
      }
      chatRequest = undefined;
    });
  };
  view['end-lesson'].onclick = () => run(view['end-lesson'], async () => {
    const result = await post('/class-end', {});
    onEnd(result.title);
  });
  showPanel(null);
  for (const message of initial.messages ?? []) messageReceived(message, false);
  render(initial);

  return {
    render,
    messageReceived,
    attachmentChanged,
    setBreakout(active) {
      if (active === inBreakout) return;
      inBreakout = active;
      view['allow-student-attachments'].hidden = active || !teacher || !current.attachmentsEnabled;
      restorePanel = undefined;
      if (active) {
        exportWasHidden = view['live-chat-export'].hidden;
        view['live-chat-export'].hidden = true;
      } else {
        view['live-chat-export'].hidden = exportWasHidden;
      }
      showPanel(null);
    },
    material(active) {
      if (active === material) {
        if (active) fitShare();
        return;
      }
      material = active;
      view['full-material'].hidden = !active;
      view.meeting.classList.toggle('material-active', active);
      if (active && panel) {
        restorePanel = panel;
        showPanel(null);
      } else if (!active && restorePanel) {
        showPanel(restorePanel);
        restorePanel = undefined;
      }
      if (!active) gallery.removeAttribute('tabindex');
      fitShare();
      if (active) requestAnimationFrame(fitShare);
    },
    close() {
      closed = true;
      renderedPinnedKey = null;
      chooseFile();
      view['allow-student-attachments'].hidden = true;
      layoutObserver.disconnect();
      window.removeEventListener('resize', fitShare);
      window.visualViewport?.removeEventListener('resize', fitShare);
      view.meeting.style.removeProperty('--controls-height');
      view.meeting.style.removeProperty('--caption-height');
      view.meeting.style.removeProperty('--share-height');
      stage.style.removeProperty('--share-height');
      gallery.removeAttribute('tabindex');
      view['lesson-activity'].hidden = true;
      view['class-tools'].hidden = true;
      if (view['pinned-announcement']) view['pinned-announcement'].hidden = true;
      if (view['pinned-announcement-attachment']) {
        view['pinned-announcement-attachment'].replaceChildren();
        view['pinned-announcement-attachment'].hidden = true;
      }
      if (view['chat-announcement-bar']) {
        view['chat-announcement-bar'].hidden = true;
        view['chat-as-announcement'].checked = false;
        view['chat-as-announcement'].onchange = null;
      }
      view['chat-form'].classList.remove('is-announcement-mode');
      view['chat-text'].onkeydown = null;
      view['chat-text'].onpaste = null;
      if (view['unpin-announcement']) view['unpin-announcement'].onclick = null;
      for (const closeId of ['close-chat', 'close-poll-panel', 'close-cloud-panel']) {
        if (view[closeId]) view[closeId].onclick = null;
      }
      if (light) {
        brandHeader.classList.remove('room-brand');
        main.prepend(brandHeader);
        view['group-panel'].prepend(view['group-settings']);
        view.copy.removeAttribute('aria-label');
        if (view['light-tools-menu'].matches(':popover-open')) view['light-tools-menu'].hidePopover();
        view['light-tools'].hidden = true;
        view['light-participants-toggle'].onclick = null;
        view['light-participants-toggle'].setAttribute('aria-expanded', 'true');
        view['light-participants-toggle'].textContent = '收合參與者';
        view.meeting.classList.remove('gallery-collapsed');
        if (teacher) view['end-lesson'].before(view.leave);
      }
      view['full-material'].hidden = true;
      view.meeting.classList.remove('classroom-active', 'discussion-visible', 'material-active');
      main.classList.remove('teaching-wide');
      view['live-lesson-title'].hidden = true;
      view['invite-box'].hidden = false;
      view['invite-label'].textContent = '邀請連結';
      view.copy.textContent = '複製連結';
      view['end-lesson'].hidden = true;
    },
  };
}
