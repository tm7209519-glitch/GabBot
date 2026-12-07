# OpenMausBot 面板工具 UI 手册

> **所有新页面、重构和 UI 修改必须遵循本手册。AI 开发工具在写界面代码前先读这里。**
> 目标不是让每个工具拥有独立皮肤，而是让它们看起来像 OpenMausBot 原本就有的一部分。
> 本手册依据 OpenMausBot `DESIGN.md`、主题 token、按钮样式、Settings 组件和 Select 实现整理；原文中的个别旧实现与现行规范冲突时，以本手册为准。

## 1. 设计原则

1. **安静优先。** 静止页面不闪烁、不循环跳动、不用装饰争夺注意力。只有需要处理的状态才突出。
2. **同一产品。** 使用本手册的 token、尺寸、结构和组件类。一次性的配色、按钮、卡片样式都视为缺陷。
3. **内容优先于装饰。** 先建立清晰的信息层级，再考虑边框与背景。能用间距分组就不加分割线，能用文字层级解决就不加颜色。
4. **名称代替解释。** 按钮写「开始诊断」「保存设置」，不写「确定」「提交」。控件需要长说明才能理解时，先改标签或结构。
5. **所有状态都要设计。** 默认、hover、focus、按下、disabled、加载、空、错误、成功、长文本、窄面板、触屏、深色、浅色都不能遗漏。
6. **工具只拥有自己的内容区。** OpenMausBot 已提供面板 tab、面板宽度和全屏入口；工具内部不要再画一套窗口标题栏、全屏按钮或应用级侧边栏。

## 2. 页面骨架与导航

### 2.1 默认页面骨架

```tsx
<main className="pt-page">
  <header className="pt-page-header">
    <div className="pt-page-heading">
      <h1>内容诊断</h1>
      <p>检查网站在 AI 搜索中的可见性。</p>
    </div>
    <button className="ui-button ui-button-primary" type="button">开始诊断</button>
  </header>
  <div className="pt-page-body">
    {/* 页面内容 */}
  </div>
</main>
```

- 页面只有一个 `h1`，17px / 24px / 600。页面是独立复杂工具、确有更高层级时才用 20px。
- 标题与唯一主操作同一行；窄于 480px 时上下排列。
- 页面外边距：常规 `24px`，面板宽度低于 640px 为 `16px`，低于 400px 为 `12px`。
- 内容区段间距 `24px`；同一区段内部间距 `8px` 或 `16px`。
- 页面背景 `var(--color-app)`，正文 `var(--color-ink)`。不要用渐变背景、装饰性光斑或整页品牌色。

### 2.2 工具内部导航

**少量并列视图：分段控件。** 适合 2–5 个同层级视图，如「概览 / 问题 / 历史」。

```tsx
<div className="pt-segmented" role="tablist" aria-label="诊断视图">
  <button role="tab" aria-selected="true" type="button">概览</button>
  <button role="tab" aria-selected="false" type="button">问题</button>
  <button role="tab" aria-selected="false" type="button">历史</button>
</div>
```

- 使用 `role="tablist"`、`role="tab"`、`aria-selected`；与内容区通过 `aria-controls` / `aria-labelledby` 关联。
- 左右键切换，Tab 只落在当前项。窄面板允许横向滚动，不换行挤压。
- 不制作第二套与宿主面板 tab 竞争的面包屑、窗口栏或全局导航。

**流程步骤：步骤条。** 只在有明确先后依赖时使用，如「输入网址 → 分析 → 报告」。仅展示当前、已完成、未完成，不添加伪进度。

**层级设置：分组行。** 设置页用标题 + 分组行，不额外增加左侧导航。内容确实超过一屏且视图很多时，允许页面内二级侧栏，但宽度 160–200px、窄屏折叠成分段控件。

## 3. 布局

### 3.1 4px 网格

只允许基于 4px 的间距：`4, 8, 12, 16, 20, 24, 32, 40, 48`。

| 场景 | 间距 |
|---|---|
| 图标与文字 | 6–8px |
| 标题与辅助说明 | 4px |
| 标签与输入框 | 6–8px |
| 同组按钮 | 8px |
| 卡片内部 padding | 16px；宽松页面可 20px |
| 表单字段之间 | 16px |
| 独立内容区段 | 24px |
| 页面标题与正文 | 16–24px |

### 3.2 对齐与宽度

- 同一表面的内容共享同一起止边。标签、输入框、表格与操作按钮不要各自随意缩进。
- 表单正文最大宽度 `720px`；长文阅读最大宽度 `704px`；数据表格可以占满可用宽度。
- 双栏仅在内容可独立扫描且宽度足够时使用；低于 720px 改为单栏。
- 设置行采用「左侧标题与说明，右侧控件」；控件不超过 240px，低于 480px 时下移一行并占满宽度。
- 数值指标可用自适应网格，单项最小宽度建议 120–144px。不要为摆成卡片阵而拆碎一个逻辑模块。
- 用 `min-width: 0` 处理 flex/grid 子项溢出。标题和列表行单行省略；完整内容可从 `title` 或详情页获取。正文自然换行。
- 长 URL、token、无空格文本使用 `overflow-wrap: anywhere`；代码与表格用局部横向滚动，不撑破面板。

## 4. 色彩与主题

### 4.1 强制使用 token

```css
/* React 工具默认引入 ./ui-tokens.css；iframe 工具把同样文件引入自己的 Web UI。 */
color: var(--color-ink);
background: var(--color-panel);
border-color: var(--color-hairline);
```

| 用途 | token |
|---|---|
| 页面底色 | `--color-app` |
| 工具主表面 | `--color-panel` |
| 卡片、菜单、弹窗 | `--color-card` / `--color-menu` |
| 选中、悬浮表面 | `--color-raised` / `--color-raised-hover` |
| 输入框、搜索框 | `--color-inset` |
| 次要按钮与控件 | `--color-control` |
| 主文字 / 辅助文字 / 提示文字 | `--color-ink` / `--color-ink-secondary` / `--color-ink-tertiary` |
| 边框 / 面板交界 | `--color-hairline` / `--color-edge` |
| 强调、选中、链接 | `--color-accent` / `--color-accent-text` |
| 强调底色上的文字 | `--color-accent-ink` |
| 键盘焦点 | `--color-focus` |
| 成功 / 警告 / 错误 | `--color-success` / `--color-warning` / `--color-danger` |
| 状态底色上的文字 | `--color-success-ink` / `--color-warning-ink` / `--color-danger-ink` |

### 4.2 配色规则

- 业务 CSS 不写 hex、rgb、hsl、命名色，也不写 `bg-white`、`text-gray-500` 等固定色。颜色只能在集中维护的主题 token 文件中出现。
- 用三级 ink 建立层级，不再通过低透明度制造第四级正文。
- 强调色只用于链接、焦点、关键选中状态。一个视图最多一个主操作。
- Midnight 和 Daylight 的主按钮是中性 ink 填充，不是品牌蓝或紫色。
- 成功、警告、危险只表达状态或操作性质，不作装饰。
- 助手身份色只属于助手头像和标记，不用于普通工具按钮或图表。
- 图表颜色必须能同时用于深色和浅色，并且不能仅靠颜色区分数据；补充标签、形状或线型。

### 4.3 默认皮肤

`ui-tokens.css` 内置 Midnight 深色与 Daylight 浅色，以及宿主已有皮肤名称的适配。根元素用 `data-skin="midnight"` / `"daylight"` 切换。

- React 型工具：在入口引入 `./ui-tokens.css`，并在组件最外层使用 `pt-page`。主应用提供宿主 token 时会沿用宿主值；独立预览使用随包 token。
- iframe 型工具：把同一个文件放在自己的公共样式目录，并在业务样式前加载。不要为业务再写另一套品牌主题。
- 字体优先使用宿主已有的 Geist；不联网下载字体。没有 Geist 时回退系统字体。

## 5. 字体与文字

### 5.1 字阶

| 用途 | 大小 / 行高 | 字重 | 颜色 |
|---|---|---|---|
| 页面或弹窗主标题 | 17 / 24px；仅复杂独立页面可 20 / 28px | 600 | ink |
| 区段标题 | 13 / 18px | 500 | ink |
| 设置行标题、列表名称 | 14 / 20px | 500 | ink |
| 表单标签、正文 | 13 / 18px | 415 | ink |
| 辅助说明 | 13 / 18px | 415 | ink-secondary |
| 提示、时间戳、元信息 | 12 / 16px | 415；时间戳可 500 | ink-tertiary |
| 极短标签、快捷键 | 11 / 16px | 415–500 | ink-secondary / tertiary |
| 长文正文 | 15 / 22px | 415 | ink |
| 代码、路径、ID | 继承大小或 0.93em | 415 | ink-secondary |

- 普通字重 `415`（`var(--font-weight-normal)`），名称/标签 `500`，标题 `600`。不用 700。
- UI 字距 `var(--tracking-ui)`；17px 及以上标题 `-0.01em`；代码不加字距。
- 不使用全大写英文标签，不使用营销口号。
- 按钮文字由按钮类统一设置，不额外覆盖字号和字重。
- 变化中的数字使用 `font-variant-numeric: tabular-nums`，避免宽度抖动。
- 用户正文、URL、AI 输出用 `dir="auto"`，适配中英文和 RTL。

## 6. 圆角、边框与阴影

| 元素 | 圆角 |
|---|---|
| 主/次按钮、chip、pill | 全圆角 |
| 菜单行 | 6px，对应 `--radius-md` |
| 输入框、下拉、普通控件 | 8px，对应 `--radius-lg` |
| 卡片、菜单、浮层 | 12px，对应 `--radius-xl` |
| 弹窗 | 14px |
| 页面与窗格 | 0 |

- 不发明 10px、14px 卡片等中间值；嵌套元素圆角必须小于容器。
- 页面内卡片是平的：1px hairline 边框**或**浅 tint，二者择一；不加阴影。
- 只有菜单、popover、dialog 和确实悬浮的控件使用阴影。
- 分割线只用于间距仍不足以区分的组；标题正下方不放分割线。
- 禁止卡片套卡片。卡片内需要分段时，用区段标题、间距或一条细分隔线。

## 7. 图标

- 只使用 `lucide-react`，不引入第二套图标库，不用 emoji 充当操作图标，不手绘已有图标。
- 菜单、工具栏、32px 按钮：16px；12–13px 文本旁：14px；展开箭头：12px。
- 默认 strokeWidth 1.9，不在调用处随意改粗。
- 图标不加彩色方形/圆形底座，不使用彩色图标墙。
- 装饰图标加 `aria-hidden="true"`；纯图标按钮必须有 `aria-label`，含义不直观时加 `title`。
- 同一个图标只表达一个固定含义。危险操作使用 trash 等明确图标，不能靠红色代替名称。

## 8. 按钮与操作

### 8.1 类型和尺寸

```tsx
<button className="ui-button ui-button-primary" type="button">开始诊断</button>
<button className="ui-button" type="button">导出报告</button>
<button className="ui-button ui-button-md" type="button">刷新</button>
<button className="ui-icon-button" type="button" aria-label="更多操作" title="更多操作">
  <MoreHorizontal size={16} aria-hidden="true" />
</button>
<button className="ui-button ui-button-danger" type="button">删除记录</button>
```

| 类 | 用途 | 高度 |
|---|---|---|
| `ui-button` | 默认次操作 | 32px |
| `ui-button-md` | 密集列表、行内操作 | 28px |
| `ui-button-sm` | 极密集工具条，谨慎使用 | 24px |
| `ui-button-lg` | 页面主要设置区 | 36px |
| `ui-button-primary` | 当前视图唯一主操作 | 跟随尺寸 |
| `ui-icon-button` | 熟悉的纯图标操作 | 32×32px |
| `ui-pill` | 可点击筛选或会话 chip | 28px |
| `ui-chip` | 静态状态、计数或短标签 | 22px |

- 主操作放页面标题右侧或表单底部右侧；次操作与其保持 8px。
- 不在每张卡片放同一种强调主按钮；每屏一个视觉主操作。
- 危险操作必须写清对象，如「删除任务」。删除确认默认焦点在取消。
- 禁用状态要保留布局；原因不明显时给出原因，而不是只让按钮变灰。
- 触屏点击目标扩展到 40–44px。

### 8.2 状态

按钮必须具备 default、hover、focus-visible、pressed、disabled。按下只允许 98% 的轻微缩放，50ms；颜色过渡 120ms；减少动态效果时全部取消。

加载中的按钮保持原宽度，可显示 `诊断中…`。请求超过 300ms 才显示 spinner；不得连续创建重复任务。

## 9. 表单

### 9.1 基本结构

```tsx
<form className="pt-form">
  <div className="pt-field">
    <label htmlFor="site-url">网站地址</label>
    <input id="site-url" className="pt-input" type="url" required
      placeholder="https://example.com" aria-describedby="site-url-help" />
    <p id="site-url-help" className="pt-hint">输入需要分析的公开页面。</p>
  </div>
  <div className="pt-field">
    <label htmlFor="scope">诊断范围</label>
    <select id="scope" className="pt-select">…</select>
  </div>
  <div className="pt-form-actions">
    <span role="status">已完成检查</span>
    <button className="ui-button ui-button-primary" type="submit">开始诊断</button>
  </div>
</form>
```

- 每个字段都有可见 `<label>` 或明确 `aria-label`；placeholder 不能替代标签。
- 输入框默认 36px 高、8px 圆角、12px 水平 padding、13px 文字；多行 textarea 最小高 96px。
- 标签 13px / 500，说明 12px / 16px / ink-tertiary。
- 必填用标签或说明表达，不只用红色星号。
- 错误显示在对应字段下，`role="alert"`，写清如何修复；保留用户已填写内容。
- 表单主操作右对齐，状态信息在左侧；窄屏按钮可占满宽度。
- 不使用浏览器 alert 作为表单错误。
- 下拉使用 `.pt-select`，保留键盘、原生移动端与可访问性，并统一箭头、底色、选项色。复杂搜索选择器才使用自定义 listbox。
- 标签、输入和错误说明要关联；Enter 提交行为明确，textarea 中 Enter 不换行提交。

### 9.2 开关、复选、单选、分段

- 二元即时设置用 switch：`role="switch"`、`aria-checked`，默认 44×24px，附带文字标签。
- 多选列表用原生 checkbox 配合统一样式；单选组用 `fieldset` + `legend`。
- 2–5 个互斥且立即改变视图的选项使用 `.pt-segmented`；改变配置但不立即生效时用 radio。
- 不用 switch 表达「需要点击保存后才执行」的危险操作。

## 10. 卡片、列表与设置行

```tsx
<section className="pt-section" aria-labelledby="overview-title">
  <div className="pt-section-header">
    <h2 id="overview-title">诊断概览</h2>
    <button className="ui-button ui-button-md" type="button">刷新</button>
  </div>
  <div className="pt-card">…</div>
</section>
```

- 区段标题与操作共享 28px 行，下面与卡片相隔 8px。
- 卡片 padding 16px，圆角 12px。卡片内子区段不再次变成卡片。
- 设置行最小高 44px、左右 16px、上下 12px，文字区可换行，控件靠右。
- 可点击整行用 `<button>`，有 hover、focus、右侧 chevron；不要在行内嵌套另一个按钮。
- 行的主要文字与操作垂直居中；多行说明时控件相对整个文本块居中。
- 工具主列表采用统一行，不改成风格各异的磁贴/仪表盘卡片墙。

## 11. 表格与数据展示

- 表格使用 `.pt-table-wrap` 提供局部横向滚动，表头用 12px / 500 / ink-secondary。
- 单元格左右 12px、上下 10–12px，行分隔 1px hairline；数字右对齐、文本左对齐。
- 长内容优先换行或省略并打开详情，不把整个页面撑宽。
- 排序按钮写明 `aria-sort`；行内操作用 `ui-button-md` 或 `ui-icon-button`。
- 大数据使用分页、增量加载或虚拟列表；加载时空出稳定区域，避免页面跳动。
- 空表格在表格位置显示一行「还没有诊断记录」与一个明确动作。
- 指标不是默认使用四张彩色卡片；用紧凑数值行或统一指标组，数值 20px / 600 / tabular-nums，标签 12px。
- 图表必须有可读标题、单位和文本摘要。加载失败时提供数据表或重试，不留空白画布。

## 12. 弹窗、菜单与提示

### 12.1 弹窗结构

```tsx
<div className="ui-scrim" onMouseDown={(event) => {
  if (event.target === event.currentTarget) close();
}}>
  <section className="ui-modal" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
    <header className="pt-dialog-header"><h2 id="dialog-title">重命名任务</h2></header>
    <div className="ui-modal-divider" />
    <div className="pt-dialog-body">…</div>
    <div className="ui-modal-divider" />
    <footer className="pt-dialog-footer">
      <button className="ui-button" type="button">取消</button>
      <button className="ui-button ui-button-primary" type="button">保存</button>
    </footer>
  </section>
</div>
```

- 只有一个 fixed scrim；不要再放第二层 fixed backdrop 覆盖按钮。
- 宽度常规 440px，复杂表单最大 640px，距离视口边缘至少 16px。
- 头部/正文 padding 20px，底部操作 12px 20px；主操作在右。
- 实现焦点圈定、Escape 关闭、关闭后焦点回退。React 独立工具若不能复用宿主 hook，必须实现同等行为。
- 不使用浏览器 `confirm()` 代替产品弹窗。能撤销的操作优先提供 Undo，不打断流程。

### 12.2 菜单与消息

- 菜单宽度按内容 180–280px，圆角 12px，行高 30px、字号 14px，图标 16px。
- 菜单行 hover/focus 用 `--color-menu-hover`；危险项只在文字上使用 danger。
- 操作结果就近显示，并使用 `role="status"` / `aria-live="polite"`；不要为每次保存弹 toast。
- 错误就近展示，并提供「重试」等下一步；不要只显示错误码。
- tooltip 只补充名称，不承载完成操作所必需的信息。

## 13. 图片与媒体

- 内容图片必须 `max-width: 100%; height: auto`，保持比例；缩略图使用固定比例容器 + `object-fit: cover`。
- 头像、图标、缩略图不使用彩色渐变占位；空图片用普通 ink tint 和 Lucide `Image` 图标。
- 所有内容图片有准确 `alt`；纯装饰图片 `alt=""`。
- 图片加载失败保留稳定尺寸和文本替代；不要造成布局跳动。
- 图片卡片仍遵守卡片圆角、边框和无阴影规则，不添加艺术化滤镜。
- 用户内容中的远程图片默认不自动加载跟踪像素；代理或隐私策略按宿主能力处理。
- 视频与画布限制在工具内容区内，窄屏可缩放，控制条可键盘操作。

## 14. 加载、空、错误与成功

- **加载：** 保留布局；超过 300ms 才显示 spinner。慢任务显示真实阶段，如「正在读取页面…」，不伪造百分比。
- **空：** 一句说明 + 一个动作。例如「还没有诊断记录」+「开始诊断」。不为空状态制作插画。
- **错误：** 说明发生了什么和下一步，如「无法连接诊断服务。启动服务后重试。」重试按钮紧邻错误。
- **成功：** 就地显示简短结果，如「已保存」或「报告已生成」。成功状态不循环发光。
- **离线/服务断开：** 保留已有内容和用户输入，清楚说明自动重连或重试方式。
- **长任务：** 允许取消或离开；避免重复提交、丢失结果或多次扣费。

## 15. 动效

- 动效解释变化，不作装饰。hover/press 120ms，弹窗与菜单约 200ms，面板 240ms；普通动效上限 300ms。
- 缓动使用 `cubic-bezier(0.22, 1, 0.36, 1)`；淡入使用 `ease-out`。
- 弹窗/菜单从约 96% 尺寸轻微放大并淡入，不从 0 缩放，不弹跳。
- 不自动循环动画，除非它代表真实正在运行的状态。
- `prefers-reduced-motion: reduce` 或宿主 `[data-reduced-motion="true"]` 时关闭非必要动效。
- 数字更新、列表刷新不要闪烁；保留现有滚动位置。

## 16. 响应式、触屏与可访问性

- 必测宽度：`360px`、面板约 `420–520px`、`720px`、全屏 `1440×900`。
- 任何宽度下都不能遮挡、裁切主操作或让整页横向溢出。
- 所有操作可仅用键盘完成；Tab 顺序与视觉顺序一致，焦点始终可见。
- hover 才出现的操作，也必须在 focus-within 和触屏下可见。
- 展开控件用 `aria-expanded` 与 `aria-controls`；菜单支持方向键、Home、End、Enter、Escape。
- 弹窗陷阱焦点、Escape 关闭并归还焦点；隐藏内容不能进入 Tab 序列。
- 文本对比度至少 4.5:1，焦点和控件边界至少 3:1。
- 不只依赖颜色传达状态，配文字或图标。
- 使用 `padding-inline`、`margin-inline`、逻辑方向，箭头在 RTL 下翻转。
- 点击目标桌面 24–36px，触屏 40–44px。

## 17. 文案与本地化

- 使用短句和 sentence case；不用感叹号、营销词、未实现功能的「敬请期待」。
- 按钮写实际动作：「连接账号」「导出报告」「删除任务」，不写「是」「好的」「提交」。
- 空、禁用和错误状态用用户能理解的词，不直接暴露 VM、provider、堆栈、HTTP code。
- 进行中的动作用一个字符省略号「…」，如「保存中…」。
- 文案与按钮名称完全一致；提示用户点「历史」时按钮就是「历史」。
- 新字符串集中管理，支持复数、插值、长翻译、日期和数字本地化；不要把拼接后的中文句式硬编码进多个组件。

## 18. 工程落地

### 18.1 文件职责

```text
UI.md                   本手册，所有 UI 修改必读
src/ui-tokens.css       主题 token 与基础组件类（React 工具随包发布）
src/panel.css           当前工具专属布局，只写业务布局，不重复发明按钮/颜色
src/panel.tsx           页面结构，优先使用手册里的类
```

iframe 工具可以把 `ui-tokens.css` 放到自己的公共静态目录，例如：

```html
<link rel="stylesheet" href="/ui-tokens.css">
<link rel="stylesheet" href="/styles.css">
```

### 18.2 React 型工具

`src/panel.tsx` 首先引入：

```tsx
import "./ui-tokens.css";
import "./panel.css";
```

Vite 会把两个输入按顺序合入构建出的 `panel.css`，所以 `manifest.json` 保持：

```json
"styles": ["panel.css"]
```

不要额外引用不存在的 `dist/ui-tokens.css`。最外层用 `<main className="pt-page">`。可继续使用项目已有 CSS Modules 或原子类，但语义和数值必须符合本手册。

### 18.3 禁止事项速查

- 禁止新的品牌主题、渐变按钮、霓虹描边、玻璃拟态卡片。
- 禁止 hex/rgb 业务色、随意字体、700 正文、超大标题。
- 禁止卡片套卡片、页面内卡片阴影、emoji 图标。
- 禁止自创 7px/10px/18px 间距、非标准控件高度。
- 禁止浏览器 `alert()` / `confirm()` 充当正式界面。
- 禁止只实现成功状态或只测宽屏。
- 禁止改动宿主面板 tab、全屏按钮、窗口外壳来适配工具。

## 19. 交付检查清单

- [ ] 已读本手册，`AGENTS.md` 也引用了它。
- [ ] 所有颜色、字体、圆角、间距、图标符合 token 与字阶。
- [ ] 页面只有一个 `h1` 和最多一个主操作。
- [ ] 表单有标签、错误与说明；没有 placeholder 代替标签。
- [ ] 列表、表格、图片、长文本在窄面板不溢出。
- [ ] 默认、hover、focus、pressed、disabled、loading、empty、error、success 全部设计。
- [ ] 键盘、触屏、屏幕阅读器和 reduced-motion 可用。
- [ ] Midnight 与 Daylight 都检查，文字对比度达标。
- [ ] 在 360px、典型窄面板、720px 和全屏下验证。
- [ ] 改动前后截图使用测试数据；动效有短录屏。
- [ ] React 工具已在业务样式前导入 `ui-tokens.css`，并确认构建后的 `panel.css` 包含基线；iframe 工具在业务样式前加载它。
