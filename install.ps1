$ErrorActionPreference = 'Stop'
$profileDir = Join-Path $HOME '.dsh\profiles\desktop'
$name = 'dsh-session-trash'
$dest = Join-Path $profileDir "plugins\$name"
$link = Join-Path $profileDir "node_modules\$name"
$manifest = Join-Path $profileDir 'package.json'
if ((Test-Path -LiteralPath $dest) -or (Test-Path -LiteralPath $link)) { throw 'Plugin already present. Refusing to overwrite.' }
$original = [IO.File]::ReadAllText($manifest)
$data = $original | ConvertFrom-Json
if ($data.name -ne 'dsh-profile-desktop' -or $data.dsh.profile.bundles -contains $name -or $data.dependencies.$name) { throw 'Unexpected desktop profile or plugin already registered.' }
$files = @('package.json','cordis.patch.yml','index.js','client.js')
foreach ($f in $files) {
  if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $f) -PathType Leaf)) { throw "Missing $f" }
}
$backup = $manifest + '.bak-before-session-trash-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
[IO.File]::Copy($manifest, $backup, $false)
Write-Output "Backup $backup"
New-Item -ItemType Directory -Path $dest | Out-Null
foreach ($f in $files) {
  $from = Join-Path $PSScriptRoot $f
  $to = Join-Path $dest $f
  [IO.File]::Copy($from, $to, $false)
  if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) { throw 'Copy verification failed' }
}
New-Item -ItemType Junction -Path $link -Target $dest | Out-Null
$data.dsh.profile.bundles += $name
$data.dependencies | Add-Member -NotePropertyName $name -NotePropertyValue "link:./plugins/$name"
$updated = ($data | ConvertTo-Json -Depth 64) + [Environment]::NewLine
if ([IO.File]::ReadAllText($manifest) -cne $original) { throw 'Desktop profile changed. Stopped.' }
$temp = $manifest + '.trash-' + [guid]::NewGuid().ToString() + '.tmp'
[IO.File]::WriteAllText($temp, $updated, [Text.UTF8Encoding]::new($false))
[IO.File]::Move($temp, $manifest, $true)
Write-Output "Installed $link"
