function Get-MesaLocalKey([string]$Folder) {
    Add-Type -AssemblyName System.Security
    $null = [IO.Directory]::CreateDirectory($Folder)
    $keyFile = Join-Path $Folder 'chave.dpapi'
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    if (-not [IO.File]::Exists($keyFile)) {
        $random = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        $tempFile = Join-Path $Folder ([Guid]::NewGuid().ToString() + '.tmp')
        try {
            $rng.GetBytes($random)
            $protected = [Security.Cryptography.ProtectedData]::Protect($random, $null, $scope)
            [IO.File]::WriteAllBytes($tempFile, $protected)
            try { [IO.File]::Move($tempFile, $keyFile) }
            catch [IO.IOException] { if (-not [IO.File]::Exists($keyFile)) { throw } }
        } finally {
            $rng.Dispose()
            [Array]::Clear($random, 0, $random.Length)
            if ([IO.File]::Exists($tempFile)) { [IO.File]::Delete($tempFile) }
        }
    }
    $plain = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($keyFile), $null, $scope)
    try { return [Convert]::ToBase64String($plain) }
    finally { [Array]::Clear($plain, 0, $plain.Length) }
}
