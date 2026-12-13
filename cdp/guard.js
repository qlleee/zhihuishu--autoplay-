(() => {
  // 可热替换：先清掉旧实例，再装新版
  if (window.__dshGuard) { clearInterval(window.__dshGuard); window.__dshGuard = null; }
  if (window.__dshModal) { clearInterval(window.__dshModal); window.__dshModal = null; }
  delete window.__dshState;
  const RATE = Number(window.__dshRate || 1.25);
  const NEG = /不是|不属于|不正确|错误|除外|不包括|不符合/;

  // 题库：题干关键词 -> 选项字母。可在运行时用 window.__dshBank 覆盖
  window.__dshBank = window.__dshBank || [
    { q: '申论作文标题特点', a: 'ACD' },
  ];

  const S = (window.__dshState = {
    ticks: 0, plays: 0, answered: 0, advances: 0, closed: 0,
    last: '', t: 0, d: 0, paused: null, rate: null, quiz: null,
    trail: [], since: Date.now(),
  });

  const trail = (s) => {
    S.trail.push(`${new Date().toISOString().slice(11, 19)} ${s}`);
    if (S.trail.length > 40) S.trail.shift();
  };

  const vid = () => {
    let b = null, a = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > a) { a = r.width * r.height; b = v; }
    }
    return b;
  };

  const quizBox = () => {
    for (const el of document.querySelectorAll('.ai-test-question-wrapper,[class*="test-question"],[class*="question-wrap"]')) {
      const r = el.getBoundingClientRect();
      if (r.width < 100 || r.height < 80) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      return el;
    }
    return null;
  };

  const click = (el) => {
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  };

  const matchBank = (text) => {
    let best = null;
    for (const e of (window.__dshBank || [])) {
      if (!e || !e.q || e.a == null) continue;
      if (!text.includes(e.q)) continue;
      if (!best || e.q.length > best.q.length) best = e;
    }
    if (!best) return null;
    const letters = Array.isArray(best.a)
      ? best.a.map((x) => String(x).trim().toUpperCase())
      : String(best.a).toUpperCase().replace(/[^A-Z]/g, '').split('');
    return new Set(letters.filter(Boolean));
  };

  let quizSig = '', quizAt = 0;
  let closeAt = 0, advAt = 0, lastMove = 0;
  let subSig = '', subAt = 0, subTries = 0;

  const handleQuiz = (box) => {
    const txt = (box.innerText || '').replace(/\s+/g, ' ');
    S.quiz = txt.slice(0, 160);

    if (/已提交|回答正确|回答错误/.test(txt)) {
      const now = Date.now();
      if (now - closeAt > 4000) {
        closeAt = now;
        const x = box.querySelector('.close-box svg') || box.querySelector('.close-box');
        if (click(x)) { S.closed++; S.last = 'quiz-closed'; trail('关闭答题面板'); }
        else S.last = 'quiz-done-no-close';
      }
      return;
    }

    const sig = txt.slice(0, 80);
    if (sig !== quizSig) { quizSig = sig; quizAt = Date.now(); S.blocked = false; }
    if (Date.now() - quizAt < 8000) return; // 刚弹出先等渲染稳定

    const opts = [...box.querySelectorAll('.option')];
    if (!opts.length) { S.last = 'quiz-no-options'; return; }
    const isSel = (el) => String(el.querySelector('.class-question-select')?.className || '').includes('isSelect');
    const letterOf = (el) => (el.querySelector('.class-question-select')?.innerText || el.innerText || '').trim().slice(0, 1);
    const multi = /多选题|\[多选\]/.test(txt);
    const hit = matchBank(txt);
    const selCount = opts.filter(isSel).length;

    let picks = [];
    if (hit) picks = opts.filter((o) => hit.has(letterOf(o)) && !isSel(o));
    else if (selCount === 0) {
      picks = (multi ? opts.filter((o) => !NEG.test(o.innerText || ''))
                     : [opts.find((o) => !NEG.test(o.innerText || '')) || opts[0]]).filter(Boolean);
    }

    if (picks.length) {
      for (const o of picks) o.click();
      S.last = 'quiz-pick:' + picks.map(letterOf).join('');
      trail(`答题(${hit ? '题库' : '启发式'}) ${multi ? '多选' : '单选'} 选 ${picks.map(letterOf).join('')}`);
      return;
    }

    // 提交：真正接收点击的是内层 .submits，且要限流，避免死循环刷提交
    if (sig !== subSig) { subSig = sig; subTries = 0; }
    if (subTries >= 3) { S.blocked = true; S.last = 'quiz-stuck'; if (!S.trail.some((x) => x.includes('答题卡住'))) trail('答题卡住，停止尝试'); return; }
    if (Date.now() - subAt < 6000) return;
    const sub = box.querySelector('.submit-btn .submits') ||
      box.querySelector('.submit-btn') ||
      [...box.querySelectorAll('div,span,button')].find((el) => /^\s*提交作答\s*$/.test((el.innerText || '').trim()));
    if (sub) { subAt = Date.now(); subTries++; S.answered++; S.last = 'quiz-submit'; trail(`提交作答(第${subTries}次)`); sub.click(); return; }
    S.last = 'quiz-no-submit';
  };

  const nextChapter = () => {
    const cur = document.querySelector('.child-info.current');
    if (!cur) return { err: 'no-current' };
    const curChild = cur.closest('.child');
    const all = [...document.querySelectorAll('.child')];
    const idx = curChild ? all.indexOf(curChild) : -1;
    for (let i = idx + 1; i < all.length; i++) {
      const info = all[i].querySelector('.child-info');
      if (!info || !String(info.className).includes('hasvideo')) continue;
      click(info.querySelector('.child-main') || info);
      return { label: (info.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 20) };
    }
    return { err: 'course-end' };
  };

  window.__dshGuard = setInterval(() => {
    S.ticks++;
    const v = vid();
    if (v) {
      if (!v.muted) { try { v.muted = true; } catch (e) {} }
      if (Math.abs(v.playbackRate - RATE) > 0.01) { try { v.playbackRate = RATE; } catch (e) {} }
      S.t = Math.round(v.currentTime); S.d = Math.round(v.duration) || 0;
      S.paused = v.paused; S.rate = v.playbackRate;
    }

    const box = quizBox();
    if (box) { handleQuiz(box); return; }

    S.quiz = null;
    if (!v) { S.last = 'no-video'; return; }

    if (v.ended) {
      if (Date.now() - advAt > 10000) {
        advAt = Date.now();
        const n = nextChapter();
        if (n.label) { S.advances++; S.last = 'next:' + n.label; trail(`切节 -> ${n.label}`); }
        else if (n.err === 'course-end') { S.last = 'course-end'; trail('本课程已播完'); }
        else { S.last = 'next-fail:' + n.err; trail('切节失败 ' + n.err); }
      }
      return;
    }

    if (v.paused) {
      v.play().then(() => { S.plays++; S.last = 'resumed'; }).catch(() => { S.last = 'play-rejected'; });
    }

    const now = Date.now();
    if (now - lastMove > 20000) {
      lastMove = now;
      const x = 200 + Math.random() * 400, y = 200 + Math.random() * 300;
      for (const ty of ['mousemove', 'pointermove']) document.dispatchEvent(new MouseEvent(ty, { bubbles: true, clientX: x, clientY: y }));
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Shift' }));
      document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Shift' }));
    }
  }, 2000);

  // 关掉挡路的公众号提醒
  window.__dshModal = setInterval(() => {
    for (const el of document.querySelectorAll('.el-overlay-dialog button,.el-overlay-dialog span')) {
      if ((el.innerText || '').trim() === '下次再说') {
        const r = el.getBoundingClientRect();
        if (r.width > 0) el.click();
      }
    }
  }, 4000);

  trail('guard 已安装');
  return 'guard-v3-installed';
})()