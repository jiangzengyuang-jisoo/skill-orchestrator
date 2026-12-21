export const actions = {
  Install: "install",
  Open: "overview",
  Managed: "managed",
  "Restore-Native": "restore",
  Enable: "enable",
  Disable: "disable",
  Uninstall: "uninstall",
} as const;

export function launcher(name: keyof typeof actions, installed = false) {
  const location = installed ? "%~dp0app" : "%~dp0runtime";
  const node = location + "\\node.exe";
  const main = location + "\\doctor.mjs";
  const invoke = ' "' + main + '" ' + actions[name] + " %OPEN_VIEW%";
  const pause = "if not defined SKILL_DOCTOR_NO_OPEN pause";
  const fail = ["echo 缺少运行文件。请完整解压 ZIP 后再运行。", pause, "exit /b 1"];
  const lines = [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    "chcp 65001 >nul",
    'set "NODE_OPTIONS="',
    'set "NODE_PATH="',
    'set "OPEN_VIEW=--open"',
    'if defined SKILL_DOCTOR_NO_OPEN set "OPEN_VIEW="',
    ...(installed ? ['set "SKILL_DOCTOR_HOME=%~dp0."'] : []),
    'if not exist "' + node + '" goto missing',
    'if not exist "' + main + '" goto missing',
  ];
  if (installed && name === "Uninstall") {
    // Windows locks a running executable. Run a temporary copy, and read the
    // entire final command group before the uninstaller removes this .cmd.
    lines.push(
      // Ask before allocating a temporary runtime, even when the user closes
      // this console instead of answering. Only an explicit yes returns 10.
      'set "ERRORLEVEL="',
      '"' + node + '" "' + main + '" confirm-uninstall',
      'if "%errorlevel%"=="10" goto approved',
      'if "%errorlevel%"=="0" goto cancelled',
      pause,
      "exit /b 1",
      ":cancelled",
      pause,
      "exit /b 0",
      ":approved",
      "if not defined TEMP goto failed",
      'set "work=%TEMP%\\SkillDoctor-%RANDOM%-%RANDOM%"',
      'md "%work%" || goto failed',
      'copy /b "' + node + '" "%work%\\node.exe" >nul || goto incomplete',
      "(",
      '"%work%\\node.exe"' + invoke + " --confirmed",
      'if errorlevel 1 (set "failed=1") else (set "failed=")',
      'del /q "%work%\\node.exe"',
      'rd "%work%"',
      pause,
      // Drop the batch context before exiting so cmd cannot reread a removed file.
      "if defined failed ((goto) 2>nul & exit /b 1) else ((goto) 2>nul & exit /b 0)",
      ")",
      ":incomplete",
      'if exist "%work%\\node.exe" del /q "%work%\\node.exe"',
      'rd "%work%"',
      ":failed",
      "echo 无法创建临时卸载程序，请从完整的解压目录运行 Uninstall.cmd。",
      pause,
      "exit /b 1",
    );
  } else {
    lines.push('"' + node + '"' + invoke, 'set "rc=%errorlevel%"', pause, "exit /b %rc%");
  }
  return [...lines, ":missing", ...fail, ""].join("\r\n");
}
