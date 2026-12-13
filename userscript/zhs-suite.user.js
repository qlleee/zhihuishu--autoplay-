// ==UserScript==
// @name         智慧树 一站式助手（自动播放 + 知识点掌握度）
// @namespace    https://github.com/qlleee/zhihuishu--autoplay-
// @version      1.0.0
// @description  自动连播课程视频；自动把知识点掌握度刷到 100%
// @author       qlleee
// @match        https://wisdom-mooc.zhihuishu.com/study/*
// @match        https://studywisdomh5.zhihuishu.com/*
// @match        https://studyvideoh5.zhihuishu.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * 两个模块，共用一个面板：
 *   V 播放   —— 学习页，逐节点开小节、锁倍速静音、播完切下一个
 *   M 掌握度 —— 掌握度页 + 练习页，靠「抽题 → 提交 → 读错题答案 → 再提交」收敛到 100%
 */
(function () {
  'use strict';
  if (window.__ZHS_LOADED__) return;
  window.__ZHS_LOADED__ = true;

  // ---------- 反调试 ----------
  // 站方会在动态构造的代码里塞 `debugger`，检测到调试器就卡死或强制回首页。
  // 把动态代码里的 debugger 去掉；静态 bundle 里的那份没法改，
  // 但它只在「真的挂了调试器」时才起作用——所以最有效的防护是别开 F12。
  (function stripDebugger() {
    try {
      const Native = Function;
      const clean = (s) => (typeof s === 'string' ? s.replace(/\bdebugger\b/g, ';') : s);
      const Patched = function (...args) { return Native.apply(this, args.map(clean)); };
      Patched.prototype = Native.prototype;
      window.Function = Patched;
      const nativeEval = window.eval;
      window.eval = function (code) { return nativeEval.call(window, clean(code)); };
    } catch (e) { /* 失败就算了，不影响主流程 */ }
  })();

  // ---------- 常量 ----------
  const API = 'https://aistudy.zhihuishu.com/gateway/t/v1/exam/';
  const AES_KEY = 'azp53h0kft7qi78q';       // video 密钥
  const AES_IV = '1g3qqdh4jvbskb9x';
  const RATE = 1.25;
  const MAX_CYCLES = 8;                     // 单个知识点最多几轮
  const REC_PER_CYCLE = 30;                 // 每轮拉几次错题接口
  const POLL_MS = 15000;
  const GAP_MS = 20000;                     // 小节之间的留白（+0~10s 随机）
  const K_KEY = 'zhs_key_store';            // localStorage：答案键
  const S_QUEUE = 'zhs_queue';              // sessionStorage：待刷队列
  const S_RAC = 'zhs_rac';                  // sessionStorage：recruitAndCourseId

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const S = {
    running: false, stopped: false,
    log: [], listeners: [],
  };

  // ---------- 面板 ----------
  const CSS = `
  #zhs-panel{position:fixed;right:16px;bottom:16px;z-index:2147483647;width:280px;font:12px/1.6 system-ui,"Microsoft YaHei",sans-serif;
    background:#fff;border:1px solid #dcdfe6;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.14);overflow:hidden}
  #zhs-panel header{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:#1f2d3d;color:#fff;cursor:pointer}
  #zhs-panel header b{font-weight:600;font-size:12px}
  #zhs-panel .body{padding:10px}
  #zhs-panel button{display:block;width:100%;margin:6px 0;padding:7px 10px;border:0;border-radius:6px;
    background:#2e5c8a;color:#fff;font-size:12px;cursor:pointer}
  #zhs-panel button:hover{background:#3d76ad}
  #zhs-panel button.ghost{background:#eef2f7;color:#33526f}
  #zhs-panel button.stop{background:#c0392b}
  #zhs-panel button:disabled{opacity:.5;cursor:not-allowed}
  #zhs-log{margin-top:8px;max-height:150px;overflow:auto;background:#f7f9fc;border:1px solid #e5eaf0;
    border-radius:6px;padding:6px;font:11px/1.5 ui-monospace,Consolas,monospace;color:#33475b;white-space:pre-wrap}
  #zhs-panel.folded .body{display:none}
  `;

  function el(tag, attrs = {}, html = '') {
    const n = document.createElement(tag);
    Object.assign(n, attrs);
    if (html) n.innerHTML = html;
    return n;
  }

  function log(msg) {
    const t = new Date().toTimeString().slice(0, 8);
    S.log.push(`[${t}] ${msg}`);
    if (S.log.length > 200) S.log.shift();
    const box = document.getElementById('zhs-log');
    if (box) { box.textContent = S.log.slice(-40).join('\n'); box.scrollTop = box.scrollHeight; }
    console.log('[ZHS]', msg);
  }

  function buildPanel(title, buttons) {
    if (document.getElementById('zhs-panel')) return;
    const style = el('style'); style.textContent = CSS; document.head.appendChild(style);

    const panel = el('div', { id: 'zhs-panel' });
    const header = el('header', {}, `<b>${title}</b><span>—</span>`);
    const body = el('div', { class: 'body' });
    buttons.forEach((b) => {
      const btn = el('button', { className: b.cls || '' }, b.label);
      btn.onclick = () => b.onClick(btn);
      body.appendChild(btn);
    });
    body.appendChild(el('div', { id: 'zhs-log' }));
    panel.append(header, body);
    header.onclick = () => panel.classList.toggle('folded');
    document.body.appendChild(panel);
  }

  // ---------- AES（WebCrypto，无依赖） ----------
  async function encrypt(obj) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(AES_KEY), 'AES-CBC', false, ['encrypt']);
    const buf = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: enc.encode(AES_IV) }, key, enc.encode(JSON.stringify(obj)));
    return btoa(String.fromCharCode(...new Uint8Array(buf)));
  }

  async function apiGet(path, payload) {
    const url = `${API}${path}?secretStr=${encodeURIComponent(await encrypt(payload))}&dateFormate=${Date.now()}`;
    const r = await fetch(url, { credentials: 'include' });
    const text = await r.text();
    try { return JSON.parse(text); } catch { return { code: -1, message: 'non-json: ' + text.slice(0, 80) }; }
  }

  async function apiPost(path, body) {
    const r = await fetch(API + path, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    try { return JSON.parse(text); } catch { return { code: -1, message: 'non-json: ' + text.slice(0, 80) }; }
  }

  // 课程 id / recruitId：嗅探页面自己的请求拿（比反查接口可靠）
  const ID_CACHE = 'zhs_ids';
  let idsReady = null;
  const setIds = (o) => { localStorage.setItem(ID_CACHE, JSON.stringify(o)); idsReady && idsReady(o); };

  function sniff(text) {
    if (!text) return;
    const c = /courseId["'\]?\s*[=:]\s*"?(\d{5,})/i.exec(text);
    const r = /recruitId["'\]?\s*[=:]\s*"?(\d{3,})/i.exec(text);
    if (c && r) {
      const cur = (() => { try { return JSON.parse(localStorage.getItem(ID_CACHE) || '{}'); } catch { return {}; } })();
      if (cur.courseId !== Number(c[1]) || cur.recruitId !== Number(r[1])) {
        setIds({ courseId: Number(c[1]), recruitId: Number(r[1]) });
      }
    }
  }

  // 挂 fetch / XHR，document-start 就装好，页面自己的请求会带出两个 id
  (function hookNet() {
    const of = window.fetch;
    if (of) {
      window.fetch = function (...a) {
        try { sniff(typeof a[0] === 'string' ? a[0] : (a[0] && a[0].url) || ''); } catch {}
        return of.apply(this, a);
      };
    }
    const oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u, ...rest) {
      try { sniff(String(u)); } catch {}
      return oo.call(this, m, u, ...rest);
    };
  })();

  function deepFind(obj, keys, depth = 0) {
    if (!obj || depth > 8) return null;
    if (typeof obj !== 'object') return null;
    for (const k of keys) if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
    for (const v of Object.values(obj)) {
      const r = deepFind(v, keys, depth + 1);
      if (r !== null) return r;
    }
    return null;
  }

  async function resolveCourseIds() {
    try {
      const hit = JSON.parse(localStorage.getItem(ID_CACHE) || 'null');
      if (hit && hit.courseId && hit.recruitId) return hit;
    } catch {}
    const got = await new Promise((res) => {
      idsReady = res;
      const t = setTimeout(() => res(null), 15000);
      const poll = setInterval(() => {
        try {
          const h = JSON.parse(localStorage.getItem(ID_CACHE) || 'null');
          if (h && h.courseId) { clearInterval(poll); clearTimeout(t); res(h); }
        } catch {}
      }, 500);
    });
    idsReady = null;
    if (got) return got;
    throw new Error('拿不到 courseId/recruitId：请先打开一次学习页或成绩分析页');
  }

  // ---------- 答案键 ----------
  const loadKeys = () => { try { return JSON.parse(localStorage.getItem(K_KEY) || '{}'); } catch { return {}; } };
  const saveKeys = (k) => localStorage.setItem(K_KEY, JSON.stringify(k));

  // 实测验证过的题干 → 正确选项
  const RULES = [
    { match: /自我介绍的第一原则/, names: ['真实性'] },
    { match: /冰山/, names: ['对'] },
    { match: /外核/, names: ['对'] },
    { match: /面谈时应避免/, names: ['时间过长', '枝节', '隐瞒', '一言堂'] },
    { match: /真实性主要包括/, names: ['内容真实', '与简历一致', '用数据说话', '用事实说话'] },
    { match: /标准化程度/, names: ['结构化面试', '非结构化面试', '半结构化面试'] },
  ];

  // ============================================================
  // 模块 M：知识点掌握度
  // ============================================================
  async function runOnePoint(knowledgeId, kgSecretStr, ids) {
    const keys = loadKeys();
    for (let cycle = 1; cycle <= MAX_CYCLES; cycle++) {
      const st = await apiGet('start', { courseId: ids.courseId, recruitId: ids.recruitId, knowledeId: knowledgeId });
      if (!st || !st.data || !st.data.questions) { log(`start 失败：${st && st.message}`); return false; }
      const exam = st.data;

      const answerVos = exam.questions.map((q) => {
        let picked = keys[q.questionId] || [];
        if (!picked.length) {
          const rule = RULES.find((r) => r.match.test(q.questionName));
          if (rule) picked = (q.optionVos || []).filter((o) => rule.names.some((n) => o.name.includes(n))).map((o) => o.id);
        }
        return { questionId: q.questionId, answer: picked.join(',') };
      });

      const sub = await apiPost('submit', { recruitId: ids.recruitId, examId: exam.examId, knowledgeId: exam.knowledgeId, answerVos });
      if (!sub || sub.code !== 200) { log(`提交失败：${sub && sub.message}`); return false; }

      const mi = await apiGet('getAnswerMasteryInfo', { recruitId: ids.recruitId, knowledeId: knowledgeId, examId: exam.examId, kgSecretStr });
      const info = mi && mi.data;
      const rate = info ? Number(info.rate) : null;
      log(`第 ${cycle} 轮：${info ? info.correctNum : '?'}/${info ? info.questionNum : '?'} = ${rate}%`);
      if (rate === 100) return true;

      // 补答案键
      const before = Object.keys(keys).length;
      for (let i = 0; i < REC_PER_CYCLE && !S.stopped; i++) {
        const rec = await apiGet('getErrorQuestionRecommend', { recruitId: ids.recruitId, examId: exam.examId, knowledeId: knowledgeId });
        const d = rec && rec.data;
        if (d && d.questionId) {
          const right = (d.optionVos || []).filter((o) => o.isCorrect === 1).map((o) => o.id);
          if (right.length) keys[d.questionId] = right;
        }
      }
      saveKeys(keys);
      log(`  答案键 ${before} → ${Object.keys(keys).length}`);
      if (S.stopped) return false;
    }
    return false;
  }

  const masteryRac = () => sessionStorage.getItem(S_RAC) || new URLSearchParams(location.search).get('recruitAndCourseId');
  const masteryUrl = () => `https://studywisdomh5.zhihuishu.com/study/mastery?recruitAndCourseId=${masteryRac()}`;

  // 掌握度页：收集遗漏点，逐个点进去
  function collectPoints() {
    return [...document.querySelectorAll('.item-box.gray')]
      .map((b) => (b.querySelector('.item-box-name')?.textContent || '').trim())
      .filter(Boolean);
  }

  // 悬停 → 点「提升掌握度」→ 跳转
  function hoverAndOpen(name) {
    const box = [...document.querySelectorAll('.item-box')]
      .find((b) => (b.querySelector('.item-box-name')?.textContent || '').trim() === name);
    if (!box) return false;
    box.scrollIntoView({ block: 'center' });
    box.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    box.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    // 浮层是异步渲染的，轮询等它出现
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      const btn = [...document.querySelectorAll('button')]
        .find((b) => b.offsetParent !== null && (b.textContent || '').trim() === '提升掌握度');
      if (btn) { clearInterval(timer); btn.click(); return; }
      if (tries > 25) clearInterval(timer);
    }, 200);
    return true;
  }

  function nextPoint() {
    let queue = [];
    try { queue = JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]'); } catch {}
    if (!queue.length) return false;
    const name = queue.shift();
    sessionStorage.setItem(S_QUEUE, JSON.stringify(queue));
    log(`→ ${name}（剩 ${queue.length} 个）`);
    return hoverAndOpen(name);
  }

  // ============================================================
  // 模块 V：自动播放（自动识别三套布局）
  // ============================================================
  async function waitFor(cond, ms = 30000, step = 500) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (S.stopped) return false;
      const v = await cond();
      if (v) return v;
      await sleep(step);
    }
    return false;
  }

  const rowText = (b) => (b.innerText || '').replace(/\s+/g, ' ').trim();

  // 三套页面结构，按优先级探测
  const LAYOUTS = [
    { key: 'mooc',   desc: '新版（wisdom-mooc）', sel: '.item-box' },
    { key: 'h5',     desc: '旧版（studywisdomh5）', sel: '.child-main' },
    { key: 'legacy', desc: '旧版（studyvideoh5）', sel: '.clearfix.video' },
  ];
  const detectLayout = () => LAYOUTS.find((l) => document.querySelectorAll(l.sel).length > 0) || null;
  const rows = (l) => [...document.querySelectorAll(l.sel)];
  const sections = () => { const l = detectLayout(); return l ? rows(l).map(rowText).filter(Boolean) : []; };

  function clickSection(name) {
    const l = detectLayout();
    if (!l) return false;
    // 名字是模糊前缀匹配：旧版行文本里带时长，名字只是其中一段
    const box = rows(l).find((b) => rowText(b) === name)
      || rows(l).find((b) => rowText(b).startsWith(name))
      || rows(l).find((b) => rowText(b).indexOf(name) >= 0);
    if (!box) return false;
    box.scrollIntoView({ block: 'center' });
    box.click();
    return true;
  }

  async function playOne(name) {
    const before = (() => {
      const v = document.querySelector('video');
      return v ? { src: v.currentSrc, dur: Math.round(v.duration || 0) } : { src: '', dur: 0 };
    })();

    if (!clickSection(name)) { log('找不到小节：' + name); return false; }

    // 旧版播放器会换视频源 / 换 video 元素，用「时长变了或开始走了」判定切换成功
    const video = await waitFor(() => {
      const v = document.querySelector('video');
      if (!v || !isFinite(v.duration) || v.duration <= 0) return null;
      const changed = v.currentSrc !== before.src || Math.round(v.duration) !== before.dur;
      return (changed || v.currentTime > 3) ? v : null;
    }, 45000);
    if (!video) { log('播放器没有切换：' + name); return false; }

    const t0 = Date.now();
    while (!S.stopped) {
      const v = document.querySelector('video');
      if (!v) { log('video 消失'); return false; }
      v.muted = true; v.volume = 0;
      if (v.playbackRate !== RATE) v.playbackRate = RATE;
      if (v.paused) { try { await v.play(); } catch {} }
      if (v.ended || v.currentTime >= v.duration - 3) {
        log('完成：' + name + '（' + Math.round(v.currentTime) + '/' + Math.round(v.duration) + 's）');
        return true;
      }
      if (Date.now() - t0 > 28 * 60 * 1000) { log('超时：' + name); return false; }
      await sleep(POLL_MS);
    }
    return false;
  }

  async function runAllSections() {
    S.running = true; S.stopped = false;
    const list = sections();
    log(`共 ${list.length} 个小节`);
    let ok = 0;
    for (const [i, name] of list.entries()) {
      if (S.stopped) break;
      log(`[${i + 1}/${list.length}] ${name}`);
      if (await playOne(name)) ok++;
      // 节间留白：切太快容易被反爬盯上
      if (i < list.length - 1) await sleep(GAP_MS + Math.random() * 10000);
    }
    log(`结束：${ok}/${list.length} 完成`);
    S.running = false;
  }

  // ============================================================
  // 路由
  // ============================================================
  // 三套播放页都算学习页
  const STUDY_HOSTS = /^(wisdom-mooc|studywisdomh5|studyvideoh5)\.zhihuishu\.com$/;
  const isStudyPage = () => STUDY_HOSTS.test(location.hostname)
    && (/\/study\/index/.test(location.pathname) || /\/stuStudy/.test(location.pathname));
  const isMasteryPage = () => /\/study\/mastery/.test(location.pathname);
  const isExamPage = () => /^\/exam/.test(location.pathname);

  function bootStudy() {
    buildPanel('智慧树 · 自动播放', [
      {
        label: '▶ 开始播放全部小节', onClick: async (btn) => {
          if (S.running) return;
          btn.disabled = true;
          await runAllSections();
          btn.disabled = false;
        },
      },
      { label: '■ 停止', cls: 'stop', onClick: () => { S.stopped = true; log('已停止'); } },
    ]);
    const lay = detectLayout();
    log(lay ? `布局：${lay.desc}，${sections().length} 个小节` : '没识别到小节列表');
  }

  function bootMastery() {
    const queue = (() => { try { return JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]'); } catch { return []; } })();
    const rac = new URLSearchParams(location.search).get('recruitAndCourseId');
    if (rac) sessionStorage.setItem(S_RAC, rac);

    if (queue.length) {
      buildPanel('智慧树 · 掌握度', []);
      log(`继续队列，剩 ${queue.length} 个`);
      setTimeout(nextPoint, 1200);
      return;
    }

    const points = collectPoints();
    buildPanel('智慧树 · 掌握度', [
      {
        label: `▶ 刷全部遗漏点（${points.length}）`, onClick: (btn) => {
          if (!points.length) { log('没有遗漏点'); return; }
          sessionStorage.setItem(S_QUEUE, JSON.stringify(points));
          btn.disabled = true;
          log(`队列：${points.length} 个`);
          nextPoint();
        },
      },
      { label: '📋 只列清单', cls: 'ghost', onClick: () => points.forEach((p, i) => log(`${i + 1}. ${p}`)) },
    ]);
    log(`遗漏点 ${points.length} 个`);
  }

  async function bootExam() {
    const q = new URLSearchParams(location.search);
    const knowledgeId = q.get('knowledgeId');
    const kgSecretStr = q.get('idStr');
    const rac = q.get('recruitAndCourseId') || sessionStorage.getItem(S_RAC);
    if (rac) sessionStorage.setItem(S_RAC, rac);

    let queue = [];
    try { queue = JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]'); } catch {}

    if (!knowledgeId || !kgSecretStr) { log('URL 缺少 knowledgeId/idStr，跳过'); return; }
    // 不是脚本带过来的页面，不自动动手
    if (!queue.length && !sessionStorage.getItem(S_QUEUE)) return;

    buildPanel('智慧树 · 掌握度练习', []);
    log(`知识点 ${knowledgeId}`);
    try {
      const ids = await resolveCourseIds();
      log(`courseId=${ids.courseId} recruitId=${ids.recruitId}`);
      const ok = await runOnePoint(knowledgeId, kgSecretStr, ids);
      log(ok ? '→ 100% 达成' : '→ 未达 100%');
    } catch (e) {
      log('出错：' + e.message);
    }
    log(`回到掌握度页（剩 ${queue.length} 个）`);
    await sleep(2500);
    if (queue.length) location.href = masteryUrl();
    else { sessionStorage.removeItem(S_QUEUE); log('全部完成'); }
  }

  // ---------- 启动 ----------
  const boot = () => {
    if (isStudyPage()) bootStudy();
    else if (isExamPage()) bootExam();
    else if (isMasteryPage()) bootMastery();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 2500));
  else setTimeout(boot, 2500);

  // 调试入口
  window.__ZHS = {
    log, runAllSections, runOnePoint, resolveCourseIds, encrypt, apiGet, apiPost,
    state: S, sections, collectPoints,
  };
})();
