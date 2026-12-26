<div align="center">

# Spectretta

**跟着你切换 AI 编程工具的 Windows 桌宠**

在 Codex 写代码时，桌边是龙娘。切换到 ZCode 时，识别到当前工具或模型后，桌宠就会换成相应角色。比如用 Z.ai Coding Plan 的 ZCode 可以显示黑狐娘。点一下角色，就能看已接入账号的余额或周期用量。套餐额度用尽时，黑狐娘等部分角色还会换上休息立绘。

**[下载 Windows 安装程序（setup.exe）](https://github.com/n0nazur4/Spectretta/releases/latest/download/setup.exe)**　·　[查看 GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest)

适用于 Windows 10 / 11 x64

![Version](https://img.shields.io/badge/Version-2.0.50-6E56CF?style=flat-square)

<img src="assets/characters/tiers/codex@256.webp" width="126" alt="Codex 龙娘立绘" />
<img src="docs/images/pet-rest.png" width="168" alt="ZCode 黑狐娘戴上眼罩，气泡显示 Z.ai 每周积分剩余为零" />

<sub>左侧是 Codex 龙娘。右侧是 ZCode 黑狐娘休息立绘的示例，当前版额度用尽时气泡显示「不可用」，下方标出「已用 100%」。</sub>

</div>

[三步上手](#三步上手) · [没有额度数据](#看到桌宠但没有额度数据) · [常见问题](#常见问题) · [隐私与权限](#隐私与权限) · [完整功能](#完整功能与参考资料)

## 三步上手

1. **下载并安装。** 在 Windows 上运行 `setup.exe`，也可以在 [GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest) 选择同版本的 `Spectretta-Base-<版本>.exe`。安装包已包含运行所需的组件。
2. **先接入一个额度来源。** 首次启动会扫描本机配置，导入可用的账号和工具。你也可以在引导中选一个来源，填写信息并点「测试连接」，通过后再启用。这一步可以跳过，之后从桌宠右键菜单打开 **设置 → 账号与额度**。
3. **回到你平常用的 AI 工具。** 让窗口处于前台或开始一段会话，待 Spectretta 识别后单击桌宠，查看对应账号最近一次取得的余额或周期用量。来源提供重置时间时，气泡也会显示重置倒计时。点击气泡可以翻页。

以 Codex 为例，账号同时提供 5 小时和 7 天窗口时，点龙娘先看 5 小时用量，再点气泡翻到 7 天。百分比表示该窗口的已用比例。

## 看到桌宠但没有额度数据

- **先确认账号已启用。** 在 **设置 → 账号与额度** 找到对应账号，展开「连接与提醒设置」点「测试」。没找到账号时，可以点击「扫描本机配置」后重新扫描，也可以手动「添加账号」。
- **按实际用的线路接入。** 同一个工具可能使用官方套餐、按量 API 或中转站。确认气泡里的来源名称、账号和最后成功时间。Antigravity 桌面版与 Gemini CLI 各有自己的额度，Kimi 桌面版和 Moonshot API 余额也各自独立。
- **角色和额度分别识别。** 桌宠换了角色，说明识别到了工具或模型的线索。只有找到匹配的来源并成功读取，才会显示用量。有些工具只有识别或启动能力，比如 Trae、Windsurf，详细覆盖范围见下方的支持清单。
- **留意首次读取和旧数据。** Qoder 需要本机日志先出现额度快照。来源暂时不可用时，部分来源会保留上次成功结果，请对照时间戳。气泡能显示余额但还没有速率时，可以在正常使用一段时间后再看。

## 常见问题

**桌宠可以怎么操作？** 单击看额度，双击尝试唤起或聚焦当前工具，右键桌宠或托盘图标打开功能菜单。桌宠可以拖动，靠近屏幕或窗口边缘时会吸附。

**为什么额度用完了，角色没有休息？** 休息立绘只提供给部分角色，例如经典 DeepSeek 和 ZCode。切换还要求匹配到足够新的耗尽数据。自定义立绘优先显示。额度若只来自会话日志，桌宠会沿用常态立绘。

**速率数字怎么读？** 它是把最近的有效采样折算为每小时的消耗。默认每 5 分钟刷新，默认观察窗口为 15 分钟。采样需要有实际消耗，观测跨度至少 1 分钟。不同账号和窗口各自计算。

**升级入口在哪？** 打包版可在 **设置 → 关于** 检查更新。确认下载后，桌宠会在下载完成且空闲时安装更新并重启。覆盖安装沿用已有配置。安装器若提示仍有桌宠实例在运行，请先正常退出对应实例再重试。

## 隐私与权限

- **本机读取。** 工具识别会查看前台窗口、进程与本机会话活动。接入额度时按来源读取本机登录态、日志或你填写的凭据。Qoder 额度只读本机日志。
- **对外连接。** 联网额度源会用对应账号的凭据访问服务商或你配置的接口。保存在应用配置中的 API Key、Cookie 和 Access Token 使用 Windows DPAPI 保护。网络诊断会连接固定服务地址，调用质量读取本机 CC Switch 统计。
- **会话与模型。** Relay 启用后可读取受支持工具的本地会话以准备交接。向模型服务发送会话摘要请求需要启用相关组件、配置模型并单独确认。台词生成同样需要主动配置用途。需要把接手技能装进其他工具时，由你在设置里逐项操作。
- **功能开关。** 在 **设置 → 扩展组件** 管理模型 API、Relay 和 Schlenk。桌宠、外观与额度查询属于基础功能。网络异常提醒与调用质量后台观察默认关闭。

## 完整功能与参考资料

### 额度、会话与项目协作

- **桌宠与提醒。** 根据当前工具及其实际线路匹配额度来源。可查看余额、周期用量、重置时间及最近消耗，也可接收低余额、赠额等提醒。工具发布动态支持按来源静音。外观支持自定义立绘和全屏避让。
- **Spectretta Relay。** 从支持的工具里选当前或历史会话，生成接手指令。目标标有「带目录」时可以打开定位到的项目。「仅指令」的目标需要自己选择工作区。
- **Schlenk 项目协作。** 使用 Schlenk 管理项目时，可以从桌宠旁的值守条查看子会话和工单，再进入项目驾驶舱、任务树或架构图查看进度与待验收事项。
- **网络诊断与调用质量。** 右键菜单可打开监测窗口，检查当前线路或查看本机 CC Switch 的请求量、缓存命中率、首字延迟和错误率等统计。

<details>
<summary>查看额度、会话转接、项目驾驶舱与扩展设置截图</summary>

<p>
  <img src="docs/images/pet-balance.png" width="220" alt="DeepSeek 鲸鱼娘和余额气泡" />
  <img src="docs/images/pet-rate.png" width="220" alt="DeepSeek 额度气泡显示按小时折算的消耗速度" />
</p>

速率图为早期界面示例。当前版的采样窗口见上方「常见问题」。

<p>
  <img src="docs/images/relay-transfer.png" width="220" alt="Spectretta Relay 会话转接窗口" />
  <img src="docs/images/panel-cockpit.png" width="280" alt="Schlenk 项目驾驶舱和验收卡片" />
  <img src="docs/images/settings-extensions.png" width="280" alt="设置中的扩展组件页面" />
</p>

</details>

### 支持的工具与额度来源

<details>
<summary>查看额度来源与工具识别、会话读取、目标启动清单</summary>

#### 额度来源（`src/main/providers/`）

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

#### 工具识别、会话读取与启动（`src/main/tool-registry.js` & `src/main/config.js`）

内置目录可识别 19 个工具，其中 9 个支持 Relay 直接读取本地会话。读取需要启用 Relay 并能访问相应记录。目标列表会排除当前来源和自动回退的网页入口，以本机实际可用的启动方式为准。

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

额度列列出可用的来源，实际显示还取决于账号启用状态、线路匹配和读取结果。工具和模型使用同一个角色时，仍需分别核对额度归属。设置中还可以添加自定义工具。

</details>

### 角色立绘与互动

<details>
<summary>查看内置角色、状态差分与揉头互动</summary>

内置角色会随当前工具与模型切换。DeepSeek 提供经典与 Q 版两套常态立绘；除 Gemini 系外共展示 15 款常态角色。Gemini 另有通用、氢、碳、氩四套，各自带常态与工作图。额度耗尽、完成、待登录、重试等工作状态只切换对应差分。外观设置中的自定义立绘优先于内置图。

<p>
<img src="assets/characters/tiers/deepseek-classic@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典" />
<img src="assets/characters/tiers/deepseek-chibi@256.webp" width="84" alt="Q 版鲸鱼娘 · DeepSeek" />
<img src="assets/characters/tiers/codex@256.webp" width="84" alt="龙娘 · Codex" />
<img src="assets/characters/tiers/claude@256.webp" width="84" alt="Claude 娘" />
<img src="assets/characters/tiers/zcode@256.webp" width="84" alt="ZCode 黑狐娘 · 智谱 GLM" />
<img src="assets/characters/tiers/qwen@256.webp" width="84" alt="千问娘 · Qwen" />
<img src="assets/characters/tiers/kimi@256.webp" width="84" alt="Kimi 娘 · 月之暗面" />
<img src="assets/characters/tiers/grok@256.webp" width="84" alt="Grok 娘 · xAI" />
<img src="assets/characters/tiers/mimo@256.webp" width="84" alt="MiMo 娘 · 小米" />
<img src="assets/characters/tiers/hy@256.webp" width="84" alt="混元娘 · HY" />
<img src="assets/characters/tiers/minimax@256.webp" width="84" alt="MiniMax 娘 · 稀宇科技" />
<img src="assets/characters/tiers/llama@256.webp" width="84" alt="羊驼娘 · Llama" />
<img src="assets/characters/tiers/mistral@256.webp" width="84" alt="法棍猫娘 · Mistral" />
<img src="assets/characters/tiers/qoder@256.webp" width="84" alt="Qoder 娘" />
<img src="assets/characters/tiers/seed@256.webp" width="84" alt="豆包 · Seed" />
</p>

DeepSeek（经典与 Q 版）、Codex、Claude、ZCode、Qwen、Kimi、Grok、MiMo、混元、MiniMax、Llama、Mistral、Qoder、Seed。

<p>
<img src="assets/characters/tiers/gemini@256.webp" width="84" alt="哈基米 · Gemini 通用" />
<img src="assets/characters/tiers/gemini-hydrogen@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen" />
<img src="assets/characters/tiers/gemini-carbon@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon" />
<img src="assets/characters/tiers/gemini-argon@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon" />
<img src="assets/characters/tiers/gemini-working@256.webp" width="84" alt="哈基米 · Gemini 通用工作中" />
<img src="assets/characters/tiers/gemini-hydrogen-working@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen 工作中" />
<img src="assets/characters/tiers/gemini-carbon-working@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon 工作中" />
<img src="assets/characters/tiers/gemini-argon-working@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon 工作中" />
</p>

Gemini 的通用、氢、碳、氩四款皮肤。前四张为常态，后四张为工作状态。

- 经典 DeepSeek、ZCode、千问、Kimi、Grok、Qoder、混元和 MiMo 内置休息差分，实际切换取决于已匹配额度的数据状态。Q 版 DeepSeek 沿用常态立绘。
- Gemini CLI 只有在会话能可靠识别到氢、碳或氩模型时，才切换对应皮肤；识别不清时回退通用哈基米。
- Antigravity 默认共用通用 Gemini 的常态与工作两张图，额度与 Gemini CLI 独立。
- 同一个工具可能显示当前模型的角色。外观跟随和额度线路分别识别。
- 外观设置可为角色替换本机自定义立绘；自定义图优先于内置立绘和状态差分。DeepSeek 也可在经典与 Q 版之间切换。右键菜单、提示气泡配色与当前角色主题联动。

</details>

<details>
<summary>查看状态差分与揉头互动 GIF</summary>

<p>
<img src="assets/characters/tiers/codex-complete@256.webp" width="84" alt="龙娘 · Codex 完成提示" />
<img src="assets/characters/tiers/claude-signin@256.webp" width="84" alt="Claude 娘待登录" />
<img src="assets/characters/tiers/zcode-retry@256.webp" width="84" alt="ZCode 黑狐娘额度查询重试" />
</p>

从左到右为 Codex 完成、Claude 待登录、ZCode 重试。

<p>
<img src="assets/characters/tiers/deepseek-classic-rest@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典休息" />
<img src="assets/characters/tiers/zcode-rest@256.webp" width="84" alt="ZCode 黑狐娘休息" />
<img src="assets/characters/tiers/qwen-rest@256.webp" width="84" alt="千问娘 · Qwen 休息" />
<img src="assets/characters/tiers/kimi-rest@256.webp" width="84" alt="Kimi 娘休息" />
<img src="assets/characters/tiers/grok-rest@256.webp" width="84" alt="Grok 娘休息" />
<img src="assets/characters/tiers/qoder-rest@256.webp" width="84" alt="Qoder 娘休息" />
<img src="assets/characters/tiers/hy-rest@256.webp" width="84" alt="混元娘 · HY 休息" />
<img src="assets/characters/tiers/mimo-rest@256.webp" width="84" alt="MiMo 娘 · 小米休息" />
</p>

休息立绘包括经典 DeepSeek、ZCode、千问、Kimi、Grok、Qoder、混元、MiMo。

<p>
<img src="assets/characters/rub-deepseek.gif" width="84" alt="揉头互动 · 鲸鱼娘 DeepSeek" />
<img src="assets/characters/rub-codex.gif" width="84" alt="揉头互动 · 龙娘 Codex" />
</p>

DeepSeek 和 Codex 的揉头互动。

</details>

### 组件、升级和诊断

<details>
<summary>查看组件清单、Schlenk 路径、更新规则和诊断条件</summary>

Windows 基础安装包随附以下组件并支持在 **设置 → 扩展组件** 独立开关（契约详见 [docs/components.md](docs/components.md)）：

| 组件 | 定位 | 边界与说明 |
| --- | --- | --- |
| **基础安装包 (`base`)** | 核心常驻能力 | 桌宠与立绘渲染、本地台词、13 类额度查询与提醒、活动探测、消息中心与外观设置 |
| **模型 API (`model-api`)** | 扩展 · 可选 | 提供大模型台词生成；与 Relay 同装且经二次确认后，可为长会话生成转接摘要 |
| **Spectretta Relay (`handoff`)** | 扩展 · 可选 | 跨工具本地会话读取、转接窗口、工作区启动与 `handoff` / `takeover` 技能部署管理 |
| **Schlenk** | 协作 · 内置 CLI | 随包提供 Schlenk 0.5.1，支持值守条、驾驶舱、架构图与验收台账 |

### Schlenk 版本与路径

- Windows 安装器会从 Schlenk 的 GitHub Releases 检查最新正式版。有更新且下载校验通过时使用新版，离线、超时或校验失败时保留随包版。
- 启动时在应用用户数据目录下部署和检查 `pm-cli`，入口为 `pm-cli/bin/schlenk.mjs`，保留已有的更高版本。桌宠使用 Electron 自带的 Node.js 调用 CLI，无需全局安装 Schlenk 或 Node.js。外部工具和宿主仍需自行安装。
- 自动选择会比较内置版和 Windows 用户级 npm 全局版，选择版本较高的一份。同版优先全局版，以保留本机的 Dot 等增强适配。需要指定其他入口时，可在设置中填写绝对路径，或设置 `TEAM_PM_CLI`。设置里的自定义路径优先。

### 在线更新与升级
- 在 **设置 → 关于** 中可手动检查更新，打包版后台也会定期静默检查。检查更新不会自动下载；你确认下载并完成后，桌宠会静默安装并重启，无需再点安装。点下载时若设置页有未保存更改，会先保存，保存失败则留在设置页。转接进行中、设置页仍有未保存更改或正在下载时，会等空闲后再装。若配置未能保存，不会反复写盘，保存成功后会继续安装。普通退出不会因为已下载的更新而自动安装。
- 覆盖安装或外部更新只会请求**同一安装目录、同一配置**的桌宠正常退出：打包程序支持 `--quit-for-update`。没有实例时该参数立即退出，不开窗、不读写配置。`--restart` 会正常保存后重启一次，且不会把重启参数传给新进程。`--data-dir=` 隔离实例不会被默认退出请求带走。
- 安装器不会按进程名查杀，也不会强制结束桌宠。同一安装目录下只要还有默认实例、`--data-dir=` 隔离实例或身份不明的进程，都会拒绝覆盖；隔离实例需要先自行退出。若当前运行的是尚不支持正常退出接口的旧版，安装会中止并保留现有安装，需要先手动退出旧版。超时或退出失败同样中止覆盖。
- Windows 覆盖升级沿用原有安装目录、用户数据目录、已保存配置与开机自启设置。启动时会校验并补齐缺失或不匹配的随包组件，保留已有开关。要持续停用组件，请在设置里关闭它。静默更新完成后只会拉起一次新版本。

### 网络诊断与调用质量

右键桌宠，在菜单中打开 **网络诊断** 或 **调用质量**，可在同一监测窗口切换视图。窗口顶部可选择「跟随模型」或「统一配色」。

- **网络诊断**展示系统代理、服务路由、当前节点和近期异常。选择服务后点「立即检测」，也可点「检测全部」检查当前线路。
- **手动快比与深测**提供「快速对比」「三服务矩阵」和「长连接 · 约 1 分钟」。快比检查服务连接，深测增加连接保持观察。结果包含成功次数、延迟和长测状态，完整通过长测才会成为深测推荐。运行时可取消，关闭窗口后任务继续，重新打开可查看结果。
- **逐节点比较条件**为可读取的 FlClash 配置和 Windows 已注册的 Clash Verge 内核。比较时按需启动临时代理内核，结束后退出，不切换现有节点，也不改写系统代理。缺少内核时仍可检测当前线路，逐节点比较会显示不可用原因。
- **检测范围**限固定服务地址的连接状态。连接成功不代表登录、额度或模型生成成功，检测不会发起模型生成请求。
- **调用质量**只读本机 CC Switch 请求统计，按工具展示最近 24 小时的缓存命中率、首字延迟 P50、错误率、请求量、Tokens 用量及费用，每小时一组。缺少记录或指标时显示空状态，卡片数值取该指标最近有值的时段。
- **开关与隐私**在设置的通知选项中分别开启「网络异常提醒」和「调用质量」，两项默认关闭，关闭时仍可手动查看。开启后才进行相应后台观察及提醒，连续网络异常还可能触发连接检查与快速对比。调用质量读取本地统计，不上传请求内容。主动网络检测会连接固定服务地址，逐节点比较会读取代理配置并供临时内核建立连接，不向模型发送对话或生成请求。

</details>

### 架构与构建

当前源码版本为 **2.0.50**。可下载安装的版本与资产以 GitHub Releases 为准。

<details>
<summary>查看系统架构与 Relay 流程图</summary>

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
    M4["Spectretta Relay\n(handoff* / session-reader / skills)"]
    M5["Schlenk 适配器\n(team-radar / cockpit / module-tree)"]
  end

  subgraph UI["多窗口渲染层 (src/renderer)"]
    U1["桌宠与额度气泡\n(pet / pet-bubble / petmenu)"]
    U2["多 Agent 值守条\n(charrail)"]
    U3["项目驾驶舱与架构图\n(panel / moduletree / agentmap)"]
    U4["会话转接与设置中心\n(transfer / settings / onboarding)"]
  end

  L1 --> M1
  L2 --> M1
  L2 --> M4
  L3 --> M2
  L3 --> M3
  L4 --> M5

  M1 --> U1
  M1 --> U2
  M2 --> U1
  M2 --> U2
  M4 --> U4
  M5 --> U2
  M5 --> U3
  M3 --> U4
```

### Spectretta Relay 跨工具转接流程

```mermaid
flowchart LR
  S1["1. 选择来源\n自动跟随前台 或 手选工具与历史会话"] --> S2["2. 只读解析\n提取会话尾部上下文与真实工作目录"]
  S2 --> S3{"3. 接手模式"}
  S3 -->|"直接指针接手 (本地)"| S4["生成精简接手指令\n定位工作区并启动目标工具"]
  S3 -->|"可选模型摘要 (需 Model API)"| S5["二次确认后生成摘要\n携带上下文启动目标工具"]
```

</details>

<details>
<summary>查看源码运行、构建、测试和目录结构</summary>

### 环境要求与常用命令

在 Windows 10/11 x64 上使用 **Node.js 22.12** 或更新版本：

```powershell
npm ci        # 安装依赖
npm start     # 启动 Electron 开发版
npm test      # 运行全部回归与安全扫描测试
npm run test:panel  # 独立 Electron 面板项目绑定专项，使用隔离的 IPC 测试数据
npm run test:skills-ui  # 独立隐藏 Electron 技能界面专项
npm run dist  # 构建 Windows 安装包与组件包到 dist/editions
npm run pack  # 生成清洁源码发布包
```

- `npm run dist` 使用 `vendor/schlenk/` 中校验过的官方发行归档构建离线包，无需另行准备 Schlenk 源码或全局安装。

#### 主要源码目录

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

</details>

## 相关文档与许可说明

- [Agent 源码索引 (`agent-guide.json`)](docs/agent-guide.json) · [Windows 发布契约](docs/components.md) · [更新记录](CHANGELOG.md)
- [第三方素材说明](THIRD_PARTY_NOTICES.md) · [角色立绘致谢](assets/characters/CREDITS.md) · [Schlenk 协作仓库](https://github.com/n0nazur4/Schlenk)

### 许可说明

项目代码尚未选择开源许可证。单独再分发内置角色立绘、GIF 或音效前，请先核实素材授权。
