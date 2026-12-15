param(
    [Parameter(Mandatory)][string]$SourceRoot,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][ValidateSet("x64","arm64")][string]$Architecture
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (!(Test-Path -LiteralPath $compiler)) {
    if ($env:GITHUB_ACTIONS -ne 'true') {
        $compiler = (Get-Command ISCC.exe -ErrorAction Stop).Source
    } else {
        $installer = Join-Path $SourceRoot 'innosetup.exe'
        $tools = Join-Path $SourceRoot 'inno'
        Invoke-WebRequest -Uri 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe' -OutFile $installer -MaximumRetryCount 3
        if ((Get-FileHash $installer -Algorithm SHA256).Hash -ne 'a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c') {
            throw 'Inno Setup checksum mismatch'
        }
        & $installer /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CURRENTUSER "/DIR=$tools" | Out-Null
        $compiler = Join-Path $tools 'ISCC.exe'
    }
}
$bootstrap = Join-Path $SourceRoot 'MicrosoftEdgeWebview2Setup.exe'
Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap -MaximumRetryCount 3
$signature = Get-AuthenticodeSignature -LiteralPath $bootstrap
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
    throw 'Invalid Microsoft WebView2 bootstrapper signature.'
}
& $compiler /Qp "/DSourceRoot=$SourceRoot" "/DDestination=$Destination" "/DArchitecture=$Architecture" "/DVersion=$Version" "$PSScriptRoot\CoBun.iss"
if ($LASTEXITCODE) { throw "Inno Setup failed with exit code $LASTEXITCODE" }
