const trackLimit = 6;

async function localOffer(pc) {
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      };
      const check = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const timeout = setTimeout(finish, 4500);
      pc.addEventListener('icegatheringstatechange', check);
      check();
    });
  }
  return pc.localDescription.toJSON();
}

export function groupMeeting({ id, capacity, rtc, request, view, detail, lesson = false, onMaterialChange, awardPoint = null }) {
  let roster = { host: null, active: [], participants: [] };
  let pinned = '';
  let closed = false;
  let upstream;
  let downstream;
  let wanted = '';
  let subscribed = '';
  let pending = false;
  let automaticLimit = true;
  let timer;
  let deviceUpdates = Promise.resolve();
  let mediaState;
  let lastMic;
  let desiredDevices;
  let publishFailed = false;
  const peers = new Set();
  const receiveGrid = view['group-videos'];
  const receiveAudio = view['group-audio'];
  const lessonTiles = new Map();
  let receivedStreams = new Map();
  const galleryPages = view['gallery-pages'];
  const controls = view.meeting.querySelector('.room-controls');
  let galleryPage = 0;
  let pageSize = 0;
  let visiblePeers;
  let layoutObserver;
  let nextTileOrder = 1;
  const handMenu = view['raised-hands-dialog'];
  const reactionMenu = view['reaction-menu'];
  const floatingReactions = view['floating-reactions'];
  const reactionButtons = new Map([...reactionMenu.querySelectorAll('[data-reaction]')].map(button =>
    [button.dataset.reaction, button]));
  const reactionPositions = [50, 42, 58, 34, 66, 26, 74];
  let nextReactionPosition = 0;
  const reactionTimers = new Map();
  let reactionFeedbackTimer;
  let handSignature;

  function withBadges(tile) {
    const hand = document.createElement('span');
    hand.className = 'tile-hand';
    hand.textContent = '✋';
    hand.setAttribute('aria-label', '已舉手');
    hand.hidden = true;
    const reaction = document.createElement('span');
    reaction.className = 'tile-reaction';
    reaction.hidden = true;
    tile.append(hand, reaction);
    return { tile, hand, reaction };
  }
  const localTile = lesson ? withBadges(view['local-tile']) : null;

  function refreshGallery() {
    if (!lesson || closed) return;
    const sharing = view.meeting.classList.contains('material-active');
    const width = receiveGrid.clientWidth;
    if (!width && !sharing) return;
    const tiles = [[id, localTile], ...lessonTiles.entries()];
    let nextVisible;
    if (sharing) {
      galleryPages.hidden = true;
    } else {
      const count = tiles.length;
      const columns = Math.min(count, width >= 1000 && count >= 10 ? 4 : width >= 720 && count >= 5 ? 3 : 2);
      const gap = parseFloat(getComputedStyle(receiveGrid).columnGap) || 10;
      const top = Math.max(0, receiveGrid.getBoundingClientRect().top);
      const available = Math.max(72, controls.getBoundingClientRect().top - top - 8);
      const rowsFor = height => Math.min(3, Math.max(1, Math.floor((height + gap) / (84 + gap))));
      const pagesNeeded = count > columns * rowsFor(available);
      const height = Math.max(72, available - (pagesNeeded ? 54 : 0));
      const rows = Math.min(rowsFor(height), Math.ceil(count / columns));
      const size = columns * rows;
      if (pageSize && pageSize !== size) galleryPage = Math.floor(galleryPage * pageSize / size);
      pageSize = size;
      const pages = Math.ceil(count / size);
      galleryPage = Math.min(galleryPage, pages - 1);
      const start = galleryPage * size;
      nextVisible = new Set(tiles.slice(start, start + size).map(([peer]) => peer));
      const rowWidth = count <= 2 && width >= 720 ? width * .96 : width;
      const widthLimit = count === 1 ? 1280 : count === 2 ? 960 : Infinity;
      const tileWidth = Math.min(widthLimit, (rowWidth - gap * (columns - 1)) / columns,
        (height - gap * (rows - 1)) / rows * 1.6);
      receiveGrid.style.setProperty('--gallery-width', Math.max(1, Math.floor(tileWidth)) + 'px');
      galleryPages.hidden = pages === 1;
      view['gallery-previous'].disabled = galleryPage === 0;
      view['gallery-next'].disabled = galleryPage === pages - 1;
      const pageLabel = '第 ' + (galleryPage + 1) + ' / ' + pages + ' 頁';
      if (view['gallery-page-number'].textContent !== pageLabel) view['gallery-page-number'].textContent = pageLabel;
    }
    for (const [peer, item] of tiles) item.tile.hidden = Boolean(nextVisible && !nextVisible.has(peer));
    const changed = visiblePeers?.size !== nextVisible?.size ||
      Boolean(nextVisible && [...nextVisible].some(peer => !visiblePeers?.has(peer)));
    visiblePeers = nextVisible;
    if (changed) schedule();
  }

  async function sendInteraction(action, fields, button) {
    if (closed || button.disabled) return;
    button.disabled = true;
    try {
      await request('/media-state', { action, ...fields });
    } catch (error) {
      if (!closed) detail(error.message);
    } finally {
      button.disabled = false;
    }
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

  function renderInteractions() {
    const self = roster.participants.find(person => person.id === id);
    const supported = Boolean(self && Object.hasOwn(self, 'handRaisedAt'));
    const host = supported && roster.host === id;
    const raised = supported ? roster.participants.filter(person => person.handRaisedAt)
      .sort((a, b) => a.handRaisedAt - b.handRaisedAt) : [];
    const isRaised = Boolean(self?.handRaisedAt);
    const ownHand = view['raise-hand'];
    ownHand.hidden = !supported;
    ownHand.textContent = isRaised ? '放下手' : '舉手';
    ownHand.setAttribute('aria-pressed', String(isRaised));
    view['show-reactions'].hidden = !supported;
    const showHands = view['show-raised-hands'];
    showHands.hidden = !host;
    const handBadge = host && raised.length ? (raised.length > 99 ? '99+' : String(raised.length)) : '';
    showHands.textContent = '舉手名單';
    if (handBadge) {
      showHands.dataset.hands = handBadge;
      showHands.setAttribute('aria-label', '舉手名單，' + raised.length + ' 人舉手');
    } else {
      delete showHands.dataset.hands;
      showHands.removeAttribute('aria-label');
    }
    if (view['light-tools']) {
      if (handBadge) view['light-tools'].dataset.hands = handBadge;
      else delete view['light-tools'].dataset.hands;
      syncLightToolsAria();
    }
    const handsCapsule = view['raised-hands-capsule'];
    const handsCapsuleText = view['raised-hands-capsule-text'];
    if (handsCapsule && handsCapsuleText) {
      if (host && raised.length) {
        handsCapsuleText.textContent = raised.length + ' 人舉手';
        handsCapsule.setAttribute('aria-label', '目前有 ' + raised.length + ' 人舉手，開啟舉手名單');
        handsCapsule.hidden = false;
      } else {
        handsCapsule.hidden = true;
      }
    }
    localTile.hand.hidden = !isRaised;
    for (const person of roster.participants) {
      const item = lessonTiles.get(person.id) ?? (person.id === id ? localTile : null);
      if (!item) continue;
      item.hand.hidden = !person.handRaisedAt;
      item.tile.classList.toggle('speaking', roster.active.includes(person.id));
    }
    if (!host) return;
    const signature = JSON.stringify(raised.map(({ id, name, studentId }) => [id, name, studentId ?? '']));
    if (signature === handSignature) return;
    handSignature = signature;
    view['raised-hands-empty'].hidden = Boolean(raised.length);
    view['raised-hands-list'].replaceChildren(...raised.map(person => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = person.name + (person.id === id ? '（你）' : '');
      const actions = document.createElement('div');
      actions.className = 'raised-hand-actions';
      if (awardPoint && person.studentId) {
        const plus = document.createElement('button');
        plus.type = 'button';
        plus.className = 'point-chip-btn primary';
        plus.textContent = '+1';
        plus.setAttribute('aria-label', '替 ' + person.name + ' 加 1 分');
        plus.onclick = () => awardPoint(person.studentId, plus);
        actions.append(plus);
      }
      const lower = document.createElement('button');
      lower.type = 'button';
      lower.textContent = '放下手';
      lower.setAttribute('aria-label', '替 ' + person.name + ' 放下手');
      lower.onclick = () => sendInteraction('hand', { target: person.id, raised: false }, lower);
      actions.append(lower);
      row.append(name, actions);
      return row;
    }));
  }

  function showReaction({ peer, name, reaction }) {
    if (!lesson || closed) return;
    const button = reactionButtons.get(reaction);
    if (!button) return;
    if (floatingReactions) {
      if (floatingReactions.childElementCount >= reactionPositions.length) floatingReactions.firstElementChild.remove();
      const float = document.createElement('span');
      float.className = 'floating-reaction';
      float.textContent = button.textContent;
      float.style.setProperty('--reaction-left', reactionPositions[nextReactionPosition] + '%');
      nextReactionPosition = (nextReactionPosition + 1) % reactionPositions.length;
      float.addEventListener('animationend', () => float.remove(), { once: true });
      floatingReactions.append(float);
    }
    const item = peer === id ? localTile : lessonTiles.get(peer);
    if (item && !item.tile.hidden) {
      const badge = item.reaction;
      clearTimeout(reactionTimers.get(peer));
      badge.textContent = button.textContent;
      badge.setAttribute('aria-label', name + '：' + button.getAttribute('aria-label'));
      badge.hidden = false;
      reactionTimers.set(peer, setTimeout(() => {
        badge.hidden = true;
        reactionTimers.delete(peer);
      }, 3000));
    } else {
      const feedback = view['reaction-feedback'];
      clearTimeout(reactionFeedbackTimer);
      feedback.textContent = name + ' ' + button.textContent;
      feedback.hidden = false;
      reactionFeedbackTimer = setTimeout(() => { feedback.hidden = true; }, 3000);
    }
  }

  function createPeer() {
    const pc = new RTCPeerConnection({ ...rtc, bundlePolicy: 'max-bundle' });
    peers.add(pc);
    return pc;
  }

  function closePeer(pc) {
    if (!pc) return;
    peers.delete(pc);
    pc.close();
  }

  async function negotiate(pc, kind, audio = [], video = []) {
    const offer = await localOffer(pc);
    if (closed) return;
    const result = await request('/media', { kind, offer, audio, video });
    if (!closed) await pc.setRemoteDescription(result.answer);
  }

  async function updateDevices(mic, video, sharing) {
    if (closed) return;
    if (!upstream && (mic || video)) {
      const pc = createPeer();
      const audioSender = pc.addTransceiver('audio', { direction: 'sendonly' }).sender;
      const videoSender = pc.addTransceiver('video', { direction: 'sendonly' }).sender;
      try {
        await Promise.all([audioSender.replaceTrack(mic), videoSender.replaceTrack(video)]);
        await negotiate(pc, 'publish');
        if (closed) return;
        upstream = { pc, audioSender, videoSender };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'failed' && upstream?.pc === pc) {
            closePeer(pc);
            upstream = undefined;
            publishFailed = true;
            view['retry-media'].hidden = false;
            detail('發送影音失敗。請重新開啟麥克風或相機。');
          }
        };
      } catch (error) {
        closePeer(pc);
        throw error;
      }
    } else if (upstream) {
      await Promise.all([upstream.audioSender.replaceTrack(mic), upstream.videoSender.replaceTrack(video)]);
    }
    if (closed) return;
    const next = String(Boolean(mic)) + String(Boolean(video)) + String(sharing);
    if (next !== mediaState) {
      await request('/media-state', {
        mic: Boolean(mic), camera: Boolean(video), sharing, micIntent: Boolean(mic && mic !== lastMic),
      });
      mediaState = next;
    }
    lastMic = mic;
  }

  function selectMedia() {
    const sharing = roster.participants.filter(person => person.sharing).map(person => person.id);
    const others = roster.participants.map(person => person.id);
    const priority = [roster.host, pinned];
    const videoLimit = Number(view['receive-limit'].value) || trackLimit;
    const audioLimit = roster.participants.length > 30 ? 3 : trackLimit;
    const byId = new Map(roster.participants.map(person => [person.id, person]));
    const take = (kind, limit, preferred, fallback = others) => [...new Set([...preferred, ...fallback])]
      .filter(peer => peer !== id && byId.get(peer)?.[kind]).slice(0, limit).sort();
    const cameraScope = [...roster.active, ...others].filter(peer => !visiblePeers || visiblePeers.has(peer));
    const videoPriority = [pinned, ...sharing, roster.host].filter(peer => !visiblePeers || visiblePeers.has(peer));
    if (lesson) videoPriority.unshift(lessonPresenter());
    return {
      audio: take('mic', audioLimit, [...priority, ...roster.active]),
      video: take('camera', videoLimit, videoPriority, cameraScope),
    };
  }

  function lessonPresenter() {
    const sharing = roster.participants.filter(person => person.id !== id && person.sharing);
    return (sharing.find(person => person.id === roster.host) ?? sharing[0])?.id;
  }

  function renderLessonTiles() {
    const participants = roster.participants.filter(person => person.id !== id);
    const present = new Set(participants.map(person => person.id));
    for (const [peer, item] of lessonTiles) {
      if (!present.has(peer)) {
        item.tile.remove();
        lessonTiles.delete(peer);
      }
    }
    const presenter = lessonPresenter();
    for (const person of participants) {
      let item = lessonTiles.get(person.id);
      if (!item) {
        const tile = document.createElement('figure');
        tile.className = 'tile';
        tile.dataset.peer = person.id;
        const video = document.createElement('video');
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        const avatar = document.createElement('span');
        avatar.className = 'participant-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = Array.from(person.name)[0];
        const name = document.createElement('figcaption');
        name.textContent = person.name;
        tile.append(video, avatar, name);
        receiveGrid.append(tile);
        tile.style.order = nextTileOrder++;
        item = { ...withBadges(tile), video, avatar, track: null };
        lessonTiles.set(person.id, item);
      }
      const track = (person.camera && receivedStreams.get(person.id)?.video) || null;
      if (item.track !== track) {
        item.video.srcObject = track ? new MediaStream([track]) : null;
        item.track = track;
      }
      item.video.hidden = !track;
      item.avatar.hidden = Boolean(track);
      item.tile.classList.toggle('presenting', Boolean(track) && person.id === presenter);
    }
    onMaterialChange?.();
    refreshGallery();
    renderInteractions();
  }

  function renderTracks(streams) {
    if (lesson) {
      receivedStreams = streams;
      renderLessonTiles();
    } else {
      receiveGrid.replaceChildren();
    }
    receiveAudio.replaceChildren();
    const preferred = [...new Set([pinned, roster.host, ...roster.active, ...streams.keys()])];
    for (const peer of preferred) {
      const tracks = streams.get(peer);
      if (!tracks) continue;
      const person = roster.participants.find(member => member.id === peer);
      if (!lesson && tracks.video) {
        const tile = document.createElement('figure');
        tile.className = 'tile';
        tile.dataset.peer = peer;
        const video = document.createElement('video');
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        video.srcObject = new MediaStream([tracks.video]);
        const name = document.createElement('figcaption');
        name.textContent = person?.name ?? '參與者';
        tile.append(video, name);
        receiveGrid.append(tile);
      }
      if (tracks.audio) {
        const audio = document.createElement('audio');
        audio.autoplay = true;
        audio.srcObject = new MediaStream([tracks.audio]);
        receiveAudio.append(audio);
        audio.play().catch(() => { if (!closed) view['play-audio'].hidden = false; });
      }
    }
  }

  async function refreshSubscription() {
    if (closed || pending || wanted === subscribed) return;
    pending = true;
    const target = wanted;
    const { audio, video } = JSON.parse(target);
    let pc;
    try {
      if (audio.length || video.length) {
        pc = createPeer();
        const streams = new Map();
        for (const kind of [...audio.map(() => 'audio'), ...video.map(() => 'video')]) {
          pc.addTransceiver(kind, { direction: 'recvonly' });
        }
        pc.ontrack = ({ track, streams: sources }) => {
          const peer = sources[0]?.id;
          if (!peer || closed) return;
          const current = streams.get(peer) ?? {};
          current[track.kind] = track;
          streams.set(peer, current);
          if (downstream === pc && pc.connectionState === 'connected') renderTracks(streams);
        };
        pc.onconnectionstatechange = () => {
          if (closed || downstream !== pc) return;
          if (pc.connectionState === 'connected') {
            renderTracks(streams);
            detail('已連上多人影音伺服器。');
          } else if (pc.connectionState === 'failed') {
            subscribed = '';
            detail('接收影音失敗。請按「重試影音」。');
            view['retry-media'].hidden = false;
          }
        };
        await negotiate(pc, 'subscribe', audio, video);
        if (closed) return;
      } else if (downstream) {
        await request('/media', { kind: 'unsubscribe' });
        if (closed) return;
      }
      closePeer(downstream);
      downstream = pc;
      subscribed = target;
      view['retry-media'].hidden = !publishFailed;
      if (!pc) {
        renderTracks(new Map());
        detail(lesson ? '已進入課堂。' : '已加入多人房間，等待其他參與者開啟影音。');
      } else {
        detail('已加入多人房間，正在接收影音。');
        if (pc.connectionState === 'connected') pc.onconnectionstatechange();
      }
    } catch {
      closePeer(pc);
      if (!closed) {
        detail('接收影音失敗。請按「重試影音」。');
        view['retry-media'].hidden = false;
      }
    } finally {
      pending = false;
      if (!closed && target !== wanted) schedule();
    }
  }

  function schedule() {
    wanted = JSON.stringify(selectMedia());
    clearTimeout(timer);
    timer = setTimeout(() => void refreshSubscription(), 250);
  }

  function update(update) {
    roster = update;
    if (automaticLimit) {
      const count = roster.participants.length;
      view['receive-limit'].value = navigator.connection?.saveData ? '1'
        : count > 30 ? '3'
        : '6';
    }
    const otherPeople = roster.participants.filter(person => person.id !== id);
    if (!otherPeople.some(person => person.id === pinned)) pinned = '';
    const options = [new Option('自動選擇', ''), ...otherPeople.map(person => new Option(person.name, person.id))];
    const selector = view['pin-person'];
    const unchanged = options.length === selector.options.length && options.every((option, index) =>
      option.value === selector.options[index].value && option.text === selector.options[index].text);
    if (!unchanged) selector.replaceChildren(...options);
    selector.value = pinned;
    view['group-count'].textContent = `${roster.participants.length} / ${capacity} 人`;
    view['mute-person'].hidden = roster.host !== id || !pinned;
    if (lesson) renderLessonTiles();
    schedule();
  }

  view['pin-person'].onchange = () => {
    pinned = view['pin-person'].value;
    view['mute-person'].hidden = roster.host !== id || !pinned;
    schedule();
  };
  view['receive-limit'].value = navigator.connection?.saveData ? '1' : '6';
  view['receive-limit'].onchange = () => {
    automaticLimit = false;
    schedule();
  };
  view['mute-person'].onclick = () => {
    if (!pinned) return;
    request('/moderate', { target: pinned }).catch(error => detail(error.message));
  };
  function devices(mic, video, sharing) {
    desiredDevices = [mic, video, sharing];
    const next = deviceUpdates.catch(() => {}).then(() => updateDevices(mic, video, sharing));
    deviceUpdates = next;
    return next.then(() => {
      if (closed || !publishFailed) return;
      publishFailed = false;
      view['retry-media'].hidden = wanted === subscribed;
    }, error => {
      if (!closed) {
        publishFailed = true;
        view['retry-media'].hidden = false;
      }
      throw error;
    });
  }
  view['retry-media'].onclick = () => {
    schedule();
    if (publishFailed && desiredDevices) devices(...desiredDevices).catch(error => detail(error.message));
  };
  view['play-audio'].onclick = async () => {
    const result = await Promise.allSettled([...receiveAudio.children].map(audio => audio.play()));
    if (result.every(item => item.status === 'fulfilled')) view['play-audio'].hidden = true;
  };

  if (lesson) {
    layoutObserver = new ResizeObserver(refreshGallery);
    for (const node of [receiveGrid, controls, view['group-settings'], view['breakout-summary'],
      view.meeting.querySelector('.room-heading')]) layoutObserver.observe(node);
    window.addEventListener('resize', refreshGallery);
    window.visualViewport?.addEventListener('resize', refreshGallery);
    view['gallery-previous'].onclick = () => { galleryPage--; refreshGallery(); };
    view['gallery-next'].onclick = () => { galleryPage++; refreshGallery(); };
    view['raise-hand'].onclick = event => {
      const button = event.currentTarget;
      sendInteraction('hand', { raised: button.getAttribute('aria-pressed') !== 'true' }, button);
    };
    const openRaisedHands = () => {
      if (view['light-tools-menu']?.matches(':popover-open')) view['light-tools-menu'].hidePopover();
      handMenu.showModal();
    };
    view['show-raised-hands'].onclick = openRaisedHands;
    if (view['raised-hands-capsule']) view['raised-hands-capsule'].onclick = openRaisedHands;
    view['close-raised-hands'].onclick = () => handMenu.close();
    for (const [reaction, button] of reactionButtons) {
      button.onclick = () => {
        reactionMenu.hidePopover();
        sendInteraction('reaction', { reaction }, button);
      };
    }
  }

  return {
    update,
    devices,
    refreshGallery,
    showReaction,
    close() {
      closed = true;
      clearTimeout(timer);
      for (const pc of peers) closePeer(pc);
      if (lesson) {
        layoutObserver.disconnect();
        window.removeEventListener('resize', refreshGallery);
        window.visualViewport?.removeEventListener('resize', refreshGallery);
        galleryPages.hidden = true;
        receiveGrid.style.removeProperty('--gallery-width');
        localTile.tile.hidden = false;
        localTile.tile.classList.remove('speaking');
        localTile.hand.remove();
        localTile.reaction.remove();
        for (const timer of reactionTimers.values()) clearTimeout(timer);
        clearTimeout(reactionFeedbackTimer);
        view['reaction-feedback'].hidden = true;
        floatingReactions?.replaceChildren();
        for (const key of ['raise-hand', 'show-raised-hands', 'show-reactions']) view[key].hidden = true;
        delete view['show-raised-hands'].dataset.hands;
        view['show-raised-hands'].removeAttribute('aria-label');
        if (view['raised-hands-capsule']) {
          view['raised-hands-capsule'].hidden = true;
          view['raised-hands-capsule'].onclick = null;
        }
        if (view['light-tools']) {
          delete view['light-tools'].dataset.hands;
          syncLightToolsAria();
        }
        if (handMenu.open) handMenu.close();
        if (reactionMenu.matches(':popover-open')) reactionMenu.hidePopover();
        for (const { tile } of lessonTiles.values()) tile.remove();
        lessonTiles.clear();
      } else receiveGrid.replaceChildren();
      receiveAudio.replaceChildren();
      view['retry-media'].hidden = true;
      view['play-audio'].hidden = true;
    },
  };
}
