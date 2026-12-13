# 选择器对照与自查

站点改版后脚本最容易失效的地方就是选择器。本文记录每个选择器的作用、为什么是它，以及失效后怎么定位。

## 对照表

| 用途 | 选择器 | 说明 |
|---|---|---|
| 视频 | `video` （取面积最大者） | 页面存在 0×0 的占位 video，必须按 `getBoundingClientRect()` 面积筛选，不能取第一个 |
| 当前章节 | `.child-info.current` | `.cur` 类**每个**章节都有，只有 `.current` 是唯一标记；误用 `.cur` 会一直定位到第一节 |
| 章节容器 | `.child` | 文档顺序排列，跨章切节依赖这个顺序 |
| 切节点击点 | `.child-main` | 点 `.child-info` 会跳转到官网首页，必须点 `.child-main` |
| 有视频判定 | `.child-info` 的 class 含 `hasvideo` | 目录里混有「测试」节点，没有视频 |
| 答题面板 | `.ai-test-question-wrapper` | 另兼容 `[class*="test-question"]`、`[class*="question-wrap"]` |
| 选项 | `.option` | 单个选项容器 |
| 选中态 | `.class-question-select` 上的 `isSelect` | 不是 `active` / `selected`；这个类名容易被猜错 |
| 选项字母 | `.class-question-select` 的文本 | 取首字母 A/B/C/D |
| 提交按钮 | `.submit-btn .submits` | **内层 span 才是接收点击的节点**，点 `.submit-btn` 无反应 |
| 关闭面板 | `.close-box svg` | **SVG 图标才接收点击**，点 `.close-box` 无反应 |
| 弹窗遮罩 | `.el-overlay-dialog` | 公众号绑定提醒，用「下次再说」关掉 |

## 自查片段

在控制台运行，全部 `true` 才算适配：

```js
['.child-info.current', '.child-main', '.ai-test-question-wrapper',
 '.submit-btn .submits', '.close-box svg']
  .map(s => [s, !!document.querySelector(s)]);
```

答题相关选择器只在弹窗出现时才有元素，所以需要**趁着弹窗在的时候**跑：

```js
(() => {
  const b = document.querySelector('.ai-test-question-wrapper');
  if (!b) return '当前没有弹窗，等题目出现再跑';
  return [...b.querySelectorAll('.option')].map(el => ({
    文本: (el.innerText || '').replace(/\s+/g, ''),
    选中: String(el.querySelector('.class-question-select')?.className || '').includes('isSelect'),
  }));
})();
```

## 排查方法

1. **别靠猜，点完立刻回读状态**
   每次点击后检查 `isSelect` 是否变化、面板是否消失。点了没反应就说明没打到真正接收点。

2. **找「真正接收点击」的节点**
   把目标元素及其所有子孙逐个 `dispatchEvent`，看哪一下让状态变了：

   ```js
   const el = document.querySelector('.submit-btn');
   for (const n of [el, ...el.querySelectorAll('*')]) {
     n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
     if (/已提交/.test(document.querySelector('.ai-test-question-wrapper')?.innerText || '')) {
       console.log('命中节点:', n.tagName, n.className);
       break;
     }
   }
   ```

3. **区分合成事件与真实事件**
   本项目全部使用合成事件（`dispatchEvent`），因为在纯页面环境里拿不到 CDP。
   若某个按钮对合成事件无反应，优先怀疑「接收点在子元素」，而不是「需要真实事件」。

## 已知差异

- 视频被移入画中画（PiP）后，页面内探测不到
- 学习页若被放进跨域 iframe，脚本无法访问其文档（故脚本只在顶层运行）
- 移动端 H5 与桌面端结构一致，但小屏下 `.child` 列表可能被折叠，切节逻辑不受影响（不依赖坐标）
