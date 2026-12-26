<div align="center">

<p>
  <img src="assets/characters/tiers/deepseek-classic@256.webp" width="76" alt="DeepSeek 鲸鱼娘" />&nbsp;&nbsp;
  <img src="assets/characters/tiers/codex@256.webp" width="76" alt="Codex 龙娘" />&nbsp;&nbsp;
  <img src="assets/characters/tiers/claude@256.webp" width="76" alt="Claude 娘" />&nbsp;&nbsp;
  <img src="assets/characters/tiers/zcode@256.webp" width="76" alt="ZCode 黑狐娘" />&nbsp;&nbsp;
  <img src="assets/characters/tiers/gemini@256.webp" width="76" alt="Gemini 哈基米" />
</p>

# Spectretta

**Windows 下的多模型 AI 编程桌宠与统一额度管家**

名称取自「光谱（Spectrum）」与化学器皿 / 指小词尾「-etta」——像一台留在桌边的小光谱仪，自动识别前台正在使用的 AI 工具与模型，让不同模型娘各显其色；单击即可统览 13 类额度来源的余额、双周期窗口、消耗速率与重置时间。如需跨工具会话转接（Relay）或多 Agent 协作看板（Schlenk），可在设置中按需开启可选扩展。

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D4?style=flat-square&logo=windows11&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-44.x-47848F?style=flat-square&logo=electron&logoColor=9FEAF9)
![Node](https://img.shields.io/badge/Node-%3E%3D22.12-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Version](https://img.shields.io/badge/Version-2.0.50-6E56CF?style=flat-square&logo=github&logoColor=white)
![Tools](https://img.shields.io/badge/Tools-19%20Detected-8A5CF6?style=flat-square)
![Providers](https://img.shields.io/badge/Providers-13%20Sources-0EA5E9?style=flat-square)
![Tests](https://img.shields.io/badge/Tests-1354%20passing-2EA043?style=flat-square&logo=nodedotjs&logoColor=white)

**[下载 Windows 安装程序](https://github.com/n0nazur4/Spectretta/releases/latest/download/setup.exe)**　·　**[观看演示](https://www.bilibili.com/video/BV1nW2GzMENq/)**　·　[全部版本与资产](https://github.com/n0nazur4/Spectretta/releases/latest)

[为什么做](#为什么做-spectretta) · [界面预览](#界面与功能预览) · [角色画廊](#角色立绘与互动差分) · [能力与扩展](#核心能力与可选扩展) · [技术栈与架构](#技术栈与系统架构) · [支持矩阵](#支持的工具与额度源矩阵) · [上手与安全](#安装上手与安全机制) · [源码构建](#从源码运行与构建测试) · [作者与许可](#作者来源与许可)

</div>

---

## 为什么做 Spectretta

如今做 AI 编程很少只绑死单一工具：日常高频在 **Codex、Claude Code、Antigravity、Cursor、ZCode、Qoder、DeepSeek API** 和各类中转站之间切换，但市面上的单模型桌面挂件彼此割裂——一只小鲸鱼只管 DeepSeek，一只龙娘只管 GPT，既不能随当前工具和模型自动切换，也算不清到底扣的是哪个钱包。

**Spectretta** 把这些分散的能力收进同一个轻量级 Windows 桌面挂件里，核心专注主体验，进阶能力做成按需开启的可选扩展：

| 常见痛点 | Spectretta 的解法 |
| --- | --- |
| **额度分散、窗口复杂**：各客户端与网页各自计量，切到超限才知道停摆 | **统一纳管 13 类额度源**：按当前活跃工具与真实线路自动路由账号，单击气泡翻页看余额、5h/7d 双窗口与重置倒计时 |
| **账单与烧钱速率不明**：同一工具切模型可能走不同钱包，不知道当下花多快 | **精准线路归属 + 速率估算**：区分官方订阅、按量 API 与中转站口径，按有效采样折算每小时消耗，支持低余额与赠额提醒 |
| **缺少桌面陪伴与状态反馈**：后台跑任务或额度耗尽时，桌边没有直观感知 | **19 款工具自动跟随换人**：随前台工具与模型秒切对应模型娘立绘，耗尽自动戴眼罩休息，支持揉头互动与主题色联动 |
| **卡顿与异常难排查**：半天没响应时分不清是代理节点、服务还是配额问题 | **右键网络诊断 & 24h 调用质量**：一键检测固定服务连通性或临时内核逐节点比较，并只读汇总本机 CC Switch 调用指标 |
| **跨工具接手 / 多 Agent 协作**（可选扩展） | 按需启用 **Spectretta Relay**（本地会话跨工具转接）或接入 **Schlenk**（多 Agent 协作的可视化前端） |

---

## 界面与功能预览

### 1. 桌宠额度气泡、消耗速率与耗尽休息态

单击桌宠弹出额度气泡，再点气泡翻页切换双周期窗口、账户余额与按小时折算的消耗速率。具备休息差分的角色在匹配到有效耗尽数据时自动切换休息立绘。

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/images/pet-balance.png"><img src="docs/images/pet-balance.png" width="230" alt="DeepSeek 鲸鱼娘与实时余额气泡" /></a><br />
      <sub><b>实时余额显示</b><br />随当前工具切换角色与配色</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/images/pet-rate.png"><img src="docs/images/pet-rate.png" width="230" alt="按小时折算的消耗速率气泡" /></a><br />
      <sub><b>消耗速率监控</b><br />按有效采样折算每小时消耗（早期界面示例）</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/images/pet-rest.png"><img src="docs/images/pet-rest.png" width="230" alt="ZCode 黑狐娘额度耗尽休息态" /></a><br />
      <sub><b>耗尽休息差分</b><br />ZCode 黑狐娘 · 剩 0 · 已用 100% · 2天23h后重置</sub>
    </td>
  </tr>
</table>

### 2. 可选扩展预览（Relay 会话转接与 Schlenk 项目协作）

日常只需桌宠与额度管理的话，以上核心功能已经完整可用。以下两项可在 **设置 → 扩展组件** 中独立开关；其中 **多 Agent 派单、工单与验收由独立的 [Schlenk](https://github.com/n0nazur4/Schlenk) 管理，Spectretta 仅作为其桌面可视化前端**。

<table>
  <tr>
    <td align="center" width="28%">
      <a href="docs/images/relay-transfer.png"><img src="docs/images/relay-transfer.png" width="210" alt="Spectretta Relay 会话转接窗口" /></a><br />
      <sub><b>Spectretta Relay 转接</b><br />选定本地会话并按工作区启动目标工具</sub>
    </td>
    <td align="center" width="36%">
      <a href="docs/images/panel-cockpit.png"><img src="docs/images/panel-cockpit.png" width="285" alt="Schlenk 项目驾驶舱与验收卡片" /></a><br />
      <sub><b>Schlenk 项目驾驶舱</b><br />六泳道进度与按项目隔离的验收卡片</sub>
    </td>
    <td align="center" width="36%">
      <a href="docs/images/settings-extensions.png"><img src="docs/images/settings-extensions.png" width="295" alt="扩展组件独立开关设置页" /></a><br />
      <sub><b>扩展组件管理</b><br />模型 API / Relay / Schlenk 独立开关</sub>
    </td>
  </tr>
</table>

---

## 角色立绘与互动差分

内置角色会随当前工具与模型自动切换。DeepSeek 提供经典与 Q 版两套常态立绘；除 Gemini 系外共展示 **15 款常态角色**，Gemini 另有通用、氢、碳、氩 **4 套形态**（各自带常态与工作图）。

<table>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/deepseek-classic@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典" /><br /><sub><b>鲸鱼娘</b><br />DeepSeek 经典</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/deepseek-chibi@256.webp" width="84" alt="Q 版鲸鱼娘 · DeepSeek" /><br /><sub><b>Q 版鲸鱼娘</b><br />DeepSeek</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/codex@256.webp" width="84" alt="龙娘 · Codex" /><br /><sub><b>龙娘</b><br />Codex / GPT</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/claude@256.webp" width="84" alt="Claude 娘" /><br /><sub><b>Claude 娘</b><br />Claude</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/zcode@256.webp" width="84" alt="黑狐娘 · ZCode / GLM" /><br /><sub><b>黑狐娘</b><br />ZCode / GLM</sub></td>
  </tr>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/qwen@256.webp" width="84" alt="千问娘 · Qwen" /><br /><sub><b>千问娘</b><br />Qwen</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/kimi@256.webp" width="84" alt="Kimi 娘 · 月之暗面" /><br /><sub><b>Kimi 娘</b><br />月之暗面</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/grok@256.webp" width="84" alt="Grok 娘 · xAI" /><br /><sub><b>Grok 娘</b><br />xAI / Cursor</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/mimo@256.webp" width="84" alt="MiMo 娘 · 小米" /><br /><sub><b>MiMo 娘</b><br />小米</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/hy@256.webp" width="84" alt="混元娘 · HY" /><br /><sub><b>混元娘</b><br />HY</sub></td>
  </tr>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/minimax@256.webp" width="84" alt="MiniMax 娘 · 稀宇科技" /><br /><sub><b>MiniMax 娘</b><br />稀宇科技</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/llama@256.webp" width="84" alt="羊驼娘 · Llama" /><br /><sub><b>羊驼娘</b><br />Llama</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/mistral@256.webp" width="84" alt="法棍猫娘 · Mistral" /><br /><sub><b>法棍猫娘</b><br />Mistral</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/qoder@256.webp" width="84" alt="Qoder 娘" /><br /><sub><b>Qoder 娘</b><br />Qoder</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/seed@256.webp" width="84" alt="豆包 · Seed" /><br /><sub><b>豆包</b><br />Seed / Trae</sub></td>
  </tr>
</table>

#### Gemini 四形态（常态 / 工作中）

<table>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini@256.webp" width="84" alt="哈基米 · Gemini 通用" /><br /><sub><b>通用 · 常态</b><br />Gemini / Antigravity</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-hydrogen@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen" /><br /><sub><b>氢 · 常态</b><br />Hydrogen</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-carbon@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon" /><br /><sub><b>碳 · 常态</b><br />Carbon</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-argon@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon" /><br /><sub><b>氩 · 常态</b><br />Argon</sub></td>
  </tr>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-working@256.webp" width="84" alt="哈基米 · Gemini 通用工作中" /><br /><sub><b>通用 · 工作中</b><br />Gemini / Antigravity</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-hydrogen-working@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen 工作中" /><br /><sub><b>氢 · 工作中</b><br />Hydrogen</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-carbon-working@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon 工作中" /><br /><sub><b>碳 · 工作中</b><br />Carbon</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-argon-working@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon 工作中" /><br /><sub><b>氩 · 工作中</b><br />Argon</sub></td>
  </tr>
</table>

- **休息差分**：经典 DeepSeek、ZCode、千问、Kimi、Grok、Qoder、混元和 MiMo 内置休息立绘，仅在匹配到有效耗尽数据时切换；Q 版 DeepSeek 沿用常态立绘，仅靠会话日志回退时也沿用常态。
- **Gemini 识别隔离**：Gemini CLI 只有在会话能可靠识别到氢、碳或氩模型时才切换对应皮肤，识别不清回退通用哈基米；Antigravity 共用通用 Gemini 的常态与工作两张图，但额度来源与 Gemini CLI 独立。
- **外观与主题联动**：支持在外观设置中为任意角色替换本机自定义立绘（自定义图优先于内置立绘与差分），DeepSeek 可切换经典与 Q 版；右键菜单与提示气泡配色随当前角色主题联动。

<details>
<summary>展开查看状态差分（完成 / 待登录 / 重试 / 8 款休息态）与揉头互动 GIF</summary>
<br />
<table>
  <tr>
    <td align="center" width="33%"><img src="assets/characters/tiers/codex-complete@256.webp" width="84" alt="龙娘 · Codex 完成提示" /><br /><sub><b>完成提示</b><br />Codex</sub></td>
    <td align="center" width="33%"><img src="assets/characters/tiers/claude-signin@256.webp" width="84" alt="Claude 娘待登录" /><br /><sub><b>待登录</b><br />Claude</sub></td>
    <td align="center" width="33%"><img src="assets/characters/tiers/zcode-retry@256.webp" width="84" alt="ZCode 黑狐娘额度查询重试" /><br /><sub><b>查询重试</b><br />ZCode</sub></td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/deepseek-classic-rest@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典休息" /><br /><sub><b>休息</b><br />DeepSeek 经典</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/zcode-rest@256.webp" width="84" alt="ZCode 黑狐娘休息" /><br /><sub><b>休息</b><br />ZCode</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/qwen-rest@256.webp" width="84" alt="千问娘 · Qwen 休息" /><br /><sub><b>休息</b><br />Qwen</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/kimi-rest@256.webp" width="84" alt="Kimi 娘休息" /><br /><sub><b>休息</b><br />Kimi</sub></td>
  </tr>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/grok-rest@256.webp" width="84" alt="Grok 娘休息" /><br /><sub><b>休息</b><br />Grok</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/qoder-rest@256.webp" width="84" alt="Qoder 娘休息" /><br /><sub><b>休息</b><br />Qoder</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/hy-rest@256.webp" width="84" alt="混元娘 · HY 休息" /><br /><sub><b>休息</b><br />混元 HY</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/mimo-rest@256.webp" width="84" alt="MiMo 娘 · 小米休息" /><br /><sub><b>休息</b><br />MiMo</sub></td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" width="50%"><img src="assets/characters/rub-deepseek.gif" width="84" alt="揉头互动 · 鲸鱼娘 DeepSeek" /><br /><sub><b>揉头互动</b><br />DeepSeek</sub></td>
    <td align="center" width="50%"><img src="assets/characters/rub-codex.gif" width="84" alt="揉头互动 · 龙娘 Codex" /><br /><sub><b>揉头互动</b><br />Codex</sub></td>
  </tr>
</table>
</details>

---

## 核心能力与可选扩展

### 1. 活跃工具识别与角色跟随

- **焦点与会话双信号**：结合前台窗口焦点与本地会话活动时间窗识别真实活跃工具，不被后台静默进程抢焦点（例如 MiniMax Code 仅计入用户消息，Antigravity 参考 `conversation_summaries.db` 的最近输入时间）。
- **官方订阅与中转隔离**：原生工具不会被仅存在环境变量的 `BASE_URL` 误判成中转账号；同一工具内切换底层模型（如在 ZCode 中切换 GLM、DeepSeek、Moonshot、MiniMax）也会同步切换对应角色。
- **桌面贴合体验**：支持屏幕边缘与桌面窗口边缘智能吸附、全屏避让开关、多 DPI 缩放自绘气泡/菜单/Tooltip，以及本地台词与可选模型台词。

### 2. 多源额度路由、双窗口与提醒策略

- **双周期窗口分开计量**：例如 Codex 的 5 小时窗口已用满、7 天周额度还剩 81% 时，两个窗口分别显示；界面「已用 19%」对应「剩余 81%」，单击气泡翻页核对另一窗口与倒计时。
- **同工具多线路精准归属**：按实际账号和线路匹配额度——智谱 Coding Plan 看套餐窗口，DeepSeek / Moonshot API 看对应钱包；Kimi 桌面版与 Moonshot API、Antigravity 桌面版与 Gemini CLI 均独立计量。
- **消耗速率与防抖提醒**：默认每 5 分钟刷新，观察窗口取 15 分钟和 3 倍刷新间隔中的较大值（需实际消耗且观测跨度 ≥ 1 分钟，折算每小时消耗）；支持临时失败保留上次快照、Qoder 本地快照时间戳提示、7 天未活跃来源自动收纳，以及低余额、赠额和工具发布动态提醒（支持免打扰与按源静音）。

<details>
<summary>查看各渠道额度口径、账单与重置规则</summary>

| 你正在用的线路 | 在桌边看什么 | 核对什么 |
| --- | --- | --- |
| Codex / ChatGPT、Claude 订阅等 | 各周期已用比例、重置时间 | 每个窗口分别看，倒计时来自来源数据 |
| ZCode 中的 GLM、DeepSeek、Moonshot、MiniMax 或中转 | 匹配到的套餐窗口或 API 余额 | 模型、来源名称和账号是否对应当前线路 |
| Antigravity 桌面版 | 桌面专属额度 | Gemini CLI 有独立的额度来源 |
| DeepSeek、Moonshot 等按量 API | 账户余额及来源提供的用量 | 钱包、币种与账号归属 |
| new-api / one-api 中转 | 账户余额，或令牌限额与用量 | 账户访问令牌和 API Key 的查询口径可能不同 |

**账单以服务商记录为准。** 气泡展示最近一次成功读取的数据。中转站账户接口可提供余额和累计用量，API Key 的 billing 接口可能只提供令牌限额与时段用量；无限额令牌可能无法取得账户真实余额。调用质量页的费用来自本机 CC Switch 统计，读取范围与服务商账单不同。重置倒计时依赖来源返回的时间，查询不会增加额度或改变重置规则。

</details>

### 3. 网络诊断与调用质量监测

右键桌宠打开监测窗口，可在顶部选择「跟随模型」或「统一配色」，并在两个视图之间切换：

- **网络诊断**：展示系统代理、服务路由、当前节点与近期异常，支持检测固定服务地址连通性（不发起模型生成请求）。本机具备可读取的 FlClash 配置与已注册 Clash Verge 内核时，可按需启动临时代理内核执行「快速对比」「三服务矩阵」和「长连接 · 约 1 分钟」逐节点比较，结束后自动退出，不切换现有节点也不改写系统代理。
- **调用质量**：只读本机 CC Switch 请求统计，按工具展示最近 24 小时每小时的缓存命中率、首字延迟 P50、错误率、请求量、Tokens 用量与费用。后台「网络异常提醒」与「调用质量」观察默认关闭，关闭时仍可手动打开查看。

### 4. Spectretta Relay（跨工具会话转接 · 可选）

当主力工具（如 Codex、Antigravity 或 Claude Code）短周期用满或暂不可用时，可在 **设置 → 扩展组件** 启用 Relay，把支持直接读取本地会话的 **9 款工具** 里的对话交给另一款已配置好的工具继续：

1. 右键桌宠选择 **转接到其他工具…**，核对来源工具、项目工作区与会话标题（也支持手动切换来源并挑历史会话）。
2. 选择已配置好的目标工具，点击 **直接接手**（「带目录」目标可定位到项目，「仅指令」目标需自行选择工作区）。
3. 目标工具打开后粘贴接手指令（若已预填则先检查），确认工作区、模型和任务后自行发送。终端目标可能直接发送指令，请按气泡提示确认状态。

「直接接手」仅读取本地记录；可选的模型摘要需要同时启用「模型 API」组件、配置模型并经过二次确认。在 **设置 → 接手与转接** 中还可按工具部署、校验或修复 `handoff` / `takeover` 技能。

### 5. Schlenk 项目协作（多 Agent 可视化前端 · 可选）

**多 Agent 的派单、工单流转、写集租约与验收由独立的 [Schlenk](https://github.com/n0nazur4/Schlenk) 管理，Spectretta 仅作为其桌面可视化前端。** 启用后可通过桌宠旁的值守条查看活跃子会话与工单状态，并打开 **驾驶舱 / 血统 / 任务树 / 架构图** 四视图（含六泳道：等你确认、待管理员验收、正在做、排队、已落地、卡住）以及独立窗口模式；切换项目目录时所有操作严格绑定当前项目，避免旧结果串入。

<details>
<summary>查看随包组件清单与 Schlenk CLI 路径说明</summary>

Windows 基础安装包随附以下组件并支持在 **设置 → 扩展组件** 独立开关（契约详见 [docs/components.md](docs/components.md)）：

| 组件 | 定位 | 边界与说明 |
| --- | --- | --- |
| **基础安装包 (`base`)** | 核心常驻能力 | 桌宠与立绘渲染、本地台词、13 类额度查询与提醒、活动探测、消息中心与外观设置 |
| **模型 API (`model-api`)** | 扩展 · 可选 | 提供大模型台词生成；与 Relay 同装且经二次确认后，可为长会话生成转接摘要 |
| **Spectretta Relay (`handoff`)** | 扩展 · 可选 | 跨工具本地会话读取、转接窗口、工作区启动与 `handoff` / `takeover` 技能部署管理 |
| **Schlenk** | 协作 · 内置 CLI | 随包提供 Schlenk 0.5.1，支持值守条、驾驶舱、架构图与验收台账 |

#### Schlenk 版本与路径

- Windows 安装器会从 Schlenk 的 GitHub Releases 检查最新正式版；下载校验通过时使用新版，离线、超时或校验失败时保留随包版。
- 启动时在应用用户数据目录下部署和检查 `pm-cli`，入口为 `pm-cli/bin/schlenk.mjs`，保留已有的更高版本。桌宠使用 Electron 自带的 Node.js 调用 CLI，无需全局安装 Schlenk 或 Node.js。
- 自动选择会比较内置版和 Windows 用户级 npm 全局版，取版本较高者（同版优先全局版，以保留本机 Dot 等增强适配）。如需覆盖，可在设置中填写绝对路径，或设置 `TEAM_PM_CLI`（设置内自定义路径优先）。

</details>

---

## 技术栈与系统架构

### 核心技术栈与工程特性

| 层面 | 选型 / 版本 | 作用与工程设计 |
| --- | --- | --- |
| **桌面运行时** | ![Electron](https://img.shields.io/badge/Electron-44.4.5-47848F?style=flat-square&logo=electron&logoColor=9FEAF9) | 多窗口透明无边框渲染层，主进程与渲染层严格隔离，支持多 DPI 缩放自绘气泡与菜单 |
| **原生互操作** | ![Koffi](https://img.shields.io/badge/Koffi-3.3.2-5B5FC7?style=flat-square&logo=javascript&logoColor=white) | 直接调用 Win32 系统接口探测前台窗口、边缘吸附与进程状态，避免外部脚本常驻开销 |
| **凭据与安全** | ![DPAPI](https://img.shields.io/badge/Windows%20DPAPI-Protected-0078D4?style=flat-square&logo=windows11&logoColor=white) | 本地配置的 API Key、Cookie 与 Access Token 加密存储，保存失败保留可恢复权威备份 |
| **配置与数据** | ![YAML](https://img.shields.io/badge/js--yaml-4.3.2-CB171E?style=flat-square&logo=yaml&logoColor=white) ![SQLite](https://img.shields.io/badge/SQLite%20%2F%20JSONL-Read--Only-003B57?style=flat-square&logo=sqlite&logoColor=white) | 解析工具配置与本机会话日志，所有外部工具会话与 Qoder 快照均为只读采集 |
| **更新与分发** | ![Updater](https://img.shields.io/badge/electron--updater-6.8.11-47848F?style=flat-square&logo=electron&logoColor=white) | 基于 NSIS 的 `--quit-for-update` 无查杀静默安全升级，不误杀隔离实例或强制结束进程 |
| **自动化验证** | ![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12%20%2F%20node%3Atest-339933?style=flat-square&logo=nodedotjs&logoColor=white) | 1,354 项单元与渲染回归测试，打包前通过 `scripts/release-files.js` 白名单扫描密钥与路径 |
| **协作内核集成** | ![Schlenk](https://img.shields.io/badge/Schlenk-0.5.1-6E56CF?style=flat-square&logo=github&logoColor=white) | 构建时使用 `vendor/schlenk/` 校验离线归档打包，与 Spectretta 主功能解耦 |

### 整体模块架构

```mermaid
flowchart LR
  subgraph Local["本机数据源与外部环境"]
    L1["进程与前台窗口活动"]
    L2["本地会话存储 (SQLite / JSONL)"]
    L3["本地日志与凭据 (OAuth / API Key / 日志)"]
    L4["Schlenk CLI / .team 看板"]
  end

  subgraph Main["Electron 主进程 (src/main)"]
    M1["活动探测与工具路由\n(activity / quota-route / tool-registry)"]
    M2["13 类额度 Provider 与速率\n(providers/* / usage-rate / gifts)"]
    M3["DPAPI 凭据保险箱\n(config-secrets / config)"]
    M4["Spectretta Relay (可选)\n(handoff* / session-reader / skills)"]
    M5["Schlenk 适配器 (可选)\n(team-radar / cockpit / module-tree)"]
  end

  subgraph UI["多窗口渲染层 (src/renderer)"]
    U1["桌宠与额度气泡\n(pet / pet-bubble / petmenu)"]
    U2["监测窗口：网络诊断与调用质量\n(monitor)"]
    U3["会话转接与设置中心\n(transfer / settings / onboarding)"]
    U4["值守条、驾驶舱与架构图\n(charrail / panel / moduletree / agentmap)"]
  end

  L1 --> M1
  L2 --> M1
  L2 --> M4
  L3 --> M2
  L3 --> M3
  L4 --> M5

  M1 --> U1
  M2 --> U1
  M2 --> U2
  M3 --> U3
  M4 --> U3
  M5 --> U4
```

<details>
<summary>查看 Spectretta Relay 跨工具转接流程图</summary>

```mermaid
flowchart LR
  S1["1. 选择来源\n自动跟随前台 或 手选工具与历史会话"] --> S2["2. 只读解析\n提取会话尾部上下文与真实工作目录"]
  S2 --> S3{"3. 接手模式"}
  S3 -->|"直接指针接手 (本地)"| S4["生成精简接手指令\n定位工作区并启动目标工具"]
  S3 -->|"可选模型摘要 (需 Model API)"| S5["二次确认后生成摘要\n携带上下文启动目标工具"]
```

</details>

---

## 支持的工具与额度源矩阵

### 13 类额度采集 Provider（`src/main/providers/`）

| 额度源类型 | 分类 | 采集方式与说明 | 默认角色 |
| --- | --- | --- | --- |
| **Codex / ChatGPT** | 官方接入 | 读取本机 `auth.json` 与窗口用量，支持官方额度与中转映射 | Codex |
| **Claude 订阅** | 官方接入 | 读取 Claude Code 本机登录态与订阅窗口用量 | Claude |
| **Cursor 订阅（也可供 Grok Bot 使用）** | 官方接入 | 解密读取 Windows 本机 Cursor 登录态与订阅额度 | Grok |
| **Antigravity 桌面版** | 官方接入 | 通过 `agy usage --json` 与分池回退独立读取桌面额度（与 Gemini CLI 隔离） | Gemini |
| **Gemini CLI** | 官方接入 / 中转 | 支持 OAuth 凭据或中转接口；Gemini 桌面/网页版不误挂 CLI 额度 | Gemini |
| **智谱 GLM / Z.ai** | 官方接入 | 支持 Coding Plan 窗口额度查询（适配 ZCode） | ZCode |
| **Kimi 桌面版** | 官方接入 | 读取 Kimi Work 本地数据目录与窗口额度 | Kimi |
| **Qoder** | 官方接入 | 只读本机日志中的额度快照（套餐积分/加量包/专属包），不读凭据不联网 | Qoder |
| **MiniMax M Plan / API** | 订阅 / 按量 API | 支持 5 小时/每周窗口与按量钱包余额 | MiniMax |
| **DeepSeek 官方** | 按量 API | 官方余额接口查询 | DeepSeek |
| **Moonshot (Kimi API)** | 按量 API | 开放平台余额接口查询（与 Kimi 桌面版独立） | Kimi |
| **中转站 (new-api / one-api)** | 中转 / 自定义 | 结构化发现中转账号、查询余额与累计用量、支持公告读取 | Claude |
| **自定义 JSON 接口** | 中转 / 自定义 | 通过自定义字段路径（余额/已用/上限）接入返回兼容 JSON 字段的额度接口 | DeepSeek |

<details>
<summary>展开查看 19 款内置工具识别、会话读取与启动清单（tool-registry.js）</summary>

内置目录可识别 19 个工具，其中 9 个支持在启用 Relay 后直接读取本地会话。目标列表会排除当前来源和自动回退的网页入口，以本机实际可用的启动方式为准；设置中也可添加自定义工具。

| 内置工具 | 可识别的线索 | 直接读取会话 | 目标启动 | 可关联的额度 |
| --- | --- | --- | --- | --- |
| DSH Desktop | 窗口、数据目录 | 是 | 桌面，带目录 | DeepSeek API，需配置 |
| Codex | 窗口、会话目录 | 是 | 商店版，带目录 | Codex / ChatGPT 或匹配的中转 |
| Claude Code | 会话目录、桌面入口 | 是 | Windows / WSL 终端带目录，桌面仅指令 | Claude 订阅或匹配的中转 |
| ZCode | 窗口、会话目录 | 是 | 桌面，带目录 | 按实际线路匹配智谱、DeepSeek、Moonshot、MiniMax 或中转 |
| Gemini | CLI、桌面入口 | 否 | CLI 带目录，桌面仅指令 | Gemini CLI 官方或中转，仅限 CLI |
| 千问（Qwen） | 桌面入口、数据目录 | 否 | 桌面，仅指令 | 无专属源 |
| Kimi | 桌面入口、数据目录 | 否 | 桌面，仅指令 | Kimi Work，独立于 Moonshot API |
| Grok Bot | 窗口、数据目录 | 否 | 桌面，仅指令 | 可复用 Cursor 订阅源 |
| Cursor | 进程、本地数据库 | 是 | 桌面，带目录 | Cursor 订阅 |
| Trae | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Windsurf | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Kiro | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Qoder | 进程、项目目录 | 是 | 桌面，带目录 | 本地日志快照 |
| CodeBuddy | 进程 | 否 | 桌面，带目录 | 无专属源 |
| WorkBuddy | 进程、本地数据库 | 是 | 桌面，带目录 | 无专属源 |
| Pi | CLI、会话目录 | 否 | 终端，带目录 | 按实际会话匹配中转，无专属源 |
| MiniMax Code | 进程、本地数据库 | 是 | 桌面，仅指令 | MiniMax M Plan / API，需配置 |
| Antigravity | 进程、本地数据库 | 是 | 桌面，带目录 | 桌面专属额度，独立于 Gemini CLI |
| 元宝 | 进程、窗口标题 | 否 | 桌面，仅指令 | 无专属源 |

</details>

---

## 安装上手与安全机制

### 三步上手

1. **安装**：下载并运行 `setup.exe`（也可在 [GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest) 下载同版本 `Spectretta-Base-<版本>.exe`）。安装包已含运行组件，日常使用无需安装 Node.js。
2. **接入额度**：首次引导会自动扫描本机配置，勾选来源、填写必要信息并点「测试连接」启用即可；也可先跳过，稍后在 **设置 → 账号与额度** 中管理或添加自定义工具。
3. **日常使用**：回到平常使用的 AI 工具，让窗口处于前台或开始会话，桌宠会自动切换角色并跟进额度。

### 日常交互速查

| 操作 | 效果 |
| --- | --- |
| **单击桌宠** | 弹出 / 刷新当前工具额度气泡；再点气泡翻页切换双窗口或余额/速率 |
| **双击桌宠** | 直接唤起或聚焦当前活跃对应的 AI 工具 |
| **右键桌宠 / 托盘图标** | 打开自绘主题菜单（网络诊断、调用质量、扩展入口、设置等） |
| **拖曳桌宠** | 支持屏幕边缘与桌面窗口边缘智能吸附 |
| **靠近 / 点击值守条**（启用 Schlenk 后） | 展开活跃 Agent 与子会话卡片，悬停查看工单状态与待验收提示 |

### 安全与隐私机制

- **Windows DPAPI 凭据保护**：本地配置中的 API Key、Cookie 与 Access Token 均通过 Windows DPAPI 加密存储，保存失败时会保留可恢复备份。
- **只读本地采集**：工具会话与日志均以只读方式解析；Qoder 额度快照不读取任何凭据也不发起网络请求。
- **显式授权与默认关闭项**：模型台词、长会话摘要等外发动作均需主动启用并二次确认；「网络异常提醒」与「调用质量」后台观察默认关闭。
- **打包白名单扫描**：源码发布前通过 `scripts/release-files.js` 白名单扫描，拦截潜在密钥特征与本机绝对路径泄露。

<details>
<summary>展开查看常见问题排查与安全覆盖升级规则</summary>

#### 常见问题排查

| 现象 | 先做这一步 |
| --- | --- |
| 有角色，没有额度 | 在 **设置 → 账号与额度** 确认账号已启用，展开「连接与提醒设置」点「测试」。识别工具和读取额度是两个环节 |
| 显示了另一条线路的余额 | 核对来源名称、账号和工具当前配置。官方订阅、API 与中转分别接入，ZCode 切换模型后也要匹配相应来源 |
| Codex 没有窗口数据 | 检查本机 ChatGPT 登录态。API Key 模式本身不提供 ChatGPT 订阅窗口，日志回退还要求存在未过期的额度记录 |
| Qoder 一直没读到额度 | 先正常使用 Qoder，让本机日志产生额度快照，再检查数据时间 |
| Relay 找不到会话或目标 | 确认 Relay 已开启，来源在 9 个可读工具中且存在本地记录，检查目标是否安装并具有可用入口 |
| 网络检测正常，额度仍失败 | 到账号页测试具体来源。网络诊断只验证固定服务地址的连接状态，登录态、额度接口与模型调用需各自确认 |
| 安装器提示桌宠仍在运行 | 正常退出对应安装目录的桌宠实例，包括隔离配置实例，再重试安装 |

#### 在线更新与安全覆盖升级

- 在 **设置 → 关于** 中可手动检查更新，打包版后台也会定期静默检查；检查不会自动下载。你确认下载并完成后，桌宠会在空闲时静默安装并重启（有未保存设置或转接进行中会等待空闲）。
- 覆盖安装只会请求**同一安装目录、同一配置**的桌宠正常退出，支持 `--quit-for-update`（无实例时立即退出）与 `--restart`（保存后重启一次）；`--data-dir=` 隔离实例不会被默认退出请求带走。
- 安装器不会按进程名查杀或强制结束桌宠；若同目录下仍有默认实例、隔离实例或身份不明进程，会拒绝覆盖并保留现有安装。升级沿用原目录、用户数据、配置与开机自启设置。

</details>

---

## 从源码运行与构建测试

当前源码版本为 **2.0.50**。可下载安装的版本与资产以 GitHub Releases 为准。环境要求：Windows 10 / 11 x64，**Node.js 22.12** 或更新版本。

```powershell
npm ci                 # 安装依赖
npm start              # 启动 Electron 开发版
npm test               # 运行全部回归与安全扫描测试
npm run test:panel     # 独立 Electron 面板项目绑定专项（隔离 IPC 数据）
npm run test:skills-ui # 独立隐藏 Electron 技能界面专项
npm run dist           # 构建 Windows 安装包与组件包到 dist/editions
npm run pack           # 生成清洁源码发布包
```

- `npm run dist` 使用 `vendor/schlenk/` 中校验过的官方发行归档构建离线包，无需另行准备 Schlenk 源码或全局安装。

```text
Spectretta/
├─ src/
│  ├─ main/                  # Electron 主进程（窗口、活动探测、Relay、Schlenk 适配、DPAPI、更新器）
│  │  └─ providers/          # 13 类额度数据源实现
│  ├─ renderer/              # 桌宠、气泡、右键菜单、值守条、项目面板、架构图、转接与设置页
│  └─ shared/                # 主进程与渲染层共享的立绘状态、几何计算、转接流程与用量模型
├─ assets/characters/        # 内置角色立绘、分级 WebP 与揉头互动 GIF
├─ skills/                   # 内置 handoff 与 takeover 技能模板
├─ build/                    # NSIS 安装脚本与扩展组件部署脚本
├─ scripts/                  # 回归测试集（npm test）、构建脚本与源码白名单扫描
└─ docs/                     # 架构索引、发布契约与预览图
```

---

## 作者来源与许可

- [Agent 源码索引 (`agent-guide.json`)](docs/agent-guide.json) · [Windows 发布契约](docs/components.md) · [更新记录](CHANGELOG.md)
- [第三方来源与许可](THIRD_PARTY_NOTICES.md) · [素材来源](assets/characters/CREDITS.md) · [Schlenk 协作仓库](https://github.com/n0nazur4/Schlenk)

### 运行时与直接依赖

下列版本与许可证标识来自 [公开锁文件](package-lock.json)，完整条款以各项目和随包许可证为准。

| 项目 | 锁定版本 | 用途 | 许可证 |
| --- | --- | --- | --- |
| [Electron](https://github.com/electron/electron) | 44.4.5 | 桌面运行时 | MIT，另含 Chromium 等第三方声明 |
| [electron-updater](https://github.com/electron-userland/electron-builder/tree/master/packages/electron-updater) | 6.8.11 | 应用更新 | MIT |
| [js-yaml](https://github.com/nodeca/js-yaml) | 4.3.2 | YAML 配置解析 | MIT |
| [Koffi](https://github.com/Koromix/koffi) | 3.3.2 | Node.js 原生接口调用 | MIT |

Electron 提供运行时，后三项是应用直接依赖，传递依赖见锁文件。[Schlenk](https://github.com/n0nazur4/Schlenk) 以随包 CLI 集成，CC Switch 是本机请求统计的读取来源。连接其他工具、读取配置或统计属于集成功能，各项目代码与素材仍适用各自许可。Electron 的 `LICENSE.electron.txt` 与 `LICENSES.chromium.html` 随安装程序保留。

### 作者与参考实现

Spectretta 由 [n0nazur4](https://github.com/n0nazur4) 开发。原版鲸鱼挂件、气泡几何与交互实现参考 [MeteorNOX / DeepSeek-Balance-Whale-Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)。上游代码采用 MIT，完整许可见 [第三方来源与许可](THIRD_PARTY_NOTICES.md)。

| 素材与改动 | 作者和来源 |
| --- | --- |
| 经典鲸鱼娘与原始揉头素材沿用上游，另提供缩放、WebP 等版本 | 鲸鱼娘原作者 [@上善无形](https://space.bilibili.com/4456176)，[作品动态](https://t.bilibili.com/1231980045693616162) 与 [原作许可声明](https://www.bilibili.com/opus/1231977657712771073)。素材来自上述鲸鱼挂件项目 |
| Q 版 DeepSeek 由 DeepSeek V4 Flash 立绘裁切 | [@ZipZipPipe](https://space.bilibili.com/4168597)，相关说明见 [B 站视频 BV1tE9XBbErS](https://www.bilibili.com/video/BV1tE9XBbErS/) |
| Codex 龙娘、ZCode 黑狐娘、Claude、Gemini、Grok、Kimi、Qwen 等常态立绘 | 角色原案参考 [@ZipZipPipe](https://space.bilibili.com/4168597) 的 [AI 娘化作品](https://www.bilibili.com/video/BV1tE9XBbErS/)，分别对应 GPT、GLM、Claude、Gemini、Grok、Kimi、Qwen 等设定。项目立绘以这些设定和鲸鱼娘构图为参考，由 AI 绘制 |
| Llama、混元、MiniMax、Mistral，以及 Gemini 氢、碳、氩等立绘参考角色设定后由 AI 重绘 | [@ZipZipPipe](https://space.bilibili.com/4168597)，[《AI娘化》图集](https://www.pixiv.net/artworks/148186519) 及各角色作品。图集原帖要求署名、不可商用 |
| MiMo 常态立绘参考角色设定，由 ImageGen 绘制 | [@甶丶](https://space.bilibili.com/1758596086) 的 [《娘化mimo》](https://www.bilibili.com/opus/1242097128919007239)，该帖未注明转载许可 |
| Seed 常态立绘由 ImageGen 绘制 | 参考 Seed 娘形象与豆包玩偶，具体设定来源与授权需另行核实 |
| 工作、完成、休息、重试等状态差分 | 基于项目中对应角色的常态立绘生成，沿用相应原图的来源关系 |
| 互动 GIF 结合立绘、原始揉头素材与动作参考制作 | 动作参考 [@の千早爱音的视频](https://www.bilibili.com/video/BV1xsRSBQENA/)，该链接仅记录参考来源 |

各角色作品链接和制作改动见 [素材来源](assets/characters/CREDITS.md)。Qoder 等未列出独立作品链接的角色，设定来源与许可仍待核实。来源记录用于追溯参考素材，不能作为全部图片的统一授权。

### 许可范围

- Spectretta 新增代码尚未选择开源许可证，公开仓库的 `UNLICENSED` 不影响已有第三方许可。
- [@上善无形的原作声明](https://www.bilibili.com/opus/1231977657712771073) 明确写明“鲸鱼娘形象，此内容遵守CC BY-NC-SA 4.0协议。”该声明针对原帖的鲸鱼娘内容，使用及改编须遵守 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) 的署名、标明修改、非商业性使用和相同方式共享等条件。
- [ZipZipPipe 关于鲸鱼娘二创的说明](https://www.bilibili.com/video/BV1tE9XBbErS/) 也明示 CC BY-NC-SA 4.0，其适用范围应按该帖对应内容核对。其他 AI 角色作品需按各自原帖判断。
- 其他角色设定、派生立绘、GIF、音效与图标的许可需分别核实。鲸鱼娘的声明及上游代码 MIT 均不构成对全部仓库素材的统一授权，本项目不代权利人授予许可。
- 本项目是非官方工具，品牌名称与标志属于各自权利人。
