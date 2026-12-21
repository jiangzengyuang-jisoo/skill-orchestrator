![Skill Doctor for Codex](./docs/banner.svg)

# Skill Doctor

**让 Codex 按任务找技能，到需要时再读。** 已经装了很多 Skills？你可以直接说“整理这份销售明细，交付前再核对合计”，让 Codex 先找合适的方法，等报表做好再读取核对步骤。

**v0.4.1 公开内测** · Windows x64 本机版 Codex · 无需管理员权限 · 无需另装 Node.js

[下载 Windows 版](https://github.com/jiangzengyuang-jisoo/skill-doctor/releases/download/v0.4.1/Skill-Doctor-0.4.1-win-x64.zip) · [SHA-256 校验文件](https://github.com/jiangzengyuang-jisoo/skill-doctor/releases/download/v0.4.1/Skill-Doctor-0.4.1-win-x64.zip.sha256) · [安装与排错](./packaging/START-HERE.txt) · [工作原理](./docs/guide.md)

## 让 AI 助手安装

先在 Windows 上启动并登录一次 Codex。复制下面这段话，发给 Codex 本身或能操作这台电脑的 AI 助手。

```text
帮我安装 Skill Doctor v0.4.1，按以下指南下载、校验并预检。
https://github.com/jiangzengyuang-jisoo/skill-doctor/blob/v0.4.1/INSTALL.md
请在对话里解释两种模式的影响，等我选好再安装并验证。不要关闭 Codex。
```

**安装时可以继续对话。** 等手头的事做完，重启 Codex，开一个新对话使用。助手验证的是本机安装和配置，已经打开的对话不会自动获得新工具。

### 选哪种模式？

| 你的需求 | 对话中选择 | 手动安装入口 |
| --- | --- | --- |
| 让 Doctor 统一检索，按阶段加载，关闭原生技能列表的自动注入 | **独立托管** | `Managed.cmd` |
| 保持原有技能列表设置，个人技能仍由 Codex 加载，先试用 Doctor 的检索和内置技能 | **原生兼容** | `Install.cmd` |

两种模式都会备份并更新当前用户的 Codex 配置和全局指令，影响其他项目。已有技能留在原处。独立托管依赖本机 Codex 清单来识别插件和系统技能，清单不可用时会跳过这些技能。经常使用仅限手动调用或云端提供的技能，可以先选原生兼容。

**手动安装或升级**　下载并核对上方 ZIP，完整解压，双击表中对应的入口，核对提示后输入 Y。0.1.0 至 0.4.0 的原版安装可以直接升级，保留个人技能和调用记录。安装包尚未做发行者签名，请只使用可信来源的副本。

**v0.4.1 修复了 Windows 自定义路径导致的卸载和回滚残留。** 如果旧版安装时使用了缺少盘符的路径，请先补全为原安装位置的完整路径，再运行新版。详见[排错说明](./packaging/START-HERE.txt)。

## 验证安装

重启 Codex，在新对话里试一次。示例用的是内置技能，无需准备文件。

> 请用 Skill Doctor 搜索并读取 table-check。产品 A 卖出 12 件，单价 50 元。产品 B 卖出 8 件，单价 80 元。报表合计 1,340 元。请复算并指出差额。

正确合计是 **1,240 元**，报表多计 **100 元**。想确认它有没有读技能，打开 `%USERPROFILE%\.skill-doctor`，双击 `Open.cmd`，在「调用记录」里找 `table-check` 的「检索」和「读取」。每次重新运行都会刷新概览。

![Skill Doctor 本机概览，展示独立托管模式、示例任务、技能库、调用记录和体检提示](./docs/overview.png)

*截图来自隔离测试环境。技能数量和调用记录因人而异。*

## 平时怎么用？

- **按任务查找。** 独立托管能合并检索个人、受信项目、内置技能以及清单中可用的插件和系统技能。普通检索默认最多返回 3 个候选。
- **分阶段读取。** 先看摘要，选中后再取正文和必要的参考资料。脚本和模板提供位置，实际执行仍由 Codex 按权限处理。
- **查看调用记录。** 可以看到技能何时入选、正文何时返回，以及哪些目录或依赖需要检查。读取记录无法证明模型执行了每一步。

没有自己的技能也能试。包内带有表格核对、报告润色、来源整理、汇报规划、幻灯片排版和演讲复核 6 个示例。想添加自己的技能，请看[技能目录和格式](./docs/guide.md#技能和数据)。

## 切换和恢复

在 `%USERPROFILE%\.skill-doctor` 或自定义的 `SKILL_DOCTOR_HOME` 中运行管理脚本。切换后重启 Codex 并新建对话。

| 操作 | 入口 | 结果 |
| --- | --- | --- |
| 切换模式 | `Managed.cmd` / `Enable.cmd` | 分别启用独立托管 / 原生兼容 |
| 恢复原生 | `Restore-Native.cmd` | 停用 Doctor，恢复原设置，保留程序和记录 |
| 卸载 | `Uninstall.cmd` | 先完全退出 Codex。清除程序、概览和日志，保留个人技能和配置备份 |

## 数据与使用边界

Skill Doctor 在本机检索，不收集遥测，不需要额外 API Key。最近 200 条记录保存在本机，包含技能名、时间和匹配原因，不保存问题原文或技能正文。交给 Codex 的技能内容和路径可能进入模型上下文，对话仍消耗你自己的账户额度。

独立托管可以减少初始上下文中的技能说明，但检索和读取也需要工具调用。完整任务的 Token 消耗、交付时间和成品质量取决于具体任务。

目前仅支持 Windows x64 本机版 Codex。暂不支持 WSL、远程工作区和 macOS。遇到问题可[提交反馈](https://github.com/jiangzengyuang-jisoo/skill-doctor/issues)，请附模式、版本、复现步骤及脱敏报错，避免公开配置、日志和备份。

[AI 助手安装指南](./INSTALL.md) · [开发与验证](./docs/guide.md#开发与验证)
