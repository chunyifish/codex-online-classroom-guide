const rankMedals = ['🥇', '🥈', '🥉'];

function formatDeltaSeconds(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return '+' + (ms / 1000).toFixed(2) + ' 秒';
}

export function interactTools({ view, teacher, initial, post, onSnapshot, report, status }) {
  const supported = Object.hasOwn(initial, 'interact');
  let current = initial.interact ?? null;
  let inBreakout = false;
  let closed = false;
  let dismissedLotteryId = null;
  let dismissedBuzzerId = null;
  let lastSeenAwardId = !teacher ? (initial.interact?.selfPoints?.lastAward?.id ?? null) : null;
  let toastTimer = null;

  const lotteryBtn = view['show-lottery'];
  const buzzerBtn = view['show-buzzer'];
  const pointsBtn = view['show-points'];
  const lotteryDialog = view['lottery-dialog'];
  const buzzerDialog = view['buzzer-dialog'];
  const pointsDialog = view['points-dialog'];

  function closePopover() {
    if (view['light-tools-menu']?.matches(':popover-open')) view['light-tools-menu'].hidePopover();
  }

  function run(button, action, errorEl) {
    if (button?.disabled) return;
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
    if (button) button.disabled = true;
    return Promise.resolve()
      .then(action)
      .then(result => {
        if (!closed && result?.type === 'classroom') onSnapshot(result);
        return result;
      })
      .catch(error => {
        if (closed) return;
        if (errorEl) {
          errorEl.textContent = error.message;
          errorEl.hidden = false;
        } else {
          report(error);
        }
      })
      .finally(() => {
        if (button) button.disabled = false;
      });
  }

  function showToast(message) {
    const toast = view['points-toast'];
    const text = view['points-toast-text'];
    if (!toast || !text) return;
    clearTimeout(toastTimer);
    text.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      if (!closed) toast.hidden = true;
    }, 5200);
  }

  function awardPoint(studentId, delta = 1, note = '', button = null, errorEl = null) {
    if (!teacher || !supported || !studentId) return Promise.resolve();
    return run(button, async () => {
      const result = await post('/class-interact', {
        tool: 'points', action: 'adjust', studentId, delta, note,
      });
      if (!closed && result?.type === 'classroom') {
        const person = result.interact?.points?.students?.find(item => item.studentId === studentId);
        if (person) {
          status(delta > 0
            ? `已為 ${person.name} 加 ${delta} 分（目前 ${person.score} 分）。`
            : `已更正 ${person.name} 分數（目前 ${person.score} 分）。`);
        }
      }
      return result;
    }, errorEl);
  }

  function syncSnapshot() {
    if (!supported) return Promise.resolve();
    return post('/class-interact', { tool: 'sync' })
      .then(result => {
        if (!closed && result?.type === 'classroom') onSnapshot(result);
      })
      .catch(error => { if (!closed) report(error); });
  }

  function syncButtons() {
    const visible = supported && teacher && !inBreakout;
    if (lotteryBtn) lotteryBtn.hidden = !visible;
    if (buzzerBtn) {
      buzzerBtn.hidden = !visible;
      buzzerBtn.textContent = current?.buzzer?.open ? '限時搶答（進行中）' : '限時搶答';
    }
    if (pointsBtn) pointsBtn.hidden = !visible;
  }

  function renderLottery() {
    const lottery = current?.lottery;
    const draw = lottery?.current ?? null;
    const card = view['lottery-reveal-card'];
    if (card) {
      const showCard = Boolean(supported && !inBreakout && draw && dismissedLotteryId !== draw.id);
      card.hidden = !showCard;
      if (showCard) {
        view['lottery-reveal-name'].textContent = draw.name;
        view['lottery-reveal-meta'].textContent = draw.isSelf
          ? `第 ${draw.round} 次抽籤 · 輪到你回答囉！`
          : `第 ${draw.round} 次抽籤`;
        card.toggleAttribute('data-self', Boolean(draw.isSelf));
        view['lottery-reveal-award'].hidden = !teacher;
        view['lottery-reveal-award'].onclick = () => awardPoint(draw.studentId, 1, '抽籤點名', view['lottery-reveal-award']);
        view['lottery-reveal-close'].textContent = teacher ? '關閉' : '收起';
        view['lottery-reveal-close'].onclick = () => {
          if (teacher) run(view['lottery-reveal-close'], () => post('/class-interact', { tool: 'lottery', action: 'dismiss' }));
          else {
            dismissedLotteryId = draw.id;
            card.hidden = true;
          }
        };
      }
    }
    if (!teacher || !lotteryDialog) return;
    const students = current?.points?.students ?? [];
    const onlineStudents = students.filter(student => student.online);
    const pickedSet = new Set(lottery?.pickedIds ?? []);
    const remaining = onlineStudents.filter(student => !pickedSet.has(student.studentId)).length;
    view['lottery-summary'].textContent = onlineStudents.length
      ? `目前在線學生 ${onlineStudents.length} 人 · 本輪尚餘 ${remaining} 人未抽`
      : '目前還沒有在線學生。';
    view['lottery-draw'].disabled = !onlineStudents.length;
    view['lottery-reset'].disabled = !pickedSet.size && !draw;
    view['lottery-dismiss'].hidden = !draw;

    const currentBox = view['lottery-current-box'];
    currentBox.hidden = !draw;
    if (draw) {
      view['lottery-current-name'].textContent = draw.name;
      view['lottery-current-meta'].textContent = `第 ${draw.round} 次抽出`;
      view['lottery-current-award'].onclick = () => awardPoint(draw.studentId, 1, '抽籤點名', view['lottery-current-award'], view['lottery-error']);
    }

    const history = [...(lottery?.history ?? [])].reverse().slice(0, 12);
    view['lottery-history-empty'].hidden = Boolean(history.length);
    view['lottery-history-list'].replaceChildren(...history.map(item => {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `第 ${item.round} 次 · ${item.name}`;
      const score = students.find(student => student.studentId === item.studentId)?.score ?? 0;
      const meta = document.createElement('small');
      meta.textContent = `${score} 分`;
      li.append(label, meta);
      return li;
    }));
  }

  function renderBuzzer() {
    const buzzer = current?.buzzer ?? null;
    const card = view['buzzer-reveal-card'];
    if (card) {
      const canDismiss = Boolean(buzzer && !buzzer.open && !teacher && dismissedBuzzerId === buzzer.id);
      const showCard = Boolean(supported && !inBreakout && buzzer && !canDismiss);
      card.hidden = !showCard;
      if (showCard) {
        const promptEl = view['buzzer-reveal-prompt'];
        promptEl.textContent = buzzer.prompt || '';
        promptEl.hidden = !buzzer.prompt;
        view['buzzer-reveal-status'].textContent = buzzer.open
          ? (buzzer.entries.length ? `搶答進行中 · 已搶到 ${buzzer.entries.length} / ${buzzer.maxEntries} 名` : '搶答開放中！請按下搶答鍵')
          : (buzzer.entries.length ? '本輪搶答結果' : '搶答已結束（無人搶答）');
        const buzzBtn = view['buzzer-buzz-btn'];
        const showBuzzBtn = !teacher && buzzer.open && !buzzer.buzzed;
        buzzBtn.hidden = !showBuzzBtn;
        if (showBuzzBtn) {
          buzzBtn.onclick = () => run(buzzBtn, () => post('/class-interact', {
            tool: 'buzzer', action: 'buzz', id: buzzer.id,
          }));
        }
        const buzzedNote = view['buzzer-buzzed-note'];
        if (!teacher && buzzer.buzzed) {
          const ownEntry = buzzer.entries.find(entry => entry.isSelf);
          buzzedNote.textContent = ownEntry ? `你已搶答成功：第 ${ownEntry.rank} 名！` : '你已完成本輪搶答。';
          buzzedNote.hidden = false;
        } else {
          buzzedNote.hidden = true;
        }

        const firstAt = buzzer.entries[0]?.at ?? 0;
        const list = view['buzzer-reveal-list'];
        list.hidden = !buzzer.entries.length;
        list.replaceChildren(...buzzer.entries.map((entry, index) => {
          const li = document.createElement('li');
          if (entry.rank === 1) li.classList.add('is-winner');
          if (entry.isSelf) li.classList.add('is-self');
          const name = document.createElement('span');
          const medal = rankMedals[index] ?? `#${entry.rank}`;
          name.textContent = `${medal} 第 ${entry.rank} 名：${entry.name}${entry.isSelf ? '（你）' : ''}`;
          const delta = document.createElement('small');
          delta.textContent = index === 0 ? '首名鎖定' : formatDeltaSeconds(entry.at - firstAt);
          li.append(name, delta);
          return li;
        }));

        const teacherActions = view['buzzer-reveal-actions'];
        teacherActions.hidden = !teacher;
        if (teacher) {
          const winner = buzzer.entries[0];
          const awardBtn = view['buzzer-reveal-award'];
          awardBtn.hidden = !winner;
          if (winner) {
            awardBtn.textContent = `幫 ${winner.name} +1`;
            awardBtn.onclick = () => awardPoint(winner.studentId, 1, '搶答成功', awardBtn);
          }
          view['buzzer-reveal-reopen'].onclick = () => run(view['buzzer-reveal-reopen'], () =>
            post('/class-interact', { tool: 'buzzer', action: 'open', prompt: buzzer.prompt ?? '' }),
          );
          view['buzzer-reveal-clear'].onclick = () => run(view['buzzer-reveal-clear'], () =>
            post('/class-interact', { tool: 'buzzer', action: 'clear' }),
          );
        }
        const studentClose = view['buzzer-reveal-student-close'];
        studentClose.hidden = teacher || buzzer.open;
        studentClose.onclick = () => {
          dismissedBuzzerId = buzzer.id;
          card.hidden = true;
        };
      }
    }

    if (!teacher || !buzzerDialog) return;
    view['buzzer-dialog-status'].textContent = !buzzer
      ? '尚未開啟搶答。按下方按鈕即可讓全班學生搶答（由伺服器判定先後）。'
      : buzzer.open
        ? `搶答進行中 · 已紀錄 ${buzzer.entries.length} / ${buzzer.maxEntries} 名`
        : `本輪搶答已結束 · 共 ${buzzer.entries.length} 人搶答`;
    view['buzzer-open'].textContent = buzzer ? '重開新一輪搶答' : '開始搶答';
    view['buzzer-close'].hidden = !buzzer?.open;
    view['buzzer-clear'].hidden = !buzzer;

    const entries = buzzer?.entries ?? [];
    const firstAt = entries[0]?.at ?? 0;
    view['buzzer-dialog-empty'].hidden = Boolean(entries.length);
    view['buzzer-dialog-list'].replaceChildren(...entries.map((entry, index) => {
      const li = document.createElement('li');
      const info = document.createElement('span');
      const medal = rankMedals[index] ?? `#${entry.rank}`;
      const gap = index === 0 ? '首名' : formatDeltaSeconds(entry.at - firstAt);
      info.textContent = `${medal} 第 ${entry.rank} 名 · ${entry.name}（${gap}）`;
      const award = document.createElement('button');
      award.type = 'button';
      award.className = 'point-chip-btn';
      award.textContent = '+1';
      award.setAttribute('aria-label', `替 ${entry.name} 加 1 分`);
      award.onclick = () => awardPoint(entry.studentId, 1, '搶答成功', award, view['buzzer-error']);
      li.append(info, award);
      return li;
    }));
  }

  function renderPoints() {
    if (!teacher) {
      const selfPoints = current?.selfPoints;
      const latest = selfPoints?.lastAward;
      if (latest && latest.id !== lastSeenAwardId) {
        lastSeenAwardId = latest.id;
        if (latest.delta > 0) {
          showToast(`⭐ 老師為你加了 ${latest.delta} 分（目前累計 ${selfPoints.score} 分）`);
        } else {
          showToast(`老師已更新你的加分紀錄（目前累計 ${selfPoints.score} 分）`);
        }
      }
      return;
    }
    if (!pointsDialog) return;
    const students = current?.points?.students ?? [];
    const query = view['points-search'].value.trim().toLocaleLowerCase('zh-TW');
    const filtered = students.filter(student => student.name.toLocaleLowerCase('zh-TW').includes(query));
    const totalPoints = students.reduce((sum, student) => sum + student.score, 0);
    view['points-summary'].textContent = students.length
      ? `共 ${students.length} 位學生（在線 ${students.filter(s => s.online).length} 人）· 累計加分 ${totalPoints} 分`
      : '目前還沒有學生加入課堂。';
    view['points-empty'].hidden = Boolean(filtered.length);
    view['points-empty'].textContent = students.length ? '找不到符合姓名的學生。' : '目前還沒有學生加入課堂。';
    view['points-list'].replaceChildren(...filtered.map(student => {
      const li = document.createElement('li');
      const nameWrap = document.createElement('div');
      nameWrap.className = 'points-student-meta';
      const name = document.createElement('strong');
      name.textContent = student.name;
      const state = document.createElement('small');
      state.textContent = student.online ? (student.handRaised ? '在線 · 舉手中' : '在線') : '已離線';
      nameWrap.append(name, state);

      const controls = document.createElement('div');
      controls.className = 'points-student-controls';
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'point-step-btn';
      minus.textContent = '-1';
      minus.disabled = student.score <= 0;
      minus.setAttribute('aria-label', `替 ${student.name} 扣 1 分`);
      minus.onclick = () => awardPoint(student.studentId, -1, '分數更正', minus, view['points-error']);

      const score = document.createElement('span');
      score.className = 'points-score-value';
      score.textContent = `${student.score} 分`;

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'point-step-btn primary';
      plus.textContent = '+1';
      plus.setAttribute('aria-label', `替 ${student.name} 加 1 分`);
      plus.onclick = () => awardPoint(student.studentId, 1, '課堂加分', plus, view['points-error']);

      controls.append(minus, score, plus);
      li.append(nameWrap, controls);
      return li;
    }));
  }

  function render(snapshot) {
    if (closed || !supported) return;
    current = snapshot.interact ?? null;
    syncButtons();
    renderLottery();
    renderBuzzer();
    renderPoints();
  }

  if (supported && teacher) {
    lotteryBtn.onclick = () => {
      closePopover();
      view['lottery-error'].hidden = true;
      lotteryDialog.showModal();
      void syncSnapshot();
    };
    view['close-lottery'].onclick = () => lotteryDialog.close();
    view['lottery-draw'].onclick = () => run(view['lottery-draw'], () => post('/class-interact', {
      tool: 'lottery',
      action: 'draw',
      allowRepeat: Boolean(view['lottery-allow-repeat'].checked),
    }), view['lottery-error']);
    view['lottery-reset'].onclick = () => run(view['lottery-reset'], () => post('/class-interact', {
      tool: 'lottery', action: 'reset',
    }), view['lottery-error']);
    view['lottery-dismiss'].onclick = () => run(view['lottery-dismiss'], () => post('/class-interact', {
      tool: 'lottery', action: 'dismiss',
    }), view['lottery-error']);

    buzzerBtn.onclick = () => {
      closePopover();
      view['buzzer-error'].hidden = true;
      buzzerDialog.showModal();
      void syncSnapshot();
    };
    view['close-buzzer'].onclick = () => buzzerDialog.close();
    view['buzzer-form'].onsubmit = event => {
      event.preventDefault();
      const prompt = view['buzzer-prompt'].value.trim();
      run(view['buzzer-open'], () => post('/class-interact', {
        tool: 'buzzer', action: 'open', prompt,
      }), view['buzzer-error']);
    };
    view['buzzer-close'].onclick = () => run(view['buzzer-close'], () => post('/class-interact', {
      tool: 'buzzer', action: 'close',
    }), view['buzzer-error']);
    view['buzzer-clear'].onclick = () => run(view['buzzer-clear'], () => post('/class-interact', {
      tool: 'buzzer', action: 'clear',
    }), view['buzzer-error']);

    pointsBtn.onclick = () => {
      closePopover();
      view['points-error'].hidden = true;
      pointsDialog.showModal();
      void syncSnapshot();
    };
    view['close-points'].onclick = () => pointsDialog.close();
    view['points-search'].oninput = () => renderPoints();
  }

  if (view['points-toast-close']) {
    view['points-toast-close'].onclick = () => {
      clearTimeout(toastTimer);
      view['points-toast'].hidden = true;
    };
  }

  render(initial);

  return {
    render,
    awardPoint: (studentId, delta = 1, note = '舉手回答', button = null) =>
      awardPoint(studentId, delta, note, button),
    setBreakout(active) {
      inBreakout = active;
      syncButtons();
      renderLottery();
      renderBuzzer();
      if (active) {
        for (const dialog of [lotteryDialog, buzzerDialog, pointsDialog]) {
          if (dialog?.open) dialog.close();
        }
      }
    },
    close() {
      closed = true;
      clearTimeout(toastTimer);
      for (const btn of [lotteryBtn, buzzerBtn, pointsBtn]) {
        if (btn) {
          btn.hidden = true;
          btn.onclick = null;
        }
      }
      for (const dialog of [lotteryDialog, buzzerDialog, pointsDialog]) {
        if (dialog?.open) dialog.close();
      }
      for (const id of ['lottery-reveal-card', 'buzzer-reveal-card', 'points-toast']) {
        if (view[id]) view[id].hidden = true;
      }
      if (view['points-search']) {
        view['points-search'].value = '';
        view['points-search'].oninput = null;
      }
      if (view['buzzer-prompt']) view['buzzer-prompt'].value = '';
    },
  };
}
