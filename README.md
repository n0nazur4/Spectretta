<div align="center">

# Spectretta

**点一下看还剩多少，额度用完，把手上的活交给另一款工具。**

桌宠跟着当前工具和模型换角色，余额、周期用量、重置时间随手可看。Codex、Antigravity 或 Claude Code 暂时用不了，就从本地会话准备接手指令，交给已经配置好的国产工具继续。

**[下载 Windows 安装程序](https://github.com/n0nazur4/Spectretta/releases/latest/download/setup.exe)**　·　**[观看演示](https://www.bilibili.com/video/BV1nW2GzMENq/)**　·　[版本与安装包](https://github.com/n0nazur4/Spectretta/releases/latest)

Windows 10 / 11 x64 · 2.0.50 · 安装包包含运行组件

项目作者 [n0nazur4](https://github.com/n0nazur4) · [角色作者与许可](#作者来源与许可)

</div>

<p align="center">
  <img src="assets/characters/tiers/codex@256.webp" height="150" alt="Codex 龙娘" />
  <img src="assets/characters/tiers/zcode@256.webp" height="150" alt="ZCode 黑狐娘" />
  <a href="docs/images/pet-balance.png"><img src="docs/images/pet-balance.png" height="150" alt="DeepSeek 鲸鱼娘与账户余额气泡，点击看大图" /></a>
  <a href="docs/images/relay-transfer.png"><img src="docs/images/relay-transfer.png" height="150" alt="Relay 选择接手工具与工作区，点击看大图" /></a>
</p>

<p align="center"><sub>Codex 龙娘 · ZCode 黑狐娘 · 余额查询 · 会话转接</sub></p>

[三步上手](#三步上手) · [额度怎么读](#额度怎么读) · [把工作交给下一款工具](#把工作交给下一款工具) · [故障排查](#故障排查) · [隐私与权限](#隐私与权限) · [完整功能与画廊](#完整功能与参考资料)

## 额度怎么读

**例如 Codex 的 5 小时额度已用满，周额度却还剩 81%。** 两个窗口分别计量，周额度还有余量时，仍可能需要等待 5 小时窗口重置。点桌宠看当前窗口，再点气泡翻页看另一窗口与倒计时。界面的「已用 19%」对应「剩余 81%」。

ZCode 可以在同一工具里使用多个模型。角色会跟随识别到的模型变化，额度还要匹配相应账号和线路。用智谱 Coding Plan 时看套餐窗口，换到 DeepSeek API 时看对应钱包。Kimi 桌面版与 Moonshot API 也各自计量。

<details>
<summary>查看额度来源、账单口径与重置规则</summary>

| 你正在用的线路 | 在桌边看什么 | 核对什么 |
| --- | --- | --- |
| Codex / ChatGPT、Claude 订阅等 | 各周期已用比例、重置时间 | 每个窗口分别看，倒计时来自来源数据 |
| ZCode 中的 GLM、DeepSeek、Moonshot、MiniMax 或中转 | 匹配到的套餐窗口或 API 余额 | 模型、来源名称和账号是否对应当前线路 |
| Antigravity 桌面版 | 桌面专属额度 | Gemini CLI 有独立的额度来源 |
| DeepSeek、Moonshot 等按量 API | 账户余额及来源提供的用量 | 钱包、币种与账号归属 |
| new-api / one-api 中转 | 账户余额，或令牌限额与用量 | 账户访问令牌和 API Key 的查询口径可能不同 |

**账单以服务商记录为准。** 气泡展示最近一次成功读取的数据。中转站的账户接口可提供账户余额和累计用量，API Key 的 billing 接口可能提供令牌限额与查询时段用量。无限额令牌可能只有用量，无法取得账户真实余额。调用质量页的费用来自本机 CC Switch 统计，读取范围与服务商账单不同。排查时先核对来源、账号、数据时间和查询口径。

重置倒计时依赖来源返回的时间。接口失败后保留的旧结果、Codex 会话日志回退或 Qoder 本地快照，都需要结合时间戳判断。桌宠查询不会为账号增加额度，也不会改变服务商的重置规则。

</details>

## 把工作交给下一款工具

当 Codex 短周期用满、Antigravity 暂时不可用，或 Claude Code 需要稍后再用时，可以把当前工作交给已配置好的 ZCode、DSH Desktop、Qoder、WorkBuddy 等目标。实际目标由本机安装、启动入口和 Relay 支持情况决定。

1. 在 **设置 → 扩展组件** 启用 **Spectretta Relay**，然后右键桌宠，选择 **转接到其他工具…**。
2. 选择 Codex、Antigravity、Claude Code 等受支持来源的当前或历史会话，确认工作区与会话内容。
3. 选择已配置好账号和模型的接手工具，点 **直接接手**。标有「带目录」的目标可以定位到项目，标有「仅指令」的目标需要你自己选工作区。
4. 目标工具打开后，在新对话中粘贴接手指令。若已经预填，直接检查内容。核对工作区、模型和任务后发送，让新工具继续。终端目标可能直接发送指令，请按气泡提示确认接手状态。

接班由你发起，目标工具使用自己的账号与额度。「直接接手」使用本地记录，可选的模型摘要会发送会话材料，需按下方隐私说明单独确认。内置支持 **19 个工具识别、13 类额度来源、9 个工具直接读取本地会话**，具体范围见下方清单。

## 三步上手

1. **安装。** 下载并运行 `setup.exe`，也可在 [GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest) 选择同版本的 `Spectretta-Base-<版本>.exe`。日常使用无需额外安装 Node.js，接手工具需要自行安装配置。
2. **接入额度。** 首次引导会扫描本机配置。选一个来源，填写必要信息，点「测试连接」并启用。也可以跳过，稍后在 **设置 → 账号与额度** 中扫描或添加账号。
3. **开始工作。** 回到平常使用的 AI 工具，让窗口处于前台或开始会话。识别后单击桌宠查看额度，点击气泡翻页。双击尝试唤起或聚焦当前工具，右键打开菜单，拖动可以调整位置。

## 故障排查

| 现象 | 先做这一步 |
| --- | --- |
| 有角色，没有额度 | 在 **设置 → 账号与额度** 确认账号已启用，展开「连接与提醒设置」点「测试」。识别工具和成功读取额度是两个环节 |
| 显示了另一条线路的余额 | 核对来源名称、账号和工具当前配置。官方订阅、API 与中转分别接入，ZCode 切换模型后也要匹配相应来源 |
| Codex 没有窗口数据 | 检查本机 ChatGPT 登录态。API Key 模式本身不提供 ChatGPT 订阅窗口，日志回退还要求存在未过期的额度记录 |
| Qoder 一直没读到额度 | 先正常使用 Qoder，让本机日志产生额度快照，再检查数据时间 |
| Relay 找不到会话或目标 | 确认 Relay 已开启，来源在下方的 9 个可读工具中且存在本地记录。检查目标是否安装并具有可用入口 |
| 网络检测正常，额度仍失败 | 到账号页测试具体来源。网络诊断只验证固定服务地址的连接状态，登录态、额度接口与模型调用需各自确认 |
| 安装器提示桌宠仍在运行 | 正常退出对应安装目录的桌宠实例，包括隔离配置实例，再重试安装 |

<details>
<summary>额度耗尽立绘、消耗速率与更新说明</summary>

- **休息立绘**仅部分角色提供，例如经典 DeepSeek 和 ZCode。切换还要求匹配到足够新的耗尽数据。自定义立绘优先，额度仅来自会话日志时沿用常态立绘。
- **消耗速率**把最近的有效采样折算为每小时消耗。默认每 5 分钟刷新，观察窗口为 15 分钟。需要实际消耗且观测跨度至少 1 分钟，各账号和窗口分别计算。
- **更新**可在 **设置 → 关于** 检查。确认下载后，下载完成并空闲时会安装更新并重启。覆盖安装沿用已有配置，详细等待条件与退出规则见下方组件说明。

<img src="docs/images/pet-rest.png" width="160" alt="ZCode 黑狐娘休息状态示例" />

上方 ZCode 休息状态示例对应额度耗尽，气泡显示「不可用」，下方标出「已用 100%」。其他来源的辅助信息可能显示重置时间等内容。

</details>

## 隐私与权限

- **本机读取。** 工具识别会查看前台窗口、进程与本机会话活动。额度接入按来源读取本机登录态、日志或你填写的凭据。Qoder 额度只读本机日志。
- **对外连接。** 联网额度源使用对应凭据访问服务商或你配置的接口。应用配置中的 API Key、Cookie 与 Access Token 使用 Windows DPAPI 保护。网络诊断连接固定服务地址，调用质量读取本机 CC Switch 统计。
- **会话与模型。** Relay 开启后可读取支持工具的本地会话以准备交接。向模型服务发送摘要请求需要启用相关组件、配置模型并单独确认。台词生成也需要主动配置用途。接手技能由你在设置中逐项安装到其他工具。
- **功能开关。** 在 **设置 → 扩展组件** 管理模型 API、Relay 与 Schlenk。桌宠、外观、额度查询是基础功能。网络异常提醒与调用质量后台观察默认关闭。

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

速率图为早期界面示例。采样窗口见上方「额度耗尽立绘、消耗速率与更新说明」。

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
| **Gemini CLI** | 官方接入 / 中转 | 支持 OAuth 凭据或中转接口。Gemini 桌面/网页版不误挂 CLI 额度 | Gemini |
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

内置角色会随当前工具与模型切换。DeepSeek 提供经典与 Q 版两套常态立绘。除 Gemini 系外共展示 15 款常态角色。Gemini 另有通用、氢、碳、氩四套，各自带常态与工作图。额度耗尽、完成、待登录、重试等工作状态只切换对应差分。外观设置中的自定义立绘优先于内置图。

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
- Gemini CLI 只有在会话能可靠识别到氢、碳或氩模型时，才切换对应皮肤。识别不清时回退通用哈基米。
- Antigravity 默认共用通用 Gemini 的常态与工作两张图，额度与 Gemini CLI 独立。
- 同一个工具可能显示当前模型的角色。外观跟随和额度线路分别识别。
- 外观设置可为角色替换本机自定义立绘。自定义图优先于内置立绘和状态差分。DeepSeek 也可在经典与 Q 版之间切换。右键菜单、提示气泡配色与当前角色主题联动。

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

Windows 基础安装包随附以下组件并支持在 **设置 → 扩展组件** 独立开关（契约详见 [docs/components.md](docs/components.md)），

| 组件 | 定位 | 边界与说明 |
| --- | --- | --- |
| **基础安装包 (`base`)** | 核心常驻能力 | 桌宠与立绘渲染、本地台词、13 类额度查询与提醒、活动探测、消息中心与外观设置 |
| **模型 API (`model-api`)** | 扩展 · 可选 | 提供大模型台词生成。与 Relay 同装且经二次确认后，可为长会话生成转接摘要 |
| **Spectretta Relay (`handoff`)** | 扩展 · 可选 | 跨工具本地会话读取、转接窗口、工作区启动与 `handoff` / `takeover` 技能部署管理 |
| **Schlenk** | 协作 · 内置 CLI | 随包提供 Schlenk 0.5.1，支持值守条、驾驶舱、架构图与验收台账 |

### Schlenk 版本与路径

- Windows 安装器会从 Schlenk 的 GitHub Releases 检查最新正式版。有更新且下载校验通过时使用新版，离线、超时或校验失败时保留随包版。
- 启动时在应用用户数据目录下部署和检查 `pm-cli`，入口为 `pm-cli/bin/schlenk.mjs`，保留已有的更高版本。桌宠使用 Electron 自带的 Node.js 调用 CLI，无需全局安装 Schlenk 或 Node.js。外部工具和宿主仍需自行安装。
- 自动选择会比较内置版和 Windows 用户级 npm 全局版，选择版本较高的一份。同版优先全局版，以保留本机的 Dot 等增强适配。需要指定其他入口时，可在设置中填写绝对路径，或设置 `TEAM_PM_CLI`。设置里的自定义路径优先。

### 在线更新与升级
- 在 **设置 → 关于** 中可手动检查更新，打包版后台也会定期静默检查。检查更新不会自动下载。你确认下载并完成后，桌宠会静默安装并重启，无需再点安装。点下载时若设置页有未保存更改，会先保存，保存失败则留在设置页。转接进行中、设置页仍有未保存更改或正在下载时，会等空闲后再装。若配置未能保存，不会反复写盘，保存成功后会继续安装。普通退出不会因为已下载的更新而自动安装。
- 覆盖安装或外部更新只会请求**同一安装目录、同一配置**的桌宠正常退出，打包程序支持 `--quit-for-update`。没有实例时该参数立即退出，不开窗、不读写配置。`--restart` 会正常保存后重启一次，且不会把重启参数传给新进程。`--data-dir=` 隔离实例不会被默认退出请求带走。
- 安装器不会按进程名查杀，也不会强制结束桌宠。同一安装目录下只要还有默认实例、`--data-dir=` 隔离实例或身份不明的进程，都会拒绝覆盖。隔离实例需要先自行退出。若当前运行的是尚不支持正常退出接口的旧版，安装会中止并保留现有安装，需要先手动退出旧版。超时或退出失败同样中止覆盖。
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

源码运行需要 Windows 10 / 11 x64 和 **Node.js 22.12** 或更新版本。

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
