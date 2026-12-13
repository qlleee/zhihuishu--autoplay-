// 智慧树 studyservice-api 客户端（只读验证版）
// 请求体 = secretStr(AES(json)) + dateFormate(毫秒时间戳)
import { encrypt, decrypt, stamp, KEY } from './crypto.mjs';

const BASE = 'https://studyservice-api.zhihuishu.com/gateway/t/v1';
const REFERER = 'https://studywisdomh5.zhihuishu.com/';

export class Client {
  constructor(cookie) {
    if (!cookie) throw new Error('缺少 cookie');
    this.cookie = cookie;
  }

  headers() {
    return {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: REFERER,
      Origin: REFERER.replace(/\/$/, ''),
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      Cookie: this.cookie,
      Accept: 'application/json, text/plain, */*',
    };
  }

  async post(path, payload, key = KEY.video) {
    const body = new URLSearchParams({
      secretStr: encrypt({ ...payload, dateFormate: Date.now() }, key),
      dateFormate: stamp(),
    }).toString();
    const r = await fetch(BASE + path, { method: 'POST', headers: this.headers(), body });
    return this.parse(r, path);
  }

  async get(path, payload, key = KEY.video) {
    const qs = new URLSearchParams({
      secretStr: encrypt({ ...payload, dateFormate: Date.now() }, key),
      dateFormate: stamp(),
    }).toString();
    const r = await fetch(`${BASE}${path}?${qs}`, { headers: this.headers() });
    return this.parse(r, path);
  }

  async parse(r, path) {
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { return { http: r.status, path, raw: text.slice(0, 300) }; }
    // 部分接口返回 secretStr，需要解密
    if (data && typeof data.secretStr === 'string') {
      for (const [kn, key] of Object.entries(KEY)) {
        try { data = JSON.parse(decrypt(data.secretStr, key)); break; } catch {}
      }
    }
    return { http: r.status, path, data };
  }

  // ---- 只读接口 ----
  // 注意：queryCourse / videolist 收的是 recruitAndCourseId（十六进制串），不是 recruitId
  queryCourse(racId) { return this.post('/learning/queryCourse', { recruitAndCourseId: racId }); }
  videoList(racId) { return this.post('/learning/videolist', { recruitAndCourseId: racId }); }
  readBefore(courseId, recruitId) { return this.post('/learning/queryStudyReadBefore', { courseId, recruitId }); }
  lastVideoId(recruitId) { return this.post('/learning/queryUserRecruitIdLastVideoId', { recruitId }); }
  studyInfo(lessonIds, recruitId) { return this.post('/learning/queryStuyInfo', { lessonIds, recruitId }); }
  prelearningNote(p) { return this.post('/learning/prelearningNote', p); }
}
