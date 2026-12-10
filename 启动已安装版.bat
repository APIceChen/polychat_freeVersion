@echo off
chcp 65001 >nul
setlocal
title 聚言 PolyChat · 已安装版

rem 优先使用显式路径；否则从 per-user 安装目录挑选主程序（跳过 Uninstall*.exe）
set "APP=%POLYCHAT_INSTALLED_EXE%"
set "INSTALL_DIR=%LOCALAPPDATA%\Programs\polychat"
if not defined APP if exist "%INSTALL_DIR%" (
  for %%F in ("%INSTALL_DIR%\*.exe") do (
    echo %%~nxF | findstr /i /b "Uninstall" >nul
    if errorlevel 1 set "APP=%%~fF"
  )
)

if not defined APP (
  echo 未找到已安装版：
  echo   %INSTALL_DIR%
  echo.
  echo 请先安装 release 中的安装包，或设置 POLYCHAT_INSTALLED_EXE 指向主程序。
  pause
  exit /b 1
)

echo 聚言 PolyChat · 已安装版
echo 程序：%APP%
echo 数据目录由安装版自行管理，与源码开发版（.pc-run\dev）相互独立。
start "" "%APP%"