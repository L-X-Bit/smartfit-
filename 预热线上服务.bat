@echo off
chcp 65001 >nul
title 智练 SmartFit · 答辩前预热线上服务
cd /d "%~dp0"

echo ============================================================
echo   智练 SmartFit · 答辩前预热线上服务
echo ------------------------------------------------------------
echo   作用：让云端免费实例从休眠中被唤醒，评委点开链接时
echo         不用等 20~30 秒。
echo   建议：答辩开始前 5~10 分钟双击本文件，看到「已唤醒」即可。
echo         想全程挂住不掉线，用下面第二行命令。
echo ============================================================
echo.

set "NODE_EXE=node"
where node >nul 2>nul || (
  if exist "D:\node.exe" set "NODE_EXE=D:\node.exe"
)

echo [1/1] 开始预热（首次可能需要 20~30 秒，请稍候）...
echo.
"%NODE_EXE%" tools\warmup.mjs

echo.
echo ------------------------------------------------------------
echo   提示：想在整个答辩期间持续保活，请在 PowerShell 里执行
echo         node tools\warmup.mjs --watch
echo ------------------------------------------------------------
pause
