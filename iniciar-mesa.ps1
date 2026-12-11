[CmdletBinding()]
param([switch]$SemNavegador, [ValidateRange(1024,65535)][int]$Porta = 4175)

$ErrorActionPreference = 'Stop'
$url = "http://127.0.0.1:$Porta/"
$indexFile = Join-Path $PSScriptRoot 'dist/index.html'
if (-not (Test-Path -LiteralPath $indexFile -PathType Leaf)) {
    throw 'Prepare o projeto com npm ci e npm run build antes de abrir a mesa.'
}
$expected = [IO.File]::ReadAllBytes($indexFile)

function Test-Mesa {
    $request = [Net.HttpWebRequest]::Create($url)
    $request.Proxy = $null
    $request.Timeout = 800
    $request.AllowAutoRedirect = $false
    try { $response = $request.GetResponse() } catch [Net.WebException] { return $false }
    try {
        if ($response.Headers['X-Solve-Mesa'] -ne 'copilot-negociador-v1') { return $false }
        $buffer = [IO.MemoryStream]::new()
        try {
            if ($response.ContentLength -ne $expected.Length) { return $false }
            $response.GetResponseStream().CopyTo($buffer)
            return [Collections.StructuralComparisons]::StructuralEqualityComparer.Equals($buffer.ToArray(), $expected)
        } finally { $buffer.Dispose() }
    } finally { $response.Dispose() }
}

if (-not (Test-Mesa)) {
    if (-not $env:SOLVE_CHECKPOINT_KEY -and $env:SOLVE_SUPABASE_ENABLED -ne 'true') {
        . (Join-Path $PSScriptRoot 'scripts/chave-local.ps1')
        $env:SOLVE_CHECKPOINT_KEY = Get-MesaLocalKey (Join-Path $PSScriptRoot '.local')
    }
    $node = Join-Path $env:APPDATA 'fnm/node-versions/v22.23.1/installation/node.exe'
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
        $node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    }
    $server = Start-Process -FilePath $node -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -ArgumentList @(
        'node_modules/vite/bin/vite.js', 'preview', '--configLoader', 'native',
        '--host', '127.0.0.1', '--port', "$Porta", '--strictPort'
    )
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (Test-Mesa) { $ready = $true; break }
        if ($server.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $ready) {
        throw "Nao foi possivel abrir a mesa. Confira a porta $Porta, o Node e a instalacao do Vite."
    }
}
Write-Output $url
if (-not $SemNavegador) { Start-Process $url }
