import { listDrafts, markDraftUsed, openDraftLibrary, openPollEditor, saveDraft } from './teacher-tools.js';
import { announcementAttachment, attachmentCard, fileSize } from './attachments.js';
import { interactTools } from './interact-tools.js';

const percentage = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 1 });
const pastedImageExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
]);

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

export function classroom({ view, initial, post, readFile, uploadFile, onEnd, report, status }) {
  let current = initial;
  let closed = false;
  let panel = 'chat';
  let quizTab = 'poll';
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
  let displayedShortAnswer;
  let displayedRating;
  let highlightedWord;
  let spotlightAnswerId = null;
  let dialogPanel;
  let dialogMode;
  let presentedResult;
  const seen = new Set();
  const teacher = initial.teacher;
  const pollDrafts = teacher ? listDrafts('poll') : [];
  const cloudDrafts = teacher ? listDrafts('word-cloud') : [];
  const saDrafts = teacher ? listDrafts('short-answer') : [];
  const ratingDrafts = teacher ? listDrafts('rating') : [];
  let pollDraft = pollDrafts.length === 1 ? pollDrafts[0] : null;
  let cloudDraft = cloudDrafts.length === 1 ? cloudDrafts[0] : null;
  let saDraft = saDrafts.length === 1 ? saDrafts[0] : null;
  let ratingDraft = ratingDrafts.length === 1 ? ratingDrafts[0] : null;
  const quizKinds = ['poll', 'cloud', 'short-answer', 'rating'];
  const quizLabels = { poll: '單題投票', cloud: '文字雲', 'short-answer': '簡答題', rating: '量表評分' };
  const supported = Object.hasOwn(initial, 'survey');
  const requiredActivities = Object.hasOwn(initial, 'activityResult');
  let interact;
  const activityDialog = view['activity-dialog'];
  const answerKey = 'classroom-activity-answer';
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

  function syncLightToolsAria() {
    const button = view['light-tools'];
    if (!button) return;
    const parts = [];
    if (button.dataset.hands) parts.push(button.dataset.hands + ' 人舉手');
    if (button.hasAttribute('data-poll-open')) parts.push('有課堂活動進行中');
    if (parts.length) button.setAttribute('aria-label', '課堂工具，' + parts.join('，'));
    else button.removeAttribute('aria-label');
  }

  function activeQuizKind(snapshot = current) {
    if (snapshot.survey?.open) return 'poll';
    if (snapshot.wordCloud?.open) return 'cloud';
    if (snapshot.shortAnswer?.open) return 'short-answer';
    if (snapshot.rating?.open) return 'rating';
    return null;
  }

  function quizActivityOf(kind, snapshot = current) {
    if (kind === 'poll') return snapshot.survey;
    if (kind === 'cloud') return snapshot.wordCloud;
    if (kind === 'short-answer') return snapshot.shortAnswer;
    if (kind === 'rating') return snapshot.rating;
    return null;
  }

  function renderActivityCapsule() {
    const capsule = view['activity-progress-capsule'];
    const text = view['activity-progress-text'];
    const action = view['activity-progress-action'];
    if (!capsule || !text || !action) return;
    if (!teacher || inBreakout) {
      capsule.hidden = true;
      capsule.removeAttribute('data-complete');
      delete capsule.dataset.activityKind;
      return;
    }
    const kind = activeQuizKind();
    if (!kind) {
      capsule.hidden = true;
      capsule.removeAttribute('data-complete');
      delete capsule.dataset.activityKind;
      return;
    }
    const label = quizLabels[kind];
    let submitted = 0;
    let participants;
    let unit = '則';
    if (kind === 'poll') {
      submitted = current.survey.counts?.reduce((sum, count) => sum + count, 0) ?? 0;
      participants = current.survey.participants;
      unit = '票';
    } else if (kind === 'cloud') {
      submitted = current.wordCloud.words?.reduce((sum, word) => sum + word.count, 0) ?? 0;
      participants = current.wordCloud.participants;
    } else if (kind === 'short-answer') {
      submitted = current.shortAnswer.answers?.length ?? 0;
      participants = current.shortAnswer.participants;
    } else if (kind === 'rating') {
      submitted = current.rating.counts?.reduce((sum, count) => sum + count, 0) ?? 0;
      participants = current.rating.participants;
      unit = '人';
    }
    const progress = participants !== undefined
      ? `已繳交 ${submitted} / ${participants} 人`
      : `已繳交 ${submitted} ${unit}`;
    text.textContent = `${label} · ${progress}`;
    capsule.dataset.activityKind = kind;
    const complete = participants !== undefined && participants > 0 && submitted >= participants;
    capsule.toggleAttribute('data-complete', complete);
    action.textContent = '查看結果';
    action.setAttribute('aria-label', `${label}，${progress}，查看結果`);
    capsule.hidden = false;
  }

  function syncQuizTabs() {
    const active = activeQuizKind();
    for (const kind of quizKinds) {
      const btn = view['quiz-tab-' + kind];
      if (!btn) continue;
      const activity = quizActivityOf(kind);
      const hasBackend = kind === 'poll' ? supported
        : kind === 'cloud' ? Object.hasOwn(current, 'wordCloud')
        : kind === 'short-answer' ? Object.hasOwn(current, 'shortAnswer')
        : Object.hasOwn(current, 'rating');
      btn.hidden = !hasBackend || (!teacher && !activity);
      btn.setAttribute('aria-selected', String(quizTab === kind));
      btn.toggleAttribute('data-open', active === kind);
      const section = view[kind + '-panel'];
      if (section) section.hidden = dialogPanel !== kind && (panel !== 'quiz' || quizTab !== kind);
    }
  }

  function panelLabels() {
    view['show-chat'].hidden = inBreakout || !supported;
    view['show-chat'].textContent = !light && unread ? '聊天室（' + unread + '）' : '聊天室';
    const active = activeQuizKind();
    if (light) {
      if (unread) {
        view['show-chat'].dataset.unread = unread === 100 ? '99+' : String(unread);
        view['show-chat'].setAttribute('aria-label', '聊天室，' + unread + ' 則未讀留言');
      } else {
        view['show-chat'].removeAttribute('data-unread');
        view['show-chat'].removeAttribute('aria-label');
      }
      const activityAvailable = !inBreakout && Boolean(active);
      view['light-tools'].toggleAttribute('data-poll-open', activityAvailable);
      syncLightToolsAria();
    }
    const anyActivity = Boolean(current.survey || current.wordCloud || current.shortAnswer || current.rating);
    const quizBtn = view['show-quiz'];
    if (quizBtn) {
      quizBtn.hidden = inBreakout || !supported || (!teacher && !anyActivity && panel !== 'quiz');
      quizBtn.textContent = teacher
        ? (active ? `課堂出題（${quizLabels[active]}進行中）` : '課堂出題')
        : (active ? `填寫${quizLabels[active]}` : '查看活動結果');
    }
    syncQuizTabs();
    renderActivityCapsule();
  }

  function showPanel(next, tab) {
    panel = supported && !inBreakout ? next : null;
    if (panel === 'quiz') {
      if (tab && quizKinds.includes(tab)) {
        quizTab = tab;
      } else {
        const active = activeQuizKind();
        if (active) quizTab = active;
        else if (!teacher && !quizActivityOf(quizTab)) {
          quizTab = quizKinds.find(kind => Boolean(quizActivityOf(kind))) ?? 'poll';
        }
      }
    }
    view['lesson-activity'].hidden = !panel;
    view.meeting.classList.toggle('discussion-visible', Boolean(panel));
    view['chat-panel'].hidden = panel !== 'chat';
    view['quiz-panel'].hidden = panel !== 'quiz';
    view['show-chat'].setAttribute('aria-pressed', String(panel === 'chat'));
    view['show-quiz']?.setAttribute('aria-pressed', String(panel === 'quiz'));
    if (panel === 'chat') {
      unread = 0;
      view['chat-messages'].scrollTop = view['chat-messages'].scrollHeight;
    }
    panelLabels();
  }

  function storedAnswer() {
    try { return JSON.parse(sessionStorage.getItem(answerKey)); } catch { return null; }
  }

  function persistAnswer(id, value) {
    try {
      if (value !== undefined) sessionStorage.setItem(answerKey, JSON.stringify({ id, value }));
      else if (storedAnswer()?.id === id) sessionStorage.removeItem(answerKey);
    } catch { /* The current form still holds the answer. */ }
  }

  function returnActivityPanel() {
    if (!dialogPanel) return;
    const section = view[dialogPanel + '-panel'];
    section.hidden = panel !== 'quiz' || quizTab !== dialogPanel;
    view['quiz-panel'].append(section);
  }

  function closeActivityDialog() {
    if (!dialogPanel) return;
    activityDialog.close();
    returnActivityPanel();
    dialogPanel = dialogMode = undefined;
  }

  function showActivityDialog(kind, mode) {
    if (dialogPanel === kind && dialogMode === mode && activityDialog.open) return;
    const sharedVideo = stage.querySelector('video');
    if (sharedVideo?.webkitDisplayingFullscreen) sharedVideo.webkitExitFullscreen?.();
    if (dialogPanel !== kind) returnActivityPanel();
    dialogPanel = kind;
    dialogMode = mode;
    const required = mode === 'required';
    const section = view[kind + '-panel'];
    section.hidden = false;
    view['activity-dialog-content'].append(section);
    activityDialog.dataset.mode = mode;
    activityDialog.setAttribute('closedby', required ? 'none' : 'closerequest');
    view['activity-dialog-title'].textContent = (quizLabels[kind] ?? '課堂活動') + (required ? '（必填）' : '結果');
    view['close-activity-result'].hidden = required;
    view['activity-required-note'].hidden = !required;
    if (required) activityDialog.setAttribute('aria-describedby', 'activity-required-note');
    else activityDialog.removeAttribute('aria-describedby');
    view['activity-dialog-error'].hidden = true;
    if (!activityDialog.open) activityDialog.showModal();
    view['activity-dialog-title'].focus({ preventScroll: true });
  }

  function syncActivityDialog() {
    if (!requiredActivities) return;
    if (inBreakout) return closeActivityDialog();
    const { survey, wordCloud, shortAnswer, rating, activityResult } = current;
    const active = activeQuizKind();
    const needsAnswer = !teacher && (
      active === 'poll' ? survey.choice === null
        : active === 'cloud' ? !wordCloud.submitted
        : active === 'short-answer' ? !shortAnswer.submitted
        : active === 'rating' && rating.score === null
    );
    if (active) {
      if (needsAnswer) showActivityDialog(active, 'required');
      else closeActivityDialog();
    } else if (activityResult && activityResult.sequence !== presentedResult) {
      presentedResult = activityResult.sequence;
      showActivityDialog(activityResult.kind, 'result');
    } else if (dialogMode === 'required') {
      closeActivityDialog();
    }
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
    if (!teacher) return;
    view['saved-poll'].textContent = pollDraft?.question ?? '請選擇草稿或編輯本次投票。';
    view['draft-option-preview'].replaceChildren(...(pollDraft?.options ?? []).map(option => {
      const item = document.createElement('li');
      item.textContent = option;
      return item;
    }));
    view['launch-poll'].disabled = !pollDraft || Boolean(current.survey?.open);
  }

  function setCloudDraft(draft) {
    cloudDraft = draft;
    view['cloud-topic'].value = draft?.question ?? '';
  }

  function setShortAnswerDraft(draft) {
    saDraft = draft;
    if (view['sa-topic']) view['sa-topic'].value = draft?.question ?? '';
  }

  function setRatingDraft(draft) {
    ratingDraft = draft;
    if (view['rating-topic']) view['rating-topic'].value = draft?.question ?? '';
    if (view['rating-low-label']) view['rating-low-label'].value = draft?.lowLabel ?? '';
    if (view['rating-high-label']) view['rating-high-label'].value = draft?.highLabel ?? '';
  }

  function checkSelectedDrafts() {
    if (pollDraft?.id && !listDrafts('poll').some(draft => draft.id === pollDraft.id)) {
      pollDraft = null;
      refreshDraft();
    }
    if (cloudDraft?.id && !listDrafts('word-cloud').some(draft => draft.id === cloudDraft.id)) setCloudDraft(null);
    if (saDraft?.id && !listDrafts('short-answer').some(draft => draft.id === saDraft.id)) setShortAnswerDraft(null);
    if (ratingDraft?.id && !listDrafts('rating').some(draft => draft.id === ratingDraft.id)) setRatingDraft(null);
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
    renderShortAnswer(snapshot.shortAnswer);
    renderRating(snapshot.rating);
    const survey = snapshot.survey;
    const running = Boolean(survey?.open);
    view['poll-question'].hidden = !survey;
    view['poll-question'].textContent = survey?.question ?? '';
    view['vote-form'].hidden = teacher || !running || survey.choice !== null;
    view['close-poll'].hidden = !teacher || !running;
    view['poll-tools'].hidden = !teacher || running;
    const counts = survey?.counts;
    view['poll-results'].hidden = !counts;
    const total = counts?.reduce((sum, count) => sum + count, 0) ?? 0;
    view['poll-state'].dataset.state = !running ? 'idle' : !teacher && survey.choice !== null ? 'voted' : 'open';
    if (!survey) {
      view['poll-state'].textContent = '';
    } else if (counts) {
      const progress = survey.participants === undefined ? total + ' 票' : '已作答 ' + total + '／' + survey.participants + ' 人';
      view['poll-state'].textContent = (running ? '調查進行中' : '調查已結束') + ' · ' + progress;
    } else if (!running) {
      view['poll-state'].textContent = '教師已結束調查。';
    } else {
      view['poll-state'].textContent = survey.choice === null ? '請選擇一個選項。' : '已投票：' + survey.options[survey.choice];
    }

    const newPoll = survey?.id !== displayedPoll;
    if (newPoll) {
      displayedPoll = survey?.id;
      const saved = requiredActivities ? storedAnswer() : null;
      view['poll-options'].replaceChildren(...(survey?.options ?? []).map((option, index) => {
        const label = document.createElement('label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'poll-choice';
        radio.value = String(index);
        radio.required = true;
        radio.checked = saved?.id === survey?.id && saved.value === radio.value;
        label.append(radio, option);
        return label;
      }));
    }
    view['poll-results'].replaceChildren(...(counts ?? []).map((count, index) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = survey.options[index];
      const tally = document.createElement('strong');
      const share = total ? count / total : 0;
      tally.textContent = count + ' 票' + (requiredActivities ? '（' + percentage.format(share) + '）' : '');
      if (light || requiredActivities) row.append(label, tally);
      else row.textContent = label.textContent + '　' + tally.textContent;
      row.style.setProperty('--poll-share', share * 100 + '%');
      return row;
    }));
    refreshDraft();
    if (requiredActivities) {
      if (survey && (!running || survey.choice !== null)) persistAnswer(survey.id);
      const canPublishResult = teacher && !activeQuizKind(snapshot);
      view['show-poll-result'].hidden = !canPublishResult || !survey;
      view['show-cloud-result'].hidden = !canPublishResult || !snapshot.wordCloud;
      if (view['show-sa-result']) view['show-sa-result'].hidden = !canPublishResult || !snapshot.shortAnswer;
      if (view['show-rating-result']) view['show-rating-result'].hidden = !canPublishResult || !snapshot.rating;
      syncActivityDialog();
    } else if (newPoll && running && !teacher && panel && !view['chat-text'].value.trim()) showPanel('quiz', 'poll');
    panelLabels();
    interact?.render(snapshot);
  }

  function renderCloud(cloud) {
    if (cloud?.id !== displayedCloud) {
      displayedCloud = cloud?.id;
      highlightedWord = undefined;
      const saved = requiredActivities ? storedAnswer() : null;
      view['cloud-word'].value = saved && saved.id === cloud?.id ? saved.value : '';
    }
    if (requiredActivities && cloud && (!cloud.open || cloud.submitted)) persistAnswer(cloud.id);
    view['cloud-publish'].hidden = !teacher || Boolean(cloud?.open);
    view['cloud-question'].hidden = !cloud;
    view['cloud-question'].textContent = cloud?.question ?? '';
    view['cloud-response'].hidden = teacher || !cloud?.open || cloud.submitted;
    view['close-cloud'].hidden = !teacher || !cloud?.open;
    const words = [...(cloud?.words ?? [])].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, 'zh-TW'));
    const total = words.reduce((sum, word) => sum + word.count, 0);
    view['cloud-status'].textContent = !cloud ? '' : [
      cloud.open ? '收集中' : '收集已結束',
      cloud.participants === undefined ? (cloud.words ? total + ' 則回覆' : '') : '已作答 ' + total + '／' + cloud.participants + ' 人',
      !teacher && cloud.submitted ? '已送出' : '',
    ].filter(Boolean).join(' · ');
    const largest = words[0]?.count ?? 1;
    view['cloud-words'].hidden = !words.length;
    view['cloud-words'].replaceChildren(...words.map(({ text, count }) => {
      const item = document.createElement('li');
      item.style.setProperty('--word-size', (largest === 1 ? 1.2 : 1 + 1.2 * Math.log(count) / Math.log(largest)) + 'rem');
      const frequency = document.createElement('small');
      frequency.textContent = count + ' 次';
      if (requiredActivities && teacher && !cloud.open) {
        const word = document.createElement('button');
        word.type = 'button';
        word.append(text, frequency);
        word.setAttribute('aria-pressed', String(highlightedWord === text));
        word.onclick = () => {
          highlightedWord = highlightedWord === text ? undefined : text;
          view['cloud-words'].querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
          word.setAttribute('aria-pressed', String(highlightedWord === text));
        };
        item.append(word);
      } else item.append(text, frequency);
      return item;
    }));
  }

  function updateShortAnswerCounter() {
    if (!view['sa-char-count'] || !view['sa-answer']) return;
    view['sa-char-count'].textContent = `${view['sa-answer'].value.length} / 200`;
  }

  function renderShortAnswer(sa) {
    if (!view['short-answer-panel']) return;
    if (sa?.id !== displayedShortAnswer) {
      displayedShortAnswer = sa?.id;
      spotlightAnswerId = null;
      const saved = requiredActivities ? storedAnswer() : null;
      view['sa-answer'].value = saved && saved.id === sa?.id ? saved.value : '';
      updateShortAnswerCounter();
    }
    if (requiredActivities && sa && (!sa.open || sa.submitted)) persistAnswer(sa.id);
    view['sa-publish'].hidden = !teacher || Boolean(sa?.open);
    view['sa-question'].hidden = !sa;
    view['sa-question'].textContent = sa?.question ?? '';
    view['sa-response'].hidden = teacher || !sa?.open || sa.submitted;
    view['close-sa'].hidden = !teacher || !sa?.open;
    const answers = sa?.answers ?? [];
    view['sa-status'].textContent = !sa ? '' : [
      sa.open ? '簡答收集中' : '簡答已結束',
      sa.participants === undefined ? (sa.answers ? answers.length + ' 則回答' : '') : `已作答 ${answers.length}／${sa.participants} 人`,
      !teacher && sa.submitted ? '已送出' : '',
    ].filter(Boolean).join(' · ');

    const spotlightIndex = spotlightAnswerId ? answers.findIndex(item => item.id === spotlightAnswerId) : -1;
    if (spotlightAnswerId && spotlightIndex === -1) spotlightAnswerId = null;
    const spotlightActive = teacher && spotlightIndex >= 0;
    view['sa-spotlight'].hidden = !spotlightActive;
    if (spotlightActive) {
      const entry = answers[spotlightIndex];
      view['sa-spotlight-index'].textContent = `匿名回答 #${spotlightIndex + 1} / ${answers.length}`;
      view['sa-spotlight-text'].textContent = entry.text;
      view['sa-spotlight-prev'].disabled = spotlightIndex <= 0;
      view['sa-spotlight-next'].disabled = spotlightIndex >= answers.length - 1;
      view['sa-spotlight-prev'].onclick = () => {
        if (spotlightIndex > 0) {
          spotlightAnswerId = answers[spotlightIndex - 1].id;
          renderShortAnswer(current.shortAnswer);
        }
      };
      view['sa-spotlight-next'].onclick = () => {
        if (spotlightIndex < answers.length - 1) {
          spotlightAnswerId = answers[spotlightIndex + 1].id;
          renderShortAnswer(current.shortAnswer);
        }
      };
      view['sa-spotlight-close'].onclick = () => {
        spotlightAnswerId = null;
        renderShortAnswer(current.shortAnswer);
      };
    }

    view['sa-answers'].hidden = !answers.length || spotlightActive;
    view['sa-answers'].replaceChildren(...answers.map((entry, index) => {
      const li = document.createElement('li');
      li.className = 'sa-answer-card';
      const content = teacher ? document.createElement('button') : document.createElement('div');
      if (teacher) {
        content.type = 'button';
        content.className = 'sa-card-btn';
        content.setAttribute('aria-label', `放大檢視匿名回答第 ${index + 1} 則`);
        content.onclick = () => {
          spotlightAnswerId = entry.id;
          renderShortAnswer(current.shortAnswer);
        };
      } else {
        content.className = 'sa-card-body';
      }
      const badge = document.createElement('span');
      badge.className = 'sa-card-index';
      badge.textContent = `#${index + 1}` + (teacher ? ' · 點擊放大' : '');
      const text = document.createElement('p');
      text.textContent = entry.text;
      content.append(badge, text);
      li.append(content);
      return li;
    }));
  }

  function renderRating(rt) {
    if (!view['rating-panel']) return;
    const isNew = rt?.id !== displayedRating;
    if (isNew) {
      displayedRating = rt?.id;
      const saved = requiredActivities ? storedAnswer() : null;
      const savedScore = saved && saved.id === rt?.id ? String(saved.value) : null;
      view['rating-choices'].replaceChildren(...[1, 2, 3, 4, 5].map(score => {
        const label = document.createElement('label');
        label.className = 'rating-choice-option';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'rating-score';
        radio.value = String(score);
        radio.required = true;
        radio.checked = savedScore === radio.value;
        const num = document.createElement('span');
        num.textContent = String(score);
        label.append(radio, num);
        return label;
      }));
    }
    if (requiredActivities && rt && (!rt.open || rt.score !== null)) persistAnswer(rt.id);
    view['rating-publish'].hidden = !teacher || Boolean(rt?.open);
    view['rating-question'].hidden = !rt;
    view['rating-question'].textContent = rt?.question ?? '';
    view['rating-response'].hidden = teacher || !rt?.open || rt.score !== null;
    view['close-rating'].hidden = !teacher || !rt?.open;
    const hasScaleLabels = Boolean(rt && (rt.lowLabel || rt.highLabel));
    view['rating-scale-labels'].hidden = !hasScaleLabels;
    if (hasScaleLabels) {
      view['rating-scale-low'].textContent = rt.lowLabel ? `1：${rt.lowLabel}` : '1 分';
      view['rating-scale-high'].textContent = rt.highLabel ? `5：${rt.highLabel}` : '5 分';
    }
    const counts = rt?.counts;
    const total = counts?.reduce((sum, count) => sum + count, 0) ?? 0;
    view['rating-status'].textContent = !rt ? '' : [
      rt.open ? '評分收集中' : '評分已結束',
      counts ? (rt.participants === undefined ? `${total} 人評分` : `已作答 ${total}／${rt.participants} 人`) : '',
      !teacher && rt.score !== null ? `已評分：${rt.score} 分` : '',
    ].filter(Boolean).join(' · ');

    view['rating-average'].hidden = !counts;
    view['rating-results'].hidden = !counts;
    if (counts) {
      const weighted = counts.reduce((sum, count, index) => sum + count * (index + 1), 0);
      const average = total ? (weighted / total).toFixed(1) : '—';
      const scaleHint = hasScaleLabels
        ? `（1：${rt.lowLabel || '最低'} ～ 5：${rt.highLabel || '最高'}）`
        : '';
      view['rating-average'].textContent = `平均 ${average} 分 · 共 ${total} 人評分${scaleHint}`;
      view['rating-results'].replaceChildren(...[5, 4, 3, 2, 1].map(score => {
        const count = counts[score - 1] ?? 0;
        const share = total ? count / total : 0;
        const row = document.createElement('li');
        const label = document.createElement('span');
        const tag = score === 1 && rt.lowLabel ? `（${rt.lowLabel}）`
          : score === 5 && rt.highLabel ? `（${rt.highLabel}）` : '';
        label.textContent = `${score} 分${tag}`;
        const tally = document.createElement('strong');
        tally.textContent = `${count} 人（${percentage.format(share)}）`;
        row.append(label, tally);
        row.style.setProperty('--poll-share', share * 100 + '%');
        return row;
      }));
    }
  }

  function run(button, action) {
    if (button.disabled) return;
    const mode = dialogMode;
    const activity = dialogPanel;
    const inDialog = activityDialog.contains(button);
    if (inDialog) view['activity-dialog-error'].hidden = true;
    button.disabled = true;
    Promise.resolve().then(action).catch(error => {
      if (closed) return;
      if (inDialog && dialogMode === mode && dialogPanel === activity) {
        const message = view['activity-dialog-error'];
        message.textContent = error instanceof TypeError ? '目前無法連線，已保留你的答案。請重新送出。' : error.message;
        message.hidden = false;
      } else if (!inDialog) report(error);
    }).finally(() => {
      button.disabled = false;
      if (button === view['launch-poll']) refreshDraft();
    });
  }

  for (const next of ['chat', 'quiz']) {
    if (!view['show-' + next]) continue;
    view['show-' + next].onclick = () => {
      if (light && view['light-tools-menu'].matches(':popover-open')) view['light-tools-menu'].hidePopover();
      restorePanel = undefined;
      showPanel(panel === next ? null : next);
      if (panel && matchMedia('(max-width: 780px)').matches) {
        view['lesson-activity'].scrollIntoView({ block: 'start' });
      }
    };
  }
  for (const kind of quizKinds) {
    const tabBtn = view['quiz-tab-' + kind];
    if (!tabBtn) continue;
    tabBtn.onclick = () => {
      quizTab = kind;
      syncQuizTabs();
    };
  }
  if (view['activity-progress-action']) {
    view['activity-progress-action'].onclick = () => {
      const kind = view['activity-progress-capsule']?.dataset.activityKind;
      if (!kind) return;
      if (light && view['light-tools-menu'].matches(':popover-open')) view['light-tools-menu'].hidePopover();
      restorePanel = undefined;
      showPanel('quiz', kind);
      if (matchMedia('(max-width: 780px)').matches) {
        view['lesson-activity'].scrollIntoView({ block: 'start' });
      }
      const closeBtnIds = { poll: 'close-poll', cloud: 'close-cloud', 'short-answer': 'close-sa', rating: 'close-rating' };
      const target = view[closeBtnIds[kind]];
      if (target && !target.hidden) target.focus({ preventScroll: true });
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

  if (teacher) {
    const choosePoll = draft => { pollDraft = draft; refreshDraft(); };
    view['choose-poll-draft'].onclick = () => openDraftLibrary(view, 'poll', { choose: choosePoll, onDelete: checkSelectedDrafts });
    view['edit-poll'].onclick = () => openPollEditor(view, pollDraft, {
      apply: draft => choosePoll({ ...draft, id: pollDraft?.id }),
      save: draft => {
        choosePoll(saveDraft('poll', draft));
        status('已另存投票草稿。');
      },
    });
    setCloudDraft(cloudDraft);
    view['choose-cloud-draft'].onclick = () => openDraftLibrary(view, 'word-cloud', { choose: setCloudDraft, onDelete: checkSelectedDrafts });
    view['save-cloud-draft'].onclick = () => {
      const input = view['cloud-topic'];
      if (!input.reportValidity()) return;
      const question = input.value.trim();
      if (!question || question.length > 240) { status('請確認題目內容。'); return; }
      try {
        setCloudDraft(saveDraft('word-cloud', { question }));
        status('已另存文字雲草稿。');
      } catch { status('無法儲存草稿，請檢查瀏覽器儲存設定。'); }
    };
    setShortAnswerDraft(saDraft);
    view['choose-sa-draft'].onclick = () => openDraftLibrary(view, 'short-answer', { choose: setShortAnswerDraft, onDelete: checkSelectedDrafts });
    view['save-sa-draft'].onclick = () => {
      const input = view['sa-topic'];
      if (!input.reportValidity()) return;
      const question = input.value.trim();
      if (!question || question.length > 240) { status('請確認題目內容。'); return; }
      try {
        setShortAnswerDraft(saveDraft('short-answer', { question }));
        status('已另存簡答題草稿。');
      } catch { status('無法儲存草稿，請檢查瀏覽器儲存設定。'); }
    };
    setRatingDraft(ratingDraft);
    view['choose-rating-draft'].onclick = () => openDraftLibrary(view, 'rating', { choose: setRatingDraft, onDelete: checkSelectedDrafts });
    view['save-rating-draft'].onclick = () => {
      const input = view['rating-topic'];
      if (!input.reportValidity()) return;
      const question = input.value.trim();
      const lowLabel = view['rating-low-label'].value.trim();
      const highLabel = view['rating-high-label'].value.trim();
      if (!question || question.length > 240 || lowLabel.length > 30 || highLabel.length > 30) {
        status('請確認題目與兩端標籤長度。');
        return;
      }
      try {
        setRatingDraft(saveDraft('rating', { question, lowLabel, highLabel }));
        status('已另存量表評分草稿。');
      } catch { status('無法儲存草稿，請檢查瀏覽器儲存設定。'); }
    };
    window.addEventListener('storage', checkSelectedDrafts);
  }
  view['launch-poll'].onclick = () => run(view['launch-poll'], async () => {
    if (!pollDraft) return;
    const { id, question, options } = pollDraft;
    render(await post('/class-poll', { question, options, action: 'publish' }));
    markDraftUsed('poll', id);
  });
  view['close-poll'].onclick = () => run(view['close-poll'], async () =>
    render(await post('/class-poll', { action: 'close', poll: current.survey.id })),
  );
  view['vote-form'].onsubmit = event => {
    event.preventDefault();
    const selected = new FormData(event.currentTarget).get('poll-choice');
    if (selected === null) return;
    const poll = current.survey.id;
    run(view['send-vote'], async () => render(await post('/class-vote', { poll, choice: Number(selected) })));
  };
  function wordCloudAction(data) {
    return post('/class-poll', { ...data, activity: 'word-cloud' });
  }
  view['cloud-publish'].onsubmit = event => {
    event.preventDefault();
    const question = view['cloud-topic'].value.trim();
    const id = cloudDraft?.id;
    run(view['launch-cloud'], async () => {
      render(await wordCloudAction({ action: 'publish', question }));
      markDraftUsed('word-cloud', id);
      if (view['cloud-topic'].value.trim() === question) setCloudDraft(null);
    });
  };
  view['cloud-response'].onsubmit = event => {
    event.preventDefault();
    const word = view['cloud-word'].value.trim();
    const cloud = current.wordCloud.id;
    run(view['send-cloud'], async () => render(await wordCloudAction({
      action: 'submit', cloud, word,
    })));
  };
  view['close-cloud'].onclick = () => run(view['close-cloud'], async () => render(await wordCloudAction({
    action: 'close', cloud: current.wordCloud.id,
  })));
  function shortAnswerAction(data) {
    return post('/class-poll', { ...data, activity: 'short-answer' });
  }
  function ratingAction(data) {
    return post('/class-poll', { ...data, activity: 'rating' });
  }
  view['sa-publish'].onsubmit = event => {
    event.preventDefault();
    const question = view['sa-topic'].value.trim();
    const id = saDraft?.id;
    run(view['launch-sa'], async () => {
      render(await shortAnswerAction({ action: 'publish', question }));
      markDraftUsed('short-answer', id);
      if (view['sa-topic'].value.trim() === question) setShortAnswerDraft(null);
    });
  };
  view['sa-response'].onsubmit = event => {
    event.preventDefault();
    const text = view['sa-answer'].value.trim();
    const shortAnswer = current.shortAnswer.id;
    run(view['send-sa'], async () => render(await shortAnswerAction({
      action: 'submit', shortAnswer, text,
    })));
  };
  view['close-sa'].onclick = () => run(view['close-sa'], async () => render(await shortAnswerAction({
    action: 'close', shortAnswer: current.shortAnswer.id,
  })));
  view['rating-publish'].onsubmit = event => {
    event.preventDefault();
    const question = view['rating-topic'].value.trim();
    const lowLabel = view['rating-low-label'].value.trim();
    const highLabel = view['rating-high-label'].value.trim();
    const id = ratingDraft?.id;
    run(view['launch-rating'], async () => {
      render(await ratingAction({ action: 'publish', question, lowLabel, highLabel }));
      markDraftUsed('rating', id);
      if (view['rating-topic'].value.trim() === question) setRatingDraft(null);
    });
  };
  view['rating-response'].onsubmit = event => {
    event.preventDefault();
    const selected = new FormData(event.currentTarget).get('rating-score');
    if (selected === null) return;
    const rating = current.rating.id;
    run(view['send-rating'], async () => render(await ratingAction({
      action: 'submit', rating, score: Number(selected),
    })));
  };
  view['close-rating'].onclick = () => run(view['close-rating'], async () => render(await ratingAction({
    action: 'close', rating: current.rating.id,
  })));
  if (requiredActivities) {
    view['close-poll'].textContent = '結束並公布結果';
    view['close-cloud'].textContent = '結束並公布結果';
    view['vote-form'].oninput = event => persistAnswer(current.survey.id, event.target.value);
    view['cloud-word'].oninput = event => persistAnswer(current.wordCloud.id, event.target.value);
    view['sa-answer'].oninput = () => {
      updateShortAnswerCounter();
      if (current.shortAnswer?.id) persistAnswer(current.shortAnswer.id, view['sa-answer'].value);
    };
    view['rating-response'].oninput = event => {
      if (current.rating?.id) persistAnswer(current.rating.id, event.target.value);
    };
    view['show-poll-result'].onclick = () => run(view['show-poll-result'], async () => render(await post('/class-poll', {
      action: 'show-result', id: current.survey.id,
    })));
    view['show-cloud-result'].onclick = () => run(view['show-cloud-result'], async () => render(await wordCloudAction({
      action: 'show-result', id: current.wordCloud.id,
    })));
    view['show-sa-result'].onclick = () => run(view['show-sa-result'], async () => render(await shortAnswerAction({
      action: 'show-result', id: current.shortAnswer.id,
    })));
    view['show-rating-result'].onclick = () => run(view['show-rating-result'], async () => render(await ratingAction({
      action: 'show-result', id: current.rating.id,
    })));
    view['close-activity-result'].onclick = closeActivityDialog;
    activityDialog.oncancel = event => {
      event.preventDefault();
      if (dialogMode === 'result') closeActivityDialog();
    };
  }
  for (const closeId of ['close-chat', 'close-quiz-panel']) {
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
  if (Object.hasOwn(initial, 'interact')) {
    interact = interactTools({ view, teacher, initial, post, onSnapshot: render, report, status });
  }
  showPanel(null);
  for (const message of initial.messages ?? []) messageReceived(message, false);
  render(initial);

  return {
    render,
    messageReceived,
    attachmentChanged,
    awardPoint: (studentId, delta, note, button) => interact?.awardPoint(studentId, delta, note, button),
    setBreakout(active) {
      if (active === inBreakout) return;
      inBreakout = active;
      interact?.setBreakout(active);
      view['allow-student-attachments'].hidden = active || !teacher || !current.attachmentsEnabled;
      restorePanel = undefined;
      if (active) {
        exportWasHidden = view['live-chat-export'].hidden;
        view['live-chat-export'].hidden = true;
      } else {
        view['live-chat-export'].hidden = exportWasHidden;
      }
      showPanel(null);
      syncActivityDialog();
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
      interact?.close();
      closeActivityDialog();
      if (teacher) {
        window.removeEventListener('storage', checkSelectedDrafts);
        for (const id of ['poll-draft', 'activity-draft', 'draft-library']) {
          if (view[id].open) view[id].close();
        }
      }
      activityDialog.oncancel = null;
      for (const id of ['close-activity-result', 'show-poll-result', 'show-cloud-result', 'show-sa-result', 'show-rating-result']) {
        if (view[id]) view[id].onclick = null;
      }
      for (const id of ['vote-form', 'cloud-word', 'sa-answer', 'rating-response']) {
        if (view[id]) view[id].oninput = null;
      }
      view['close-poll'].textContent = '結束調查';
      view['close-cloud'].textContent = '結束文字雲';
      view['show-poll-result'].hidden = true;
      view['show-cloud-result'].hidden = true;
      if (view['show-sa-result']) view['show-sa-result'].hidden = true;
      if (view['show-rating-result']) view['show-rating-result'].hidden = true;
      if (view['sa-spotlight']) view['sa-spotlight'].hidden = true;
      if (view['activity-progress-capsule']) {
        view['activity-progress-capsule'].hidden = true;
        view['activity-progress-capsule'].removeAttribute('data-complete');
        delete view['activity-progress-capsule'].dataset.activityKind;
      }
      if (view['activity-progress-action']) view['activity-progress-action'].onclick = null;
      if (view['light-tools']) {
        view['light-tools'].removeAttribute('data-poll-open');
        syncLightToolsAria();
      }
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
      for (const closeId of ['close-chat', 'close-quiz-panel']) {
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
