# Rebuilds "TCM Live.exe" from src\ (only needed after changing the C# code; edits in web\ need no rebuild).
# Usage:  powershell -ExecutionPolicy Bypass -File build.ps1
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if (-not (Test-Path "$root\web\icons\tcm.ico")) {
    & python "$root\tools\make-icons.py"
}

$out = Join-Path $root 'build'
dotnet publish "$root\src\TCM.csproj" -c Release -r win-x64 --self-contained false `
    -p:PublishSingleFile=true -p:DebugType=none -o $out
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

Copy-Item "$out\TCM Live.exe" "$root\TCM Live.exe" -Force
Remove-Item -Recurse -Force $out, "$root\src\bin", "$root\src\obj" -ErrorAction SilentlyContinue
"Built $root\TCM Live.exe"
