#requires -Version 5.1
<#
.SYNOPSIS
Checks the local Windows x64 release and prints its title and Markdown checksum.
.EXAMPLE
powershell.exe -NoProfile -File .\scripts\Test-Release.ps1 -Tag v1.4.0
.DESCRIPTION
Defaults to the Cargo version's tag at HEAD and its full ZIP in tauri\dist.
Supply -ExpectedSha256 to compare against a recorded digest. Without it the
digest is calculated only. No files, Git refs or GitHub releases are changed.
#>
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()][string]$Tag,
    [ValidateNotNullOrEmpty()][string]$ZipPath,
    [ValidatePattern('\A[0-9a-fA-F]{64}\z')][string]$ExpectedSha256
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $root 'tauri'

# Only read the package table, since dependencies also have version fields.
$cargo = Get-Content -LiteralPath (Join-Path $tauri 'Cargo.toml') -Raw -Encoding UTF8
$package = [regex]::Match($cargo, '(?ms)^[ \t]*\[package\][^\n]*\n(.*?)(?=^[ \t]*\[|\z)')
$versions = [regex]::Matches($package.Groups[1].Value, '(?m)^[ \t]*version\s*=\s*"([^"]+)"[ \t]*(?:#.*)?\r?$')
if ($versions.Count -ne 1) { throw 'Expected one [package] version in Cargo.toml.' }
$version = $versions[0].Groups[1].Value
if ($version -cnotmatch '\A(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}\z') {
    throw "Invalid Cargo release version: $version"
}
$config = Get-Content -LiteralPath (Join-Path $tauri 'tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($version -cne $config.version) {
    throw "Cargo version $version differs from Tauri version $($config.version)."
}

if (!$Tag) { $Tag = "v$version" }
if ($Tag -cne "v$version") { throw "Expected tag v$version, got $Tag." }
$tags = git -C $root tag --points-at HEAD
if ($LASTEXITCODE -ne 0 -or $tags -cnotcontains $Tag) {
    throw "Local Git tag $Tag must exist and point at HEAD."
}

$name = "Closure-Assistant-$Tag-win-x64.zip"
if ([version]$version -le [version]"1.2.0") { $name = "Closure-Codex-$Tag-win-x64.zip" }
if (!$ZipPath) { $ZipPath = Join-Path $tauri "dist\$name" }
$file = Get-Item -LiteralPath $ZipPath
if ($file.PSIsContainer -or $file.Name -cne $name) { throw "Expected full ZIP named $name." }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($file.FullName)
try {
    foreach ($required in 'closure-companion-tauri.exe', 'THIRD-PARTY-NOTICES.md') {
        $entries = @($archive.Entries | Where-Object { $_.FullName -ceq $required })
        if ($entries.Count -ne 1 -or $entries[0].Length -eq 0) {
            throw "Expected one non-empty $required at the ZIP root."
        }
    }
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    if ($ExpectedSha256 -and $hash -ine $ExpectedSha256) {
        throw "SHA-256 mismatch: expected $ExpectedSha256, got $hash."
    }
}
finally { $archive.Dispose() }

"Closure Assistant $Tag"
''
'- ZIP: `{0}`' -f $name
'- SHA-256: `{0}`' -f $hash
