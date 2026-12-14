# ============================================================
#  弹幕助手 · 一键打包
#  用法：双击项目根的「打包.bat」，或者：
#        powershell -ExecutionPolicy Bypass -File tools\pack.ps1
#  可选参数：
#        -NoModel   不打包语音模型（快，约 150MB）
#        -NoZip     只准备目录，不压 zip
# ============================================================
param(
  [switch]$NoModel,
  [switch]$NoZip,
  [string]$Version = '',
  [string]$BaseUrl = ''
)

$ErrorActionPreference = 'Stop'
$root  = Split-Path -Parent $PSScriptRoot          # 项目根
$dist  = Join-Path $root 'dist'
$stage = Join-Path $dist '弹幕助手'
$zip   = Join-Path $dist '弹幕助手.zip'

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Ok($m)  { Say ("  OK  " + $m) 'Green' }
function Warn2($m) { Say ("  !!  " + $m) 'Yellow' }

Say '========================================' 'Cyan'
Say '  弹幕助手 - 打包' 'Cyan'
Say '========================================' 'Cyan'

# ---------- 0) 关掉正在跑的分发目录实例（否则文件被占用删不掉） ----------
$running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.CommandLine -and ($_.CommandLine -like "*$dist*" -or $_.CommandLine -like '*.\.dist\*')
}
if ($running) {
  Say ('发现 ' + ($running | Measure-Object).Count + ' 个实例在跑，先停掉…') 'Yellow'
  $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
}

# ---------- 1) 生成干净的 config.json ----------
Say '[1/7] 生成分发用配置…'
$nodeExe = Join-Path $root 'runtime\node.exe'
if (-not (Test-Path $nodeExe)) { $nodeExe = 'node' }
& $nodeExe (Join-Path $PSScriptRoot 'make-dist-config.mjs')
if ($LASTEXITCODE -ne 0) { throw '生成 config.dist.json 失败' }

# ---------- 2) 复制程序本体 ----------
Say '[2/7] 复制程序本体…'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

$include = @('src', 'app', 'pet', 'electron', 'runtime', 'node_modules', 'package.json', 'LICENSE', 'NOTICE.md', '使用说明.md', 'QQ机器人配置说明.md', 'pet.ps1', '启动.bat')
foreach ($item in $include) {
  $p = Join-Path $root $item
  if (Test-Path $p) { Copy-Item $p (Join-Path $stage $item) -Recurse -Force }
  else { Warn2 ("缺少 $item（继续）") }
}
$dataDst = Join-Path $stage 'data'
New-Item -ItemType Directory -Force -Path $dataDst | Out-Null
foreach ($f in @('pet-figure.png', 'pet-mode.txt')) {
  $p = Join-Path $root ("data\" + $f)
  if (Test-Path $p) { Copy-Item $p $dataDst -Force }
}

# ---------- 3) 运行时依赖（从你本机现有的找） ----------
Say '[3/7] 带运行时依赖…'
$cfgJsonPath = Join-Path $root 'config.json'
$cfgNow = @{}
if (Test-Path $cfgJsonPath) {
  try { $cfgNow = Get-Content $cfgJsonPath -Raw -Encoding utf8 | ConvertFrom-Json } catch { }
}

$rt = Join-Path $stage 'runtime'
New-Item -ItemType Directory -Force -Path $rt | Out-Null

$sherpaCandidates = @(
  (Join-Path $root 'runtime\sherpa-onnx-node'),
  'D:\Coopanion\resources\app\node_modules\sherpa-onnx-node'
)
$sherpaSrc = $sherpaCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($sherpaSrc) {
  Copy-Item $sherpaSrc (Join-Path $rt 'sherpa-onnx-node') -Recurse -Force
  $winSrc = Join-Path (Split-Path $sherpaSrc) 'sherpa-onnx-win-x64'
  if (Test-Path $winSrc) { Copy-Item $winSrc (Join-Path $rt 'sherpa-onnx-win-x64') -Recurse -Force }
  Ok 'sherpa-onnx (含 native)'
} else { Warn2 '找不到 sherpa-onnx，语音识别会不可用' }

$ffmpegCandidates = @(
  (Join-Path $root 'runtime\ffmpeg.exe'),
  $(if ($cfgNow.ffmpegPath) { $cfgNow.ffmpegPath }),
  'D:\bilibot-live\.venv\Lib\site-packages\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v9.0.2.exe'
) | Where-Object { $_ }
$ffmpegSrc = $ffmpegCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($ffmpegSrc) {
  Copy-Item $ffmpegSrc (Join-Path $rt 'ffmpeg.exe') -Force
  Ok 'ffmpeg.exe'
} else { Warn2 '找不到 ffmpeg.exe，语音/画面功能会不可用' }

# ---------- 4) 语音模型 ----------
Say '[4/7] 带语音模型…'
if ($NoModel) {
  Warn2 '指定了 -NoModel，跳过语音模型'
} else {
  $modelCandidates = @(
    (Join-Path $root 'data\models\sensevoice'),
    $(if ($cfgNow.asrModelDir) { $cfgNow.asrModelDir }),
    'D:\Coopanion\data\home\models\desktop-pet\sensevoice-small-int8-2024-07-17'
  ) | Where-Object { $_ }
  $modelSrc = $modelCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($modelSrc) {
    $modelDst = Join-Path $stage 'data\models\sensevoice'
    New-Item -ItemType Directory -Force -Path $modelDst | Out-Null
    Copy-Item (Join-Path $modelSrc '*') $modelDst -Recurse -Force
    Ok ('语音模型 ' + [math]::Round(((Get-ChildItem $modelDst -Recurse -File | Measure-Object Length -Sum).Sum)/1MB,1) + ' MB')
  } else { Warn2 '找不到语音模型，语音识别会不可用' }
}

# ---------- 5) 占位文件 + 干净配置 ----------
Say '[5/7] 占位文件 + 配置…'
$cookieDst = Join-Path $dataDst 'bili-cookie.json'
if (-not (Test-Path $cookieDst)) { Set-Content -Path $cookieDst -Value '' -Encoding utf8 -NoNewline }
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'workspace') | Out-Null
Copy-Item (Join-Path $root 'data\config.dist.json') (Join-Path $stage 'config.json') -Force
Ok 'data\bili-cookie.json 占位 / workspace 目录 / config.json'

# ---------- 6) 个人信息体检 ----------
Say '[6/7] 检查个人信息…'
$pats = @('1906197620', 't8OevCUn6Qk5Qm8VsGf4UuLmEg9d7c7d', '1952677380', '13952630', '肆伍肆454', '一二沐')
$hit = @()
$scanFiles = Get-ChildItem $stage -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -lt 5MB -and ($_.Extension -in @('.json', '.ts', '.js', '.html', '.md', '.bat', '.txt', '.ps1', '.cjs')) }
foreach ($f in $scanFiles) {
  $txt = Get-Content $f.FullName -Raw -Encoding utf8 -ErrorAction SilentlyContinue
  if (-not $txt) { continue }
  foreach ($pat in $pats) {
    if ($txt.Contains($pat)) { $hit += ($f.FullName.Replace($stage, '') + ' -> ' + $pat) }
  }
}
if ($hit.Count) { Warn2 ('源码/文档里发现个人信息: ' + ($hit -join ' | ')) } else { Ok '源码/文档无个人信息' }

$cfgtmp = Get-Content (Join-Path $stage 'config.json') -Raw -Encoding utf8 | ConvertFrom-Json
$leak = @()
if ($cfgtmp.roomId -ne 0) { $leak += ('roomId=' + $cfgtmp.roomId) }
if (($cfgtmp.roomHistory | Measure-Object).Count -gt 0) { $leak += 'roomHistory 非空' }
if (($cfgtmp.ownerNames | Measure-Object).Count -gt 0) { $leak += 'ownerNames 非空' }
if (($cfgtmp.greetUsers | Measure-Object).Count -gt 0) { $leak += 'greetUsers 非空' }
if ($cfgtmp.qq.appId) { $leak += 'qq.appId 非空' }
if ($cfgtmp.qq.appSecret) { $leak += 'qq.appSecret 非空' }
if ($cfgtmp.model.apiKey) { $leak += 'model.apiKey 非空' }
if ($cfgtmp.cookieFile -match '^[A-Za-z]:') { $leak += 'cookieFile 是本机绝对路径' }
foreach ($m in $cfgtmp.modelPresets) { if ($m.apiKey) { $leak += ('预设 Key: ' + $m.name) } }
if ($leak.Count) { Warn2 ('配置里发现个人信息: ' + ($leak -join ', ')) } else { Ok '配置已清空个人信息' }

# ---------- 6.8) 版本号 ----------
$pkgPath = Join-Path $root 'package.json'
$pkg = Get-Content $pkgPath -Raw -Encoding utf8 | ConvertFrom-Json
if ($Version) {
  $pkg.version = $Version
  [IO.File]::WriteAllText($pkgPath, ($pkg | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
}
$ver = [string]$pkg.version
Copy-Item $pkgPath (Join-Path $stage 'package.json') -Force
Say ('版本号: ' + $ver)

# ---------- 6.9) 代码包（只有 src\ app\，约 1 MB，用来自动更新） ----------
$codeZip = Join-Path $dist ('code-' + $ver + '.zip')
if (Test-Path $codeZip) { Remove-Item $codeZip -Force }
$tmpCode = Join-Path $dist '_code_tmp'
if (Test-Path $tmpCode) { Remove-Item $tmpCode -Recurse -Force }
New-Item -ItemType Directory -Force -Path $tmpCode | Out-Null
Copy-Item (Join-Path $stage 'src') (Join-Path $tmpCode 'src') -Recurse -Force
Copy-Item (Join-Path $stage 'app') (Join-Path $tmpCode 'app') -Recurse -Force
Compress-Archive -Path (Join-Path $tmpCode '*') -DestinationPath $codeZip -CompressionLevel Optimal
Remove-Item $tmpCode -Recurse -Force
$codeSha = (Get-FileHash $codeZip -Algorithm SHA256).Hash.ToLower()
Ok ('代码包 code-' + $ver + '.zip  ' + [math]::Round((Get-Item $codeZip).Length / 1KB, 0) + ' KB')

# ---------- 6.10) update.json（给用户程序检查更新用） ----------
if ($BaseUrl) { $base = $BaseUrl.TrimEnd('/') } else { $base = '' }
if ($base) { $codeUrl = $base + '/code-' + $ver + '.zip'; $fullUrl = $base + '/弹幕助手.zip' } else { $codeUrl = 'code-' + $ver + '.zip'; $fullUrl = '弹幕助手.zip' }
$upd = [ordered]@{
  version = $ver
  notes = ''
  codeUrl = $codeUrl
  fullUrl = $fullUrl
  codeSha256 = $codeSha
  publishedAt = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
}
[IO.File]::WriteAllText((Join-Path $dist 'update.json'), ($upd | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
Ok 'update.json 已生成（版本 ' + $ver + '）'

# ---------- 7) 压缩 ----------
if ($NoZip) {
  Say '[7/7] 跳过压缩（-NoZip）' 'Yellow'
} else {
  Say '[7/7] 压缩…'
  if (Test-Path $zip) { Remove-Item $zip -Force }
  Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal
  Ok ('生成 ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB')
}

Say ''
Say '========================================' 'Cyan'
Say ('  输出目录: ' + $dist) 'Cyan'
Say '========================================' 'Cyan'
