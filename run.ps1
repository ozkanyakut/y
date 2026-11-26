$ErrorActionPreference = 'Stop'
$projectPath = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:PYTHONPATH = Join-Path $projectPath '.vendor'

if (-not (Test-Path (Join-Path $projectPath '.vendor\fastapi'))) {
    python -m pip install --disable-pip-version-check --target (Join-Path $projectPath '.vendor') -r (Join-Path $projectPath 'requirements.txt')
}

Set-Location $projectPath
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
