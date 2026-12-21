# Skill Orchestrator v0.4.1 · AI 助手安装指南

适用于有本机终端权限的助手。目标是给当前用户的 **Windows x64 本机版 Codex** 安装或升级 Skill Orchestrator。用户可以继续正在进行的对话。无需管理员权限，不关闭进程，不重启应用，不改变执行策略。

Skill Orchestrator 原名 Skill Doctor。为兼容已有安装，保留 `SKILL_DOCTOR_HOME`、`.skill-doctor`、`doctor.mjs` 和 `skill_doctor` 标识。无需重命名本机目录。

## 1. 取得并核验安装包

先确认用户要求安装，且已在这台电脑上启动过 Codex。使用目标用户自己的 Windows PowerShell 环境，沿用 `CODEX_HOME`、`SKILL_DOCTOR_HOME`。如果运行在 WSL、远端或隔离的临时用户目录，请停止并说明限制。不要另建 Codex 配置、读取登录凭据或上传配置内容。

如设置了自定义目录，请检查路径是否包含盘符或完整的 UNC 共享名。旧安装若使用了缺盘符的路径，请让用户核实安装时的完整目录，勿根据当前工作目录猜测盘符。

以下代码在临时目录下载 ZIP 和校验文件。已有这两个文件时可跳过下载，令 `$zip` 指向原版 ZIP 的绝对路径，校验文件应在旁边。下载失败时停止，不回退到其他版本或随机镜像。

```powershell
$ErrorActionPreference = 'Stop'
$release = 'https://github.com/jiangzengyuang-jisoo/skill-orchestrator/releases/download/v0.4.1'
$name = 'Skill-Orchestrator-0.4.1-win-x64.zip'
$work = Join-Path ([IO.Path]::GetTempPath()) ('SkillOrchestrator-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$zip = Join-Path $work $name
foreach ($file in @($name, "$name.sha256")) {
  Invoke-WebRequest -UseBasicParsing -Uri "$release/$file" -OutFile (Join-Path $work $file)
}
$zip
```

## 2. 只读预检

在新终端里先用上一步的绝对路径恢复 `$zip`。以下代码会核对本版本固定摘要和同名校验文件，并在新的临时目录解压。安装包尚未签名，摘要用于核对文件一致性。只使用可信来源。此步骤不写入 Codex 或 Skill Orchestrator 配置。

```powershell
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE') -ne 'AMD64' -or $env:PROCESSOR_ARCHITEW6432) {
  throw 'This package requires native Windows x64 PowerShell.'
}
$expected = '3c1a98cd7db52a3119e238178f0c6d1aa790980a342284023538a01791328543'
$slug = 'Skill-Orchestrator-0.4.1-win-x64'
$check = (Get-Content -LiteralPath "$zip.sha256" -Raw).Trim()
if ($check -ne "$expected  $slug.zip" -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
  throw 'Checksum mismatch. Stop installation.'
}
$stage = Join-Path ([IO.Path]::GetTempPath()) ('SkillOrchestrator-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
Expand-Archive -LiteralPath $zip -DestinationPath $stage
$runtime = Join-Path $stage "$slug\runtime"
$node = Join-Path $runtime 'node.exe'
$cli = Join-Path $runtime 'doctor.mjs'
$env:NODE_OPTIONS = $null
$env:NODE_PATH = $null
& $node $cli setup plan
if ($LASTEXITCODE -ne 0) { throw 'Preflight failed.' }
```

## 3. 在对话里选择

根据 JSON 中的 `current_version`、`current_mode` 和 `choices` 解释当前状态。标出不可用的选项及原因。请向用户说明：

> 这会为当前 Windows 账户备份并更新 Codex 配置和全局指令，注册两个本地 MCP 工具，影响其他项目。相关技能内容和路径可能进入模型上下文。旧版会原地升级，个人技能和调用记录保留。安装后需要重启 Codex 并新建对话。你想选哪种方式？
>
> - **独立托管**（managed）关闭自动注入的原生技能列表，由 Skill Orchestrator 统一检索并按阶段读取。插件和系统技能依赖本机清单，部分技能可能无法托管。
> - **原生兼容**（compatible）沿用安装前的技能列表设置，已有个人技能交给 Codex 加载，Skill Orchestrator 补充检索和内置技能。
> - **取消**，不写入配置。

若兼容选项的 `native_list` 为 `false`，明确提醒原设置已经关闭了原生列表。需要完全停用 Skill Orchestrator 时应使用 `Restore-Native.cmd`。不要把“原生兼容”误解为卸载。

**等待用户选择。** 如果用户已经明确选定模式并同意相应变更，可沿用该选择。未选择、取消或所选项 `available` 为 `false` 时不要应用。计划标识用于检查设置变化，不能代替授权。不要代输 Y，也不要将对话原文拼接到命令中。

## 4. 应用一次并验证

若终端环境已重置，先用原 ZIP 重跑第 2 步。核对对应选项的 `plan_id` 与用户确认时一致。发生变化则重新说明并确认。将下面的占位值替换成固定选项 `managed` 或 `compatible` 和该项对应的 64 位十六进制 `plan_id`。只运行选中的模式。

```powershell
$mode = '<mode>'
$planId = '<plan_id>'
& $node $cli setup apply $mode --confirm $planId
if ($LASTEXITCODE -ne 0) { throw 'Apply failed. Check the reported state.' }
& $node $cli setup verify
if ($LASTEXITCODE -ne 0) { throw 'Verification failed.' }
```

两次均要返回 `ok: true`、`configured: true`、`version: "0.4.1"` 和所选 `mode`。每条命令只输出一行 JSON，不弹窗。已有相同配置时 `change: false`，重复应用不会更换注册。任一检查失败就报告错误，保留用户改动，不手改配置、不删除锁或卸载旧版。

向用户说明**已写入并验证本地配置，当前对话尚未验证加载**。等手头任务结束，再重启 Codex 并开新对话，用 [README 的核对示例](./README.md#验证安装) 验证工具调用。需要恢复时，在默认的 `%USERPROFILE%\.skill-doctor` 或自定义安装目录双击 `Restore-Native.cmd`，重启后生效。无需保留本次新建的临时下载和解压目录，勿清理用户提供的文件。
