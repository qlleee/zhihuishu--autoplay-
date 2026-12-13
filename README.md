# 智慧树 自动连播 / 随堂练习处理
2026.12.13更新，适用于最新智慧树课程页面

一套用于智慧树（Zhihuishu）学习页的浏览器自动化脚本，解决"视频放着放着就停"和"ai弹窗题卡住进度"两类问题。

提供两种形态：

- **Userscript**（推荐）：装 Tampermonkey 即可，跨设备可用，无需任何调试环境
- **CDP 版**：通过 Chrome DevTools Protocol 注入，适合本机长期无人值守

> **使用须知**
> 本项目仅做浏览器页面自动化，不修改平台数据、不代做计分测试。
> 倍速播放属于客户端行为，部分课程存在校验，**建议 rate 控制在 1.0 ~ 1.5**。
> 使用后果由使用者自行承担，请遵守所在学校与平台的规定。

---

## 功能

| 功能 | 说明 |
|---|---|
| 自动续播 | 视频被暂停、被移出前台时自动恢复播放 |
| 倍速锁定 | 强制锁定 `playbackRate`，页面自己改回去也会被拉回来 |
| 静音 | 默认静音，避免多标签互相干扰 |
| 防挂机 | 每 20 秒派发鼠标移动 / 按键事件 |
| 自动答题 | 识别 AI 随堂练习，选题 → 提交 → 关闭面板 |
| 题库优先 | 关键词命中题库则按题库作答，未命中走启发式 |
| 自动切节 | 本节播完自动跳下一节，**可跨章** |
| 计分测试保护 | 识别到计分测试弹窗只告警，绝不代答 |
| 状态角标 | 左下角实时显示进度，点一下即停止 |

---

## 一、Userscript 用法（推荐）

### 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)
   - 桌面端：Chrome / Edge 扩展商店
   - 安卓：Kiwi Browser 或 Edge Canary 装 Tampermonkey
2. 打开 Tampermonkey 面板 → **新建脚本** → 删除模板 → 粘贴 [`userscript/zhihuishu-auto.user.js`](userscript/zhihuishu-auto.user.js) 全文 → `Ctrl+S`
3. 打开任意学习页，例如：
   ```
   https://studywisdomh5.zhihuishu.com/study/index?recruitAndCourseId=xxxxx
   ```
4. 左下角出现角标即生效：

   ```
   08:31/11:34 1.25x ▶ 答3 | next:4.3 团队沟通
   ```

### 停止

- 点左下角角标
- 或控制台执行 `window.__zhs.stop()`

### 换成 CDP / 控制台临时运行

不想装油猴时，可在 DevTools 的 **Sources → Snippets** 里新建片段粘贴同一份代码直接运行（注意：这种方式刷新页面后需重新运行）。

---

## 二、CDP 版用法（本机长期无人值守）（可直接把链接喂给agent操作）

依赖一个带调试端口的 Chromium 实例。

```powershell
# 1. 启动带调试端口的浏览器
.\cdp\launch.ps1 -Port 9222 -Profile "$env:TEMP\zhs-profile"

# 2. 手动登录一次智慧树，进入学习页

# 3. 启动调度器（会自动读取托管浏览器的端口）
node cdp\runner.mjs
```

- `cdp/guard.js` —— 注入到页面内的守护逻辑（播放 / 答题 / 切节）
- `cdp/runner.mjs` —— 外部调度器，用真实鼠标事件兜底（可选）
- `cdp/cdp.mjs` —— 极简 CDP 客户端（无第三方依赖）

> `guard.js` 已自包含全部逻辑，页面内即可独立运行；`runner.mjs` 仅在需要真实鼠标事件时启用。

---

## 配置

脚本顶部 `CFG`：

```js
const CFG = {
  rate: 1.25,        // 倍速，建议 1.0 ~ 1.5
  mute: true,        // 静音播放
  idleMs: 20000,     // 模拟鼠标活动间隔
  tickMs: 2000,      // 主循环间隔
  maxSubmit: 3,      // 同一题最多提交次数（防死循环）
  quizWaitMs: 8000,  // 弹窗后等待渲染稳定的时间
};
```

---

## 题库

命中题库优先于启发式作答。`q` 为题干中的一段文字（**包含即命中**，多条命中取最长的关键词，避免短词误伤）：

```js
const BANK = [
  { q: '申论作文标题特点',       a: 'ACD' },
  { q: '求职信属于职业文书',     a: ['A'] },
];
```

`a` 支持 `"ACD"` 字符串或 `["A","C","D"]` 数组。

### 未命中时的启发式规则

| 题型 | 规则 |
|---|---|
| 多选题 | 全选不含否定词的选项 |
| 单选题 / 判断题 | 取第一个不含否定词的选项 |

否定词表：`不是 / 不属于 / 不正确 / 错误 / 除外 / 不包括 / 不符合`

> 判断题两个选项是「正确 / 错误」，都不含否定词，因此**一律选「正确」**。随堂练习不计成绩，不影响进度；需要准确请补题库。

---

## 版本适配

站点改版会导致选择器失效。装完先在控制台自检：

```js
['.child-info.current', '.child-main', '.ai-test-question-wrapper',
 '.submit-btn .submits', '.close-box svg']
  .map(s => [s, !!document.querySelector(s)]);
```

全部为 `true` 才算适配。详见 [docs/selectors.md](docs/selectors.md)。

---

## 常见问题

**角标不出现**
地址是否匹配 `studywisdomh5.zhihuishu.com`；油猴里确认脚本已启用、`@match` 命中。

**只选题不提交**
`.submit-btn .submits` 选择器失效。真正接收点击的是**内层 span**，不是 `.submit-btn` 本身。

**答完面板不消失**
`.close-box svg` 失效。真正接收点击的是里面的 **SVG 图标**，不是 `.close-box`。

**切节跳到官网首页**
误点了 `.child-info`。必须点 `.child-main`。

**一直卡在「⚠️需人工」**
同一题提交 3 次仍未通过，已被限流保护。手动作答后会自动恢复。

**画中画 / 小窗不生效**
脚本只处理顶层文档；视频被移入 PiP 或跨域 iframe 时探测不到。

---

## 目录结构

```
.
├── README.md
├── LICENSE
├── userscript/
│   └── zhihuishu-auto.user.js   # 主脚本（油猴可直接装）
├── cdp/
│   ├── guard.js                 # 注入页面的守护逻辑
│   ├── runner.mjs               # 外部调度器（可选）
│   ├── cdp.mjs                  # 极简 CDP 客户端
│   ├── launch.ps1               # 启动带调试端口的浏览器
│   └── answerBank.json          # 题库
└── docs/
    └── selectors.md             # 选择器对照与自查方法
```

---

## License

[MIT](LICENSE)
