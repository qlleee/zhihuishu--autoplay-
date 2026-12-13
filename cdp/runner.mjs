// 无人值守刷课调度器：用 CDP 真实鼠标事件处理「弹窗答题」和「自动切下一节」
// 页面里的 guard.js 只负责播放/倍速/检测；本进程负责需要可信事件的点击。
import fs from 'node:fs';
import path from 'node:path';

// 端口解析顺序：CDP_ENDPOINT 环境变量 > BROWSER_JSON 指定的 browser.json > 默认 9222
// 浏览器每次启动端口可能变化，可用 BROWSER_JSON 指向一个持久化的端口清单文件：
//   { "port": 9222 }
const BROWSER_JSON = process.env.BROWSER_JSON || '';
function endpoint() {
  if (process.env.CDP_ENDPOINT) return process.env.CDP_ENDPOINT;
  if (BROWSER_JSON) {
    try {
      const j = JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'));
      if (j && j.port) return `http://127.0.0.1:${j.port}`;
    } catch {}
  }
  return 'http://127.0.0.1:9222';
}
const LOG = path.join(process.cwd(), 'run.log');
const TICK = 8000;
const NEG = /不是|不属于|不正确|错误|除外|不包括|不符合/;

function log(...a) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${a.join(' ')}`;
  fs.appendFileSync(LOG, line + '\n');
}

class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => res(this));
      ws.addEventListener('error', () => rej(new Error('ws error')));
      ws.addEventListener('message', (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && this.pending.has(m.id)) {
          const { resolve, reject } = this.pending.get(m.id);
          this.pending.delete(m.id);
          m.error ? reject(new Error(m.error.message)) : resolve(m.result);
        }
      });
      ws.addEventListener('close', () => { for (const p of this.pending.values()) p.reject(new Error('closed')); this.pending.clear(); this.dead = true; });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout ' + method)); } }, 15000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

// 以脚本所在目录为基准定位依赖，避免受启动时的工作目录影响
const SCRIPT_DIR = import.meta.dirname || path.dirname(new URL(import.meta.url).pathname);
const GUARD = fs.readFileSync(path.join(SCRIPT_DIR, 'guard.js'), 'utf8');
const BANK = path.join(SCRIPT_DIR, 'answerBank.json');
const alive = new Map();

// 题库：题干关键词 -> 正确选项字母。命中优先于启发式。
function matchBank(text) {
  let bank;
  try { bank = JSON.parse(fs.readFileSync(BANK, 'utf8')); } catch { return null; }
  if (!Array.isArray(bank)) return null;
  let best = null;
  for (const e of bank) {
    if (!e || !e.q || e.a == null) continue;
    if (!text.includes(e.q)) continue;
    if (!best || e.q.length > best.q.length) best = e;
  }
  if (!best) return null;
  const letters = Array.isArray(best.a)
    ? best.a.map((x) => String(x).trim().toUpperCase())
    : String(best.a).toUpperCase().replace(/[^A-Z]/g, '').split('');
  return new Set(letters.filter(Boolean));
}

// 计分测试兜底：只告警，绝不自动作答
const GRADED_PROBE = `(() => {
  for (const d of document.querySelectorAll('.el-overlay-dialog,[class*="dialog"],[class*="exam"]')) {
    const r = d.getBoundingClientRect();
    if (r.width < 500 || r.height < 300) continue;
    if (d.querySelector('.ai-test-question-wrapper')) continue;
    const txt = (d.innerText || '').replace(/\\s+/g, ' ').trim();
    if (txt.length < 20) continue;
    if (/公众号|绑定智慧树/.test(txt)) continue;
    if (/单选题|多选题|判断题|填空题|提交试卷|请作答/.test(txt)) return txt.slice(0, 160);
  }
  return null;
})()`;

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
}

async function clickAt(cdp, x, y) {
  const p = { x: Math.round(x), y: Math.round(y) };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1 });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 弹窗题：返回选项与提交按钮坐标
const QUIZ_PROBE = `(() => {
  const box = document.querySelector('.ai-test-question-wrapper');
  if (!box) return null;
  const r0 = box.getBoundingClientRect();
  if (r0.width < 100) return null;
  const opts = [...box.querySelectorAll('.option')].map(el => {
    const r = el.getBoundingClientRect();
    const sel = String(el.querySelector('.class-question-select')?.className || '').includes('isSelect');
    return { t: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
             letter: (el.querySelector('.class-question-select')?.innerText || '').trim().slice(0, 1),
             x: r.x + r.width / 2, y: r.y + r.height / 2, sel };
  });
  let submit = null;
  for (const el of box.querySelectorAll('.submit-btn,.submit-footer,button,div')) {
    if (!/^\\s*提交作答\\s*$/.test((el.innerText || '').trim())) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0) { submit = { x: r.x + r.width / 2, y: r.y + r.height / 2 }; break; }
  }
  return { text: (box.innerText || '').replace(/\\s+/g, ' ').slice(0, 300), multi: /多选题|\\[多选\\]/.test(box.innerText || ''), opts, submit };
})()`;

// 下一节：按文档顺序找下一个有视频的节点（可跨章），合成点击
const NEXT_ACTION = `(() => {
  const cur = document.querySelector('.child-info.current');
  if (!cur) return { err: 'no-current' };
  const curChild = cur.closest('.child');
  const all = [...document.querySelectorAll('.child')];
  const idx = curChild ? all.indexOf(curChild) : -1;
  for (let i = idx + 1; i < all.length; i++) {
    const info = all[i].querySelector('.child-info');
    if (!info || !String(info.className).includes('hasvideo')) continue;
    const main = info.querySelector('.child-main') || info;
    main.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return { label: (info.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 26), i, total: all.length };
  }
  return { err: 'course-end', idx, total: all.length };
})()`;

// 答完后关闭面板，否则它会一直盖着播放器
const CLOSE_PROBE = `(() => {
  const b = document.querySelector('.ai-test-question-wrapper .close-box');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  if (r.width < 5 || r.height < 5) return null;
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`;

async function handleQuiz(cdp, q, key) {
  const now = Date.now();
  const last = quizState.get(key) || { sig: '', tried: 0, at: 0 };
  const sig = q.text.slice(0, 60);
  if (sig !== last.sig) { last.sig = sig; last.tried = 0; }
  if (now - last.at < 6000) return false;
  last.at = now;
  quizState.set(key, last);

  if (/已提交|回答正确|回答错误/.test(q.text)) return false;

  const hit = matchBank(q.text);
  const selCount = q.opts.filter((o) => o.sel).length;

  let picks = [];
  if (hit) {
    // 题库：补齐题库里要求但还没选的项
    picks = q.opts.filter((o) => hit.has(o.letter) && !o.sel);
  } else if (selCount === 0) {
    // 没有任何选中才去选；一旦选了就交给下面的提交分支
    picks = (q.multi
      ? q.opts.filter((o) => !NEG.test(o.t))
      : [q.opts.find((o) => !NEG.test(o.t)) || q.opts[0]]).filter(Boolean);
  }

  if (picks.length) {
    for (const o of picks) { await clickAt(cdp, o.x, o.y); await sleep(300); }
    last.tried++;
    log(`答题(${hit ? '题库' : '启发式'}): ${q.multi ? '多选' : '单选'} 选 ${picks.map((p) => p.letter).join('')} | ${sig.slice(20, 70)}`);
    return true;
  }
  if (q.submit) { await clickAt(cdp, q.submit.x, q.submit.y); log(`答题: 提交${hit ? '（题库）' : ''} 已选 ${selCount} 项`); return true; }
  return false;
}

const quizState = new Map();
const advState = new Map();
const gradedWarn = new Map();
const closeState = new Map();

async function tick() {
  let targets;
  try {
    const r = await fetch(`${endpoint()}/json/list`);
    targets = (await r.json()).filter((t) => t.type === 'page' && /studywisdomh5/i.test(t.url));
  } catch (e) { log('列页面失败:', e.message); return; }

  for (const t of targets) {
    let cdp = alive.get(t.id);
    if (!cdp || cdp.dead) {
      try {
        cdp = await new CDP(t.webSocketDebuggerUrl).connect();
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: GUARD });
        alive.set(t.id, cdp);
      } catch (e) { log('连接失败:', e.message); continue; }
    }
    try {
      let st = await evaluate(cdp, 'window.__dshState ? JSON.parse(JSON.stringify(window.__dshState)) : null');
      if (!st) {
        await evaluate(cdp, GUARD);
        st = await evaluate(cdp, 'window.__dshState ? JSON.parse(JSON.stringify(window.__dshState)) : null');
        if (!st) { log('guard 注入失败'); continue; }
      }

      // 0) 计分测试兜底：只告警，绝不代答
      const graded = await evaluate(cdp, GRADED_PROBE);
      if (graded) {
        const now = Date.now();
        if (now - (gradedWarn.get(t.id) || 0) > 60000) {
          gradedWarn.set(t.id, now);
          log('⚠️ALERT 疑似计分测试弹窗，已跳过（不自动作答）:', graded.slice(0, 90));
        }
        continue;
      }

      // 1) 弹窗题优先
      const q = await evaluate(cdp, QUIZ_PROBE);
      if (q) {
        if (!/已提交|回答正确|回答错误/.test(q.text)) {
          const acted = await handleQuiz(cdp, q, t.id);
          log(`答题中 | t=${st.t}/${st.d} paused=${st.paused}`);
          if (acted) { await sleep(1500); continue; }
        } else {
          const lastClose = closeState.get(t.id) || 0;
          let closed = false;
          if (Date.now() - lastClose > 8000) {
            closeState.set(t.id, Date.now());
            const pt = await evaluate(cdp, CLOSE_PROBE);
            if (pt && pt.x) { await clickAt(cdp, pt.x, pt.y); closed = true; }
          }
          log(`答题完成${closed ? ' + 关闭面板' : ''} | t=${st.t}/${st.d} paused=${st.paused}`);
        }
        continue;
      }

      // 2) 视频结束 -> 下一节
      if (st.videoEnded) {
        const last = advState.get(t.id) || 0;
        if (Date.now() - last > 12000) {
          advState.set(t.id, Date.now());
          const n = await evaluate(cdp, NEXT_ACTION);
          if (n && n.label) log(`切节 -> ${n.label}`);
          else if (n && n.err === 'course-end') {
            log('本课程视频已全部播完（course-end）');
            advState.set(t.id, Date.now() + 3600e3);
          } else log('切节失败:', JSON.stringify(n));
          await sleep(1500);
          continue;
        }
      }

      const cur = await evaluate(cdp, '(document.querySelector(".child-info.current")?.innerText||"").replace(/\\s+/g," ").trim().slice(0,26)');
      log(`${cur} | t=${st.t}/${st.d} paused=${st.paused} rate=${st.rate} plays=${st.plays} ${st.lastAction || ''}`);
    } catch (e) {
      log('状态读取失败:', e.message);
      cdp.close(); alive.delete(t.id);
    }
  }
}

log('=== runner v2 启动 ===');
await tick();
setInterval(tick, TICK);