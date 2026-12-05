const draftPrefix = 'classroom-activity-draft:';
const libraryPrefix = 'classroom-draft-library:';
const activityNames = {
  poll: '單題投票',
  'word-cloud': '文字雲',
  'short-answer': '簡答題',
  rating: '量表評分',
};
const libraryKinds = ['poll', 'word-cloud', 'short-answer', 'rating'];

export function listDrafts(kind) {
  try {
    const saved = localStorage.getItem(libraryPrefix + kind);
    if (saved !== null) {
      const drafts = JSON.parse(saved);
      return Array.isArray(drafts) ? drafts.slice().sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0)) : [];
    }
    const old = kind === 'poll' ? JSON.parse(localStorage.getItem('classroom-poll-draft')) : readActivityDraft(kind);
    if (!old) return [];
    const { question = old.topic, options } = old;
    return [{ id: 'legacy', question, ...(kind === 'poll' && { options }) }];
  } catch {
    return [];
  }
}

export function saveDraft(kind, content, id) {
  const drafts = listDrafts(kind);
  const previous = drafts.find(draft => draft.id === id);
  if (id && !previous) throw new Error('這則草稿已被刪除。');
  const draft = { ...content, id: id ?? crypto.getRandomValues(new Uint32Array(4)).join('-'), usedAt: previous?.usedAt ?? 0 };
  const next = previous ? drafts.map(item => item.id === id ? draft : item) : [draft, ...drafts];
  localStorage.setItem(libraryPrefix + kind, JSON.stringify(next));
  return draft;
}

export function markDraftUsed(kind, id) {
  if (!id) return;
  try {
    const drafts = listDrafts(kind);
    const draft = drafts.find(item => item.id === id);
    if (!draft) return;
    draft.usedAt = Date.now();
    localStorage.setItem(libraryPrefix + kind, JSON.stringify(drafts));
  } catch { /* A classroom activity can be published even if browser storage fails. */ }
}

export function openPollEditor(view, draft, { apply, save }) {
  const dialog = view['poll-draft'];
  const fields = view['draft-options'];
  const message = view['draft-state'];
  view['draft-title'].textContent = apply ? '編輯本次投票' : '單題投票草稿';
  view['draft-question'].value = draft?.question ?? '';
  view['submit-poll-draft'].textContent = apply ? '套用本次' : '儲存草稿';
  view['save-new-poll-draft'].hidden = !apply;
  fields.replaceChildren();
  function updateButtons() {
    view['add-draft-option'].disabled = fields.children.length >= 6;
    view['remove-draft-option'].hidden = fields.children.length <= 2;
  }
  function addOption(value = '') {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 80;
    input.required = true;
    input.value = value;
    label.append('選項 ' + (fields.children.length + 1), input);
    fields.append(label);
    updateButtons();
    return input;
  }
  for (const option of draft?.options ?? ['', '']) addOption(option);
  view['add-draft-option'].onclick = () => addOption().focus();
  view['remove-draft-option'].onclick = () => {
    fields.lastElementChild.remove();
    updateButtons();
    fields.lastElementChild.querySelector('input').focus();
  };
  message.textContent = '';
  view['cancel-draft'].onclick = () => dialog.close();
  view['poll-draft-form'].onsubmit = event => {
    event.preventDefault();
    const question = view['draft-question'].value.trim();
    const options = [...fields.querySelectorAll('input')].map(input => input.value.trim());
    if (!question || question.length > 240 || options.length < 2 || options.length > 6 ||
        options.some(text => !text || text.length > 80) || new Set(options).size !== options.length) {
      message.textContent = '請輸入題目與 2 到 6 個不同的選項，每個選項最多 80 字。';
      return;
    }
    try {
      const action = apply && event.submitter !== view['save-new-poll-draft'] ? apply : save;
      action({ question, options });
      dialog.close();
    } catch (error) {
      message.textContent = error instanceof DOMException ? '無法儲存草稿，請檢查瀏覽器儲存設定。' : error.message;
    }
  };
  dialog.showModal();
}

export function openDraftLibrary(view, initialKind, { choose, onDelete, switchKinds = false } = {}) {
  const dialog = view['draft-library'];
  const list = view['draft-library-list'];
  const confirm = view['draft-delete-confirm'];
  const toggle = view['toggle-library-drafts'];
  const message = view['draft-library-status'];
  const add = view['add-library-draft'];
  const tabsWrap = view['draft-library-tabs'];
  let kind = initialKind;
  let showAll = !choose;

  function renderTabs() {
    if (!tabsWrap) return;
    tabsWrap.hidden = !switchKinds;
    if (!switchKinds) {
      tabsWrap.replaceChildren();
      return;
    }
    tabsWrap.replaceChildren(...libraryKinds.map(itemKind => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.textContent = activityNames[itemKind];
      btn.setAttribute('aria-selected', String(itemKind === kind));
      btn.onclick = () => {
        kind = itemKind;
        message.hidden = true;
        render();
      };
      return btn;
    }));
  }

  function edit(draft) {
    const save = content => {
      const updated = saveDraft(kind, content, draft?.id);
      render(updated.id);
      message.textContent = '已儲存草稿。';
      message.hidden = false;
    };
    if (kind === 'poll') openPollEditor(view, draft, { save });
    else openActivityDraft(view, kind, undefined, { draft, save });
  }

  function remove(draft, trigger) {
    confirm.hidden = false;
    view['draft-delete-question'].textContent = `確定刪除「${draft.question}」？`;
    view['cancel-draft-delete'].onclick = () => { confirm.hidden = true; trigger.focus(); };
    view['confirm-draft-delete'].onclick = () => {
      try {
        const next = listDrafts(kind).filter(item => item.id !== draft.id);
        localStorage.setItem(libraryPrefix + kind, JSON.stringify(next));
      } catch {
        message.textContent = '無法刪除草稿，請檢查瀏覽器儲存設定。';
        message.hidden = false;
        return;
      }
      onDelete?.();
      render();
      message.textContent = '已刪除草稿。';
      message.hidden = false;
      add.focus();
    };
    view['cancel-draft-delete'].focus();
  }

  function render(visibleId) {
    confirm.hidden = true;
    renderTabs();
    view['draft-library-title'].textContent = switchKinds ? '課堂出題草稿' : activityNames[kind] + '草稿';
    const drafts = listDrafts(kind);
    if (visibleId && drafts.findIndex(draft => draft.id === visibleId) >= 3) showAll = true;
    toggle.hidden = !choose || drafts.length <= 3;
    toggle.textContent = showAll ? '顯示最近 3 則' : '查看全部';
    toggle.setAttribute('aria-expanded', String(showAll));
    view['draft-library-empty'].hidden = Boolean(drafts.length);
    list.replaceChildren(...(showAll ? drafts : drafts.slice(0, 3)).map(draft => {
      const row = document.createElement('li');
      const question = document.createElement('span');
      const labelSuffix = kind === 'rating' && (draft.lowLabel || draft.highLabel)
        ? `（${draft.lowLabel || '1 分'}～${draft.highLabel || '5 分'}）`
        : '';
      question.textContent = draft.question + labelSuffix;
      const actions = document.createElement('div');
      actions.className = 'draft-actions';
      function addAction(label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-label', label + '：' + draft.question);
        button.onclick = () => action(button);
        actions.append(button);
      }
      if (choose) addAction('選用', () => { choose(draft); dialog.close(); });
      addAction('編輯', () => edit(draft));
      addAction('刪除', button => remove(draft, button));
      row.append(question, actions);
      return row;
    }));
  }

  view['close-draft-library'].onclick = () => dialog.close();
  add.onclick = () => edit();
  toggle.onclick = () => { showAll = !showAll; render(); };
  message.hidden = true;
  render();
  dialog.showModal();
}

export function readActivityDraft(kind) {
  try {
    return JSON.parse(localStorage.getItem(draftPrefix + kind));
  } catch {
    return null;
  }
}

export function openActivityDraft(view, kind, status, editor) {
  const breakout = kind === 'breakout';
  const rating = kind === 'rating';
  const draft = editor ? editor.draft : readActivityDraft(kind);
  const dialog = view['activity-draft'];
  const topic = view['activity-draft-topic'];
  const count = view['draft-group-count'];
  const minutes = view['draft-group-minutes'];
  const settings = view['breakout-draft-settings'];
  const ratingSettings = view['rating-draft-settings'];
  const lowInput = view['draft-rating-low'];
  const highInput = view['draft-rating-high'];
  const message = view['activity-draft-status'];
  const title = breakout ? '分組討論草稿' : (activityNames[kind] ?? '活動') + '草稿';
  view['activity-draft-title'].textContent = title;
  topic.maxLength = breakout ? 300 : 240;
  topic.value = draft?.question ?? draft?.topic ?? '';
  settings.hidden = settings.disabled = !breakout;
  if (ratingSettings) {
    ratingSettings.hidden = ratingSettings.disabled = !rating;
    lowInput.value = draft?.lowLabel ?? '';
    highInput.value = draft?.highLabel ?? '';
  }
  count.value = draft?.count ?? 2;
  minutes.value = draft?.minutes ?? 5;
  message.textContent = '';
  view['cancel-activity-draft'].onclick = () => dialog.close();
  view['clear-activity-draft'].hidden = Boolean(editor) || !draft;
  view['clear-activity-draft'].onclick = () => {
    try {
      localStorage.removeItem(draftPrefix + kind);
      dialog.close();
      status('已清除' + title + '。');
    } catch {
      message.textContent = '無法清除草稿，請檢查瀏覽器儲存設定。';
    }
  };
  view['activity-draft-form'].onsubmit = event => {
    event.preventDefault();
    const question = topic.value.trim();
    if (!question || question.length > topic.maxLength) {
      message.textContent = '請確認題目內容。';
      return;
    }
    const lowLabel = rating && lowInput ? lowInput.value.trim() : '';
    const highLabel = rating && highInput ? highInput.value.trim() : '';
    if (lowLabel.length > 30 || highLabel.length > 30) {
      message.textContent = '兩端標籤各最多 30 字。';
      return;
    }
    const next = { topic: question };
    if (breakout) Object.assign(next, { count: count.valueAsNumber, minutes: minutes.valueAsNumber });
    try {
      if (editor) {
        editor.save(rating ? { question, lowLabel, highLabel } : { question });
        dialog.close();
        return;
      }
      localStorage.setItem(draftPrefix + kind, JSON.stringify(next));
      dialog.close();
      status('已儲存' + title + '。');
    } catch {
      message.textContent = '無法儲存草稿，請檢查瀏覽器儲存設定。';
    }
  };
  dialog.showModal();
}
