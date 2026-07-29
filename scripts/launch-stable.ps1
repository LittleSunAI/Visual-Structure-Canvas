param(
  [Parameter(Mandatory = $true)]
  [string]$AppRoot
)

$manifestPath = Join-Path $AppRoot "releases\stable-release.json"

try {
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $executablePath = Join-Path $AppRoot $manifest.executable
  if (-not (Test-Path -LiteralPath $executablePath)) {
    throw "The stable executable is missing."
  }
  Start-Process -FilePath $executablePath -WorkingDirectory (Split-Path -LiteralPath $executablePath)
} catch {
  Write-Error $_
  exit 1
}
