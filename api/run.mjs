// 只读验证：确认登录态有效、接口可用、请求格式正确
// 不提交任何进度，不写任何数据
import fs from 'node:fs';
import path from 'node:path';
import { Client } from './client.mjs';

const HERE = import.meta.dirname || path.dirname(new URL(import.meta.url).pathname);
const cookieFile = process.argv[2] || path.join(HERE, 'cookie.json');

if (!fs.existsSync(cookieFile)) {
  console.error(`找不到 ${cookieFile}\n先把浏览器 cookie 导出到该文件（见 README）。`);
  process.exit(1);
}
const { cookie, savedAt } = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
console.log(`cookie: ${cookie.length} 字符，导出于 ${savedAt}\n`);

const RAC = process.env.RAC || '4e5d595c445a4859454a585950415d4b5b'; // recruitAndCourseId
const RECRUIT_ID = Number(process.env.RECRUIT_ID || 450413);
const COURSE_ID = Number(process.env.COURSE_ID || 1000084483);

const api = new Client(cookie);

const step = async (label, fn) => {
  try {
    const r = await fn();
    const d = r.data;
    if (d == null) { console.log(`[${label}] HTTP ${r.http}  ${String(r.raw || '').slice(0, 200)}`); return null; }
    console.log(`[${label}] HTTP ${r.http}  code=${d.code} ${d.message || ''}`);
    return d;
  } catch (e) { console.log(`[${label}] 异常: ${e.message}`); return null; }
};

console.log('=== 只读探测 ===');
const last = await step('lastVideoId', () => api.lastVideoId(RECRUIT_ID));
const course = await step('queryCourse', () => api.queryCourse(RAC));
const videos = await step('videolist', () => api.videoList(RAC));
const read = await step('readBefore', () => api.readBefore(COURSE_ID, RECRUIT_ID));

if (last?.data?.lastViewVideoId) console.log(`\n上次看到 videoId=${last.data.lastViewVideoId}`);

// 课程名
const cname = course?.data?.courseName || course?.data?.name;
if (cname) console.log(`课程名: ${cname}`);

// 视频列表
const root = videos?.data;
if (root) {
  const chapters = root.videoChapterDtos || [];
  console.log(`\n=== 课程结构（${chapters.length} 章）===`);
  let total = 0;
  let done = 0;
  for (const ch of chapters) {
    const chName = ch.name || ch.chapterName || '(未命名章)';
    const kids = ch.videoLessons || ch.videoChapterDtos || [];
    if (kids.length) console.log(`\n${chName}`);
    for (const v of kids) {
      total++;
      const name = v.name || v.videoName || '?';
      const sec = Number(v.videoSec || 0);
      const studied = Number(v.isStudiedLesson) === 1;
      if (studied) done++;
      const mark = studied ? '✔' : ' ';
      console.log(`  ${mark} ${String(name).slice(0, 28).padEnd(28)} videoId=${v.videoId}  lessonId=${v.id}  ${Math.round(sec / 60)}min`);
    }
  }
  if (total === 0) {
    console.log('\nvideoChapterDtos[0] 字段: ' + Object.keys(chapters[0] || {}).join(', '));
    console.log('样例: ' + JSON.stringify(chapters[0] || {}).slice(0, 700));
  } else {
    console.log(`\n总计 ${total} 个视频节点，已完成(≥91%) ${done} 个，剩余 ${total - done} 个`);
  }
}

// 学习进度概况
const rd = read?.data;
if (rd) {
  const keys = Object.keys(rd);
  console.log('\nreadBefore 顶层字段: ' + keys.join(', '));
}

const ok = [course, videos, read, last].filter((x) => x && x.code === 0).length;
console.log(`\n=== 结果：${ok}/4 个接口返回 code=0 ===`);
if (ok === 0) console.log('全部失败 —— cookie 可能过期，需要重新导出。');
