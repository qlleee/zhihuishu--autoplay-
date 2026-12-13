// 逐节进度核对：videolist 的完成标记 vs queryStuyInfo 的观看时长
// 只读，不提交任何数据
import fs from 'node:fs';
import path from 'node:path';
import { Client } from './client.mjs';

const HERE = import.meta.dirname || path.dirname(new URL(import.meta.url).pathname);
const { cookie } = JSON.parse(fs.readFileSync(path.join(HERE, 'cookie.json'), 'utf8'));

const RAC = process.env.RAC || '4e5d595c445a4859454a585950415d4b5b';
const RECRUIT_ID = Number(process.env.RECRUIT_ID || 450413);

const api = new Client(cookie);

// 1) 课程树
const vlRes = await api.videoList(RAC);
const box = vlRes?.data;
if (!box) {
  console.log('videolist 失败: ' + JSON.stringify(vlRes).slice(0, 300));
  process.exit(1);
}
if (box.code !== undefined && box.code !== 0) {
  console.log(`videolist code=${box.code} ${box.message || ''}`);
  process.exit(1);
}
const vl = box.data;
const chapters = vl?.videoChapterDtos || [];
const lessons = [];
for (const ch of chapters) {
  for (const v of ch.videoLessons || []) {
    lessons.push({
      chapter: ch.name,
      name: v.name,
      lessonId: v.id,
      videoId: v.videoId,
      videoSec: Number(v.videoSec || 0),
      fromList: Number(v.isStudiedLesson) === 1,
    });
  }
}
console.log(`videolist: ${chapters.length} 章 ${lessons.length} 节`);

// 2) 逐节进度
const siBox = await api.studyInfo(lessons.map((l) => l.lessonId), RECRUIT_ID);
console.log(`queryStuyInfo: code=${siBox?.data?.code} ${siBox?.data?.message || ''}`);
const info = siBox?.data?.data;
// 真实结构：data.lesson = { "<lessonId>": { studyTotalTime, watchState } }
const lessonMap = info?.lesson || (info && typeof info === 'object' && !Array.isArray(info)
  ? Object.values(info).find((v) => v && typeof v === 'object' && !Array.isArray(v)) : null) || {};
const arr = Object.entries(lessonMap).map(([id, v]) => ({ lessonId: Number(id), ...v }));
console.log(`queryStuyInfo: ${arr.length} 条记录`);
if (arr.length) console.log('返回字段: ' + Object.keys(arr[0]).filter((k) => k !== 'lessonId').join(', '));
else {
  console.log('原始返回: ' + JSON.stringify(info).slice(0, 700));
  if (info && typeof info === 'object') console.log('顶层字段: ' + Object.keys(info).join(', '));
}

const byId = new Map();
for (const r of arr) byId.set(Number(r.lessonId ?? r.id), r);

// 3) 对照
const num = (o, ...ks) => {
  for (const k of ks) if (o && o[k] != null) return Number(o[k]);
  return null;
};

console.log('\n章节 / 小节                             时长  已看   百分比  状态  列表标记');
console.log('-'.repeat(96));
let sumTotal = 0;
let sumStudied = 0;
let flagTrue = 0;
const states = {};
let maxPct = 0;
for (const l of lessons) {
  const r = byId.get(Number(l.lessonId));
  const studied = r ? Number(r.studyTotalTime) : null;
  const state = r ? r.watchState : null;
  if (state != null) states[state] = (states[state] || 0) + 1;
  const total = l.videoSec;
  sumTotal += total;
  sumStudied += studied || 0;
  if (l.fromList) flagTrue++;
  const pct = total > 0 && studied != null ? Math.round((studied / total) * 100) : null;
  if (pct != null && pct > maxPct) maxPct = pct;
  console.log(
    `${(l.chapter + ' / ' + l.name).slice(0, 38).padEnd(40)}` +
    `${String(Math.round(total / 60)).padStart(3)}min ` +
    `${studied == null ? '  -  ' : String(Math.round(studied / 60)).padStart(4) + 'min'} ` +
    `${pct == null ? '   ?  ' : String(pct).padStart(4) + '%'}` +
    `  ${String(state ?? '-').padStart(2)}   ${l.fromList ? '完成' : '未完成'}`
  );
}

console.log('-'.repeat(96));
console.log(`总时长 ${Math.round(sumTotal / 60)}min，累计已看 ${Math.round(sumStudied / 60)}min ` +
  `(${sumTotal > 0 ? Math.round((sumStudied / sumTotal) * 100) : 0}%)`);
console.log(`videolist 标记为已完成: ${flagTrue}/${lessons.length}`);
console.log(`单节最高进度: ${maxPct}%`);
console.log('watchState 分布: ' + Object.entries(states).map(([k, v]) => `${k}×${v}`).join('  '));

// 4) 如果字段名没猜到，把第一条原始记录打出来
if (arr.length && lessons.every((l) => num(byId.get(Number(l.lessonId)), 'studiedTime', 'studyTime', 'watchTime', 'learnTime', 'studyTotalTime', 'viewTime', 'playedTime') == null)) {
  console.log('\n未识别到观看时长字段，第一条原始记录：');
  console.log(JSON.stringify(arr[0], null, 1).slice(0, 900));
}
