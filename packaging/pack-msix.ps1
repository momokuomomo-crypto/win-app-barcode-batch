# MSIX を作る（win-app-csv-encoding-fix と同じ方式）
#   powershell -ExecutionPolicy Bypass -File packaging\pack-msix.ps1
# 署名しない MSIX を作る。ストア提出用はこれでよい（ストアが署名する）。
# ローカルで入れて確かめたいときは -SelfSign を付ける。
[CmdletBinding()]
param(
  [string]$Stage = 'dist-msix',
  [switch]$SelfSign
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$sdkBin = 'C:\Program Files (x86)\Windows Kits\10\bin'
$makeappx = Get-ChildItem $sdkBin -Filter makeappx.exe -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -like '*\x64\*' } |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $makeappx) { throw 'makeappx.exe が見つからない。Windows SDK を入れること' }

$exe = 'src-tauri\target\release\win-app-barcode-batch.exe'
if (-not (Test-Path $exe)) { throw "$exe が無い。先に npm run tauri build -- --no-bundle を実行すること" }

[xml]$manifest = Get-Content 'packaging\AppxManifest.xml' -Raw -Encoding UTF8
$version = $manifest.Package.Identity.Version
$arch    = $manifest.Package.Identity.ProcessorArchitecture
$out     = "BarcodeBatch_${version}_${arch}.msix"

if (Test-Path $Stage) { Remove-Item $Stage -Recurse -Force }
New-Item -ItemType Directory -Path $Stage        | Out-Null
New-Item -ItemType Directory -Path "$Stage\Assets" | Out-Null

Copy-Item $exe $Stage
Copy-Item 'packaging\AppxManifest.xml' $Stage
foreach ($logo in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
  Copy-Item (Join-Path 'src-tauri\icons' $logo) (Join-Path "$Stage\Assets" $logo)
}

Write-Host "makeappx: $($makeappx.FullName)"
& $makeappx.FullName pack /d $Stage /p $out /o
if ($LASTEXITCODE -ne 0) { throw "makeappx が失敗した (exit $LASTEXITCODE)" }

if ($SelfSign) {
  $signtool = Get-ChildItem $sdkBin -Filter signtool.exe -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -like '*\x64\*' } |
    Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $signtool) { throw 'signtool.exe が見つからない' }
  $subject = $manifest.Package.Identity.Publisher
  $cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $subject } | Select-Object -First 1
  if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom -Subject $subject `
      -KeyUsage DigitalSignature -FriendlyName 'BarcodeBatch dev' `
      -CertStoreLocation 'Cert:\CurrentUser\My' `
      -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  }
  & $signtool.FullName sign /fd SHA256 /sha1 $cert.Thumbprint $out
  if ($LASTEXITCODE -ne 0) { throw "signtool が失敗した (exit $LASTEXITCODE)" }
}

$size = (Get-Item $out).Length / 1MB
Write-Host ("できあがり: {0} ({1:N1} MB)" -f $out, $size)
