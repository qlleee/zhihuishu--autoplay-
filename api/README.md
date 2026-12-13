# 接口层

直接调用智慧树后端接口，不经过浏览器页面。

> 不想折腾命令行和调试端口？用油猴脚本 [`userscript/zhs-suite.user.js`](../userscript/zhs-suite.user.js) 就够了，播放和掌握度都有。这份文档是给需要批量跑或想改接口的人看的。

模块划分：

| 模块 | 是否会写数据 | 说明 |
|---|---|---|
| `run.mjs` / `progress.mjs` | ❌ 只读 | 课程树、逐节完成度 |
| `watch.mjs` | ❌ 只读（播放由页面完成） | 无人值守播放，进度由播放器自己上报 |
| `mastery.mjs` | ⚠️ **会写** | 知识点掌握度练习，会提交答案并改写掌握度 |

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

## 知识点掌握度（`mastery.mjs`，会写数据）

课程总得分里的「知识点掌握度」占 20 分。它是**独立于单元测试的第二套题**：每个知识点 5 道客观题，答完即出掌握度。

### 入口

掌握度页（`/study/mastery?recruitAndCourseId=<hex>`）里，知识点是一个个 `.item-box`，**鼠标悬停**才浮出卡片，「提升掌握度 ↗」按钮就在卡片里。柱钮是纯 JS button（没有 href），点击后跳到：

```
https://studywisdomh5.zhihuishu.com/exam?name=<知识点>&knowledgeId=<id>&idStr=<kgSecretStr>
```

### 四个接口（网关是 `aistudy.zhihuishu.com`，不是 studywisdomh5）

| 接口 | 方法 | 说明 |
|---|---|---|
| `/gateway/t/v1/exam/start` | GET，video 密钥 | 抽题。明文 `{"courseId","recruitId","knowledeId"}`，**每次调用随机抽 5 道** |
| `/gateway/t/v1/exam/submit` | POST | **明文 JSON，不加密**，见下方报文 |
| `/gateway/t/v1/exam/getErrorQuestionRecommend` | GET | 返回一道错题，**选项级 `isCorrect`（1=正确，2=错误）**，等于答案键 |
| `/gateway/t/v1/exam/getAnswerMasteryInfo` | GET | 返回 `{questionNum, correctNum, rate, upgradedRate}` |

提交报文：

```json
{
  "recruitId": 450413,
  "examId": 336871705,
  "knowledgeId": "<knowledgeId>",
  "answerVos": [
    { "questionId": 1017337872, "answer": "563923219" },
    { "questionId": 1017337989, "answer": "563923556,563923557,563923558,563923559" }
  ]
}
```

多选题的 `answer` 是**逗号连接的选项 id 字符串**。

### 掌握度是覆盖式的

**掌握度 = 最近一次的正确率，不取历史最高。** 实测同一知识点：

| 尝试 | 结果 | 掌握度 |
|---|---|---|
| 初始 | — | 80% |
| 第 1 次 | 1/5 | 20%（-60%） |
| 第 2 次 | 0/5 | 0%（-20%） |

盲答只会把分数刷低。脚本的收敛逻辑就是为此设计的：**只有算准了才提交。**

### 收敛策略

题目随机抽取，一轮答不全，所以多轮逼近：

1. `start` 抽题
2. 用「规则表 + 已积累的答案键」作答，键里没有的先空着
3. `submit` → `getAnswerMasteryInfo` 看 rate
4. 未到 100%：反复调 `getErrorQuestionRecommend`（每次返回一道错题）把正确选项灌进 `_answerkey.json`
5. 回到第 1 步

实测每个知识点 **2~4 轮**收敛，答案键跨知识点复用，越跑越快（本次 34 个点把键从 0 涨到 297 条）。

### 规则表（已实测验证）

| 题干特征 | 正确答案 |
|---|---|
| 自我介绍的第一原则 | 真实性 |
| 素质冰山模型 | 对 |
| 从外核来看，面试是考试的一种 | 对 |
| 面谈时应避免 | 全选（时间过长 / 枝节 / 隐瞒目的 / 一言堂） |
| 自我介绍的真实性主要包括 | 全选（内容真实 / 与简历一致 / 用数据说话 / 用事实说话） |
| 按标准化程度分类 | 结构化 / 非结构化 / 半结构化（**不含**无领导小组讨论） |

### 三个坑

| 坑 | 现象 | 解法 |
|---|---|---|
| UI 多选点击覆盖 | 勾 3 个选项，DOM 上都是 `checked=true`，提交只带最后一个 id | 别用 UI，直接 POST 明文 JSON |
| 悬停浮层消失 | 鼠标移到按钮上 popover 就关掉，坐标点击打空 | 用 JS `el.click()` 触发 |
| 网关 host 混用 | 自己拼的加密请求返回 SPA 外壳 HTML | 知识点接口全在 `aistudy.zhihuishu.com` |

### 用法

```bash
node api/mastery.mjs --list                    # 列出所有遗漏知识点
node api/mastery.mjs "面试"                     # 跑单个（按名字模糊匹配）
node api/mastery.mjs --all                     # 全部遗漏点
node api/mastery.mjs --all --max-points 5      # 只跑前 5 个
```

前提：本机浏览器开着调试端口（读 `browser.json` 的 `port`），且有一个 `studywisdomh5.zhihuishu.com` 标签页处于登录态。脚本自己会导航到掌握度页。

输出：

```
[1/32] 商务谈判的沟通技巧
  knowledgeId=5DWKe0jLbeiv5vAb kg=0855b7b6b6…
  第 1 轮: 0/5 = 0%  空答 5
    答案键 12 → 17（+5）
  第 2 轮: 5/5 = 100%  空答 0
  → 100% 达成
```

实测结果：34 个遗漏点全部 100%，课程「知识点掌握度」由 0/20 变为 **20/20（100%）**，总得分 15 → 45。

---

## 无人值守播放（`watch.mjs`）

播放器页面在 `wisdom-mooc.zhihuishu.com/study/index`，逐节点开小节、`playbackRate=1.25`、静音，播完自动下一节。

```bash
node api/watch.mjs --list                     # 列小节
node api/watch.mjs --all                      # 全部
node api/watch.mjs "4.1 面试,4.2 面试"        # 按名字过滤
```

三个必须处理的细节（都是实际踩出来的）：

| 问题 | 后果 | 处理 |
|---|---|---|
| 点完小节后章节大纲重渲染 | 缓存的坐标/名字全失效，后续全「找不到小节」 | 每次点击前重新按文本查元素，带重试 |
| 等 `<video>` 只等 5 秒 | 播放器没初始化就判失败 | 轮询到 `duration > 0`，上限 45 秒 |
| 点击后整页可能跳走 | 后续节点全丢 | 每轮先断言 URL 与 `.item-box` 数量，否则导航回来 |

另外：学习页标签会被平台回收，脚本启动时如果找不到就自己用 `/json/new`（PUT）开一个。**不要和其他自动化并发跑**——实测并发时学习页标签会被回收，进程静默退出。

---

## 用法（只读探测：`run.mjs` / `progress.mjs`）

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
| `progress.mjs` | 按 `queryStuyInfo` 算逐节覆盖率，列出未满小节 |
| `watch.mjs` | 无人值守播放：逐个点开小节、锁 1.25x 静音、播完切下一个 |
| `mastery.mjs` | 知识点掌握度：抽题 → 作答 → 提交 → 收敛到 100% |
| `_answerkey.json` | 运行产物：已积累的答案键（`questionId → 正确选项 id`），不入库 |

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
