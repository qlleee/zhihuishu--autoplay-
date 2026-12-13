// 智慧树接口加解密工具（Node 实现）
// 算法来自公开逆向资料：AES-128-CBC + PKCS7，参数异或混淆 ev，校内课 MD5 签名
import crypto from 'node:crypto';

export const IV = '1g3qqdh4jvbskb9x';

export const KEY = {
  video: 'azp53h0kft7qi78q', // 视频 / 进度 / 课程列表
  ai: 'hw2fdlwcj4cs1mx7',
  home: '7q9oko0vqb3la20r',  // 课程首页相关
  qa: 'kcGOlISPkYKRksSK',    // 弹题
  exam: 'onbfhdyvz8x7otrp',
};

/** 明文 -> secretStr（AES-128-CBC / PKCS7 / base64） */
export function encrypt(obj, key = KEY.video) {
  const plain = typeof obj === 'string' ? obj : JSON.stringify(obj);
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(IV, 'utf8'));
  c.setAutoPadding(true);
  return Buffer.concat([c.update(plain, 'utf8'), c.final()]).toString('base64');
}

/** secretStr -> 明文 */
export function decrypt(b64, key = KEY.video) {
  const d = crypto.createDecipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(IV, 'utf8'));
  d.setAutoPadding(true);
  return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8');
}

/** 参数异或混淆：数组 -> ev 字符串 */
export function evEncode(data, key = 'zzpttjd') {
  const str = Array.isArray(data) ? data.join(';') : String(data);
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const x = (str.charCodeAt(i) ^ key.charCodeAt(i % key.length)).toString(16).padStart(2, '0');
    out += x.slice(-2);
  }
  return out;
}

/** ev -> 明文（源码逻辑：字节反转后逐位异或，不要再反回去） */
export function evDecode(ev, key = 'zzpttjd') {
  const bytes = [];
  for (let i = 0; i + 1 < ev.length; i += 2) bytes.push(parseInt(ev.slice(i, i + 2), 16));
  return bytes.reverse()
    .map((c, i) => String.fromCharCode(c ^ key.charCodeAt(i % key.length)))
    .join('');
}

/** 校内学分课签名 */
export const HIKE_SALT = 'o6xpt3b#Qy$Z';

export function hikeSign(p) {
  const raw = HIKE_SALT + p.uuid + p.courseId + p.fileId + p.studyTotalTime +
    p.startDate + p.endDate + p.endWatchTime + p.startWatchTime + p.uuid;
  return crypto.createHash('md5').update(raw, 'utf8').digest('hex');
}

/** 观看点位：每 5 秒一个点，值 = floor(t/5)+2，2 秒采一次 */
export class WatchPoint {
  constructor(init = 0) { this.reset(init); }
  reset(init = 0) { this.points = [0, 1]; this.last = Math.floor(init) || 1; }
  add(end, start) {
    const from = start === undefined ? this.last : start;
    const to = Math.floor(end);
    this.last = to;
    for (let t = from; t <= to; t += 2) this.points.push(Math.floor(t / 5) + 2);
  }
  toString() { return this.points.join(','); }
}

/** 当前毫秒时间戳，接口里那个拼错的 dateFormate */
export const stamp = () => String(Date.now());
