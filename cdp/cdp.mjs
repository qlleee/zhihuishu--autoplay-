// Minimal CDP client over WebSocket (Node >= 22 global WebSocket).
const ENDPOINT = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222';

export async function listTargets() {
  const r = await fetch(`${ENDPOINT}/json/list`);
  if (!r.ok) throw new Error(`/json/list ${r.status}`);
  return r.json();
}

export async function pickPageTarget(match) {
  const targets = await listTargets();
  const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pages.length) throw new Error('没有可用的 page target，Edge 是否用调试端口启动？');
  if (!match) return pages[0];
  return pages.find((p) => p.url.includes(match)) || pages[0];
}

export class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 15000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });
      ws.addEventListener('error', (e) => {
        clearTimeout(timer);
        reject(new Error('CDP 连接失败: ' + (e?.message || 'error')));
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`${msg.error.message} (${msg.error.code})`));
          else res(msg.result);
          return;
        }
        if (msg.method) {
          for (const h of this.handlers.get(msg.method) || []) h(msg.params);
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) rej(new Error('CDP 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 调用超时: ${method}`));
        }
      }, 30000);
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

export async function open() {
  const target = await pickPageTarget(process.env.MATCH_URL || 'zhihuishu');
  const cdp = await new CDP(target.webSocketDebuggerUrl).connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return { cdp, target };
}

// Evaluate an async expression inside a specific frame via an isolated world.
// Cross-origin iframes are reachable this way (a big advantage over in-page JS).
export async function evalInFrame(cdp, frameId, expression) {
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId,
    worldName: 'dsh-brush',
    grantUniveralAccess: true,
  });
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    contextId: executionContextId,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    return { __error: res.exceptionDetails.exception?.description || res.exceptionDetails.text };
  }
  return res.result?.value;
}

export async function allFrames(cdp) {
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const out = [];
  const walk = (node) => {
    out.push({ id: node.frame.id, url: node.frame.url, name: node.frame.name });
    for (const child of node.childFrames || []) walk(child);
  };
  walk(frameTree);
  return out;
}