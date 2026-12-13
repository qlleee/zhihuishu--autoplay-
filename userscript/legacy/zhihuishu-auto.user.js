// ==UserScript==
// @name         智慧树 自动连播 + 随堂练习
// @namespace    dsh.zhihuishu.auto
// @version      1.0.0
// @description  自动续播、锁定倍速、自动切换下一节、自动作答 AI 随堂练习
// @match        https://studywisdomh5.zhihuishu.com/*
// @match        https://onlineweb.zhihuishu.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  // 只在顶层文档运行，避免 iframe 里重复实例
  if (window.top !== window.self) return;
  if (window.__zhsAuto) return;
  window.__zhsAuto = 1;

  // ============ 可调参数 ============
  const CFG = {
    rate: 1.25,        // 倍速：建议 1.0 ~ 1.5，太高容易被判定异常
    mute: true,        // 静音播放
    idleMs: 20000,     // 模拟鼠标活动间隔
    tickMs: 2000,      // 主循环间隔
    maxSubmit: 3,      // 同一题最多提交次数
    quizWaitMs: 8000,  // 弹窗后等待渲染稳定的时间
  };

  // 题库：题干关键词 -> 正确选项字母（可写 "ACD" 或 ["A","C","D"]）
  // 命中优先于启发式；索引越长的关键词优先级越高
  const BANK = [
    { q: '申论作文标题特点', a: 'ACD' },
  ];
  // ==================================

  const NEG = /不是|不属于|不正确|错误|除外|不包括|不符合/;
  const S = (window.__zhsState = {
    ticks: 0, plays: 0, answered: 0, closed: 0, advances: 0,
    t: 0, d: 0, paused: null, rate: null, last: '', blocked: false,
    trail: [],
  });
  const trail = (s) => {
    S.trail.push(`${new Date().toTimeString().slice(0, 8)} ${s}`);
    if (S.trail.length > 30) S.trail.shift();
  };

  // ---------- 探测 ----------
  const vid = () => {
    let best = null, area = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = v; }
    }
    return best;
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

  const fire = (el) => {
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  };

  // ---------- 选题 ----------
  const matchBank = (text) => {
    let best = null;
    for (const e of BANK) {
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

  let quizSig = '', quizAt = 0, subSig = '', subAt = 0, subTries = 0, closeAt = 0;

  const handleQuiz = (box) => {
    const txt = (box.innerText || '').replace(/\s+/g, ' ');

    // 已答完 -> 关面板（真正接收点击的是 SVG 图标）
    if (/已提交|回答正确|回答错误/.test(txt)) {
      if (Date.now() - closeAt > 4000) {
        closeAt = Date.now();
        fire(box.querySelector('.close-box svg') || box.querySelector('.close-box'));
        S.closed++;
        trail('关闭答题面板');
      }
      return;
    }

    const sig = txt.slice(0, 80);
    if (sig !== quizSig) { quizSig = sig; quizAt = Date.now(); subSig = ''; subTries = 0; S.blocked = false; }
    if (Date.now() - quizAt < CFG.quizWaitMs) return;

    const opts = [...box.querySelectorAll('.option')];
    if (!opts.length) return;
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
      picks.forEach((o) => o.click());
      trail(`答题(${hit ? '题库' : '启发式'}) 选 ${picks.map(letterOf).join('')}`);
      return;
    }

    // 提交（限流防死循环）
    if (subSig !== sig) { subSig = sig; subTries = 0; }
    if (subTries >= CFG.maxSubmit) { S.blocked = true; S.last = 'quiz-stuck'; return; }
    if (Date.now() - subAt < 6000) return;
    const sub = box.querySelector('.submit-btn .submits') || box.querySelector('.submit-btn');
    if (sub) { subAt = Date.now(); subTries++; S.answered++; sub.click(); trail(`提交作答(第${subTries}次)`); }
  };

  // ---------- 切下一节（可跨章） ----------
  const nextChapter = () => {
    const cur = document.querySelector('.child-info.current');
    if (!cur) return { err: 'no-current' };
    const all = [...document.querySelectorAll('.child')];
    const idx = all.indexOf(cur.closest('.child'));
    for (let i = idx + 1; i < all.length; i++) {
      const info = all[i].querySelector('.child-info');
      if (!info || !String(info.className).includes('hasvideo')) continue;
      fire(info.querySelector('.child-main') || info);
      return { label: (info.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 20) };
    }
    return { err: 'course-end' };
  };

  // ---------- 主循环 ----------
  let advAt = 0, lastMove = 0;
  const timer = setInterval(() => {
    S.ticks++;
    const v = vid();
    if (v) {
      if (CFG.mute && !v.muted) { try { v.muted = true; } catch (e) {} }
      if (Math.abs(v.playbackRate - CFG.rate) > 0.01) { try { v.playbackRate = CFG.rate; } catch (e) {} }
      S.t = Math.round(v.currentTime); S.d = Math.round(v.duration) || 0;
      S.paused = v.paused; S.rate = v.playbackRate;
    }

    const box = quizBox();
    if (box) { handleQuiz(box); return; }
    if (!v) { S.last = 'no-video'; return; }

    if (v.ended) {
      if (Date.now() - advAt > 10000) {
        advAt = Date.now();
        const n = nextChapter();
        if (n.label) { S.advances++; S.last = 'next:' + n.label; trail(`切节 -> ${n.label}`); }
        else if (n.err === 'course-end') { S.last = 'course-end'; trail('本课程已播完'); }
      }
      return;
    }

    if (v.paused) {
      v.play().then(() => { S.plays++; S.last = 'resumed'; }).catch(() => { S.last = 'play-rejected'; });
    }

    const now = Date.now();
    if (now - lastMove > CFG.idleMs) {
      lastMove = now;
      const x = 200 + Math.random() * 400, y = 200 + Math.random() * 300;
      for (const ty of ['mousemove', 'pointermove']) document.dispatchEvent(new MouseEvent(ty, { bubbles: true, clientX: x, clientY: y }));
      document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Shift' }));
      document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Shift' }));
    }
  }, CFG.tickMs);

  // 关掉挡路的公众号提醒
  const modalTimer = setInterval(() => {
    for (const el of document.querySelectorAll('.el-overlay-dialog button,.el-overlay-dialog span')) {
      if ((el.innerText || '').trim() === '下次再说') {
        const r = el.getBoundingClientRect();
        if (r.width > 0) el.click();
      }
    }
  }, 4000);

  // ---------- 对外控制 ----------
  window.__zhs = {
    state: () => S,
    stop: () => { clearInterval(timer); clearInterval(modalTimer); document.getElementById('zhs-hud')?.remove(); trail('已停止'); },
    bank: BANK,
  };

  // ---------- 状态角标（手机上没控制台，靠它看状态） ----------
  const hud = document.createElement('div');
  hud.id = 'zhs-hud';
  hud.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;background:rgba(0,0,0,.72);' +
    'color:#fff;font:12px/1.5 ui-monospace,Consolas,monospace;padding:5px 9px;border-radius:6px;' +
    'pointer-events:auto;cursor:pointer;max-width:60vw;white-space:nowrap;overflow:hidden';
  hud.title = '点一下就停止';
  hud.onclick = () => window.__zhs.stop();
  const mount = () => {
    if (document.body) { document.body.appendChild(hud); return true; }
    return false;
  };
  const mountTimer = setInterval(() => {
    if (mount()) clearInterval(mountTimer);
  }, 500);

  setInterval(() => {
    if (!hud.parentNode) return;
    const mmss = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
    const st = S.blocked ? '⚠️需人工' : (S.last || '-');
    hud.textContent = `${mmss(S.t)}/${mmss(S.d)} ${CFG.rate}x ${S.paused ? '⏸' : '▶'} 答${S.answered} | ${st}`;
    hud.style.color = S.blocked ? '#ffb4b4' : '#fff';
  }, 1000);

  trail('userscript 已加载');
})();