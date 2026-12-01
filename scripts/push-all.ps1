# scripts/push-all.ps1 — 一条命令同时推送到 GitHub 与 Gitee（两个远程保持同源）
#
# 用法：
#   pwsh -File .\scripts\push-all.ps1 -Message "feat: xxx"
#   pwsh -File .\scripts\push-all.ps1              # 工作区干净时只推送
#
# 约定：本地分支 main 同时跟踪 origin（GitHub）与 gitee（Gitee）。

param(
  [string]$Message = ''
)

$ErrorActionPreference = 'Stop'
$env:GIT_TERMINAL_PROMPT = '0'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'main') {
  Write-Warning "当前分支是 $branch，脚本按 main 推送；如需继续请先切回 main"
}

$status = git status --porcelain
if ($status) {
  if (-not $Message) {
    throw '有未提交的改动：请加 -Message "提交说明"，或先手动提交后再运行'
  }
  git add -A
  git commit -m $Message
  Write-Host "已提交：$Message" -ForegroundColor Green
} else {
  Write-Host '工作区干净，直接推送' -ForegroundColor DarkGray
}

$remotes = @('origin', 'gitee')
$failed = @()
foreach ($remote in $remotes) {
  $exists = (git remote) -split "`n" | Where-Object { $_.Trim() -eq $remote }
  if (-not $exists) {
    Write-Warning "缺少远程 $remote，已跳过"
    $failed += $remote
    continue
  }
  # GitHub 在国内网络下偶发 443 超时，这里重试 3 次（间隔递增）再判定失败
  $ok = $false
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    Write-Host ("推送到 $remote (第 $attempt 次) ...") -ForegroundColor Cyan
    git push $remote main
    if ($LASTEXITCODE -eq 0) { $ok = $true; break }
    if ($attempt -lt 3) { Start-Sleep -Seconds (6 * $attempt) }
  }
  if (-not $ok) {
    # 一个远程失败不影响另一个：网络抖动时常见，稍后重跑即可
    Write-Warning "推送 $remote 失败（网络或凭据），继续推送其它远程"
    $failed += $remote
  }
}

git fetch --all --quiet 2>$null
Write-Host ''
Write-Host '===== 推送结果 =====' -ForegroundColor Green
git log --oneline -1
Write-Host ("GitHub (origin) 差量: " + ((git rev-list --left-right --count origin/main...HEAD 2>$null) -replace "`t", ' / '))
Write-Host ("Gitee  (gitee)  差量: " + ((git rev-list --left-right --count gitee/main...HEAD 2>$null) -replace "`t", ' / '))
if ($failed.Count) {
  Write-Warning ("以下远程未推送成功，请稍后重跑： " + ($failed -join ', '))
  exit 1
}
Write-Host '两个远程均已同步' -ForegroundColor Green
