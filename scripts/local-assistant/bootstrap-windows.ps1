# Windows PowerShell 5.1. Used by both the single-file launcher and the manual zip.
param([string]$Bundle, [switch]$FromSite)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Find-ExistingPython {
    $candidates = @('C:\VApps\Anaconda3\python.exe')
    $candidates += @(Get-Command py.exe, python.exe, python3.exe -CommandType Application -All -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty Source)
    foreach ($key in Get-Item 'HKCU:\Software\Python\PythonCore\*\InstallPath', 'HKLM:\Software\Python\PythonCore\*\InstallPath' -ErrorAction SilentlyContinue) {
        if ($key.GetValue('')) { $candidates += Join-Path $key.GetValue('') 'python.exe' }
    }
    foreach ($exe in $candidates) {
        if ($exe -like '*\Microsoft\WindowsApps\*' -or !(Test-Path -LiteralPath $exe -PathType Leaf)) { continue }
        $options = @()
        if ((Split-Path $exe -Leaf) -eq 'py.exe') { $options = @('-3') }
        try {
            & $exe @options -I -c 'import sys; sys.exit(sys.version_info < (3, 9))' 2>$null
            if ($LASTEXITCODE -eq 0) { return @{ Path = $exe; Options = $options } }
        } catch { continue }
    }
    throw 'Private Python download failed and no Python 3.9+ was found. Check your network and retry.'
}

function Get-PrivatePython($stage) {
    $version = '0.14.0'
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
    switch ($arch) {
        'ARM64' { $name = 'aarch64'; $sha = '8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404' }
        'AMD64' { $name = 'x86_64'; $sha = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f' }
        default { throw '64-bit Windows is required for modeling.' }
    }
    $root = Join-Path $env:LOCALAPPDATA 'Engineer-AI-DigitalTwinning'
    [void][IO.Directory]::CreateDirectory($root)
    $archive = Join-Path $root "uv-$name-$version.zip"
    if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $url = "https://github.com/astral-sh/uv/releases/download/$version/uv-$name-pc-windows-msvc.zip"
        $download = Join-Path $stage 'download.zip'
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $download -TimeoutSec 180
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $sha) {
            throw 'uv checksum mismatch. The download was rejected.'
        }
        Move-Item -LiteralPath $download -Destination $archive -Force
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $stage
    $uv = Join-Path $stage 'uv.exe'
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $root 'python'
    $env:UV_CACHE_DIR = Join-Path $root 'uv-cache'
    & $uv python install --no-config --no-bin --no-registry 3.12 | Out-Host
    if ($LASTEXITCODE) { throw 'Python download failed.' }
    # uv emits UTF-8 even on a legacy console. Preserve non-ASCII profile names.
    $encoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $exe = & $uv python find --no-config --no-project --system --managed-python 3.12
        if ($LASTEXITCODE -or !(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Cannot locate private Python.' }
        return @{ Path = $exe; Options = @() }
    } finally {
        [Console]::OutputEncoding = $encoding
    }
}

Write-Host 'Setting up private Python 3.12 / 正在配置独立的 Python 3.12'
$stage = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
[void][IO.Directory]::CreateDirectory($stage)
try {
    $python = Get-PrivatePython $stage
} catch {
    Write-Warning "Private Python unavailable. $($_.Exception.Message) Checking for an existing Python installation."
    $python = Find-ExistingPython
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}

Write-Host 'Starting the assistant installer / 正在启动本机助手安装程序'
$options = $python.Options + @('-Es', (Join-Path $Bundle 'install.py'))
if ($FromSite) { $options += '--from-site' }
& $python.Path @options
