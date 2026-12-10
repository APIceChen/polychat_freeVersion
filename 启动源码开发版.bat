@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title 聚言 PolyChat · 源码开发版

set "DEV_DATA=%CD%\.pc-run\dev"
set "DEBUG_ARGS="
if defined POLYCHAT_DEV_DEBUG_PORT set "DEBUG_ARGS=--remote-debugging-port=%POLYCHAT_DEV_DEBUG_PORT%"
if not exist "%DEV_DATA%" mkdir "%DEV_DATA%"

echo 聚言 PolyChat · 源码开发版
echo 数据目录：%DEV_DATA%
echo 与已安装版相互独立；此窗口关闭或应用退出后结束。
echo 热刷新：保存 src 下代码自动重载；Ctrl+R / F5 重载，Ctrl+Shift+R 重启。
echo.

call "%~dp0node_modules\.bin\electron.cmd" . --user-data-dir="%DEV_DATA%" %DEBUG_ARGS%
if errorlevel 1 (
  echo.
  echo 启动失败：请确认已执行 npm install。
  pause
)