# Spectretta

面向 Windows 10/11 x64 的 AI 编程桌宠与多源额度监控工具。集活跃工具自动跟随、多源余额与窗口提醒、跨工具会话转接（**Spectretta Relay**）以及多 Agent 协作值守（**Schlenk** 集成）于一体。

## 核心特性

- **活跃工具与模型自动跟随**：识别当前活跃的 AI 编程工具与模型，自动切换对应角色立绘与主题配色；支持额度用尽休息差分、并行 3 个及以上模型时切换 Harness 立绘，以及与角色联动的自绘右键菜单和 Tooltip。
- **多源额度与用量提醒**：按工具实际线路与账号自动路由；支持低余额、重置与赠额主动气泡提醒，共享钱包展示最新已验证余额并区分首次读取失败，7 天不活跃源自动隐藏，并支持订阅工具官方动态。
- **Spectretta Relay 跨工具会话转接**：支持手选来源工具与历史会话，生成精简接手指令并按工作区启动目标工具；可在设置中逐项部署或修复 `handoff` / `takeover` 技能，同时保留外部工具托管的技能。
- **Schlenk 多 Agent 值守与项目面板**：桌宠旁展示值守条与 Codex GPT 子会话芯片（优先显示精确工单可读名），内置项目驾驶舱、Agent 架构图、模块树与按项目隔离的验收确认。
- **模块化扩展架构**：基础安装包随附 **模型 API**、**Spectretta Relay** 与 **Schlenk 0.5.1**，各组件状态与开关可在设置中独立管理。

## 支持的工具与额度源

| 类别 | 已支持对象 | 说明 |
| --- | --- | --- |
| 官方订阅 / 桌面工具 | Codex / ChatGPT、Claude Code、Cursor / Grok Bot、Gemini CLI、Antigravity 桌面版、智谱 GLM / Z.ai (ZCode)、Kimi 桌面版、Qoder、MiniMax M Plan | Antigravity 独立于 Gemini CLI 并支持分池状态与临时失败快照保留；Qoder 只读本机日志快照 |
| 按量 API / 中转站 | DeepSeek 官方、Moonshot (Kimi API)、MiniMax API、new-api / one-api 中转站、自定义 JSON 接口 | 区分官方 Harness 与按量 API / 中转线路，支持自动路由与测试连接 |
| 工具识别与会话生态 | DSH Desktop、Trae、Windsurf、Kiro、CodeBuddy、WorkBuddy、Pi、元宝（及上述工具） | 内置进程/会话识别、启动配置与角色预设映射 |

## 安装与更新

1. 从 [GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest) 下载 `Spectretta-Base-<版本>.exe` 并运行。
2. 首次启动会自动扫描导入本机配置，也可打开 **设置 → 工具 → 导入本机配置** 选取账号，或在 **账号与额度** 手动添加、测试连接后保存。
3. 已安装版本可在 **设置 → 关于** 检查与静默下载更新，完成后点击 **重启并安装**；同一页面也提供发布页手动安装包入口。覆盖升级沿用原安装目录、已有配置与开机自启设置。

## 日常使用

- **额度与气泡**：单击桌宠显示额度气泡，点击气泡翻页；右键桌宠或系统托盘图标打开菜单，双击桌宠唤起对应工具。
- **值守条与项目面板**：桌宠旁值守条展示活跃角色与子会话进度；在项目面板查看工单、进展、验收与架构图，切换项目时异步状态按项目隔离。
- **接手与转接**：从桌宠菜单选择来源会话与目标工具；在 **设置 → 接手与转接** 可检查会话来源并按工具部署或修复接手技能。
- **模型台词**：在 **设置 → 扩展组件 → 台词生成** 配置模型接口与 API Key；额度查询凭据统一在 **账号与额度** 管理。

## 安全与隐私

- 本地配置中的敏感凭据采用 **Windows DPAPI** 加密保护，并在写入失败时保留权威备份以防凭据丢失。
- 本机对话记录（如 Codex、Claude、Antigravity、MiniMax Code、Qoder）及 Qoder 本地额度日志均以只读方式采集，不自动上传个人凭据。

## 从源码运行与构建

需要 Windows 10/11 x64 与 Node.js 22.12 或更新版本：

```text
npm ci        # 安装依赖
npm start     # 运行开发版
npm test      # 运行回归测试
npm run dist  # 构建 Windows 发布产物到 dist/editions
npm run pack  # 生成源码包
```

`npm run dist` 会从同级 `schlenk` 源码目录或本机全局安装读取 Schlenk 0.5.x（也可用 `TEAM_PM_SRC` 指定路径）。Windows CI 使用仓库变量 `SCHLENK_REPOSITORY` 与 `SCHLENK_REF`（固定提交 SHA），私有仓另需只读的 `SCHLENK_READ_TOKEN`。

## 文档与索引

[Agent 源码索引](https://github.com/n0nazur4/Spectretta/blob/main/docs/agent-guide.json) · [Windows 发布契约](docs/components.md) · [更新记录](CHANGELOG.md) · [第三方素材说明](THIRD_PARTY_NOTICES.md) · [Schlenk 仓库](https://github.com/n0nazur4/Schlenk)

## 许可

项目代码尚未选择开源许可证。内置角色、GIF 与音效的再分发授权尚未核实。
