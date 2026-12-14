# ============================================================
#  一键发布：打包 → 上传 GitHub Release → 同步源码
#  用法：
#    双击「发布.bat」
#    或：powershell -ExecutionPolicy Bypass -File tools\release.ps1
#  可选参数：
#    -Version 0.2.0    指定版本（默认自动 +1）
#    -Notes "说明"     更新说明（不填会问）
#    -Token xxx        GitHub token（默认读 data\.gh-token）
#    -DryRun           只打包、不发布
# ============================================================
param(
  [string]$Version = '',
  [string]$Notes = '',
  [string]$Token = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$owner = 'siwusi454'
$repo = '454-ai-pet'

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Ok($m) { Say ('  OK  ' + $m) 'Green' }
function Warn2($m) { Say ('  !!  ' + $m) 'Yellow' }

Say '========================================' 'Cyan'
Say '  发布新版本' 'Cyan'
Say '========================================' 'Cyan'

# ---------- 0) token ----------
$tokenFile = Join-Path $root 'data\.gh-token'
if (-not $Token) {
  if (Test-Path $tokenFile) {
    $Token = (Get-Content $tokenFile -Raw -Encoding utf8).Trim()
  } elseif ($env:GH_TOKEN) {
    $Token = $env:GH_TOKEN
  }
}
if (-not $Token) {
  Say '第一次发布，需要 GitHub Token（GitHub → Settings → Developer settings → Personal access tokens，权限 Contents + Administration 读写）'
  $secure = Read-Host '粘贴 token（输入时不显示）' -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $Token = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $Token = $Token.Trim()
  if (-not $Token) { throw '没有 token，退出了' }
  New-Item -ItemType Directory -Force -Path (Split-Path $tokenFile) | Out-Null
  [IO.File]::WriteAllText($tokenFile, $Token, [Text.UTF8Encoding]::new($false))
  Ok ('token 已保存到 ' + $tokenFile)
} else {
  Ok '用已有的 token'
}
$env:GH_TOKEN = $Token

# ---------- 1) 版本号：默认自动 +1 ----------
$pkgPath = Join-Path $root 'package.json'
$pkg = Get-Content $pkgPath -Raw -Encoding utf8 | ConvertFrom-Json
$cur = [string]$pkg.version
if (-not $Version) {
  $parts = $cur.Split('.')
  while ($parts.Count -lt 3) { $parts += '0' }
  $parts[-1] = [string]([int]$parts[-1] + 1)
  $Version = ($parts -join '.')
}
Say ('版本：' + $cur + ' → ' + $Version)

# ---------- 2) 更新说明 ----------
if (-not $Notes) {
  $Notes = Read-Host '本次更新说明（直接回车 = 用默认文案）'
}
if (-not $Notes) { $Notes = '更新到 v' + $Version }

# ---------- 3) 打包 ----------
Say '[1/3] 打包…'
& (Join-Path $PSScriptRoot 'pack.ps1') -Version $Version -BaseUrl ("https://github.com/$owner/$repo/releases/download/v$Version")
if ($LASTEXITCODE -ne 0) { throw '打包失败' }

# ---------- 4) 发布 ----------
if ($DryRun) {
  Say '[2/3] -DryRun：跳过发布' 'Yellow'
} else {
  Say '[2/3] 上传到 GitHub Release…'
  $node = Join-Path $root 'runtime\node.exe'
  if (-not (Test-Path $node)) { $node = 'node' }
  & $node (Join-Path $PSScriptRoot 'release.mjs') --owner $owner --repo $repo --notes $Notes
  if ($LASTEXITCODE -ne 0) { throw '发布失败' }
}

# ---------- 5) 同步源码 ----------
if ($DryRun) {
  Say '[3/3] -DryRun：跳过源码同步' 'Yellow'
} else {
  Say '[3/3] 同步改过的源码…'
  $node = Join-Path $root 'runtime\node.exe'
  if (-not (Test-Path $node)) { $node = 'node' }
  & $node (Join-Path $PSScriptRoot 'push-changed.mjs')
  if ($LASTEXITCODE -ne 0) { Warn2 '源码同步有失败的文件（见上面输出）' }
}

Say ''
Say '========================================' 'Cyan'
Say ('  已发布 v' + $Version) 'Cyan'
Say ("  仓库：https://github.com/$owner/$repo") 'Cyan'
Say ("  更新源：https://github.com/$owner/$repo/releases/latest/download/update.json") 'Cyan'
Say '========================================' 'Cyan'
