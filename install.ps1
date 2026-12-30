# Asuna工作台 插件 + 明日奈机器人 一键安装脚本（兼容 Windows PowerShell 5.1，无需管理员权限）
[CmdletBinding()]
param(
    [string]$AlmaBaseUrl = '',
    [switch]$SkipBot,
    [switch]$SkipRefresh,
    [switch]$ForceUpdateSoul
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($AlmaBaseUrl)) {
    $port = if ($env:ALMA_PORT) { $env:ALMA_PORT } else { '23001' }
    $AlmaBaseUrl = "http://127.0.0.1:$port"
}
$script:AlmaBaseUrl = $AlmaBaseUrl.TrimEnd('/')

function Write-Step([string]$Msg) { Write-Host "==> $Msg" -ForegroundColor Cyan }
function Write-Ok([string]$Msg)   { Write-Host "[OK] $Msg" -ForegroundColor Green }
function Write-WarnMsg([string]$Msg) { Write-Host "[提示] $Msg" -ForegroundColor Yellow }

function Invoke-AlmaJson {
    param([string]$Method, [string]$Path, $BodyObj = $null, [int]$TimeoutSec = 20)
    $uri = $script:AlmaBaseUrl + $Path
    if ($null -ne $BodyObj) {
        $json = $BodyObj | ConvertTo-Json -Depth 20 -Compress
        # PS5 的 Invoke-RestMethod 字符串 Body 默认编码非 UTF-8，必须显式转成 UTF-8 字节防止中文变 ???
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        return Invoke-RestMethod -Uri $uri -Method $Method -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec $TimeoutSec -ErrorAction Stop
    }
    return Invoke-RestMethod -Uri $uri -Method $Method -TimeoutSec $TimeoutSec -ErrorAction Stop
}

Write-Host "============================================================" -ForegroundColor Green
Write-Host "   Asuna工作台 插件 + 明日奈机器人 一键安装" -ForegroundColor Green
Write-Host "   目标服务地址: $($script:AlmaBaseUrl)" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Green

# 1. 校验发行包文件完整性
$PluginSrc = Join-Path $Root 'plugin'
$BotDir = Join-Path $Root 'bot-template'
if (-not (Test-Path (Join-Path $PluginSrc 'manifest.json'))) {
    throw "找不到插件目录或 manifest.json：$PluginSrc（请完整解压整个 ZIP 后再运行 install.bat）"
}
$BotConfigPath = Join-Path $BotDir 'bot-config.json'
$SoulPath = Join-Path $BotDir 'SOUL.md'
if ((-not $SkipBot) -and ((-not (Test-Path $BotConfigPath)) -or (-not (Test-Path $SoulPath)))) {
    throw "bot-template 目录缺少 bot-config.json 或 SOUL.md"
}

# 2. 安装插件到用户级 Alma 插件目录（不需要管理员权限）
$AlmaConfigDir = Join-Path $env:USERPROFILE '.config\alma'
$PluginsRoot = if ($env:ALMA_PLUGINS_DIR) { $env:ALMA_PLUGINS_DIR } else { Join-Path $AlmaConfigDir 'plugins' }
$DestPlugin = Join-Path $PluginsRoot 'delivery-guard'
New-Item -ItemType Directory -Force -Path $DestPlugin | Out-Null
Write-Step "复制插件文件到 $DestPlugin ..."
Get-ChildItem -Path $PluginSrc -Force | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination $DestPlugin -Recurse -Force
}
Write-Ok "插件文件复制完成（内置预编译单文件 bundle，开箱即用）"

# 3. 安装 / 同步「明日奈」机器人配置（通过 Alma 官方 Bot REST API）
if (-not $SkipBot) {
    $cfg = Get-Content -Path $BotConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $soulText = [System.IO.File]::ReadAllText($SoulPath, [System.Text.Encoding]::UTF8)
    $almaRunning = $false
    try {
        $null = Invoke-AlmaJson 'GET' '/api/plugins' $null 5
        $almaRunning = $true
    } catch { $almaRunning = $false }

    if (-not $almaRunning) {
        Write-WarnMsg "当前 Alma 服务未在运行，明日奈机器人需要启动 Alma 后自动创建。"
        Write-WarnMsg "你也可以先启动 Alma，然后重新双击 install.bat（重复运行安全）来补上机器人。"
    } else {
        Write-Step "检查「明日奈」机器人（slug: $($cfg.slug)）..."
        $botsResp = Invoke-AlmaJson 'GET' '/api/bots' $null 15
        $bots = @($botsResp.bots)
        $existing = $bots | Where-Object { $_.slug -eq $cfg.slug } | Select-Object -First 1

        if ($null -eq $existing) {
            $createBody = @{
                name = [string]$cfg.name
                slug = [string]$cfg.slug
                avatar = [string]$cfg.avatar
                color = [string]$cfg.color
                description = [string]$cfg.description
                soul = $soulText
            }
            $created = Invoke-AlmaJson 'POST' '/api/bots' $createBody 20
            Invoke-AlmaJson 'PUT' ("/api/bots/{0}/soul" -f $created.id) @{ content = $soulText } 15 | Out-Null
            Write-Ok "已创建明日奈机器人：@$($created.slug) (id=$($created.id))"
        } else {
            Write-Step "检测到已有明日奈机器人 (@$($existing.slug))，保留原聊天，同步外观配置..."
            $patch = @{
                avatar = [string]$cfg.avatar
                color = [string]$cfg.color
                description = [string]$cfg.description
                enabled = $true
            }
            $null = Invoke-AlmaJson 'PUT' ("/api/bots/{0}" -f $existing.id) $patch 15
            if ($ForceUpdateSoul) {
                $null = Invoke-AlmaJson 'PUT' ("/api/bots/{0}/soul" -f $existing.id) @{ content = $soulText } 15
                Write-Ok "已按 -ForceUpdateSoul 同步更新 SOUL.md 人设"
            } else {
                Write-WarnMsg "保留了你现有的 SOUL.md 人设（如需覆盖为发行版人设，加参数 -ForceUpdateSoul 重跑）"
            }
        }

        # 4. 热刷新加载插件并打开工作台面板
        if (-not $SkipRefresh) {
            try {
                Write-Step "请求 Alma 刷新并启用 Asuna工作台 插件..."
                $null = Invoke-AlmaJson 'POST' '/api/plugins/refresh' @{} 60
                Start-Sleep -Seconds 2
                try { $null = Invoke-AlmaJson 'POST' '/api/plugins/delivery-guard/enable' @{} 15 } catch { }
                $pinfo = Invoke-AlmaJson 'GET' '/api/plugins/delivery-guard' $null 15
                Write-Ok "插件状态：$($pinfo.status)，版本：$($pinfo.version)"
                try {
                    $null = Invoke-AlmaJson 'POST' '/api/plugins/execute-command' @{ commandId = 'delivery-guard.configure'; args = @() } 20
                    Write-Ok "已在 Alma 右侧栏打开「Asuna工作台」控制面板"
                } catch { Write-WarnMsg "面板自动打开未执行成功，可点击工具栏上的盾牌图标手动打开" }
            } catch {
                Write-WarnMsg "插件热刷新异常：$($_.Exception.Message)（可重启一次 Alma 完成加载）"
            }
        }
    }
} else {
    # 即使跳过 bot，也在 Alma 运行时尝试刷新插件
    if (-not $SkipRefresh) {
        try { $null = Invoke-AlmaJson 'POST' '/api/plugins/refresh' @{} 45 } catch { }
    }
}

Write-Host ""
Write-Host "安装完成！快速上手：" -ForegroundColor Green
Write-Host "  1. 在机器人列表找到「明日奈」开始聊天；默认小绿灯开启时自动加载明日奈人设与强化交付规则。"
Write-Host "  2. 小绿灯默认开启范围为「仅当前会话」；白板上第一次用可去「逆向配置」页点「一键补全缺失项」自动装 REA / JDK / Ghidra / JADX / ADB / Frida / Wireshark。"
Write-Host "  3. 渗透小白可直接到「渗透」页顶部的新手目标向导，输入网址/IP端口/产品名自动查库与生成步骤。"
Write-Host "  4. 卸载请双击 uninstall.bat（默认保留明日奈机器人；卸载前会自动恢复曾被小绿灯断开的 MCP 配置）。"
