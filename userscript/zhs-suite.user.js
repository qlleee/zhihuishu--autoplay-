// ==UserScript==
// @name         智慧树 助手（自动播放 + 知识点掌握度）
// @namespace    https://github.com/qlleee/zhihuishu--autoplay-
// @version      2.1.0
// @description  自动连播课程视频；自动把知识点掌握度刷到 100%
// @author       qlleee
// @match        https://wisdom-mooc.zhihuishu.com/study/*
// @match        https://studywisdomh5.zhihuishu.com/*
// @match        https://studyvideoh5.zhihuishu.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @connect      aistudy.zhihuishu.com
// ==/UserScript==

/*
 * 低痕迹原则（2.x）：
 *   1. 不替换 Function / eval        —— toString 检测的经典靶子
 *   2. 不挂 fetch / XHR 钩子         —— 改用 performance 资源条目只读嗅探
 *   3. 不往 window 上挂任何东西      —— 全走闭包
 *   4. 面板放在 closed shadow root   —— 页面侧读不到 shadowRoot
 *   5. 带 @grant 走沙箱注入          —— @grant none 是内联 script，会被站点 CSP 拦掉
 */
(function () {
  'use strict';

  const API = 'https://aistudy.zhihuishu.com/gateway/t/v1/exam/';
  const AES_KEY = 'azp53h0kft7qi78q';
  const AES_IV = '1g3qqdh4jvbskb9x';
  const RATE = 1.25;
  const MAX_CYCLES = 8;
  const REC_PER_CYCLE = 30;
  const POLL_MS = 15000;
  const GAP_MS = 20000;
  const K_KEY = 'zhs_key_store';
  const S_QUEUE = 'zhs_queue';
  const S_RAC = 'zhs_rac';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const S = { running: false, stopped: false, log: [] };

  // ---------- 面板（closed shadow DOM，页面侧不可见） ----------
  let logBox = null;

  function log(msg) {
    S.log.push(msg);
    if (S.log.length > 200) S.log.shift();
    if (logBox) logBox.textContent = S.log.slice(-30).join('\n');
  }

  function panel(title, buttons) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const css = document.createElement('style');
    css.textContent = `
      .p{width:270px;font:12px/1.6 system-ui,"Microsoft YaHei",sans-serif;background:#fff;
         border:1px solid #dcdfe6;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.14);overflow:hidden}
      .h{display:flex;justify-content:space-between;padding:8px 10px;background:#1f2d3d;color:#fff;cursor:pointer}
      .h b{font-weight:600;font-size:12px}
      .b{padding:10px}
      button{display:block;width:100%;margin:6px 0;padding:7px 10px;border:0;border-radius:6px;
             background:#2e5c8a;color:#fff;font-size:12px;cursor:pointer}
      button:hover{background:#3d76ad}
      button.ghost{background:#eef2f7;color:#33526f}
      button.stop{background:#c0392b}
      button:disabled{opacity:.5;cursor:not-allowed}
      .l{margin-top:8px;max-height:150px;overflow:auto;background:#f7f9fc;border:1px solid #e5eaf0;
         border-radius:6px;padding:6px;font:11px/1.5 ui-monospace,Consolas,monospace;
         color:#33475b;white-space:pre-wrap}
    `;
    const wrap = document.createElement('div');
    wrap.className = 'p';
    const head = document.createElement('div');
    head.className = 'h';
    head.innerHTML = '<b>' + title + '</b><span>—</span>';
    const body = document.createElement('div');
    body.className = 'b';

    for (const cfg of buttons) {
      const btn = document.createElement('button');
      btn.textContent = cfg.label;
      if (cfg.cls) btn.className = cfg.cls;
      btn.onclick = () => cfg.onClick(btn);
      body.appendChild(btn);
    }
    logBox = document.createElement('div');
    logBox.className = 'l';
    body.appendChild(logBox);

    wrap.append(head, body);
    root.append(css, wrap);
    head.onclick = () => { body.style.display = body.style.display === 'none' ? '' : 'none'; };
    document.documentElement.appendChild(host);
  }

  // ---------- AES（WebCrypto，无补丁） ----------
  async function encrypt(obj) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(AES_KEY), 'AES-CBC', false, ['encrypt']);
    const buf = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: enc.encode(AES_IV) }, key, enc.encode(JSON.stringify(obj)));
    return btoa(String.fromCharCode(...new Uint8Array(buf)));
  }

  // ---------- 请求层 ----------
  // 沙箱注入时用 GM_xmlhttpRequest（不受站点 CSP / CORS 约束）；
  // 没有 GM（比如被手动粘进控制台）就退回 fetch。
  function request(opts) {
    if (typeof GM_xmlhttpRequest === 'function') {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: opts.method || 'GET',
          url: opts.url,
          headers: opts.headers,
          data: opts.data,
          withCredentials: true,
          timeout: 20000,
          onload: (r) => resolve(r.responseText),
          onerror: () => reject(new Error('GM 请求失败')),
          ontimeout: () => reject(new Error('GM 请求超时')),
        });
      });
    }
    return fetch(opts.url, {
      method: opts.method || 'GET',
      headers: opts.headers,
      body: opts.data,
      credentials: 'include',
    }).then((r) => r.text());
  }

  async function apiGet(path, payload) {
    const url = API + path + '?secretStr=' + encodeURIComponent(await encrypt(payload)) + '&dateFormate=' + Date.now();
    try { return JSON.parse(await request({ url })); } catch { return { code: -1, message: '请求或解析失败' }; }
  }

  async function apiPost(path, body) {
    try {
      const t = await request({
        method: 'POST',
        url: API + path,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(body),
      });
      return JSON.parse(t);
    } catch { return { code: -1, message: '请求或解析失败' }; }
  }

  // ---------- 只读嗅探 courseId / recruitId ----------
  // 不挂任何钩子：页面自己发请求时会把 URL 记进 performance 缓冲，直接读即可
  function scanIds() {
    const hit = (() => {
      try { return JSON.parse(localStorage.getItem('zhs_ids') || 'null'); } catch { return null; }
    })();
    if (hit && hit.courseId) return hit;

    const urls = [];
    for (const e of performance.getEntriesByType('resource')) urls.push(e.name);
    for (const u of urls) {
      const c = /courseId=(\d{5,})/.exec(u);
      const r = /recruitId=(\d{3,})/.exec(u);
      if (c && r) {
        const ids = { courseId: +c[1], recruitId: +r[1] };
        try { localStorage.setItem('zhs_ids', JSON.stringify(ids)); } catch {}
        return ids;
      }
    }
    return null;
  }

  async function resolveCourseIds() {
    let ids = scanIds();
    for (let i = 0; i < 30 && !ids; i++) { await sleep(500); ids = scanIds(); }
    if (!ids) throw new Error('拿不到 courseId/recruitId：先刷新一次学习页或成绩分析页');
    return ids;
  }

  // ---------- 答案键 ----------
  const loadKeys = () => { try { return JSON.parse(localStorage.getItem(K_KEY) || '{}'); } catch { return {}; } };
  const saveKeys = (k) => localStorage.setItem(K_KEY, JSON.stringify(k));

  const RULES = [
    { match: /自我介绍的第一原则/, names: ['真实性'] },
    { match: /冰山/, names: ['对'] },
    { match: /外核/, names: ['对'] },
    { match: /面谈时应避免/, names: ['时间过长', '枝节', '隐瞒', '一言堂'] },
    { match: /真实性主要包括/, names: ['内容真实', '与简历一致', '用数据说话', '用事实说话'] },
    { match: /标准化程度/, names: ['结构化面试', '非结构化面试', '半结构化面试'] },
  ];

  // ---------- 掌握度 ----------
  async function runOnePoint(knowledgeId, kgSecretStr, ids) {
    const keys = loadKeys();
    for (let cycle = 1; cycle <= MAX_CYCLES; cycle++) {
      const st = await apiGet('start', { courseId: ids.courseId, recruitId: ids.recruitId, knowledeId: knowledgeId });
      if (!st || !st.data || !st.data.questions) { log('start 失败：' + (st && st.message)); return false; }
      const exam = st.data;

      const answerVos = exam.questions.map((q) => {
        let picked = keys[q.questionId] || [];
        if (!picked.length) {
          const rule = RULES.find((r) => r.match.test(q.questionName));
          if (rule) picked = (q.optionVos || []).filter((o) => rule.names.some((n) => o.name.indexOf(n) >= 0)).map((o) => o.id);
        }
        return { questionId: q.questionId, answer: picked.join(',') };
      });

      const sub = await apiPost('submit', { recruitId: ids.recruitId, examId: exam.examId, knowledgeId: exam.knowledgeId, answerVos });
      if (!sub || sub.code !== 200) { log('提交失败：' + (sub && sub.message)); return false; }

      const mi = await apiGet('getAnswerMasteryInfo', { recruitId: ids.recruitId, knowledeId: knowledgeId, examId: exam.examId, kgSecretStr });
      const info = mi && mi.data;
      const rate = info ? Number(info.rate) : null;
      log('第 ' + cycle + ' 轮：' + (info ? info.correctNum : '?') + '/' + (info ? info.questionNum : '?') + ' = ' + rate + '%');
      if (rate === 100) return true;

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
      log('  答案键 ' + before + ' → ' + Object.keys(keys).length);
      if (S.stopped) return false;
    }
    return false;
  }

  const masteryUrl = () => 'https://studywisdomh5.zhihuishu.com/study/mastery?recruitAndCourseId=' + sessionStorage.getItem(S_RAC);

  const collectPoints = () => Array.from(document.querySelectorAll('.item-box.gray'))
    .map((b) => {
      const n = b.querySelector('.item-box-name');
      return ((n ? n.textContent : b.innerText) || '').replace(/\s+/g, ' ').trim();
    })
    .filter(Boolean);

  function hoverAndOpen(name) {
    const box = Array.from(document.querySelectorAll('.item-box'))
      .find((b) => {
        const n = b.querySelector('.item-box-name');
        return ((n ? n.textContent : '') || '').trim() === name;
      });
    if (!box) { log('页面上找不到：' + name); return false; }
    box.scrollIntoView({ block: 'center' });
    box.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    box.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      const btn = Array.from(document.querySelectorAll('button'))
        .find((b) => b.offsetParent !== null && (b.textContent || '').trim() === '提升掌握度');
      if (btn) { clearInterval(timer); btn.click(); return; }
      if (tries > 25) { clearInterval(timer); log('浮层没出来'); }
    }, 200);
    return true;
  }

  function nextPoint() {
    let queue = [];
    try { queue = JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]'); } catch {}
    if (!queue.length) return false;
    const name = queue.shift();
    sessionStorage.setItem(S_QUEUE, JSON.stringify(queue));
    log('→ ' + name + '（剩 ' + queue.length + ' 个）');
    return hoverAndOpen(name);
  }

  // ---------- 播放（三套布局） ----------
  const LAYOUTS = [
    { desc: '新版（wisdom-mooc）', sel: '.item-box' },
    { desc: '旧版（studywisdomh5）', sel: '.child-main' },
    { desc: '旧版（studyvideoh5）', sel: '.clearfix.video' },
  ];
  const detectLayout = () => LAYOUTS.find((l) => document.querySelectorAll(l.sel).length > 0) || null;
  const rowText = (b) => (b.innerText || '').replace(/\s+/g, ' ').trim();
  const rows = (l) => Array.from(document.querySelectorAll(l.sel));
  const sections = () => { const l = detectLayout(); return l ? rows(l).map(rowText).filter(Boolean) : []; };

  async function waitFor(cond, ms, step) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (S.stopped) return false;
      const v = await cond();
      if (v) return v;
      await sleep(step || 500);
    }
    return false;
  }

  function clickSection(name) {
    const l = detectLayout();
    if (!l) return false;
    const list = rows(l);
    const box = list.find((b) => rowText(b) === name)
      || list.find((b) => rowText(b).indexOf(name) >= 0);
    if (!box) return false;
    box.scrollIntoView({ block: 'center' });
    box.click();
    return true;
  }

  async function playOne(name) {
    const v0 = document.querySelector('video');
    const before = { src: v0 ? v0.currentSrc : '', dur: v0 ? Math.round(v0.duration || 0) : 0 };

    if (!clickSection(name)) { log('找不到小节：' + name); return false; }

    const video = await waitFor(() => {
      const v = document.querySelector('video');
      if (!v || !isFinite(v.duration) || v.duration <= 0) return null;
      const changed = v.currentSrc !== before.src || Math.round(v.duration) !== before.dur;
      return (changed || v.currentTime > 3) ? v : null;
    }, 45000, 800);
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
    log('共 ' + list.length + ' 个小节');
    let ok = 0;
    for (let i = 0; i < list.length; i++) {
      if (S.stopped) break;
      log('[' + (i + 1) + '/' + list.length + '] ' + list[i]);
      if (await playOne(list[i])) ok++;
      if (i < list.length - 1) await sleep(GAP_MS + Math.random() * 10000);
    }
    log('结束：' + ok + '/' + list.length + ' 完成');
    S.running = false;
  }

  // ---------- 路由 ----------
  const STUDY_HOSTS = /^(wisdom-mooc|studywisdomh5|studyvideoh5)\.zhihuishu\.com$/;
  const isStudyPage = () => STUDY_HOSTS.test(location.hostname)
    && (/\/study\/index/.test(location.pathname) || /\/stuStudy/.test(location.pathname));
  const isMasteryPage = () => /\/study\/mastery/.test(location.pathname);
  const isExamPage = () => /^\/exam/.test(location.pathname);

  function bootStudy() {
    panel('智慧树 · 自动播放', [
      {
        label: '▶ 开始播放全部小节',
        onClick: async (btn) => { if (S.running) return; btn.disabled = true; await runAllSections(); btn.disabled = false; },
      },
      { label: '■ 停止', cls: 'stop', onClick: () => { S.stopped = true; log('已停止'); } },
    ]);
    const lay = detectLayout();
    log(lay ? '布局：' + lay.desc + '，' + sections().length + ' 个小节' : '没识别到小节列表');
  }

  function bootMastery() {
    const rac = new URLSearchParams(location.search).get('recruitAndCourseId');
    if (rac) sessionStorage.setItem(S_RAC, rac);

    let queue = [];
    try { queue = JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]'); } catch {}

    if (queue.length) {
      panel('智慧树 · 掌握度', []);
      log('继续队列，剩 ' + queue.length + ' 个');
      setTimeout(nextPoint, 1200);
      return;
    }

    const points = collectPoints();
    panel('智慧树 · 掌握度', [
      {
        label: '▶ 刷全部遗漏点（' + points.length + '）',
        onClick: (btn) => {
          if (!points.length) { log('没有遗漏点'); return; }
          sessionStorage.setItem(S_QUEUE, JSON.stringify(points));
          btn.disabled = true;
          log('队列：' + points.length + ' 个');
          nextPoint();
        },
      },
      { label: '📋 只列清单', cls: 'ghost', onClick: () => points.forEach((p, i) => log((i + 1) + '. ' + p)) },
    ]);
    log('遗漏点 ' + points.length + ' 个');
  }

  async function bootExam() {
    const q = new URLSearchParams(location.search);
    const knowledgeId = q.get('knowledgeId');
    const kgSecretStr = q.get('idStr');
    const rac = q.get('recruitAndCourseId') || sessionStorage.getItem(S_RAC);
    if (rac) sessionStorage.setItem(S_RAC, rac);

    let queue = [];
    let hasQueue = false;
    try {
      hasQueue = sessionStorage.getItem(S_QUEUE) !== null;
      queue = JSON.parse(sessionStorage.getItem(S_QUEUE) || '[]');
    } catch {}

    if (!knowledgeId || !kgSecretStr) return;
    if (!hasQueue) return;   // 不是脚本带过来的页面，不动手

    panel('智慧树 · 掌握度练习', []);
    log('知识点 ' + knowledgeId);
    try {
      const ids = await resolveCourseIds();
      log('courseId=' + ids.courseId + ' recruitId=' + ids.recruitId);
      const ok = await runOnePoint(knowledgeId, kgSecretStr, ids);
      log(ok ? '→ 100% 达成' : '→ 未达 100%');
    } catch (e) {
      log('出错：' + e.message);
    }
    await sleep(2500);
    if (queue.length) location.href = masteryUrl();
    else { sessionStorage.removeItem(S_QUEUE); log('全部完成'); }
  }

  function boot() {
    if (isStudyPage()) bootStudy();
    else if (isExamPage()) bootExam();
    else if (isMasteryPage()) bootMastery();
  }

  // 页面渲染完再插面板，避免和框架抢 DOM
  if (document.readyState === 'complete') setTimeout(boot, 2000);
  else window.addEventListener('load', () => setTimeout(boot, 2000), { once: true });
})();
