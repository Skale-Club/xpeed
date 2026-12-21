param([ValidateRange(1024,65535)][int]$Port = 5200, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$address = "http://127.0.0.1:$Port"
$logRoot = Join-Path $projectRoot '.local/ui-explorer'
$running = $false
try {
    $catalog = Invoke-RestMethod -Uri "$address/__ui-explorer/catalog" -TimeoutSec 3
    $running = $catalog.name -eq 'Xpeed' -and $catalog.projectRoot -eq $projectRoot -and $null -ne $catalog.files
} catch { }
if (-not $running) {
    New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    $env:UI_EXPLORER_PORT = "$Port"
    $env:UI_EXPLORER_PROJECT_ROOT = $projectRoot
    $process = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'ui-explorer/server.mjs' -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot 'server.stdout.log') -RedirectStandardError (Join-Path $logRoot 'server.stderr.log') -PassThru
    $process.Id | Set-Content -LiteralPath (Join-Path $logRoot 'server.pid')
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $catalog = Invoke-RestMethod -Uri "$address/__ui-explorer/catalog" -TimeoutSec 3
            if ($catalog.name -eq 'Xpeed' -and $catalog.projectRoot -eq $projectRoot) { $running = $true; break }
        } catch { }
        if ($process.HasExited) { throw "UI Explorer stopped. See $logRoot/server.stderr.log" }
        Start-Sleep -Milliseconds 300
    }
    if (-not $running) { throw "UI Explorer did not become ready. See $logRoot/server.stderr.log" }
}
if (-not $NoBrowser) { Start-Process "$address/ui-explorer/" }
Write-Output "$address/ui-explorer/"
