// 无人值守播放器 v2：逐个点开小节，1.25x 静音播到结尾。
// v1 的失败原因：点完小节后章节大纲重渲染，缓存的坐标/名字全部失效；等 <video> 只等了 5 秒。
// v2 的修正：每次点击前重新按名字查元素（带重试）、等 video 最长 45 秒、每轮确认页面还在学习页。
//
// 用法：
//   node api/watch.mjs --list                 只列小节
//   node api/watch.mjs --all                  所有小节
//   node api/watch.mjs "管理中的沟通,员工需求沟通"

import fs from 'node:fs';
import http from 'node:http';

const BROWSER_JSON = 'C:/Users/LIANG/AppData/Local/ego-lite-linux/browser.json';
const STUDY_URL = 'https://wisdom-mooc.zhihuishu.com/study/index?recruitAndCourseId=4e5d595c445a4859454a585950415d4b5b';
const RATE = 1.25;
const POLL_MS = 15000;
const MAX_PER_SECTION_MS = 28 * 60 * 1000;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const getJson = (u) =>
  new Promise((res, rej) =>
    http.get(u, (r) => {
      let d = '';
      r.on('data', (c) => (d += c));
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    }).on('error', rej)
  );

async function connect() {
  const bj = JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'));
  const base = `http://127.0.0.1:${bj.port}`;
  let tab = (await getJson(`${base}/json/list`)).find((x) => x.type === 'page' && /wisdom-mooc\.zhihuishu\.com\/study/.test(x.url));

  // 没有学习页就自己开一个（/json/new 需要 PUT）
  if (!tab) {
    log('没有学习页标签，自动打开…');
    await new Promise((res) => {
      const req = http.request(`${base}/json/new?${encodeURIComponent(STUDY_URL)}`, { method: 'PUT' }, (r) => { r.resume(); r.on('end', res); });
      req.on('error', () => res());
      req.end();
    });
    for (let i = 0; i < 20; i++) {
      await sleep(1500);
      tab = (await getJson(`${base}/json/list`)).find((x) => x.type === 'page' && /wisdom-mooc\.zhihuishu\.com\/study/.test(x.url));
      if (tab) break;
    }
  }
  if (!tab) throw new Error('打不开学习页，请手动在浏览器里打开课程学习页');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.onopen = r; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) =>
    new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) return null;
    return r.result?.result?.value;
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(90);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  return { ws, send, evalJs, click };
}

// 确保停留在学习页；跑掉了就导航回来
async function ensureStudy(ctx) {
  const info = await ctx.evalJs(`JSON.stringify({ url: location.href, boxes: document.querySelectorAll('.item-box').length })`);
  if (!info) return false;
  const { url, boxes } = JSON.parse(info);
  if (/wisdom-mooc\.zhihuishu\.com\/study/.test(url) && boxes > 0) return true;
  log('  页面已离开学习页，回收中…');
  await ctx.send('Page.enable', {});
  await ctx.send('Page.navigate', { url: STUDY_URL });
  await sleep(9000);
  for (let i = 0; i < 12; i++) {
    const ok = await ctx.evalJs(`document.querySelectorAll('.item-box').length > 0`);
    if (ok) return true;
    await sleep(2000);
  }
  return false;
}

async function closePopups(ctx) {
  await ctx.evalJs(`(() => {
    const labels = ['下次再说', '继续观看', '继续播放', '接着看', '我知道了'];
    let n = 0;
    for (const el of [...document.querySelectorAll('*')]) {
      if (el.children.length === 0 && labels.includes((el.textContent || '').trim())) { el.click(); n++; }
    }
    return n;
  })()`);
}

// 展开全部章节，然后返回 [{name}]
async function expandAll(ctx) {
  const n = await ctx.evalJs(`document.querySelectorAll('.el-collapse-item').length`);
  for (let i = 0; i < (n || 0); i++) {
    const h = await ctx.evalJs(`(() => {
      const it = document.querySelectorAll('.el-collapse-item')[${i}];
      if (!it) return null;
      const hd = it.querySelector('.el-collapse-item__header');
      if (!hd) return null;
      if (hd.getAttribute('aria-expanded') === 'true') return 'open';
      hd.scrollIntoView({ block: 'center' });
      const r = hd.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    if (h && h !== 'open') { await ctx.click(h.x, h.y); await sleep(1100); }
  }
  return ctx.evalJs(`(() => [...document.querySelectorAll('.item-box')].map(b => (b.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean))()`);
}

// 点击指定名字的小节；每次重新查元素，带重试
async function clickSection(ctx, name) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const pos = await ctx.evalJs(`(() => {
      const want = ${JSON.stringify(name)};
      const boxes = [...document.querySelectorAll('.item-box')];
      const b = boxes.find(x => (x.innerText || '').replace(/\\s+/g, ' ').trim() === want);
      if (!b) return null;
      b.scrollIntoView({ block: 'center' });
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
    if (pos) { await ctx.click(pos.x, pos.y); return true; }
    log(`  第 ${attempt + 1} 次没找到「${name}」，重试…`);
    await sleep(2500);
    await ensureStudy(ctx);
    await closePopups(ctx);
    await expandAll(ctx);
  }
  return false;
}

async function playOne(ctx, name) {
  const t0 = Date.now();
  if (!(await ensureStudy(ctx))) return { ok: false, reason: '不在学习页' };
  await closePopups(ctx);
  if (!(await clickSection(ctx, name))) return { ok: false, reason: 'DOM 找不到该小节' };
  await sleep(4000);
  await closePopups(ctx);

  // 等 video 真正就绪，最长 45 秒
  let ready = false;
  for (let i = 0; i < 15; i++) {
    const v = await ctx.evalJs(`(() => { const v = document.querySelector('video'); return v ? { dur: Math.round(v.duration || 0) } : null; })()`);
    if (v && v.dur > 0) { ready = true; break; }
    await sleep(3000);
    await closePopups(ctx);
  }
  if (!ready) return { ok: false, reason: '45 秒内 video 未就绪' };

  let last = null;
  while (Date.now() - t0 < MAX_PER_SECTION_MS) {
    const s = await ctx.evalJs(`(async () => {
      const v = document.querySelector('video');
      if (!v) return null;
      v.muted = true; v.volume = 0;
      if (v.paused) { try { v.playbackRate = ${RATE}; await v.play(); } catch (e) {} }
      return { cur: Math.round(v.currentTime), dur: Math.round(v.duration), paused: v.paused, ended: v.ended };
    })()`);
    if (!s) return { ok: false, reason: 'video 消失', sec: last };
    last = s;
    if (s.ended || s.cur >= s.dur - 3) return { ok: true, sec: s };
    await sleep(POLL_MS);
  }
  return { ok: false, reason: '超时', sec: last };
}

async function main() {
  const args = process.argv.slice(2);
  const ctx = await connect();
  // 等章节列表挂载（新开的标签页要几秒）
  for (let i = 0; i < 20; i++) {
    const n = await ctx.evalJs(`document.querySelectorAll('.item-box').length`);
    if (n > 0) break;
    await sleep(2000);
  }
  const all = await expandAll(ctx);
  log(`页面上共 ${all.length} 个小节`);

  if (args.includes('--list')) {
    all.forEach((n, i) => log(`${i + 1}. ${n}`));
    ctx.ws.close();
    return;
  }

  let targets;
  if (args.includes('--all')) targets = all;
  else {
    const wanted = args.join(',').split(',').map((s) => s.trim()).filter(Boolean);
    targets = all.filter((n) => wanted.some((w) => n.includes(w)));
  }

  log(`本次目标 ${targets.length} 个小节`);
  let done = 0, failed = 0;
  for (const [i, name] of targets.entries()) {
    const started = Date.now();
    const r = await playOne(ctx, name);
    const cost = Math.round((Date.now() - started) / 1000);
    if (r.ok) done++; else failed++;
    log(`[${i + 1}/${targets.length}] ${name} -> ${r.ok ? '完成' : '未完成:' + r.reason} (${cost}s)` +
      (r.sec ? ` ${r.sec.cur}/${r.sec.dur}` : ''));
  }
  log(`全部结束：成功 ${done}，失败 ${failed}`);
  ctx.ws.close();
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
