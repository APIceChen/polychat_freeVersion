# 聚言 PolyChat · 清理临时打包输出与测试快照
$ErrorActionPreference = 'SilentlyContinue'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Here

Write-Host '正在清理打包输出与测试快照…'
Write-Host ''

$patterns = @('build-gh-*', 'build-out*', 'build-installer*', 'dist')
foreach ($p in $patterns) {
  Get-ChildItem -Directory -Filter $p | Remove-Item -Recurse -Force
}
Remove-Item 'test\shots' -Recurse -Force
Get-ChildItem 'test' -Directory -Filter '.tmp-*' | Remove-Item -Recurse -Force
Get-ChildItem 'test' -File -Filter '.pre-*.json' | Remove-Item -Force

$left = @()
foreach ($p in $patterns) {
  $left += Get-ChildItem -Directory -Filter $p
}
$left += Get-ChildItem 'test' -Directory -Filter '.tmp-*'
$left += Get-ChildItem 'test' -File -Filter '.pre-*.json'

if ($left.Count -gt 0) {
  Write-Host '部分 app.asar 仍被占用。' -ForegroundColor Yellow
  Write-Host '通常是 Qoder 正在索引构建目录。' -ForegroundColor Yellow
  Write-Host '请完全退出 Qoder 后重新运行本脚本。' -ForegroundColor Yellow
  Write-Host '源码与 docs 不受影响。' -ForegroundColor DarkGray
  exit 1
}

Write-Host '完成：打包输出与测试快照已清理。' -ForegroundColor Green
Write-Host 'build\ 图标资源保留。' -ForegroundColor DarkGray
exit 0