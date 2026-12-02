const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeZone: 'Asia/Taipei' });

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function saveFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function classroomResponse(response) {
  if (response.ok) return response;
  const problem = await response.json().catch(() => null);
  throw new Error(problem?.error ?? '附件處理失敗，請再試一次。');
}

export async function readChatFile(prefix, credential, id, signal) {
  const response = await classroomResponse(await fetch(prefix + '/class-chat-file-read', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...credential, id }), signal,
  }));
  return response.blob();
}

function previewImage(blob, filename) {
  const dialog = document.createElement('dialog');
  dialog.className = 'attachment-preview';
  dialog.setAttribute('aria-label', filename);
  const controls = document.createElement('form');
  controls.method = 'dialog';
  const close = document.createElement('button');
  close.textContent = '關閉圖片';
  controls.append(close);
  const image = document.createElement('img');
  image.alt = filename;
  const url = URL.createObjectURL(blob);
  image.src = url;
  dialog.append(controls, image);
  document.body.append(dialog);
  dialog.addEventListener('close', () => { URL.revokeObjectURL(url); dialog.remove(); }, { once: true });
  dialog.showModal();
}

export function attachmentCard(attachment, { read, remove, changed, thumbnail = true }) {
  const card = document.createElement('div');
  card.className = 'chat-attachment';
  card.dataset.attachment = attachment.id;
  const name = document.createElement('strong');
  name.textContent = attachment.filename;
  const details = document.createElement('small');
  const expired = attachment.status === 'expired' || attachment.expiresAt <= Date.now();
  const accessible = attachment.status === 'ready' && !expired;
  details.textContent = attachment.status === 'removed' ? '附件已撤下' : expired ? '附件已到期'
    : `${fileSize(attachment.size)} · 保存至 ${dateFormat.format(attachment.expiresAt)}`;
  card.append(name, details);
  if (!accessible) return card;
  const actions = document.createElement('div');
  const status = document.createElement('small');
  status.setAttribute('role', 'status');
  const action = (label, handler) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = async () => {
      button.disabled = true;
      status.textContent = '';
      try { await handler(); }
      catch (error) { status.textContent = error.message; }
      finally { button.disabled = false; }
    };
    actions.append(button);
    return button;
  };
  if (attachment.mime.startsWith('image/')) {
    const preview = action('放大圖片', async () => previewImage(await read(attachment.id), attachment.filename));
    if (thumbnail) {
      const observe = new IntersectionObserver(async entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observe.disconnect();
        try {
          const blob = await read(attachment.id);
          if (!card.isConnected) return;
          const image = document.createElement('img');
          image.alt = attachment.filename;
          const url = URL.createObjectURL(blob);
          image.onload = image.onerror = () => URL.revokeObjectURL(url);
          image.src = url;
          preview.prepend(image);
        } catch { /* The explicit actions can retry the request. */ }
      });
      observe.observe(card);
    }
  }
  action('下載', async () => saveFile(await read(attachment.id), attachment.filename));
  if (remove) action('撤下附件', async () => {
    if (window.confirm(`撤下「${attachment.filename}」？`)) changed(await remove(attachment.id));
  });
  card.append(actions, status);
  return card;
}

export function announcementAttachment(attachment, { read }) {
  const card = document.createElement('div');
  card.className = 'pinned-attachment-card';
  card.dataset.attachment = attachment.id;
  const expired = attachment.status === 'expired' || attachment.expiresAt <= Date.now();
  const accessible = attachment.status === 'ready' && !expired;
  if (!accessible) {
    const note = document.createElement('small');
    note.className = 'pinned-attachment-note';
    note.textContent = `${attachment.filename} · ${attachment.status === 'removed' ? '附件已撤下' : '附件已到期'}`;
    card.append(note);
    return card;
  }
  const status = document.createElement('small');
  status.className = 'pinned-attachment-status';
  status.setAttribute('role', 'status');
  const isImage = attachment.mime.startsWith('image/');
  let loadedBlob = null;
  if (isImage) {
    const thumbButton = document.createElement('button');
    thumbButton.type = 'button';
    thumbButton.className = 'pinned-thumb-button';
    thumbButton.setAttribute('aria-label', `放大圖片：${attachment.filename}`);
    thumbButton.title = '點擊放大圖片';
    const fallback = document.createElement('span');
    fallback.className = 'pinned-thumb-fallback';
    fallback.textContent = '放大圖片';
    thumbButton.append(fallback);
    thumbButton.onclick = async () => {
      thumbButton.disabled = true;
      status.textContent = '';
      try {
        const blob = loadedBlob ?? await read(attachment.id);
        loadedBlob = blob;
        previewImage(blob, attachment.filename);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        thumbButton.disabled = false;
      }
    };
    const observe = new IntersectionObserver(async entries => {
      if (!card.isConnected) {
        observe.disconnect();
        return;
      }
      if (!entries.some(entry => entry.isIntersecting)) return;
      observe.disconnect();
      try {
        const blob = await read(attachment.id);
        if (!card.isConnected) return;
        loadedBlob = blob;
        const image = document.createElement('img');
        image.className = 'pinned-thumb';
        image.alt = attachment.filename;
        const url = URL.createObjectURL(blob);
        image.onload = image.onerror = () => URL.revokeObjectURL(url);
        image.src = url;
        thumbButton.replaceChildren(image);
      } catch { /* Clicking the button can retry reading the attachment. */ }
    });
    observe.observe(card);
    card.append(thumbButton);
  }
  const info = document.createElement('div');
  info.className = 'pinned-attachment-info';
  const name = document.createElement('span');
  name.className = 'pinned-attachment-name';
  name.textContent = attachment.filename;
  const hint = document.createElement('small');
  hint.className = 'pinned-attachment-hint';
  hint.textContent = isImage ? `${fileSize(attachment.size)} · 點縮圖放大` : fileSize(attachment.size);
  info.append(name, hint);
  const downloadButton = document.createElement('button');
  downloadButton.type = 'button';
  downloadButton.className = 'pinned-file-action';
  downloadButton.textContent = '下載';
  downloadButton.onclick = async () => {
    downloadButton.disabled = true;
    status.textContent = '';
    try {
      const blob = loadedBlob ?? await read(attachment.id);
      if (isImage) loadedBlob = blob;
      saveFile(blob, attachment.filename);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      downloadButton.disabled = false;
    }
  };
  card.append(info, downloadButton, status);
  return card;
}
