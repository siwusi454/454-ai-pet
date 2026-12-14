param(
  [string]$ImageDir = "$PSScriptRoot\data",
  [double]$Scale = 1.0,
[string]$Corner = 'right-bottom'
)

# 桌宠：透明、无边框、置顶的浮动窗口。
# 图片来自 data\pet-figure.png；要说话时读 data\pet-say.txt（mtime 变了就显示）。
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms

$root = Resolve-Path $ImageDir
$imgPath = Join-Path $root 'pet-figure.png'
$sayPath = Join-Path $root 'pet-say.txt'

if (-not (Test-Path $imgPath)) { Write-Error "找不到 $imgPath"; exit 1 }

# 模式互斥：配置里选了完整形象（Electron），这个简易窗口就别开了
$modeFile = Join-Path $root 'pet-mode.txt'
if (Test-Path $modeFile) {
  $m = (Get-Content $modeFile -Raw).Trim()
  if ($m -eq 'full') { exit 0 }
}

$win = New-Object System.Windows.Window
$win.WindowStyle = [System.Windows.WindowStyle]::None
$win.AllowsTransparency = $true
$win.Background = [System.Windows.Media.Brushes]::Transparent
$win.Topmost = $true
$win.ShowInTaskbar = $false
$win.ResizeMode = [System.Windows.ResizeMode]::NoResize
$win.Width = 360 * $Scale
$win.Height = 520 * $Scale

# 按 $Corner 放到四角之一
$wa = [System.Windows.SystemParameters]::WorkArea
switch ($Corner) {
  'left-top'    { $win.Left = $wa.Left + 20;               $win.Top = $wa.Top + 10 }
  'right-top'   { $win.Left = $wa.Right - $win.Width - 40;  $win.Top = $wa.Top + 10 }
  'left-bottom' { $win.Left = $wa.Left + 20;               $win.Top = $wa.Bottom - $win.Height - 10 }
  default       { $win.Left = $wa.Right - $win.Width - 40;  $win.Top = $wa.Bottom - $win.Height - 10 }
}

$grid = New-Object System.Windows.Controls.Grid

# 气泡
$bubble = New-Object System.Windows.Controls.Border
$bubble.Background = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.Color]::FromArgb(240, 32, 33, 44))
$bubble.BorderBrush = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.Color]::FromArgb(255, 90, 92, 120))
$bubble.BorderThickness = '1'
$bubble.CornerRadius = '10'
$bubble.Padding = '10,7'
$bubble.Margin = '10,4,10,0'
$bubble.VerticalAlignment = 'Top'
$bubble.Visibility = 'Collapsed'

$bubbleText = New-Object System.Windows.Controls.TextBlock
$bubbleText.TextWrapping = 'Wrap'
$bubbleText.FontSize = 13.5 * $Scale
$bubbleText.Foreground = [System.Windows.Media.SolidColorBrush] ([System.Windows.Media.Color]::FromRgb(232, 233, 244))
$bubbleText.Text = ''
$bubble.Child = $bubbleText

# 立绘
$img = New-Object System.Windows.Controls.Image
$bmp = New-Object System.Windows.Media.Imaging.BitmapImage
$bmp.BeginInit()
$bmp.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
$bmp.UriSource = New-Object System.Uri($imgPath)
$bmp.EndInit()
$img.Source = $bmp
$img.Stretch = 'Uniform'
$img.VerticalAlignment = 'Bottom'
$img.RenderTransformOrigin = New-Object System.Windows.Point(0.5, 1.0)

$scaleTr = New-Object System.Windows.Media.ScaleTransform(1, 1)
$img.RenderTransform = $scaleTr

# 呼吸动画
$anim = New-Object System.Windows.Media.Animation.DoubleAnimation
$anim.From = 1.0
$anim.To = 1.03
$anim.Duration = [System.Windows.Duration]::new([TimeSpan]::FromMilliseconds(1800))
$anim.AutoReverse = $true
$anim.RepeatBehavior = [System.Windows.Media.Animation.RepeatBehavior]::Forever
$anim.EasingFunction = New-Object System.Windows.Media.Animation.SineEase
$scaleTr.BeginAnimation([System.Windows.Media.ScaleTransform]::ScaleXProperty, $anim)
$scaleTr.BeginAnimation([System.Windows.Media.ScaleTransform]::ScaleYProperty, $anim)

$grid.Children.Add($bubble) | Out-Null
$grid.Children.Add($img) | Out-Null
$win.Content = $grid

# 拖动
$win.Add_MouseLeftButtonDown({ try { $win.DragMove() } catch { } })

# 右键退出
$menu = New-Object System.Windows.Controls.ContextMenu
$itemQuit = New-Object System.Windows.Controls.MenuItem
$itemQuit.Header = '退出桌宠'
$itemQuit.Add_Click({ $win.Close() })
$menu.Items.Add($itemQuit) | Out-Null
$win.ContextMenu = $menu

# 轮询「说话」
$script:lastWrite = [datetime]::MinValue
$script:hideAt = [datetime]::MinValue
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(400)
$timer.Add_Tick({
  if (Test-Path $sayPath) {
    $t = (Get-Item $sayPath).LastWriteTime
    if ($t -gt $script:lastWrite) {
      $script:lastWrite = $t
      $text = (Get-Content $sayPath -Raw -Encoding utf8).Trim()
      if ($text) {
        $bubbleText.Text = $text
        $bubble.Visibility = 'Visible'
        $script:hideAt = [datetime]::Now.AddSeconds([Math]::Max(4, [Math]::Min(20, $text.Length / 4)))
      }
    }
  }
  if ($bubble.Visibility -eq 'Visible' -and [datetime]::Now -gt $script:hideAt) {
    $bubble.Visibility = 'Collapsed'
  }
})
$timer.Start()

# 写 pid，主程序用它判断桌宠还在不在
$pidFile = Join-Path $root 'pet.pid'
[System.IO.File]::WriteAllText($pidFile, [string]$PID)

# 每秒重抢一次置顶：全屏游戏会把自己的窗口排进同一个置顶带，把桌宠压下去
$topTimer = New-Object System.Windows.Threading.DispatcherTimer
$topTimer.Interval = [TimeSpan]::FromMilliseconds(1000)
$topTimer.Add_Tick({
  try {
    if (-not $win.IsActive) {
      $win.Topmost = $false
      $win.Topmost = $true
    }
  } catch { }
})
$topTimer.Start()

$win.Add_Closed({
  try { if (Test-Path $pidFile) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue } } catch { }
  [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
})
[void]$win.ShowDialog()
