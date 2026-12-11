[CmdletBinding()]
param([switch]$SomenteSalvar,[switch]$Repetir)
$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object Text.UTF8Encoding($false)
$projectRoot = Split-Path -Parent $PSScriptRoot
$privateFolder = Join-Path $projectRoot '.local'
$null = [IO.Directory]::CreateDirectory($privateFolder)
$savedPath = Join-Path $privateFolder 'deploy-secrets.securestring'
$values = @{}
if (Test-Path -LiteralPath $savedPath) {
    $oldSecret = ConvertTo-SecureString ([IO.File]::ReadAllText($savedPath))
    try {
        $old = ([Net.NetworkCredential]::new('', $oldSecret)).Password | ConvertFrom-Json
        foreach ($property in $old.PSObject.Properties) { $values[$property.Name] = $property.Value }
    } finally { $oldSecret.Dispose() }
}
Write-Host 'SOLVE - CONFIGURAR PUBLICACAO AUTOMATICA'
Write-Host 'Credenciais ficam cifradas nesta conta do Windows. Enter conserva um valor salvo.'
$fields = @(
    @('supabaseToken','Token pessoal Supabase (https://supabase.com/dashboard/account/tokens)'),
    @('databasePassword','Senha do banco do projeto intxefwzjkhysxoargll'),
    @('githubToken','Token GitHub do repositorio solve-closer-ai (Secrets: Read and write)'),
    @('adminPassword','Senha inicial do administrador da mesa (minimo 12 caracteres)')
)
foreach ($field in $fields) {
    if ($Repetir) {
        if (-not $values[$field[0]]) { throw ('Acesso salvo ausente: '+$field[1]) }
        continue
    }
    $secure = Read-Host $field[1] -AsSecureString
    try { if ($secure.Length -gt 0) { $values[$field[0]] = ([Net.NetworkCredential]::new('', $secure)).Password } }
    finally { $secure.Dispose() }
    if (-not $values[$field[0]]) { throw ('Campo obrigatorio: '+$field[1]) }
}
if (-not $Repetir) {
    $email = Read-Host 'Email do administrador da mesa'
    if ($email.Trim()) { $values.adminEmail = $email.Trim() }
}
if (-not $values.adminEmail) { throw 'Informe o email do administrador.' }
if ($values.adminPassword.Length -lt 12) { throw 'A senha inicial deve ter ao menos 12 caracteres.' }
if (-not $values.workerSecret) {
    $random = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($random); $values.workerSecret = [Convert]::ToBase64String($random) }
    finally { $rng.Dispose(); [Array]::Clear($random, 0, $random.Length) }
}
$wrapped = ConvertTo-SecureString ($values | ConvertTo-Json -Compress) -AsPlainText -Force
try { [IO.File]::WriteAllText($savedPath,(ConvertFrom-SecureString $wrapped)) } finally { $wrapped.Dispose() }
if ($SomenteSalvar) { Write-Host 'Credenciais salvas cifradas.'; exit }
$render = ConvertTo-SecureString ([IO.File]::ReadAllText((Join-Path $privateFolder 'render-api-key.securestring')))
try { $values.renderKey = ([Net.NetworkCredential]::new('', $render)).Password } finally { $render.Dispose() }
. (Join-Path $PSScriptRoot 'chave-local.ps1')
$values.checkpointKey = Get-MesaLocalKey $privateFolder
$nodePath = Join-Path $env:APPDATA 'fnm/node-versions/v22.23.1/installation/node.exe'
if (-not (Test-Path -LiteralPath $nodePath)) { $nodePath = (Get-Command node.exe -CommandType Application).Source }
Push-Location $projectRoot
try {
    $values | ConvertTo-Json -Compress | & $nodePath 'scripts/configure-actions.mjs'
    if ($LASTEXITCODE -ne 0) { throw 'Falha na configuracao. As credenciais continuam cifradas para repetir.' }
} finally { Pop-Location; $values.Clear() }
