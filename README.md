# 智慧树 一站式助手

一个 Tampermonkey 脚本，解决智慧树学习页的两件苦差事：**看视频** 和 **刷知识点掌握度**。

装一个脚本，两个功能都在里面：

| 功能 | 在哪个页面 | 你要做什么 |
|---|---|---|
| 自动播完课程视频 | 课程学习页 | 点一下「开始播放」 |
| 把知识点掌握度刷到 100% | 掌握度页 | 点一下「刷全部遗漏点」 |

> 2026.12 实测环境：写作与沟通（杭州师范大学）。平台改版会让脚本失效，下面「踩坑」一节写了怎么排查。

---

## 一、装它

1. 装 [Tampermonkey](https://www.tampermonkey.net/)（Chrome / Edge 扩展商店都能搜到）
2. 点扩展图标 → **添加新脚本** → 清空模板
3. 把 [`userscript/zhs-suite.user.js`](userscript/zhs-suite.user.js) 全文粘进去 → `Ctrl+S`
4. 打开智慧树课程页，右下角出现一个小面板就算成功

面板可以点标题栏折叠，不挡视线。

---

## 二、刷视频

打开课程学习页：

```
https://wisdom-mooc.zhihuishu.com/study/index?recruitAndCourseId=<一串十六进制>
```

右下角面板 → 点 **▶ 开始播放全部小节**。

它会按章节顺序把每个小节点开，1.25 倍速、静音播放，播完自动点下一个，一路到最后一节。中途你可以去干别的，别关这个标签页。

- 想停：点面板上的 **■ 停止**
- 单节最长等 28 分钟，卡住的会跳过继续下一个，不会整批挂掉
- 节与节之间留 20~30 秒空白，别问为什么，问就是别把风控惹毛

**不同课程用的页面不一样，脚本会自动认。** 同一门课可能落在这三个域名上：

| 页面 | 典型课程 | 列表结构 |
|---|---|---|
| `wisdom-mooc.zhihuishu.com/study/index` | 写作与沟通 | `.item-box` |
| `studywisdomh5.zhihuishu.com/study/index` | 劳动教育 | `.child-main` |
| `studyvideoh5.zhihuishu.com/stuStudy` | 老课程 | `.clearfix.video` |

面板会显示它认出来的布局，比如 `布局：旧版（studywisdomh5），134 个小节`。**如果面板显示了「没识别到小节列表」，就是又改版了**，把新结构告诉我。

**为什么只给 1.25 倍速？** 平台对播放速度有校验，倍速过高可能不计时长。1.25 是实测最稳的档位，比 1.0 快 25%，又不容易被抓。

---

## 三、刷知识点掌握度

「知识点掌握度」在课程总分里占 20 分，是独立于单元测试的第二套题：每个知识点抽 5 道客观题，答完立刻出正确率。

### 怎么用

1. 打开掌握度页：

   ```
   https://studywisdomh5.zhihuishu.com/study/mastery?recruitAndCourseId=<同一串十六进制>
   ```

2. 点面板上的 **▶ 刷全部遗漏点（N）**

然后它会自己干活：挑一个遗漏点 → 鼠标悬停弹出卡片 → 点「提升掌握度 ↗」→ 跳进练习页 → 作答提交 → 拿到 100% 后跳回 → 挑下一个。

页面会在掌握度页和练习页之间来回跳几十次，这是正常的。

3. 刷完去成绩分析页确认：

   ```
当前知识点掌握度 100%
   ```


**掌握度是「最近一次」的正确率，不保留历史最好成绩。** 刷到 100% 之后，如果你手动进去答错一道，它会直接掉成 80%、60% 甚至 0%。

所以：脚本跑完之后，**别再点进练习页乱选**。

---

## 四、它凭什么能答对（不是 AI）

脚本里没有模型，也不"理解"题目。它用的是一招很土但很有效的办法：

```
第 1 轮：不会的题直接空着交上去  →  0/5，全错
              ↓
        调平台的「错题推荐」接口
        这个接口会把每道错题的每个选项是对是错，明明白白告诉你
              ↓
第 2 轮：照着抄上去  →  5/5，100%
```

**准确地说，是平台自己的错题接口把答案送出来了，脚本只是把这个过程自动化了。**

脚本里另有一张很小的关键词规则表（6 条，比如"题干含'冰山'就选'对'"），纯粹是给第一轮兜底、少跑一轮用的。真正把分数推上去的是答案键——实测从 0 条攒到 297 条，越跑越快。

答案键存在浏览器 localStorage 里，换个知识点也能复用。

---

## 五、它不会做的事

| 不做 | 原因 |
|---|---|
| 不碰单元测试 / 期末考试 | 那些题在 DOM 里做了字体加密，也没有答案接口可抄，脚本化不划算 |
| 不改课程归属、不改成绩接口 | 只调练习相关的四个接口，其余全是只读 |
| 不隐藏自动化痕迹 | 只保证行为稳定，不做反检测对抗 |

用不用自己判断，后果自负。学校规定和平台协议自己看。

---
---

# 技术部分

下面是想改脚本或者排查问题才需要看的内容。

## 6. 为什么是油猴，而不是命令行脚本

最早这套东西是 Node 脚本（`api/` 目录还留着），靠 CDP 连浏览器操作。能用，但每个用的人都要：

1. 开调试端口启动浏览器
2. 处理登录态、cookie 导出
3. 装 Node，配路径

油猴把这些全省了——浏览器里本来就是登录状态，DOM 直接可读可点，改一行代码就能调。

代价是**跨域**：智慧树的三个产品在不同域名下。

| 域名 | 装了什么 |
|---|---|
| `wisdom-mooc.zhihuishu.com` | 课程学习页（播放器） |
| `studywisdomh5.zhihuishu.com` | 掌握度页、练习页 |
| `aistudy.zhihuishu.com` | 练习接口的网关 |

所以脚本 `@match` 了两个域名，按路径分派：

```js
if (isStudyPage())      bootStudy();     // 播放模块
else if (isExamPage())  bootExam();      // 练习页：跑一轮收敛
else if (isMasteryPage()) bootMastery(); // 掌握度页：收集 + 排队
```

## 7. 模块 V：自动播放

逻辑很短：点小节 → 确认播放器真的换了源 → 锁倍速 → 轮询到结尾 → 下一个。

三套布局靠一张表探测，谁先命中用谁：

```js
const LAYOUTS = [
  { key: 'mooc',   desc: '新版（wisdom-mooc）',     sel: '.item-box' },
  { key: 'h5',     desc: '旧版（studywisdomh5）',   sel: '.child-main' },
  { key: 'legacy', desc: '旧版（studyvideoh5）',    sel: '.clearfix.video' },
];
```

判断「点击生效了」不能只看 `<video>` 存在——旧版播放器是**换源**而不是换元素，所以要比对 `currentSrc` 和 `duration` 有没有变：

```js
const changed = v.currentSrc !== before.src || Math.round(v.duration) !== before.dur;
return (changed || v.currentTime > 3) ? v : null;
```

四个必须处理的点：

| 问题 | 现象 | 处理 |
|---|---|---|
| 点完小节后大纲会重渲染 | 缓存的元素引用全失效，后续全部"找不到小节" | **每次点击前重新查元素**，不缓存 |
| 播放器初始化慢 | 只等 5 秒会误判失败 | 轮询「源变了或时长变了」，上限 45 秒 |
| 倍速被页面改回去 | 锁不住 | 每次轮询都重新赋值 `playbackRate` |
| 切节太快被风控 | 后续点击全部跳首页 | 节间留 20~30 秒随机空白 |

## 7.5 反调试与痕迹控制

站方的反爬有三层，要分开看：

| 层 | 触发条件 | 表现 | 应对 |
|---|---|---|---|
| `debugger` 死循环 | **只有真挂了调试器**（F12 / CDP）才生效 | 页面卡在断点，或强制回首页 | 别开 F12 |
| CSP 拦截内联脚本 | `@grant none` 时油猴用内联 `<script>` 注入 | 页面异常、脚本根本不执行 | 加任意 `@grant` 改走沙箱注入 |
| 全局指纹检测 | 脚本改了 `Function` / `eval` / `XMLHttpRequest.prototype` / `fetch` | 页面行为异常、跳首页 | 一个都别碰 |
| 行为风控 | 高频操作、异常轨迹 | 弹滑块、点击被重定向首页 | 放慢节奏、别并发 |

第一层最容易被误判成"检测到脚本了"。实际上 `debugger` 语句在没有调试器时就是空操作，**它抓的是 DevTools，不是油猴**。早期用 CDP 驱动全部失败，就是这个原因。

第二层是真正的"脚本被阻止执行"：站点 CSP 不允许内联脚本，而 `@grant none` 的油猴正是往页面里塞一个内联 `<script>`。控制台会看到 `Refused to execute inline script because it violates the following Content Security Policy directive`。**跟脚本写了什么无关**，加一个 `@grant` 就能解决：

```js
// @grant        GM_xmlhttpRequest
// @connect      aistudy.zhihuishu.com
```

带 `@grant` 后油猴改用沙箱（content script）注入，不受页面 CSP 约束；跨域请求也走 `GM_xmlhttpRequest`，绕开 CORS。脚本里做了兜底：有 `GM_xmlhttpRequest` 就用它，没有就退回 `fetch`。

**真正会被抓的是第二层。** 1.x 版本为了"反反调试"，替换过 `window.Function` 和 `window.eval`——这恰恰是最典型的自动化指纹，`Function.toString()` 立刻就不是 `[native code]`。同理还有：

| 痕迹 | 为什么危险 |
|---|---|
| `window.Function = …` | `toString()` 露馅，且是脱壳脚本的标配动作 |
| `XMLHttpRequest.prototype.open = …` | 原型被改，一行就能验 |
| `window.fetch = …` | 同上 |
| `window.__XXX` 全局变量 | 枚举 `window` 就能扫到 |
| `#zhs-panel` 之类固定 id | DOM 里直接可见 |

2.0 全部去掉，改成：

| 需求 | 1.x 的做法 | 2.0 的做法 |
|---|---|---|
| 拿 `courseId` / `recruitId` | 挂 fetch/XHR 钩子 | 读 `performance.getEntriesByType('resource')` |
| 反调试 | 替换 `Function` / `eval` | 不处理——不开 F12 本来就不触发 |
| 脚本状态 | `window.__ZHS` | 闭包，什么都不挂 |
| 面板 | 普通 div + id | `attachShadow({ mode: 'closed' })`，页面侧 `shadowRoot` 为 null |

`@run-at` 也从 `document-start` 退回 `document-idle`：不抢在页面脚本前面动全局，看不出先后顺序。

## 8. 模块 M：掌握度刷分

这是全脚本最绕的部分，因为它要**跨页面**完成：掌握度页上点一个点 → 跳到练习页 → 答完 → 跳回来 → 点下一个。

用 `sessionStorage` 存一个队列，两个页面接力：

```
掌握度页                          练习页
─────────                        ─────────
gray 元素 = 遗漏点
  ↓
队列写进 sessionStorage
  ↓
悬停 → 点「提升掌握度」  ──跳转──▶  读 URL 的 knowledgeId / idStr
                                      ↓
                                   抽题 → 作答 → 提交
                                      ↓
                                   读正确率，没到 100% 就补答案键再来
                                      ↓
                 ◀──跳回──────────  100% 了，回到掌握度页
  ↓
队列还有 → 取下一个 → 重复
```

几个容易翻车的细节：

| 坑 | 现象 | 解法 |
|---|---|---|
| 悬停浮层消失 | 鼠标移到按钮上 popover 就关掉，点了个空 | 用 JS `el.click()`，不要模拟真实鼠标轨迹 |
| 浮层异步渲染 | 悬停后立刻查按钮查不到 | 200ms 轮询，最多 25 次 |
| 队列没落盘 | 一导航就丢，回来又从第一个点开始 | 每次取队首后立刻写回 sessionStorage |
| `courseId` 拿不到 | `start` 接口参数缺失直接失败 | **嗅探页面自己的请求**（见下） |

### courseId / recruitId 怎么来

这两个值是接口必填，但页面上不直接暴露。试过反查接口，全部失败：

| 尝试 | 结果 |
|---|---|
| `queryCourse`（相对路径） | 返回 SPA 的 HTML 外壳 |
| `studyservice-api` 网关 | `{"code":-1,"message":"系统发生了不可预期的错误了"}` |
| `aistudy` 网关 | 404 |

最后用最省事也最不扎眼的办法解决：**读 `performance.getEntriesByType('resource')`**。页面加载时会调 `get-base-config?courseId=...&recruitId=...`，URL 会留在资源计时缓冲里，直接翻就行。

```js
for (const e of performance.getEntriesByType('resource')) {
  const c = /courseId=(\d{5,})/.exec(e.name);
  const r = /recruitId=(\d{3,})/.exec(e.name);
  if (c && r) return { courseId: +c[1], recruitId: +r[1] };
}
```

拿到后存 localStorage，之后直接读缓存。

> 早先版本是挂 `fetch` / `XHR` 钩子嗅探的，能work，但那等于在 `XMLHttpRequest.prototype` 上留指纹，是检测器最爱查的地方。换成 `performance` 只读，风险小一个量级。

## 9. 四个接口

网关：`https://aistudy.zhihuishu.com/gateway/t/v1/exam/`

| 接口 | 方法 | 作用 |
|---|---|---|
| `start` | GET | 抽 5 道题。**每次调用都重新随机抽**，同一知识点题池可能不同 |
| `submit` | POST | 交卷。**明文 JSON，不加密** |
| `getErrorQuestionRecommend` | GET | 返回一道错题，带选项级 `isCorrect`（1 对 / 2 错） |
| `getAnswerMasteryInfo` | GET | 返回 `{correctNum, questionNum, rate}` |

`start` 的请求体有个拼写错误是官方的，别改：

```json
{ "courseId": 1000084483, "recruitId": 450413, "knowledeId": "<knowledgeId>" }
```

`submit` 的报文：

```json
{
  "recruitId": 450413,
  "examId": 336871705,
  "knowledgeId": "ya53zM7R8oUw8gAV",
  "answerVos": [
    { "questionId": 1017337872, "answer": "563923219" },
    { "questionId": 1017337989, "answer": "563923556,563923558" }
  ]
}
```

多选题的 `answer` 是**逗号连接的选项 id 字符串**，不是数组。

### 加密

`start` / `getErrorQuestionRecommend` / `getAnswerMasteryInfo` 走 `secretStr`：

```
secretStr = base64(AES-128-CBC(JSON, key, iv))
iv  = 1g3qqdh4jvbskb9x
key = azp53h0kft7qi78q     ← 视频那套密钥，知识点接口也用它
```

浏览器里用 WebCrypto 实现，不需要任何第三方库：

```js
const key = await crypto.subtle.importKey('raw', enc.encode(AES_KEY), 'AES-CBC', false, ['encrypt']);
const buf = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: enc.encode(AES_IV) }, key, enc.encode(JSON.stringify(obj)));
btoa(String.fromCharCode(...new Uint8Array(buf)));
```

注意 AES-CBC 的 PKCS7 填充 WebCrypto 会自动加，手写 Node 版时才需要自己补。

## 10. 收敛算法

```js
for (cycle = 1..8) {
  抽题
  每题：查 localStorage 答案键 → 查不到就查规则表 → 还是没有就空着
  提交
  读掌握度：100% 就结束
  没到 100%：反复调错题接口，把捞到的正确答案写进答案键
}
```

实测分布：

| 情况 | 轮数 |
|---|---|
| 答案键已覆盖 | 1 轮 |
| 新知识点 | 2~3 轮 |
| 题池大 / 多选多 | 最多 8 轮（「沟通的要素」「倾听的定义」跑满过） |

上限 8 轮是防死循环的保护，不是算法需要。

## 11. 踩过的坑

| 坑 | 现象 | 结论 |
|---|---|---|
| UI  clicking 多选会覆盖 | 勾 3 个选项，DOM 上都是 `checked`，提交只带最后一个 | 别用 UI，直接 POST |
| 掌握度是覆盖式的 | 反复盲答把 80% 打回 0% | 只有算准了才提交 |
| 网关 host 混用 | 自己拼的加密请求返回 SPA 外壳 | 知识点接口全在 `aistudy` |
| `@run-at` 太晚 | 钩子装上时页面请求已发完，抓不到 id | 必须 `document-start` |
| 并发跑两个自动化 | 学习页标签会被平台回收，进程静默死掉 | 一次只跑一个 |
| 学习页标签莫名消失 | 脚本报"找不到页面" | 从"我的学堂"进课程会有客户端会话换取，失败就白屏；直接粘学习页地址 |

## 12. 命令行版（`api/`）

`api/` 里是同一套逻辑的 Node 实现，靠 CDP 连浏览器。留着的原因：

- **批量跑更方便**：`node api/mastery.mjs --all` 一条命令跑几十个点
- **能查进度**：`api/progress.mjs` 按接口算每节覆盖率，油猴读不到这些只读接口的加密密钥

| 文件 | 作用 |
|---|---|
| `api/mastery.mjs` | 掌握度刷分（与油猴同一套收敛逻辑） |
| `api/watch.mjs` | 无人值守播放 |
| `api/progress.mjs` | 逐节覆盖率 |
| `api/run.mjs` | 只读探测、打印课程树 |
| `api/README.md` | 接口清单、密钥表、实测数据 |

前提：浏览器开调试端口 + 已登录。详见 [api/README.md](api/README.md)。

## 13. 目录结构

```
.
├── README.md
├── LICENSE
├── userscript/
│   ├── zhs-suite.user.js        # 主脚本（播放 + 掌握度）
│   └── legacy/
│       └── zhihuishu-auto.user.js   # 旧版页面的脚本，已不再维护
├── api/                         # 命令行版
│   ├── crypto.mjs               # AES / ev 混淆 / MD5 签名
│   ├── client.mjs               # 请求封装
│   ├── run.mjs
│   ├── progress.mjs
│   ├── watch.mjs
│   ├── mastery.mjs
│   └── README.md
├── cdp/                         # 更早期的 CDP 注入方案
└── docs/
    └── selectors.md             # 选择器对照
```

## 14. 改坏了怎么办

| 现象 | 检查 |
|---|---|
| 面板不出现 | 地址是否匹配 `@match`；油猴里脚本是否启用 |
| 控制台报 `Refused to execute inline script` | `@grant` 缺失导致被 CSP 拦，确认头部有 `@grant GM_xmlhttpRequest` |
| 面板显示「没识别到小节列表」 | 页面结构又改了，对照上面三套布局表加一条 |
| 点了没反应 | **先确认 F12 没开**，再看控制台有没有 `[ZHS]` 报错 |
| 点小节被弹回首页 | 账号进了行为风控，等十几分钟到几小时，或完成滑块验证 |
| 「拿不到 courseId」 | 先手动打开一次学习页或成绩分析页，让钩子抓到 id |
| 「拿不到 knowledgeId，跳过」 | 悬停浮层没弹出来，页面可能改版了，看 `docs/selectors.md` |
| 一直 0% | 错题接口可能被限流，等几分钟再跑 |

自检一行（F12 里跑，能直接看出布局认没认出来）：

```js
['.item-box', '.child-main', '.clearfix.video'].map(s => s + '=' + document.querySelectorAll(s).length)
```

## License

[MIT](LICENSE)
