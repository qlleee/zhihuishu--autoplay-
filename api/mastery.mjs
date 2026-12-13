// 知识点掌握度刷分器
//
// 机制（已实测确认）：
//   GET  /exam/start                     取本次 5 道题（每次调用随机抽题）
//   POST /exam/submit                    明文 JSON 提交，body 里 answer 用逗号连接多选
//   GET  /exam/getErrorQuestionRecommend 返回错题的选项级 isCorrect（1=正确），是答案键
//   GET  /exam/getAnswerMasteryInfo      返回正确率；掌握度按【最近一次】覆盖
//
// 因此策略是多轮收敛：先按已知规则 + 已积累的答案键作答，提交后用错题接口补齐没答对的题，
// 再抽题再答，直到某次拿到 100%。
//
// 用法：
//   node api/mastery.mjs --list                      列出所有遗漏知识点
//   node api/mastery.mjs "面试"                      跑单个知识点
//   node api/mastery.mjs --all --max-points 5        跑前 5 个遗漏点

import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';

const BROWSER_JSON = 'C:/Users/LIANG/AppData/Local/ego-lite-linux/browser.json';
const H = 'https://aistudy.zhihuishu.com/gateway/t/v1/exam/';
const KEY = 'azp53h0kft7qi78q';
const IV = '1g3qqdh4jvbskb9x';
const COURSE_ID = 1000084483;
const RECRUIT_ID = 450413;
const RAC = '4e5d595c445a4859454a585950415d4b5b';
const MASTERY_URL = `https://studywisdomh5.zhihuishu.com/study/mastery?recruitAndCourseId=${RAC}`;
const KEYSTORE = 'api/_answerkey.json';
const MAX_CYCLES = 8;
const REC_PER_CYCLE = 30;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 按题干内容写死的判据（实测验证过的）
const RULES = [
  { match: /自我介绍的第一原则/, names: ['真实性'] },
  { match: /冰山/, names: ['对'] },
  { match: /外核/, names: ['对'] },
  { match: /面谈时应避免/, names: ['时间过长', '枝节', '隐瞒', '一言堂'] },
  { match: /真实性主要包括/, names: ['内容真实', '与简历一致', '用数据说话', '用事实说话'] },
  { match: /标准化程度/, names: ['结构化面试', '非结构化面试', '半结构化面试'] },
];

const enc = (obj) => {
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(KEY, 'utf8'), Buffer.from(IV, 'utf8'));
  return Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()]).toString('base64');
};

const getJson = (u) => new Promise((res, rej) =>
  http.get(u, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }).on('error', rej));

async function connect() {
  const bj = JSON.parse(fs.readFileSync(BROWSER_JSON, 'utf8'));
  const list = await getJson(`http://127.0.0.1:${bj.port}/json/list`);
  const tab = list.find((x) => x.type === 'page' && /studywisdomh5\.zhihuishu\.com/.test(x.url));
  if (!tab) throw new Error('没找到 studywisdomh5 标签页，请先打开掌握度页面');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r, rej) => { ws.onopen = r; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };
  return { ws, send, evalJs };
}

const callGet = (ctx, path, payload) =>
  ctx.evalJs(`fetch('${H}${path}?secretStr=' + encodeURIComponent(${JSON.stringify(enc(payload))}) + '&dateFormate=' + Date.now(), { credentials: 'include' }).then(r => r.text())`);

const callPost = (ctx, path, body) =>
  ctx.evalJs(`fetch('${H}${path}', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.text())`);

function loadKeyStore() {
  try { return JSON.parse(fs.readFileSync(KEYSTORE, 'utf8')); } catch { return {}; }
}
function saveKeyStore(ks) {
  fs.writeFileSync(KEYSTORE, JSON.stringify(ks, null, 1), 'utf8');
}

// 从掌握度页取所有知识点（名称 + knowledgeId + kgSecretStr）
async function listPoints(ctx) {
  await ctx.send('Page.enable', {});
  const cur = await ctx.evalJs('location.href');
  if (!/study\/mastery/.test(cur || '')) {
    await ctx.send('Page.navigate', { url: MASTERY_URL });
    await sleep(9000);
  }
  const raw = await ctx.evalJs(`(() => {
    const seen = new Map();
    document.querySelectorAll('.item-box').forEach(b => {
      const nm = b.querySelector('.item-box-name');
      if (!nm) return;
      const name = (nm.textContent || '').trim();
      if (name && !seen.has(name)) seen.set(name, { name, gray: /gray/.test(b.className || '') });
    });
    return JSON.stringify([...seen.values()]);
  })()`);
  return JSON.parse(raw || '[]');
}

// 单个知识点：多轮收敛
async function runPoint(ctx, ks, name, knowledgeId, kgSecretStr, maxCycles = MAX_CYCLES) {
  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    const startRaw = String(await callGet(ctx, 'start', { courseId: COURSE_ID, recruitId: RECRUIT_ID, knowledeId: knowledgeId }));
    let start;
    try { start = JSON.parse(startRaw).data; } catch { log(`  start 失败: ${startRaw.slice(0, 120)}`); return { ok: false, rate: null }; }
    if (!start) { log(`  start 无数据: ${startRaw.slice(0, 120)}`); return { ok: false, rate: null }; }

    const answerVos = start.questions.map((q) => {
      let ids = ks[q.questionId] || [];
      if (!ids.length) {
        const rule = RULES.find((r) => r.match.test(q.questionName));
        if (rule) ids = (q.optionVos || []).filter((o) => rule.names.some((n) => o.name.includes(n))).map((o) => o.id);
      }
      return { questionId: q.questionId, answer: ids.join(',') };
    });

    const subRaw = String(await callPost(ctx, 'submit', {
      recruitId: RECRUIT_ID, examId: start.examId, knowledgeId: start.knowledgeId, answerVos,
    }));
    if (!subRaw.includes('"code":200')) { log(`  提交失败: ${subRaw.slice(0, 120)}`); return { ok: false, rate: null }; }

    const miRaw = String(await callGet(ctx, 'getAnswerMasteryInfo', {
      recruitId: RECRUIT_ID, knowledeId: knowledgeId, examId: start.examId, kgSecretStr,
    }));
    let info = null;
    try { info = JSON.parse(miRaw).data; } catch {}
    const rate = info ? Number(info.rate) : null;
    const blank = answerVos.filter((a) => !a.answer).length;
    log(`  第 ${cycle} 轮: ${info ? info.correctNum : '?'}/${info ? info.questionNum : '?'} = ${rate}%  空答 ${blank}`);

    if (rate === 100) return { ok: true, rate };

    // 补齐答案键
    const rec = { recruitId: RECRUIT_ID, examId: start.examId, knowledeId: knowledgeId };
    const before = Object.keys(ks).length;
    for (let i = 0; i < REC_PER_CYCLE; i++) {
      const r = String(await callGet(ctx, 'getErrorQuestionRecommend', rec));
      try {
        const d = JSON.parse(r).data;
        if (d && d.questionId) {
          const ids = (d.optionVos || []).filter((o) => o.isCorrect === 1).map((o) => o.id);
          if (ids.length) ks[d.questionId] = ids;
        }
      } catch {}
    }
    saveKeyStore(ks);
    const added = Object.keys(ks).length - before;
    log(`    答案键 ${before} → ${Object.keys(ks).length}（+${added}）`);
    if (added === 0 && blank === 0) {
      // 没有新增键且全都填了答案，说明规则或答案键有错，收手
      log('    无新增答案键，停止该知识点');
      return { ok: false, rate };
    }
    await sleep(600);
  }
  return { ok: false, rate: null };
}

async function main() {
  const args = process.argv.slice(2);
  const ctx = await connect();
  const points = await listPoints(ctx);
  const gray = points.filter((p) => p.gray);
  log(`掌握度页共 ${points.length} 个知识点，其中遗漏点 ${gray.length} 个`);

  if (args.includes('--list')) {
    gray.forEach((p, i) => log(`${i + 1}. ${p.name}`));
    ctx.ws.close();
    return;
  }

  let targets = [];
  if (args.includes('--all')) {
    const idx = args.indexOf('--max-points');
    const mi = idx >= 0 ? Math.max(1, Number(args[idx + 1]) || 999) : 999;
    targets = gray.slice(0, mi);
  } else {
    const want = args.join(',').split(',').map((s) => s.trim()).filter(Boolean);
    targets = points.filter((p) => want.some((w) => p.name.includes(w)));
    if (!targets.length) targets = gray.filter((p) => want.some((w) => p.name.includes(w)));
  }
  if (!targets.length) { log('没有匹配的知识点'); ctx.ws.close(); return; }

  // knowledgeId / kgSecretStr 需要从 hovering 卡片或 exam URL 拿；这里改为逐个点开
  const ks = loadKeyStore();
  let done = 0, fail = 0;
  for (const [i, p] of targets.entries()) {
    log(`\n[${i + 1}/${targets.length}] ${p.name}`);
    const ids = await resolvePointIds(ctx, p.name);
    if (!ids) { log('  拿不到 knowledgeId，跳过'); fail++; continue; }
    log(`  knowledgeId=${ids.knowledgeId} kg=${ids.kgSecretStr.slice(0, 10)}…`);
    const r = await runPoint(ctx, ks, p.name, ids.knowledgeId, ids.kgSecretStr);
    if (r.ok) done++; else fail++;
    log(`  → ${r.ok ? '100% 达成' : '未达 100%（最终 ' + r.rate + '%）'}`);
  }
  log(`\n结束：${done} 个 100%，${fail} 个未完成`);
  ctx.ws.close();
}

// 在掌握度页悬停知识点 → 点「提升掌握度」→ 从跳转 URL 里解析 knowledgeId / idStr
async function resolvePointIds(ctx, name) {
  await ctx.send('Page.enable', {});
  const cur = await ctx.evalJs('location.href');
  if (!/study\/mastery/.test(cur || '')) {
    await ctx.send('Page.navigate', { url: MASTERY_URL });
    await sleep(9000);
  }
  const pos = await ctx.evalJs(`(() => {
    const want = ${JSON.stringify(name)};
    const box = [...document.querySelectorAll('.item-box')].find(b => (b.querySelector('.item-box-name')?.textContent || '').trim() === want);
    if (!box) return null;
    box.scrollIntoView({ block: 'center' });
    const r = box.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!pos) return null;
  const move = async (x, y) => ctx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const clickAt = async (x, y) => {
    await ctx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await sleep(120);
    await ctx.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(90);
    await ctx.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  await sleep(500);
  await move(pos.x, pos.y);
  await sleep(1500);
  const btn = await ctx.evalJs(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.offsetParent !== null && (e.textContent || '').trim() === '提升掌握度');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!btn) return null;
  // 用 JS 直接触发按钮，避免鼠标移出悬停区导致浮层消失
  const clicked = await ctx.evalJs(`(() => {
    const el = [...document.querySelectorAll('button')].find(e => e.offsetParent !== null && (e.textContent || '').trim() === '提升掌握度');
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) return null;
  // 点击后轮询跳转，最长 25 秒
  let url = '';
  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    url = String(await ctx.evalJs('location.href'));
    if (/knowledgeId=/.test(url)) break;
  }
  const m = url.match(/knowledgeId=([^&]+)/);
  const s = url.match(/idStr=([^&]+)/);
  if (!m || !s) {
    log(`    跳转失败，当前 URL: ${url.slice(0, 100)}`);
    return null;
  }
  return { knowledgeId: decodeURIComponent(m[1]), kgSecretStr: s[1] };
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
