# 接口层（只读验证版）

直接调用智慧树后端接口，不经过浏览器页面。**当前只做读取，不提交任何进度。**

## 为什么有这个目录

智慧树的学习页（旧版 `studyvideoh5`）对前端做了混淆，会检测 DevTools 是否打开，页面脚本很容易失效。走接口则完全不加载前端，不受影响。

浏览器自动化那套（`../userscript/`、`../cdp/`）仍然保留——它是真的在播放，性质上更接近"替你看"。接口层是另一种路线，请自行判断是否使用。

## 已有的加密实现

接口请求体不是明文 JSON，而是：

```
secretStr = base64(AES-128-CBC(JSON, key, IV))   # PKCS7
dateFormate = 毫秒时间戳                          # 参数名就是拼错的，别改
```

| 常量 | 值 |
|---|---|
| IV | `1g3qqdh4jvbskb9x` |
| video key | `azp53h0kft7qi78q` |
| home key | `7q9oko0vqb3la20r` |
| qa key | `kcGOlISPkYKRksSK` |
| exam key | `onbfhdyvz8x7otrp` |
| ai key | `hw2fdlwcj4cs1mx7` |

校内学分课走另一套：MD5 签名，盐 `o6xpt3b#Qy$Z`，见 `crypto.mjs` 里的 `hikeSign()`。

`evEncode()` / `evDecode()` 是参数异或混淆，密钥 `zzpttjd`（d26666）或 `zhihuishu`（d24444）。

## 已验证的接口

基址：`https://studyservice-api.zhihuishu.com/gateway/t/v1`

| 接口 | 明文请求体 | 状态 |
|---|---|---|
| `learning/queryUserRecruitIdLastVideoId` | `{"recruitId":450413}` | ✅ |
| `learning/queryCourse` | `{"recruitAndCourseId":"<hex>"}` | ✅ |
| `learning/videolist` | `{"recruitAndCourseId":"<hex>"}` | ✅ |
| `learning/queryStudyReadBefore` | `{"courseId":1000084483,"recruitId":450413}` | ✅ |
| `learning/queryStuyInfo` | `{"lessonIds":[1001430326,...],"recruitId":450413}` | ✅ |
| `learning/prelearningNote` | `{"ccCourseId":1000084483,"chapterId":1001155123,"isApply":1,"lessonId":1001602118,"recruitId":450413,"videoId":63924643}` | ✅ |

**易错点**：`queryCourse` 和 `videolist` 收的是 `recruitAndCourseId`（那串十六进制），不是 `recruitId`。传错会返回 `{"code":-1,"message":"参数解码发生错误"}`。

## 返回结构

```
queryCourse / videolist
  data.videoChapterDtos[]       章
    .name
    .videoLessons[]             节
      .id            lessonId
      .videoId       视频 id
      .name
      .videoSec      时长（秒）
      .isStudiedLesson  0/1     实测恒为 0，不可用于判断进度
```

---

## 完成判定（实测结论）

**不要相信 `videolist` 里的标记。** 实测 31 个小节、7 个章节：

| 字段 | 实测表现 | 可用性 |
|---|---|---|
| `videoLessons[].isStudiedLesson` | **恒为 0**，即使已看时长达到 101% | ❌ |
| `videoChapterDtos[].learningLessonStatus` | 恒为 1 | ❌ |
| `videoChapterDtos[].isPass` | 恒为 1 | ❌ |

**唯一可信的进度数据是 `queryStuyInfo` 的 `studyTotalTime`（秒）**，配 `videolist` 的 `videoSec` 算覆盖率：

```
lessonId     已看s  总长s  覆盖%
1001430327    641    633  101.3%
1001430328    674    676   99.7%
1001430329    655    656   99.8%
```

第一行已超 100%，`isStudiedLesson` 仍是 0 —— 该标记**不由观看时长驱动**，可能要到成绩聚合时才刷新。

### 上报是事件驱动的

播放中监听网络：**连续播放 61 秒，上报请求数 = 0**。只有这些时机会发 `saveDatabaseIntervalTimeV2`：

- 暂停
- 切节 / 离开页面
- 播到结尾

对脚本影响很大：**切节前不暂停，尾部进度就会丢**。实测丢掉 1~3 秒的视频全卡在 99.5% 附近。

### 上报报文结构

解密后的 `secretStr`（字段名混淆过）：

```json
{
  "ewssw": "0,1,85,85,86,...",   // 观看点位，5 秒一个桶
  "sdsew": "450413;1001602118;0;63924643;1001155123;0;39;455;00:10:01;dbzm5jgyzhs",
  "zwsds": "MTM3MzI2NTE3OTQ=",    // base64 -> 13732651794
  "courseId": 1000084483
}
```

`sdsew` 用**正向**异或（密钥 `zzpttjd`）解出：

```
recruitId; lessonId; ?; videoId; chapterId; ?; 增量秒; 累计秒; 播放位置; 用户标识
```

注意是正向，不是源码里 `revEv` 的反向——一开始照抄反向会解出乱码。

### 跳转会留下空洞

点位是 5 秒桶，直接改 `currentTime` 会让中间桶缺失。实测 `seek +30` 后，上报里只剩 10 个连续点位。

### 播完后无法再补

视频播完重新进入，播放器直接停在 `duration`、`ended=true`，**不产生新时长**。要补只能回退十几秒重播——实测回退重播把 630 秒补到了 641 秒。

---

## 用法

1. 从浏览器导出登录态到 `api/cookie.json`：

   ```js
   // 在已登录的学习页控制台执行
   copy(JSON.stringify({ savedAt: new Date().toISOString(), cookie: document.cookie }))
   ```

   只保留会被发往 `studyservice-api.zhihuishu.com` 的 cookie（`CASLOGC`、`CASTGC`、`jt-cas` 等）。**全量塞 90 多条会导致 openresty 返回 `400 Request Header Or Cookie Too Large`。**

2. 运行：

   ```bash
   node api/run.mjs
   # 指定课程
   RAC=<recruitAndCourseId> RECRUIT_ID=<id> COURSE_ID=<id> node api/run.mjs
   ```

输出示例：

```
=== 只读探测 ===
[lastVideoId] HTTP 200  code=0 请求成功
[queryCourse] HTTP 200  code=0 请求成功
[videolist]  HTTP 200  code=0 请求成功
[readBefore] HTTP 200  code=0 请求成功

=== 课程结构（7 章）===
绪言
    写作与沟通的意义    videoId=54843191  lessonId=1001430326  6min
...
总计 31 个视频节点，已完成 0 个，剩余 31 个
```

## 代码结构

| 文件 | 作用 |
|---|---|
| `crypto.mjs` | AES 加解密、`ev` 编解码、校内课 MD5 签名、观看点位生成器 |
| `client.mjs` | 请求封装（`secretStr` + `dateFormate`），只读接口方法 |
| `run.mjs` | 读 cookie → 四个只读接口 → 打印课程树 |

## 待做（尚未实现，也尚未验证）

- 提交进度：`learning/saveDatabaseIntervalTimeV2`、`saveCacheIntervalTime`
- 弹题：`popupAnswer/loadVideoPointerInfo`、`lessonPopupExam`、`saveLessonPopupExamSaveAnswer`
- 登录：二维码流程（`passport.zhihuishu.com/qrCodeLogin/*`），账号密码登录已失效

进度上报的模型是「观看点位」而不是「看到第几秒」：

```js
// 每 2 秒采一点，值 = floor(秒/5) + 2
new WatchPoint().add(600).toString()
```

## 注意

`cookie.json` 和抓包文件已在 `.gitignore` 里，不要提交。cookie 等同于登录态，泄露即账号被接管。
