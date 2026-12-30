# Asuna工作台 安全卸载脚本（卸载前自动恢复被小绿灯断开的 MCP 配置，默认保留明日奈机器人）
[CmdletBinding()]
param(
    [string]$AlmaBaseUrl = '',
    [switch]$RemoveBot
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($AlmaBaseUrl)) {
    $port = if ($env:ALMA_PORT) { $env:ALMA_PORT } else { '23001' }
    $AlmaBaseUrl = "http://127.0.0.1:$port"
}
$script:AlmaBaseUrl = $AlmaBaseUrl.TrimEnd('/')

function Invoke-AlmaJson {
    param([string]$Method, [string]$Path, $BodyObj = $null, [int]$TimeoutSec = 20)
    $uri = $script:AlmaBaseUrl + $Path
    if ($null -ne $BodyObj) {
        $json = $BodyObj | ConvertTo-Json -Depth 20 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        return Invoke-RestMethod -Uri $uri -Method $Method -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec $TimeoutSec -ErrorAction Stop
    }
    return Invoke-RestMethod -Uri $uri -Method $Method -TimeoutSec $TimeoutSec -ErrorAction Stop
}

$almaRunning = $false
try { $null = Invoke-AlmaJson 'GET' '/api/plugins' $null 4; $almaRunning = $true } catch { $almaRunning = $false }

# 1. 安全兜底：若卸载前小绿灯处于关闭状态，插件曾把全局 rea / aboutsecurity MCP 移出 mcp.json，先从插件备份恢复回来
$storageCandidates = @(
    (Join-Path $env:APPDATA 'alma\plugin-storage\delivery-guard\storage.json'),
    (Join-Path $env:APPDATA 'Alma\plugin-storage\delivery-guard\storage.json')
)
$mcpJsonPath = Join-Path $env:USERPROFILE '.config\alma\mcp.json'
$restoredAny = $false
foreach ($sp in $storageCandidates) {
    if (-not (Test-Path $sp)) { continue }
    try {
        $raw = Get-Content -Path $sp -Raw -Encoding UTF8 | ConvertFrom-Json
        $st = $raw.'delivery-guard-state-v2'
        if ($null -ne $st -and $st.enabled -eq $false -and $null -ne $st.mcpConfigsBackup) {
            $mcpDoc = if (Test-Path $mcpJsonPath) { Get-Content $mcpJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{ mcpServers = [pscustomobject]@{} } }
            if ($null -eq $mcpDoc.mcpServers) { $mcpDoc | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) }
            foreach ($name in @('rea', 'aboutsecurity')) {
                $cfgProp = $st.mcpConfigsBackup.PSObject.Properties[$name]
                if ($null -eq $cfgProp -or $null -eq $cfgProp.Value) { continue }
                $presentProp = $mcpDoc.mcpServers.PSObject.Properties[$name]
                if ($null -eq $presentProp -and $almaRunning) {
                    Write-Host "[恢复] 检测到 $name MCP 此前被小绿灯联动断开，卸载前为你恢复配置..." -ForegroundColor Yellow
                    try {
                        $null = Invoke-AlmaJson 'POST' '/api/mcp-servers' @{ name = $name; config = $cfgProp.Value } 20
                        $restoredAny = $true
                    } catch {
                        # 若服务不可达则直接写回 mcp.json 备份（安全非破坏）
                        $mcpDoc.mcpServers | Add-Member -NotePropertyName $name -NotePropertyValue $cfgProp.Value -Force
                        $mcpDoc | ConvertTo-Json -Depth 20 | Set-Content -Path $mcpJsonPath -Encoding UTF8
                        $restoredAny = $true
                    }
                }
            }
        }
        break
    } catch { Write-Host "[警告] 读取插件存储做 MCP 恢复时异常：$($_.Exception.Message)" -ForegroundColor Yellow }
}
if ($restoredAny -and $almaRunning) {
    try { $null = Invoke-AlmaJson 'POST' '/api/mcp-client/refresh' @{} 45 } catch { }
    Write-Host "[OK] 全局 MCP 配置已恢复" -ForegroundColor Green
}

# 2. 官方卸载插件
if ($almaRunning) {
    try {
        Write-Host "通过官方接口卸载 delivery-guard 插件..." -ForegroundColor Cyan
        $null = Invoke-AlmaJson 'DELETE' '/api/plugins/delivery-guard' $null 30
        try { $null = Invoke-AlmaJson 'POST' '/api/plugins/refresh' @{} 30 } catch { }
        Start-Sleep -Milliseconds 600
        $leftDir = if ($env:ALMA_PLUGINS_DIR) { Join-Path $env:ALMA_PLUGINS_DIR 'delivery-guard' } else { Join-Path (Join-Path $env:USERPROFILE '.config\alma\plugins') 'delivery-guard' }
        if (Test-Path $leftDir) { Remove-Item -Path $leftDir -Recurse -Force -ErrorAction SilentlyContinue }
    } catch {
        Write-Host "官方卸载接口返回：$($_.Exception.Message)，尝试删除插件目录..." -ForegroundColor Yellow
        $PluginsRoot = if ($env:ALMA_PLUGINS_DIR) { $env:ALMA_PLUGINS_DIR } else { Join-Path $env:USERPROFILE '.config\alma\plugins' }
        $dest = Join-Path $PluginsRoot 'delivery-guard'
        if (Test-Path $dest) { Remove-Item -Path $dest -Recurse -Force -ErrorAction SilentlyContinue }
    }
} else {
    $PluginsRoot = if ($env:ALMA_PLUGINS_DIR) { $env:ALMA_PLUGINS_DIR } else { Join-Path $env:USERPROFILE '.config\alma\plugins' }
    $dest = Join-Path $PluginsRoot 'delivery-guard'
    if (Test-Path $dest) {
        Remove-Item -Path $dest -Recurse -Force
        Write-Host "[OK] Alma 未运行，已删除插件目录 $dest" -ForegroundColor Green
    } else {
        Write-Host "插件目录不存在，无需删除。"
    }
}

# 3. 可选删除明日奈机器人（默认保留，保护用户的聊天记录）
if ($RemoveBot) {
    if (-not $almaRunning) {
        Write-Host "Alma 未运行，无法调用 API 删除机器人；请启动 Alma 后重试或到界面手动删除。" -ForegroundColor Yellow
    } else {
        try {
            $botsResp = Invoke-AlmaJson 'GET' '/api/bots' $null 15
            $target = @($botsResp.bots) | Where-Object { $_.slug -eq 'asuna' } | Select-Object -First 1
            if ($null -ne $target) {
                $null = Invoke-AlmaJson 'DELETE' ("/api/bots/{0}" -f $target.id) $null 20
                Write-Host "[OK] 已删除机器人 @$($target.slug)" -ForegroundColor Green
            } else {
                Write-Host "未找到 slug 为 asuna 的机器人。"
            }
        } catch { Write-Host "[警告] 删除机器人失败：$($_.Exception.Message)" -ForegroundColor Yellow }
    }
} else {
    Write-Host "[保留] 已默认保留「明日奈」机器人及其聊天记录（如需一并删除请加参数 -RemoveBot）。" -ForegroundColor Gray
}
