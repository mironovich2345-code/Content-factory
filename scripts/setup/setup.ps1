# AI CONTENT FACTORY — мастер настройки для Windows (шаги 1–2), затем запуск мастера Node.js (шаги 3–10).
# Запуск из папки проекта:  .\setup.cmd
# Совместим с Windows PowerShell 5.1 и PowerShell 7. Секреты здесь не запрашиваются и не выводятся.

#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# Без BOM: в Windows PowerShell 5.1 кодировка UTF8 по умолчанию добавляет BOM при передаче данных в stdin программ.
$OutputEncoding = New-Object System.Text.UTF8Encoding $false

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $ProjectRoot

function Write-Step([string]$Text) { Write-Host ''; Write-Host "──────── $Text ────────" -ForegroundColor Cyan }
function Write-Ok([string]$Text) { Write-Host "  [ OK ] $Text" -ForegroundColor Green }
function Write-Miss([string]$Text) { Write-Host "  [НЕТ ] $Text" -ForegroundColor Yellow }

function Ask-YesNo([string]$Question) {
    while ($true) {
        $a = (Read-Host "$Question [д/н]").Trim().ToLower()
        if (@('д', 'да', 'y', 'yes') -contains $a) { return $true }
        if (@('н', 'нет', 'n', 'no') -contains $a) { return $false }
        Write-Host '  Ответьте «д» (да) или «н» (нет).'
    }
}

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user"
}

function Test-Command([string]$Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-NodeStatus {
    if (-not (Test-Command 'node')) { return $null }
    $v = (& node -v) -replace '^v', ''
    $p = $v.Split('.')
    $ok = ([int]$p[0] -gt 20) -or (([int]$p[0] -eq 20) -and ([int]$p[1] -ge 11))
    return @{ Version = $v; Ok = $ok }
}

# Ищет Python 3.10+; игнорирует заглушку Microsoft Store (она не печатает версию).
function Find-Python {
    $candidates = @(@('py', '-3.12'), @('py', '-3'), @('python'))
    foreach ($c in $candidates) {
        if (-not (Test-Command $c[0])) { continue }
        $args2 = @()
        if ($c.Length -gt 1) { $args2 = @($c[1..($c.Length - 1)]) }
        try {
            $out = (& $c[0] @args2 --version 2>&1 | Out-String).Trim()
        } catch { continue }
        if ($out -match 'Python 3\.(\d+)') {
            if ([int]$Matches[1] -ge 10) { return @{ Exe = $c[0]; Args = $args2; Version = $out } }
        }
    }
    return $null
}

function Install-WithWinget([string]$Id, [string]$Title) {
    if (-not (Test-Command 'winget')) {
        Write-Host "  winget недоступен. Установите $Title вручную с официального сайта и запустите мастер снова." -ForegroundColor Red
        return $false
    }
    Write-Host "  Устанавливаю $Title (winget install --id $Id)…"
    # Вывод winget — на экран, а не в возвращаемое значение функции.
    & winget install --id $Id -e --source winget --accept-source-agreements --accept-package-agreements | Out-Host
    Update-SessionPath
    return ($LASTEXITCODE -eq 0)
}

Write-Host 'AI CONTENT FACTORY — мастер настройки' -ForegroundColor White
Write-Host "Папка проекта: $ProjectRoot"
Write-Host 'Ничего не устанавливается без вашего согласия. Платных запросов и публикаций нет.'

# ───────────── Шаг 1. Проверка программ ─────────────
Write-Step 'Шаг 1. Проверка Node.js, Python, FFmpeg, Git'
$node = Get-NodeStatus
$python = Find-Python
$hasFfmpeg = (Test-Command 'ffmpeg') -and (Test-Command 'ffprobe')
$hasGit = Test-Command 'git'

if ($node -and $node.Ok) { Write-Ok "Node.js $($node.Version)" } elseif ($node) { Write-Miss "Node.js $($node.Version) устарел (нужно 20.11+)" } else { Write-Miss 'Node.js' }
if ($python) { Write-Ok $python.Version } else { Write-Miss 'Python 3.10+' }
if ($hasFfmpeg) { Write-Ok 'FFmpeg и ffprobe' } else { Write-Miss 'FFmpeg' }
if ($hasGit) { Write-Ok 'Git' } else { Write-Miss 'Git (нужен для проверки, что секреты не попадут в репозиторий)' }

# ───────────── Шаг 2. Установка недостающего (с согласия) ─────────────
Write-Step 'Шаг 2. Установка недостающих компонентов'
$missing = @()
if (-not ($node -and $node.Ok)) { $missing += @{ Id = 'OpenJS.NodeJS.LTS'; Title = 'Node.js LTS' } }
if (-not $python) { $missing += @{ Id = 'Python.Python.3.12'; Title = 'Python 3.12' } }
if (-not $hasFfmpeg) { $missing += @{ Id = 'Gyan.FFmpeg'; Title = 'FFmpeg' } }
if (-not $hasGit) { $missing += @{ Id = 'Git.Git'; Title = 'Git' } }

if ($missing.Count -gt 0) {
    Write-Host ('Не хватает: ' + (($missing | ForEach-Object { $_.Title }) -join ', '))
    Write-Host 'Установка выполняется через winget из официальных источников; условия лицензий пакетов будут приняты от вашего имени.'
    if (Ask-YesNo 'Установить недостающие компоненты сейчас?') {
        foreach ($m in $missing) {
            if (-not (Install-WithWinget $m.Id $m.Title)) { Write-Host "  Не удалось установить $($m.Title)." -ForegroundColor Red }
        }
        $node = Get-NodeStatus
        $python = Find-Python
    } else {
        Write-Host 'Установка пропущена.'
    }
}
if (-not ($node -and $node.Ok)) {
    Write-Host 'Без Node.js 20.11+ мастер продолжить не может. Если Node.js только что установлен — закройте окно, откройте PowerShell заново и снова выполните .\setup.cmd' -ForegroundColor Red
    exit 1
}

# npm-зависимости проекта
if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules\.bin\tsx.cmd'))) {
    if (Ask-YesNo 'Установить npm-зависимости проекта (npm ci, ~5 минут, ~500 МБ)?') {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { Write-Host 'npm ci завершился с ошибкой.' -ForegroundColor Red; exit 1 }
    } else {
        Write-Host 'Без npm-зависимостей мастер продолжить не может.' -ForegroundColor Red
        exit 1
    }
} else { Write-Ok 'npm-зависимости проекта установлены' }

# Python-окружение для SpeechKit SDK
$venvPython = Join-Path $ProjectRoot 'python\.venv\Scripts\python.exe'
if (-not (Test-Path $venvPython)) {
    if (-not $python) {
        Write-Host 'Python не найден — окружение SpeechKit не будет создано (озвучка останется не настроенной).' -ForegroundColor Yellow
    } elseif (Ask-YesNo 'Создать Python-окружение и установить yandex-ai-studio-sdk?') {
        $pyArgs = @($python.Args) + @('-m', 'venv', (Join-Path $ProjectRoot 'python\.venv'))
        & $python.Exe @pyArgs
        & $venvPython -m pip install --disable-pip-version-check -q -r (Join-Path $ProjectRoot 'python\requirements.txt')
        if ($LASTEXITCODE -ne 0) { Write-Host 'Установка SDK завершилась с ошибкой.' -ForegroundColor Red }
    }
} else {
    $probe = ('{"cmd":"selftest"}' | & $venvPython -I (Join-Path $ProjectRoot 'python\speechkit_worker.py') | Out-String)
    if ($probe -match '"ok": true') { Write-Ok 'Python-окружение SpeechKit SDK' }
    elseif (Ask-YesNo 'SDK SpeechKit в окружении не работает. Переустановить зависимости?') {
        & $venvPython -m pip install --disable-pip-version-check -q -r (Join-Path $ProjectRoot 'python\requirements.txt')
    }
}

# ───────────── Шаги 3–10: мастер Node.js ─────────────
$tsx = Join-Path $ProjectRoot 'node_modules\.bin\tsx.cmd'
& $tsx (Join-Path $ProjectRoot 'src\cli\index.ts') setup
$code = $LASTEXITCODE
Write-Host ''
if ($code -eq 0) {
    Write-Host 'Мастер завершён.' -ForegroundColor Green
} else {
    Write-Host 'Мастер завершён: часть проверок не пройдена (подробности выше и в отчёте).' -ForegroundColor Yellow
}
exit $code
