const trackLimit = 6;

function hasTurnServers(rtc) {
  const servers = rtc?.iceServers ?? [];
  return servers.some(server => {
    const urls = Array.isArray(server?.urls) ? server.urls : server?.urls ? [server.urls] : [];
    return urls.some(url => /^turns?:/i.test(String(url)));
  });
}

function candidateType(candidate) {
  if (!candidate) return '';
  if (candidate.type) return candidate.type;
  const match = String(candidate.candidate ?? '').match(/\btyp\s+(host|srflx|prflx|relay)\b/i);
  return match ? match[1].toLowerCase() : '';
}

async function waitForIce(pc, hasTurn = false) {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise(resolve => {
      let settleTimer;
      let settleDelay = Infinity;
      const finish = () => {
        clearTimeout(timeout);
        clearTimeout(settleTimer);
        pc.removeEventListener('icegatheringstatechange', check);
        pc.removeEventListener('icecandidate', onCandidate);
        resolve();
      };
      const scheduleFinish = delay => {
        if (delay >= settleDelay) return;
        settleDelay = delay;
        clearTimeout(settleTimer);
        settleTimer = setTimeout(finish, delay);
      };
      const check = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const onCandidate = event => {
        if (!event.candidate) {
          finish();
          return;
        }
        const type = candidateType(event.candidate);
        // 避免僅拿到內網 host 候選就在 250ms 截斷，保留跨網路／行動網路取得 srflx 與 TURN relay 的時間。
        if (type === 'relay') scheduleFinish(150);
        else if (type === 'srflx' || type === 'prflx') scheduleFinish(hasTurn ? 400 : 250);
        else if (!hasTurn) scheduleFinish(900);
      };
      const timeout = setTimeout(finish, hasTurn ? 2200 : 1500);
      pc.addEventListener('icegatheringstatechange', check);
      pc.addEventListener('icecandidate', onCandidate);
      check();
    });
  }
  return pc.localDescription.toJSON();
}

async function localOffer(pc, hasTurn = false) {
  await pc.setLocalDescription(await pc.createOffer());
  return waitForIce(pc, hasTurn);
}

async function localAnswer(pc, hasTurn = false) {
  await pc.setLocalDescription(await pc.createAnswer());
  return waitForIce(pc, hasTurn);
}

export function groupMeeting({ id, capacity, rtc, request, view, detail, lesson = false, onMaterialChange, awardPoint = null }) {
  const turnEnabled = hasTurnServers(rtc);
  let roster = { host: null, active: [], participants: [] };
  let pinned = '';
  let closed = false;
  let upstream;
  let shareUpstream;
  let downstream;
  let shareDownstream;
  let wanted = '';
  let subscribed = '';
  let wantedShare = '';
  let subscribedShare = '';
  let pending = false;
  let sharePending = false;
  let automaticLimit = true;
  let timer;
  let shareTimer;
  let upstreamRetryTimer;
  let upstreamDisconnectTimer;
  let upstreamRetryCount = 0;
  let subscribeRetryTimer;
  let downstreamDisconnectTimer;
  let subscribeRetryCount = 0;
  let forceRepublish = false;
  let deviceUpdates = Promise.resolve();
  let mediaState;
  let lastMic;
  let desiredDevices;
  let publishFailed = false;
  const peers = new Set();
  const audioElements = new Map();
  const receiveGrid = view['group-videos'];
  const receiveAudio = view['group-audio'];
  const sharedAudio = document.createElement('audio');
  sharedAudio.id = 'share-audio';
  sharedAudio.autoplay = true;
  sharedAudio.playsInline = true;
  receiveAudio.after(sharedAudio);
  const lessonTiles = new Map();
  let remoteShareTile = null;
  let receivedShare = null;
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
      const captionBar = view['caption-bar'];
      const bottomEdge = captionBar && !captionBar.hidden && captionBar.offsetHeight > 0
        ? Math.min(controls.getBoundingClientRect().top, captionBar.getBoundingClientRect().top)
        : controls.getBoundingClientRect().top;
      const available = Math.max(72, bottomEdge - top - 8);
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

  async function publishUpstream(pc, audioTransceiver, videoTransceiver) {
    const offer = await localOffer(pc, turnEnabled);
    if (closed) return;
    const mids = {};
    if (audioTransceiver) mids.audio = audioTransceiver.mid ?? '0';
    if (videoTransceiver) mids.video = videoTransceiver.mid ?? (audioTransceiver ? '1' : '0');
    const result = await request('/media', {
      kind: 'publish',
      offer,
      mids,
    });
    if (!closed) await pc.setRemoteDescription(result.answer);
  }

  function scheduleUpstreamReconnect(reason) {
    if (closed) return;
    clearTimeout(upstreamDisconnectTimer);
    upstreamDisconnectTimer = undefined;
    if (upstream) {
      closePeer(upstream.pc);
      upstream = undefined;
    }
    publishFailed = true;
    if (desiredDevices && upstreamRetryCount < 3) {
      const delay = 1000 * (2 ** upstreamRetryCount);
      upstreamRetryCount++;
      detail(reason);
      clearTimeout(upstreamRetryTimer);
      upstreamRetryTimer = setTimeout(() => {
        if (closed || !desiredDevices) return;
        forceRepublish = true;
        devices(...desiredDevices).catch(error => {
          if (!closed) {
            view['retry-media'].hidden = false;
            detail(error.message || '發送影音失敗。請按「重試影音」。');
          }
        });
      }, delay);
    } else {
      view['retry-media'].hidden = false;
      detail('發送影音失敗。請按「重試影音」或重新開啟麥克風。');
    }
  }

  async function publishShareTracks(shareTrack, audioTrack) {
    if (closed) return;
    if (!shareTrack) {
      if (shareUpstream) {
        closePeer(shareUpstream.pc);
        shareUpstream = undefined;
        await request('/media', { kind: 'unpublish-share' }).catch(() => {});
      }
      return;
    }
    if (shareUpstream?.track === shareTrack && shareUpstream.audio === audioTrack) return;
    const oldShare = shareUpstream;
    const pc = createPeer();
    const shareTransceiver = pc.addTransceiver(shareTrack, { direction: 'sendonly' });
    const audioTransceiver = audioTrack ? pc.addTransceiver(audioTrack, { direction: 'sendonly' }) : null;
    try {
      const offer = await localOffer(pc, turnEnabled);
      if (closed) {
        closePeer(pc);
        return;
      }
      const result = await request('/media', {
        kind: 'publish-share',
        offer,
        mid: shareTransceiver.mid ?? '0',
        audioMid: audioTransceiver?.mid ?? undefined,
      });
      if (closed) {
        closePeer(pc);
        return;
      }
      await pc.setRemoteDescription(result.answer);
      shareUpstream = { pc, track: shareTrack, audio: audioTrack };
      if (oldShare?.pc && oldShare.pc !== pc) closePeer(oldShare.pc);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && shareUpstream?.pc === pc) {
          closePeer(pc);
          shareUpstream = undefined;
          publishFailed = true;
          view['retry-media'].hidden = false;
          detail('發送共享畫面失敗。請停止後重新分享畫面。');
        }
      };
    } catch (error) {
      closePeer(pc);
      throw error;
    }
  }

  async function updateDevices(mic, video, sharing, splitTracks) {
    if (closed) return;
    const cameraTrack = splitTracks ? (splitTracks.camera ?? null) : (sharing ? null : video);
    const shareTrack = splitTracks ? (splitTracks.share ?? null) : (sharing ? video : null);
    const shareAudio = shareTrack ? (splitTracks?.shareAudio ?? null) : null;
    const hasMic = Boolean(mic);
    const hasCamera = Boolean(cameraTrack);
    const hasShare = Boolean(shareTrack);
    const republish = forceRepublish;
    forceRepublish = false;
    if (!hasMic && !hasCamera) {
      clearTimeout(upstreamRetryTimer);
      clearTimeout(upstreamDisconnectTimer);
      upstreamRetryTimer = undefined;
      upstreamDisconnectTimer = undefined;
      upstreamRetryCount = 0;
      if (upstream) {
        closePeer(upstream.pc);
        upstream = undefined;
        await request('/media', { kind: 'unpublish' }).catch(() => {});
      }
    } else {
      const needsPublish = !upstream || republish ||
        (hasMic && !upstream.hasAudioTrack) || (hasCamera && !upstream.hasVideoTrack);
      if (needsPublish) {
        clearTimeout(upstreamRetryTimer);
        clearTimeout(upstreamDisconnectTimer);
        upstreamRetryTimer = undefined;
        upstreamDisconnectTimer = undefined;
        const oldUpstream = upstream;
        const pc = createPeer();
        // 僅對實際開啟的軌道建立 sendonly transceiver，確保 SDP 含有效 a=ssrc 供 Cloudflare SFU 註冊。
        const audioTransceiver = hasMic ? pc.addTransceiver(mic, { direction: 'sendonly' }) : null;
        const videoTransceiver = hasCamera ? pc.addTransceiver(cameraTrack, { direction: 'sendonly' }) : null;
        const audioSender = audioTransceiver?.sender ?? null;
        const videoSender = videoTransceiver?.sender ?? null;
        try {
          await publishUpstream(pc, audioTransceiver, videoTransceiver);
          if (closed) {
            closePeer(pc);
            return;
          }
          const entry = {
            pc, audioSender, videoSender,
            hasAudioTrack: hasMic, hasVideoTrack: hasCamera,
          };
          upstream = entry;
          if (oldUpstream?.pc && oldUpstream.pc !== pc) closePeer(oldUpstream.pc);
          const handleUpstreamState = () => {
            if (closed || upstream !== entry) return;
            const state = pc.connectionState;
            const iceState = pc.iceConnectionState;
            if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
              clearTimeout(upstreamDisconnectTimer);
              upstreamDisconnectTimer = undefined;
              upstreamRetryCount = 0;
              if (publishFailed) {
                publishFailed = false;
                view['retry-media'].hidden = wanted === subscribed;
              }
              return;
            }
            if (state === 'disconnected' || iceState === 'disconnected') {
              if (!upstreamDisconnectTimer) {
                detail('發送影音連線波動，正在等待恢復…');
                upstreamDisconnectTimer = setTimeout(() => {
                  upstreamDisconnectTimer = undefined;
                  if (closed || upstream !== entry) return;
                  if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
                    scheduleUpstreamReconnect('發送影音中斷，正在自動重連…');
                  }
                }, 4000);
              }
              return;
            }
            if (state === 'failed' || iceState === 'failed') {
              scheduleUpstreamReconnect('發送影音失敗，正在自動重連…');
            }
          };
          pc.onconnectionstatechange = handleUpstreamState;
          pc.oniceconnectionstatechange = handleUpstreamState;
        } catch (error) {
          closePeer(pc);
          throw error;
        }
      } else {
        const updates = [];
        if (upstream.audioSender) updates.push(upstream.audioSender.replaceTrack(mic));
        if (upstream.videoSender) updates.push(upstream.videoSender.replaceTrack(cameraTrack));
        await Promise.all(updates);
      }
    }
    await publishShareTracks(shareTrack, shareAudio);
    if (closed) return;
    const next = String(hasMic) + String(hasCamera) + String(hasShare);
    if (next !== mediaState) {
      await request('/media-state', {
        mic: hasMic, camera: hasCamera, sharing: hasShare, micIntent: Boolean(mic && mic !== lastMic),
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
    const take = (kind, pubField, limit, preferred, fallback = others) => [...new Set([...preferred, ...fallback])]
      .filter(peer => {
        const person = byId.get(peer);
        return peer !== id && person?.[kind] && person?.published !== false && person?.[pubField] !== false;
      })
      .slice(0, limit)
      .sort();
    const presenter = lesson ? lessonPresenter() : sharing.find(peer => peer !== id);
    const cameraScope = [...roster.active, ...others].filter(peer => !visiblePeers || visiblePeers.has(peer));
    const videoPriority = [presenter, roster.host, pinned, ...sharing]
      .filter(peer => peer && (!visiblePeers || visiblePeers.has(peer) || peer === presenter || peer === roster.host));
    const audio = take('mic', 'audioPublished', audioLimit, [...priority, ...roster.active]);
    const video = take('camera', 'videoPublished', videoLimit, videoPriority, cameraScope);
    const versions = Object.fromEntries(
      [...new Set([...audio, ...video])].sort().map(peer => [peer, byId.get(peer)?.pub ?? 0]),
    );
    return { audio, video, versions };
  }

  function selectShareTarget() {
    const presenter = lesson ? lessonPresenter() : roster.participants.find(p => p.id !== id && p.sharing)?.id;
    const person = presenter ? roster.participants.find(p => p.id === presenter) : null;
    if (!person || !person.sharing || !person.sharePublished) return null;
    return { peer: person.id, sharePub: person.sharePub ?? 0 };
  }

  function lessonPresenter() {
    const sharing = roster.participants.filter(person => person.id !== id && person.sharing);
    return (sharing.find(person => person.id === roster.host) ?? sharing[0])?.id;
  }

  function configureInlineVideo(video) {
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
  }

  function attemptVideoPlay(video) {
    if (closed || !video || video.hidden || !video.srcObject) return;
    configureInlineVideo(video);
    const promise = video.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch(() => {
        if (closed || video.hidden || !video.srcObject) return;
        view['play-audio'].hidden = false;
      });
    }
  }

  function attachVideoTrack(video, currentTrack, nextTrack) {
    configureInlineVideo(video);
    if (!nextTrack) {
      if (currentTrack) video.srcObject = null;
      video.onloadedmetadata = null;
      video.hidden = true;
      return null;
    }
    video.hidden = false;
    if (currentTrack !== nextTrack || !video.srcObject) {
      video.srcObject = new MediaStream([nextTrack]);
      const replay = () => {
        if (closed || video.hidden) return;
        const activeTrack = video.srcObject?.getVideoTracks?.()[0] ?? null;
        if (activeTrack === nextTrack && video.paused) attemptVideoPlay(video);
      };
      video.onloadedmetadata = replay;
      nextTrack.addEventListener?.('unmute', replay);
      attemptVideoPlay(video);
    } else if (video.paused) {
      attemptVideoPlay(video);
    }
    return nextTrack;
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
        configureInlineVideo(video);
        const avatar = document.createElement('span');
        avatar.className = 'participant-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = Array.from(person.name)[0];
        const name = document.createElement('figcaption');
        name.textContent = person.name;
        tile.append(video, avatar, name);
        receiveGrid.append(tile);
        tile.style.order = nextTileOrder++;
        item = { ...withBadges(tile), video, avatar, track: null, baseOrder: nextTileOrder - 1 };
        lessonTiles.set(person.id, item);
      }
      const track = (person.camera && receivedStreams.get(person.id)?.video) || null;
      item.track = attachVideoTrack(item.video, item.track, track);
      item.avatar.hidden = Boolean(track);
      item.tile.classList.remove('presenting');
      item.tile.style.order = person.id === presenter ? -1 : item.baseOrder;
    }

    const presenterPerson = presenter ? participants.find(person => person.id === presenter) : null;
    const shareTrack = presenterPerson && receivedShare?.peer === presenter ? receivedShare.track : null;
    if (presenterPerson && shareTrack) {
      if (!remoteShareTile) {
        const tile = document.createElement('figure');
        tile.className = 'tile presenting';
        tile.dataset.remoteShare = '1';
        const video = document.createElement('video');
        configureInlineVideo(video);
        const caption = document.createElement('figcaption');
        tile.append(video, caption);
        remoteShareTile = { tile, video, caption, track: null };
      }
      remoteShareTile.tile.dataset.peer = presenterPerson.id;
      remoteShareTile.caption.textContent = presenterPerson.name;
      remoteShareTile.track = attachVideoTrack(remoteShareTile.video, remoteShareTile.track, shareTrack);
      if (!remoteShareTile.tile.isConnected) receiveGrid.append(remoteShareTile.tile);
    } else if (remoteShareTile) {
      remoteShareTile.video.srcObject = null;
      remoteShareTile.track = null;
      remoteShareTile.tile.remove();
    }

    onMaterialChange?.();
    if (presenterPerson && shareTrack && remoteShareTile?.video) {
      attemptVideoPlay(remoteShareTile.video);
    }
    refreshGallery();
    renderInteractions();
  }

  function attemptAudioPlay(audio) {
    audio.play().catch(() => {
      if (closed) return;
      view['play-audio'].hidden = false;
      detail('瀏覽器暫停了聲音播放，請按「播放會議聲音」。');
    });
  }

  async function unlockAudioElements() {
    const media = [...audioElements.values()].map(item => item.element);
    if (sharedAudio.srcObject) media.push(sharedAudio);
    for (const item of lessonTiles.values()) {
      if (item.video.srcObject && !item.video.hidden) media.push(item.video);
    }
    if (remoteShareTile?.video?.srcObject && !remoteShareTile.video.hidden) media.push(remoteShareTile.video);
    if (view.local?.srcObject && !view.local.hidden) media.push(view.local);
    if (!media.length) {
      view['play-audio'].hidden = true;
      return true;
    }
    const result = await Promise.allSettled(media.map(element => element.play()));
    const ok = result.every(item => item.status === 'fulfilled');
    if (ok && !closed) view['play-audio'].hidden = true;
    return ok;
  }

  function renderTracks(streams) {
    if (lesson) {
      receivedStreams = streams;
      renderLessonTiles();
    } else {
      receiveGrid.replaceChildren();
    }
    const activeAudioPeers = new Set();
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
        attachVideoTrack(video, null, tracks.video);
        const name = document.createElement('figcaption');
        name.textContent = person?.name ?? '參與者';
        tile.append(video, name);
        receiveGrid.append(tile);
      }
      if (tracks.audio) {
        activeAudioPeers.add(peer);
        let item = audioElements.get(peer);
        if (!item) {
          const audio = document.createElement('audio');
          audio.autoplay = true;
          audio.playsInline = true;
          audio.dataset.peer = peer;
          audio.srcObject = new MediaStream([tracks.audio]);
          receiveAudio.append(audio);
          item = { element: audio, track: tracks.audio };
          audioElements.set(peer, item);
          attemptAudioPlay(audio);
        } else if (item.track !== tracks.audio) {
          item.element.srcObject = new MediaStream([tracks.audio]);
          item.track = tracks.audio;
          attemptAudioPlay(item.element);
        } else if (item.element.paused) {
          attemptAudioPlay(item.element);
        }
      }
    }
    for (const [peer, item] of audioElements) {
      if (!activeAudioPeers.has(peer)) {
        item.element.srcObject = null;
        item.element.remove();
        audioElements.delete(peer);
      }
    }
    if (!audioElements.size && !sharedAudio.srcObject) view['play-audio'].hidden = true;
  }

  function scheduleSubscribeReconnect(reason, delayOverride) {
    if (closed) return;
    clearTimeout(downstreamDisconnectTimer);
    downstreamDisconnectTimer = undefined;
    clearTimeout(subscribeRetryTimer);
    if (subscribeRetryCount < 3) {
      const delay = delayOverride ?? (800 * (2 ** subscribeRetryCount));
      subscribeRetryCount++;
      subscribed = '';
      detail(reason);
      subscribeRetryTimer = setTimeout(() => {
        if (!closed) schedule();
      }, delay);
    } else {
      subscribed = '';
      detail('接收影音失敗。請按「重試影音」。');
      view['retry-media'].hidden = false;
    }
  }

  async function refreshSubscription() {
    if (closed || pending || wanted === subscribed) return;
    pending = true;
    const target = wanted;
    const { audio, video } = JSON.parse(target);
    let pc;
    let partial = false;
    try {
      if (audio.length || video.length) {
        const sub = await request('/media', { kind: 'subscribe', audio, video });
        if (closed) return;
        partial = Boolean(sub.partial);
        if (!sub.empty && sub.offer) {
          pc = createPeer();
          const streams = new Map();
          const trackMap = sub.trackMap || {};
          pc.ontrack = ({ track, transceiver, streams: sources }) => {
            const mapped = transceiver?.mid != null ? trackMap[String(transceiver.mid)] : null;
            const peer = mapped?.peer ?? sources[0]?.id;
            if (!peer || closed) return;
            const current = streams.get(peer) ?? {};
            current[mapped?.kind ?? track.kind] = track;
            streams.set(peer, current);
            if (downstream === pc) renderTracks(streams);
          };
          const handleDownstreamState = () => {
            if (closed || downstream !== pc) return;
            const state = pc.connectionState;
            const iceState = pc.iceConnectionState;
            if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
              clearTimeout(downstreamDisconnectTimer);
              downstreamDisconnectTimer = undefined;
              if (!partial) subscribeRetryCount = 0;
              renderTracks(streams);
              detail('已連上雲端多人影音伺服器。');
            } else if (state === 'disconnected' || iceState === 'disconnected') {
              if (!downstreamDisconnectTimer) {
                detail('接收影音連線波動，正在等待恢復…');
                downstreamDisconnectTimer = setTimeout(() => {
                  downstreamDisconnectTimer = undefined;
                  if (closed || downstream !== pc) return;
                  if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
                    closePeer(pc);
                    downstream = undefined;
                    scheduleSubscribeReconnect('接收影音中斷，正在自動重連…');
                  }
                }, 4000);
              }
            } else if (state === 'failed' || iceState === 'failed') {
              closePeer(pc);
              downstream = undefined;
              scheduleSubscribeReconnect('接收影音失敗，正在自動重連…');
            }
          };
          pc.onconnectionstatechange = handleDownstreamState;
          pc.oniceconnectionstatechange = handleDownstreamState;
          await pc.setRemoteDescription(sub.offer);
          const answer = await localAnswer(pc, turnEnabled);
          if (closed) return;
          await request('/media', { kind: 'subscribe-answer', sessionId: sub.sessionId, answer });
          if (closed) return;
          closePeer(downstream);
          downstream = pc;
          subscribed = target;
          view['retry-media'].hidden = !publishFailed;
          if (streams.size) renderTracks(streams);
          detail('已加入多人房間，正在接收影音。');
          if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
            handleDownstreamState();
          }
          if (partial) scheduleSubscribeReconnect('部分參與者影音尚未就緒，正在自動補連…', 1200);
          return;
        }
      } else if (downstream) {
        await request('/media', { kind: 'unsubscribe' });
        if (closed) return;
      }
      clearTimeout(downstreamDisconnectTimer);
      clearTimeout(subscribeRetryTimer);
      downstreamDisconnectTimer = undefined;
      subscribeRetryTimer = undefined;
      subscribeRetryCount = 0;
      closePeer(downstream);
      downstream = undefined;
      subscribed = target;
      view['retry-media'].hidden = !publishFailed;
      renderTracks(new Map());
      detail(lesson ? '已進入課堂。' : '已加入多人房間，等待其他參與者開啟影音。');
    } catch {
      closePeer(pc);
      scheduleSubscribeReconnect('接收影音失敗，正在自動重連…');
    } finally {
      pending = false;
      if (!closed && target !== wanted) schedule();
    }
  }

  function playSharedAudio(track) {
    if ((sharedAudio.srcObject?.getAudioTracks()[0] ?? null) === track) return;
    const stream = track ? new MediaStream([track]) : null;
    sharedAudio.srcObject = stream;
    if (stream) {
      sharedAudio.play().catch(() => {
        if (!closed && sharedAudio.srcObject === stream) view['play-audio'].hidden = false;
      });
    }
  }

  async function refreshShareSubscription() {
    if (closed || sharePending || wantedShare === subscribedShare) return;
    sharePending = true;
    const target = wantedShare;
    const parsed = target ? JSON.parse(target) : null;
    let pc;
    try {
      if (parsed?.peer) {
        const sub = await request('/media', { kind: 'subscribe-share', peer: parsed.peer });
        if (closed) return;
        if (!sub.empty && sub.offer) {
          pc = createPeer();
          const incoming = { video: null, audio: null };
          function showIncomingShare() {
            if (closed || shareDownstream !== pc || wantedShare !== target) return;
            receivedShare = incoming.video ? { peer: parsed.peer, track: incoming.video } : null;
            playSharedAudio(incoming.audio);
            if (lesson) renderLessonTiles();
          }
          pc.ontrack = ({ track }) => {
            if (closed) return;
            incoming[track.kind] = track;
            showIncomingShare();
          };
          pc.onconnectionstatechange = () => {
            if (closed || shareDownstream !== pc) return;
            if (pc.connectionState === 'connected') {
              showIncomingShare();
            } else if (pc.connectionState === 'failed') {
              playSharedAudio(null);
              subscribedShare = '';
              detail('接收共享畫面失敗。請按「重試影音」。');
              view['retry-media'].hidden = false;
            }
          };
          await pc.setRemoteDescription(sub.offer);
          const answer = await localAnswer(pc, turnEnabled);
          if (closed) return;
          await request('/media', { kind: 'subscribe-share-answer', sessionId: sub.sessionId, answer });
          if (closed || wantedShare !== target) {
            closePeer(pc);
            return;
          }
          closePeer(shareDownstream);
          shareDownstream = pc;
          subscribedShare = target;
          showIncomingShare();
          return;
        }
      } else if (shareDownstream) {
        await request('/media', { kind: 'unsubscribe-share' }).catch(() => {});
        if (closed) return;
      }
      closePeer(shareDownstream);
      shareDownstream = undefined;
      receivedShare = null;
      playSharedAudio(null);
      subscribedShare = target;
      if (lesson) renderLessonTiles();
    } catch {
      closePeer(pc);
      if (!closed) {
        detail('接收共享畫面失敗。請按「重試影音」。');
        view['retry-media'].hidden = false;
      }
    } finally {
      sharePending = false;
      if (!closed && target !== wantedShare) scheduleShare();
    }
  }

  function scheduleShare() {
    const shareTarget = selectShareTarget();
    const next = shareTarget ? JSON.stringify(shareTarget) : '';
    if (wantedShare !== next && sharedAudio.srcObject) {
      playSharedAudio(null);
      if (next === subscribedShare) subscribedShare = '';
    }
    wantedShare = next;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(() => void refreshShareSubscription(), 50);
  }

  function schedule() {
    wanted = JSON.stringify(selectMedia());
    clearTimeout(timer);
    timer = setTimeout(() => void refreshSubscription(), 250);
    scheduleShare();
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
  function devices(mic, video, sharing, splitTracks) {
    desiredDevices = [mic, video, sharing, splitTracks];
    if (!view['play-audio'].hidden) void unlockAudioElements();
    const next = deviceUpdates.catch(() => {}).then(() => updateDevices(mic, video, sharing, splitTracks));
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
    upstreamRetryCount = 0;
    subscribeRetryCount = 0;
    clearTimeout(upstreamRetryTimer);
    clearTimeout(subscribeRetryTimer);
    subscribed = '';
    subscribedShare = '';
    schedule();
    if (desiredDevices && (publishFailed || desiredDevices[0] || desiredDevices[1])) {
      forceRepublish = true;
      devices(...desiredDevices).catch(error => detail(error.message));
    }
  };
  view['play-audio'].onclick = () => void unlockAudioElements();

  if (lesson) {
    layoutObserver = new ResizeObserver(refreshGallery);
    for (const node of [receiveGrid, controls, view['group-settings'], view['breakout-summary'],
      view.meeting.querySelector('.room-heading'), view['caption-bar']].filter(Boolean)) layoutObserver.observe(node);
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
      clearTimeout(shareTimer);
      clearTimeout(upstreamRetryTimer);
      clearTimeout(upstreamDisconnectTimer);
      clearTimeout(subscribeRetryTimer);
      clearTimeout(downstreamDisconnectTimer);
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
        if (remoteShareTile) {
          remoteShareTile.video.srcObject = null;
          remoteShareTile.tile.remove();
          remoteShareTile = null;
        }
      } else receiveGrid.replaceChildren();
      for (const item of audioElements.values()) {
        item.element.srcObject = null;
        item.element.remove();
      }
      audioElements.clear();
      receiveAudio.replaceChildren();
      playSharedAudio(null);
      sharedAudio.remove();
      view['retry-media'].hidden = true;
      view['play-audio'].hidden = true;
    },
  };
}
