# Image Studio · 升级到含 Anima 底模的版本
# 用法：
#   powershell -ExecutionPolicy Bypass -File tools\upgrade-anima.ps1            只体检，不下载
#   powershell -ExecutionPolicy Bypass -File tools\upgrade-anima.ps1 -Download  体检 + 缺什么装什么
#
# 设计：这个脚本不改用户的 server\config.json（偏好留在原处），
#     只补 server\models.json（底模清单）缺失的内容和 3 个模型文件。

param(
  [switch]$Download
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
$OutputEncoding = [Text.Encoding]::UTF8

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Ok($m)   { Write-Host "   OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "   !   $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "   X   $m" -ForegroundColor Red }

Write-Host "`n== Image Studio · Anima 升级体检 ==" -ForegroundColor Cyan
Write-Host "   包根：$root`n"

$problems = New-Object System.Collections.ArrayList

# ── 1. ComfyUI 是否支持 Anima（旧版本没有 anima 文本编码器分支，会加载失败）──
$cui = Join-Path $root 'ComfyUI\ComfyUI'
$animaPy = Join-Path $cui 'comfy\text_encoders\anima.py'
$samplers = Join-Path $cui 'comfy\samplers.py'
$nodes = Join-Path $cui 'nodes.py'

if (-not (Test-Path $cui)) {
  Bad ' 找不到 ComfyUI 目录，先跑 setup.ps1'
  [void]$problems.Add('ComfyUI 缺失')
} else {
  if (Test-Path $animaPy) { Ok 'ComfyUI 支持 Anima 文本编码器（comfy/text_encoders/anima.py）' }
  else { Bad 'ComfyUI 太旧：缺 comfy/text_encoders/anima.py'; [void]$problems.Add('ComfyUI 需要更新（缺 anima 文本编码器）') }

  $erSde = (Test-Path $samplers) -and (Select-String -Path $samplers -Pattern 'er_sde' -Quiet)
  if ($erSde) { Ok 'ComfyUI 支持 er_sde 采样器' }
  else { Bad 'ComfyUI 太旧：采样器列表里没有 er_sde'; [void]$problems.Add('ComfyUI 需要更新（缺 er_sde 采样器）') }

  $unetOk = (Test-Path $nodes) -and (Select-String -Path $nodes -Pattern 'class UNETLoader' -Quiet)
  if ($unetOk) { Ok 'ComfyUI 支持 UNETLoader（拆分式底模）' }
  else { Bad 'ComfyUI 太旧：没有 UNETLoader'; [void]$problems.Add('ComfyUI 需要更新（缺 UNETLoader）') }
}

# ── 2. 底模清单 ──
$modelsJson = Join-Path $root 'server\models.json'
if (Test-Path $modelsJson) {
  $raw = Get-Content $modelsJson -Raw -Encoding UTF8
  if ($raw -match '"key"\s*:\s*"anima"') { Ok 'server\models.json 已含 anima 条目' }
  else { Bad 'server\models.json 里没有 anima 条目（这个文件没覆盖成功）'; [void]$problems.Add('models.json 未更新') }
} else {
  Bad ' 缺 server\models.json（新版后端用它登记底模）'
  [void]$problems.Add('models.json 缺失')
}

# ── 3. 三个模型文件 ──
$files = @(
  @{ path = 'ComfyUI\ComfyUI\models\diffusion_models\anima-base-v1.0.safetensors'; want = 4182218328; name = 'Anima Base v1.0（扩散模型）' },
  @{ path = 'ComfyUI\ComfyUI\models\text_encoders\qwen_3_06b_base.safetensors';    want = 1192135096; name = 'Qwen3-0.6B 文本编码器' },
  @{ path = 'ComfyUI\ComfyUI\models\vae\qwen_image_vae.safetensors';               want = 253806246;  name = 'Qwen-Image VAE' }
)
$missing = 0
foreach ($f in $files) {
  $full = Join-Path $root $f.path
  if (Test-Path $full) {
    $len = (Get-Item $full).Length
    if ($len -eq $f.want) { Ok "$($f.name) 已就位（$([math]::Round($len/1MB,1)) MiB）" }
    else {
      Bad "$($f.name) 大小不对：$len（应为 $($f.want)），可能没下完"
      $missing++
      [void]$problems.Add("$($f.name) 文件不完整")
    }
  } else {
    Bad "$($f.name) 缺失 → $($f.path)"
    $missing++
    [void]$problems.Add("$($f.name) 缺失")
  }
}

# ── 4. 结论 ──
Write-Host ""
if ($problems.Count -eq 0) {
  Write-Host "全部就绪。双击 start.bat，底模下拉里会出现「Anima Base v1.0」。" -ForegroundColor Green
  Write-Host "建议先跑 512×512 / 8 步 验证一次，再上高清。" -ForegroundColor Gray
  exit 0
}

Write-Host "有 $($problems.Count) 项待处理：" -ForegroundColor Yellow
foreach ($p in $problems) { Write-Host "   - $p" -ForegroundColor Yellow }

if ($missing -gt 0) {
  if ($Download) {
    Write-Host "`n开始下载缺失的模型（约 5.2 GB，支持断点续传）…" -ForegroundColor Cyan
    & (Join-Path $root 'setup.ps1') -WithAnima
  } else {
    Write-Host "`n想让脚本自己下：加 -Download 重跑，或手动执行" -ForegroundColor Cyan
    Write-Host "   powershell -ExecutionPolicy Bypass -File setup.ps1 -WithAnima" -ForegroundColor Cyan
    Write-Host "也可以手动下载后放到对应目录（hf-mirror 与 huggingface 都能下）：" -ForegroundColor Cyan
    Write-Host "   https://hf-mirror.com/circlestone-labs/Anima/tree/main/split_files" -ForegroundColor Cyan
  }
}

if ($problems -match 'ComfyUI 需要更新') {
  Write-Host "`nComfyUI 版本太旧：删除 ComfyUI\_extract 后重跑 setup.ps1 会重新下载官方便携包（约 2 GB，幂等，不会覆盖 models/）。" -ForegroundColor Yellow
}
exit 1
