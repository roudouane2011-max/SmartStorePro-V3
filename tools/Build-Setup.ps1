$ErrorActionPreference = 'Stop'

$project = Split-Path -Parent $PSScriptRoot
$outputDir = Join-Path $project 'dist'
$setupOutput = Join-Path $outputDir 'SmartStorePro-V3-Setup-x64.exe'
$work = Join-Path ([IO.Path]::GetTempPath()) ('SmartStoreProSetupBuild-' + [guid]::NewGuid().ToString('N'))
$server = Join-Path $work 'payload\server'
$client = Join-Path $work 'payload\client'
$runtime = Join-Path $server 'runtime'
$templates = Join-Path $server 'templates'
$licenses = Join-Path $server 'licenses'
$templateData = Join-Path $work 'database-template'
$payloadZip = Join-Path $work 'SmartStorePayload.zip'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$licenseSource = Join-Path $project 'licenses\nodejs-v26.13.0-LICENSE.txt'

if (-not (Test-Path -LiteralPath $csc)) { throw "C# compiler not found: $csc" }
if (-not (Test-Path -LiteralPath $licenseSource)) { throw "Bundled Node.js license file not found: $licenseSource" }

$nodeVersionText = (& $node -p 'process.versions.node').Trim()
if ($LASTEXITCODE -ne 0 -or [version]$nodeVersionText -lt [version]'22.5.0') {
    throw "Node.js 22.5 or newer is required to build this installer. Found: $nodeVersionText"
}

New-Item -ItemType Directory -Path $outputDir,$server,$client,$runtime,$templates,$licenses,$templateData,(Join-Path $server 'tools'),(Join-Path $server 'docs') -Force | Out-Null

foreach ($directory in @('public','src')) {
    Copy-Item -LiteralPath (Join-Path $project $directory) -Destination $server -Recurse
}
foreach ($file in @('server.js','package.json','README.md','start_app.bat','SmartStorePro.vbs')) {
    Copy-Item -LiteralPath (Join-Path $project $file) -Destination $server
}
Copy-Item -LiteralPath (Join-Path $project 'docs\NETWORK_SETUP.md') -Destination (Join-Path $server 'docs\NETWORK_SETUP.md')
Copy-Item -LiteralPath (Join-Path $project 'tools\run_hidden.vbs') -Destination (Join-Path $server 'tools') -Force
Copy-Item -LiteralPath (Join-Path $project 'tools\start_client.vbs') -Destination (Join-Path $server 'tools') -Force
Copy-Item -LiteralPath (Join-Path $project 'tools\start_client.vbs') -Destination $client
Copy-Item -LiteralPath $node -Destination (Join-Path $runtime 'node.exe')
Copy-Item -LiteralPath $licenseSource -Destination (Join-Path $licenses 'Node.js-LICENSE.txt')
Set-Content -LiteralPath (Join-Path $runtime 'README.txt') -Encoding UTF8 -Value "Bundled Node.js $nodeVersionText (x64). The Node.js and third-party notices are in ..\licenses\Node.js-LICENSE.txt."

$serverLauncher = Join-Path $server 'SmartStorePro.exe'
& $csc /nologo /target:winexe "/out:$serverLauncher" "/reference:$framework\System.Windows.Forms.dll" /codepage:65001 (Join-Path $project 'tools\SmartStoreProLauncher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the server launcher.' }

$previousDataDir = $env:SMARTSTORE_DATA_DIR
try {
    $env:SMARTSTORE_DATA_DIR = $templateData
    $dbModule = ConvertTo-Json (Join-Path $project 'src\db') -Compress
    $dbScriptPath = Join-Path $work 'verify-template-db.cjs'
    $sqlTables = ConvertTo-Json "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'" -Compress
    $emptyTables = @('users','products','sales','customers','suppliers','purchases','returns','stock_movements','cash_movements','debts_ledger') | ConvertTo-Json -Compress
    $dbScript = 'const {db}=require(' + $dbModule + '); ' +
        'const tables=db.prepare(' + $sqlTables + ').get().n; ' +
        'const emptyNames=' + $emptyTables + '; ' +
        'const counts=Object.fromEntries(emptyNames.map(name=>[name,db.prepare("SELECT COUNT(*) AS n FROM "+name).get().n])); ' +
        'console.log(JSON.stringify({tables,counts})); db.close();'
    Set-Content -LiteralPath $dbScriptPath -Encoding UTF8 -Value $dbScript
    $dbCheck = & $node $dbScriptPath
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the clean SQLite template.' }
} finally {
    if ($null -eq $previousDataDir) { Remove-Item Env:SMARTSTORE_DATA_DIR -ErrorAction SilentlyContinue }
    else { $env:SMARTSTORE_DATA_DIR = $previousDataDir }
}

$counts = $dbCheck | ConvertFrom-Json
$nonEmpty = $counts.counts.PSObject.Properties | Where-Object { [int64]$_.Value -ne 0 }
if ($counts.tables -lt 18 -or $nonEmpty) {
    throw "Refusing to package a database that is not empty and initialized: $dbCheck"
}
Copy-Item -LiteralPath (Join-Path $templateData 'smart_store.db') -Destination (Join-Path $templates 'smart_store.db')

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$payloadRoot = Join-Path $work 'payload'
$archive = [IO.Compression.ZipArchive]::new([IO.File]::Create($payloadZip),[IO.Compression.ZipArchiveMode]::Create)
try {
    Get-ChildItem -LiteralPath $payloadRoot -Recurse -File | ForEach-Object {
        $relative = $_.FullName.Substring($payloadRoot.Length).TrimStart([IO.Path]::DirectorySeparatorChar,[IO.Path]::AltDirectorySeparatorChar).Replace([string][IO.Path]::DirectorySeparatorChar,'/')
        $entry = $archive.CreateEntry($relative,[IO.Compression.CompressionLevel]::Optimal)
        $sourceStream = [IO.File]::OpenRead($_.FullName)
        $entryStream = $entry.Open()
        try { $sourceStream.CopyTo($entryStream) }
        finally { $entryStream.Dispose(); $sourceStream.Dispose() }
    }
} finally { $archive.Dispose() }

& $csc /nologo /target:winexe "/out:$setupOutput" "/resource:$payloadZip,SmartStorePayload.zip" "/reference:$framework\System.Windows.Forms.dll" "/reference:$framework\System.Drawing.dll" "/reference:$framework\System.IO.Compression.dll" "/reference:$framework\System.IO.Compression.FileSystem.dll" /codepage:65001 (Join-Path $project 'tools\SetupLauncher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the setup application.' }

$installer = Get-Item -LiteralPath $setupOutput
Write-Output "Created: $($installer.FullName)"
Write-Output "Size: $([math]::Round($installer.Length / 1MB,1)) MB"
Write-Output "Bundled Node.js: $nodeVersionText x64"
Write-Output "Template database: $($counts.tables) tables; all business tables empty"

$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$fullWork = [IO.Path]::GetFullPath($work)
if ($fullWork.StartsWith($tempRoot,[StringComparison]::OrdinalIgnoreCase) -and (Split-Path -Leaf $fullWork).StartsWith('SmartStoreProSetupBuild-')) {
    try { [IO.Directory]::Delete($fullWork,$true) } catch { Write-Warning "Temporary build files remain at $fullWork" }
}
