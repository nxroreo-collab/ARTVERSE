<#
.SYNOPSIS
  绘界 ARTVERSE Windows 局域网防火墙配置脚本（仅放行 Private 专用局域网，不开放公用网络）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action status
  powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action enable -Port 8787
  powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action enable -Port 8787 -IncludeDevPort
  powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action disable -Port 8787
#>
param(
  [ValidateSet('status', 'enable', 'disable')]
  [string]$Action = 'status',
  [int]$Port = 8787,
  [switch]$IncludeDevPort,
  [switch]$Elevate
)

$ErrorActionPreference = 'Stop'

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

$ports = @($Port)
if ($IncludeDevPort) { $ports += 5173 }

if ($Action -eq 'status') {
  foreach ($p in $ports) {
    $ruleName = "ArtVerse-LAN-$p"
    $out = & netsh advfirewall firewall show rule name="$ruleName" 2>&1
    if ($LASTEXITCODE -eq 0) {
      Write-Host "[已放行] $ruleName (TCP $p / Private)" -ForegroundColor Green
    } else {
      Write-Host "[未配置] $ruleName (TCP $p)" -ForegroundColor Yellow
    }
  }
  exit 0
}

if (-not (Test-IsAdmin)) {
  if ($Elevate) {
    $argList = @('-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Action', $Action, '-Port', $Port)
    if ($IncludeDevPort) { $argList += '-IncludeDevPort' }
    Write-Host "正在请求管理员权限以配置 Windows 防火墙..." -ForegroundColor Cyan
    $proc = Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -Wait -PassThru
    exit $proc.ExitCode
  }
  Write-Host "修改 Windows 防火墙需要管理员权限。请使用以下任一方式运行：" -ForegroundColor Yellow
  Write-Host "  1) 在管理员 PowerShell 中执行："
  Write-Host "     powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Action $Action -Port $Port"
  Write-Host "  2) 或附加 -Elevate 弹出 UAC 提权窗口："
  Write-Host "     powershell -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Action $Action -Port $Port -Elevate"
  exit 1
}

foreach ($p in $ports) {
  $ruleName = "ArtVerse-LAN-$p"
  & netsh advfirewall firewall delete rule name="$ruleName" 2>&1 | Out-Null
  if ($Action -eq 'enable') {
    & netsh advfirewall firewall add rule name="$ruleName" dir=in action=allow protocol=TCP localport=$p profile=private enable=yes | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "添加防火墙规则失败：$ruleName"
    }
    Write-Host "[成功] 已为专用局域网放行入站端口 TCP $p（规则名：$ruleName）" -ForegroundColor Green
  } else {
    Write-Host "[成功] 已移除防火墙规则：$ruleName" -ForegroundColor Cyan
  }
}
