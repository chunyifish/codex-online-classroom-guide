const draftPrefix = 'classroom-activity-draft:';

export function readActivityDraft(kind) {
  try {
    return JSON.parse(localStorage.getItem(draftPrefix + kind));
  } catch {
    return null;
  }
}

export function openActivityDraft(view, kind, status) {
  const breakout = kind === 'breakout';
  const draft = readActivityDraft(kind);
  const dialog = view['activity-draft'];
  const topic = view['activity-draft-topic'];
  const count = view['draft-group-count'];
  const minutes = view['draft-group-minutes'];
  const settings = view['breakout-draft-settings'];
  const message = view['activity-draft-status'];
  const title = breakout ? '分組討論草稿' : '文字雲草稿';
  view['activity-draft-title'].textContent = title;
  topic.maxLength = breakout ? 300 : 240;
  topic.value = draft?.topic ?? '';
  settings.hidden = settings.disabled = !breakout;
  count.value = draft?.count ?? 2;
  minutes.value = draft?.minutes ?? 5;
  message.textContent = '';
  view['cancel-activity-draft'].onclick = () => dialog.close();
  view['clear-activity-draft'].hidden = !draft;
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
    const next = { topic: question };
    if (breakout) Object.assign(next, { count: count.valueAsNumber, minutes: minutes.valueAsNumber });
    try {
      localStorage.setItem(draftPrefix + kind, JSON.stringify(next));
      dialog.close();
      status('已儲存' + title + '。');
    } catch {
      message.textContent = '無法儲存草稿，請檢查瀏覽器儲存設定。';
    }
  };
  dialog.showModal();
}
