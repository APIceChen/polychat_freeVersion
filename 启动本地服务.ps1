# 聚言 PolyChat 本地平台一键启动（Ollama / Open WebUI / Hermes / OpenCode）
# 用法：右键「使用 PowerShell 运行」，或在 PowerShell 执行：
#   powershell -ExecutionPolicy Bypass -File "D:\北京象新力项目\个人文档\创意开发\polychat\启动本地服务.ps1"
#
# 访问地址（启动完成后）：
#   聚言 PolyChat 桌面本体（另开「启动源码开发版.bat」或「启动已安装版.bat」）
#   Open WebUI（Ollama 图形界面） http://127.0.0.1:3000
#   Hermes Dashboard              http://127.0.0.1:9119
#   OpenCode Web                  http://127.0.0.1:41730
#   Ollama API                    http://127.0.0.1:11434
#   聚言 MCP / OpenAI 供给         http://127.0.0.1:17322/mcp  ·  /v1
#
# PolyChat 令牌轮换后，需同步更新：
#   ~/.config/opencode/opencode.json 的 mcp.polychat.headers.Authorization
#   %LOCALAPPDATA%\hermes\config.yaml 的 model.api_key 与 MCP Authorization

$ErrorActionPreference = 'Continue'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Parent = Split-Path -Parent $Here
$LogDir = Join-Path $env:LOCALAPPDATA 'poly-stack-logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$env:TMP = Join-Path $env:LOCALAPPDATA 'Temp'
$env:TEMP = $env:TMP

function Test-Port([int]$Port) {
  try {
    $c = New-Object Net.Sockets.TcpClient
    $c.Connect('127.0.0.1', $Port)
    $ok = $c.Connected
    $c.Close()
    return $ok
  } catch { return $false }
}

function Start-Service-Cmd([int]$Port, [string]$Name, [string]$File, [string[]]$ArgList, [string]$WorkDir) {
  if (Test-Port $Port) { Write-Host ("  [已在运行] {0,-12} 端口 {1}" -f $Name, $Port) -ForegroundColor DarkGray; return }
  if (-not (Test-Path $File)) { Write-Host ("  [未安装]   {0}：{1}" -f $Name, $File) -ForegroundColor Yellow; return }
  $out = Join-Path $LogDir ($Name + '.out.log')
  $err = Join-Path $LogDir ($Name + '.err.log')
  Start-Process -FilePath $File -ArgumentList $ArgList -WorkingDirectory $WorkDir -WindowStyle Hidden `
    -RedirectStandardOutput $out -RedirectStandardError $err | Out-Null
  Start-Sleep -Seconds 3
  if (Test-Port $Port) { Write-Host ("  [已启动]   {0,-12} 端口 {1}" -f $Name, $Port) -ForegroundColor Green }
  else { Write-Host ("  [启动中]   {0,-12} 端口 {1}（详见 {2}）" -f $Name, $Port, $err) -ForegroundColor Yellow }
}

Write-Host '=== 聚言 PolyChat 本地平台 ===' -ForegroundColor Cyan

# 0) Ollama（模型库在项目内 models\ollama，避免占用 C 盘；models/ 已在 .git/info/exclude 忽略）
$OllamaModels = Join-Path $Here 'models\ollama'
if (Test-Path $OllamaModels) { $env:OLLAMA_MODELS = $OllamaModels }
$OllamaExe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
Start-Service-Cmd 11434 'ollama' $OllamaExe @('serve') $Parent

# 1) Open WebUI（Ollama 图形界面，本地免登录；首次打开需创建本地管理员）
$Token = ''
$CfgPath = Join-Path $env:USERPROFILE '.config\opencode\opencode.json'
if (Test-Path $CfgPath) {
  try {
    $cfg = Get-Content -Raw -Encoding UTF8 $CfgPath | ConvertFrom-Json
    $Token = ([string]$cfg.mcp.polychat.headers.Authorization) -replace '^Bearer\s+', ''
  } catch { }
}
if (-not $Token) { $Token = $env:POLYCHAT_TOKEN }

$env:OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:RAG_EMBEDDING_ENGINE = 'ollama'
$env:RAG_EMBEDDING_MODEL = 'nomic-embed-text'
$env:RAG_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:RAG_EMBEDDING_MODEL_AUTO_UPDATE = 'false'
$env:ENABLE_RAG_WEB_SEARCH = 'false'
$env:OFFLINE_MODE = 'true'
$env:HF_HUB_OFFLINE = '1'
$env:ENABLE_OPENAI_API = 'true'
$env:OPENAI_API_BASE_URLS = 'http://127.0.0.1:17322/v1;http://127.0.0.1:8080/v1'
$env:OPENAI_API_KEYS = if ($Token) { $Token + ';local' } else { ';local' }
$env:WEBUI_URL = 'http://127.0.0.1:3000'
$env:WEBUI_AUTH = 'false'
$env:DATA_DIR = Join-Path $env:LOCALAPPDATA 'open-webui-data'
$WebUIExe = Join-Path $env:LOCALAPPDATA 'open-webui-venv\Scripts\open-webui.exe'
Start-Service-Cmd 3000 'open-webui' $WebUIExe @('serve','--host','127.0.0.1','--port','3000') $env:LOCALAPPDATA

# 2) Hermes Dashboard（模型走聚言 /v1，MCP 挂聚言）
$HermesExe = Join-Path $env:USERPROFILE '.local\bin\hermes.exe'
Start-Service-Cmd 9119 'hermes' $HermesExe @('dashboard','--no-open') $Parent

# 3) OpenCode Web（provider：聚言 + Ollama）
$OpenCodeExe = Join-Path $env:APPDATA 'npm\node_modules\opencode-ai\bin\opencode.exe'
if ($Token) { $env:POLYCHAT_TOKEN = $Token }
Start-Service-Cmd 41730 'opencode' $OpenCodeExe @('web','--port','41730','--hostname','127.0.0.1') $Parent

Write-Host ''
Write-Host '访问地址：' -ForegroundColor Cyan
Write-Host '  Ollama Web UI   http://127.0.0.1:3000'
Write-Host '  Hermes          http://127.0.0.1:9119'
Write-Host '  OpenCode        http://127.0.0.1:41730'
Write-Host '  Ollama API      http://127.0.0.1:11434'
Write-Host '  聚言 MCP        http://127.0.0.1:17322/mcp'
Write-Host '  聚言 /v1        http://127.0.0.1:17322/v1'
Write-Host ''
Write-Host ('日志目录：' + $LogDir) -ForegroundColor DarkGray
Write-Host 'Open WebUI 首次打开需在页面上创建本地管理员账号（仅本机）。' -ForegroundColor DarkGray