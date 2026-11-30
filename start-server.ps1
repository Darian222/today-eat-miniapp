param(
  [ValidateSet('serve','test','evaluate')][string]$Mode = 'serve',
  [string]$NodePath = '',
  [switch]$Lan,
  [switch]$Demo,
  [switch]$LocalAdmin
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$projectRoot = $PSScriptRoot
if (-not $NodePath) {
  $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCommand) { $NodePath = $nodeCommand.Source }
}
if (-not $NodePath) {
  # Reuse the Codex bundled runtime if no standalone Node installation is present.
  $localAppDataPath = [Environment]::GetFolderPath('LocalApplicationData')
  if (-not $localAppDataPath) { throw 'Pass -NodePath when LocalApplicationData is unavailable.' }
  $runtimeRoot = Join-Path $localAppDataPath 'OpenAI\Codex\runtimes\cua_node'
  if (Test-Path -LiteralPath $runtimeRoot) {
    $runtime = Get-ChildItem -LiteralPath $runtimeRoot -Directory | Where-Object { -not $_.Name.StartsWith('.') } | ForEach-Object {
      $candidateNode = Join-Path $_.FullName 'bin\node.exe'
      if (Test-Path -LiteralPath $candidateNode) { Get-Item -LiteralPath $candidateNode }
    } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($runtime) { $NodePath = $runtime.FullName }
  }
}
if (-not $NodePath -or -not (Test-Path -LiteralPath $NodePath)) { throw 'Node.js not found. Install Node.js 22.13+ or pass -NodePath.' }
Push-Location (Join-Path $projectRoot 'server')
try {
  if ($Mode -eq 'test') {
    $testFiles = @(Get-ChildItem -LiteralPath 'test' -Filter '*.test.js' | ForEach-Object { $_.FullName })
    $testFiles += @(Get-ChildItem -LiteralPath (Join-Path $projectRoot 'tests') -Filter '*.test.cjs' | ForEach-Object { $_.FullName })
    $taskArguments = @('--test') + $testFiles
  } elseif ($Mode -eq 'evaluate') {
    $taskArguments = @('scripts/evaluate.js', '--demo')
  } else {
    if ($Lan) { $env:HOST = '0.0.0.0' }
    if ($Demo) { $env:DEMO_DATA = 'true' }
    $serverArgs = @('--env-file-if-exists=.env', 'src/index.js')
    if ($LocalAdmin) { $serverArgs += '--local-admin' }
    $taskArguments = $serverArgs
  }
  # Explicit process invocation also works in hosts that suppress native command invocation.
  $recipeProcess = New-Object System.Diagnostics.Process
  $recipeProcess.StartInfo.FileName = $NodePath
  $recipeProcess.StartInfo.Arguments = ($taskArguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
  $recipeProcess.StartInfo.WorkingDirectory = (Get-Location).Path
  $recipeProcess.StartInfo.UseShellExecute = $false
  $recipeProcess.StartInfo.CreateNoWindow = $true
  $recipeProcess.StartInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $recipeProcess.StartInfo.RedirectStandardOutput = $true
  $recipeProcess.StartInfo.RedirectStandardError = $true
  $recipeProcess.StartInfo.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $recipeProcess.StartInfo.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  try {
    if (-not $recipeProcess.Start()) { throw 'Unable to start Node.js.' }
    $stderrTask = $recipeProcess.StandardError.ReadToEndAsync()
    while (-not $recipeProcess.StandardOutput.EndOfStream) { Write-Output $recipeProcess.StandardOutput.ReadLine() }
    $recipeProcess.WaitForExit()
    if ($stderrTask.Result) { Write-Host $stderrTask.Result }
    if ($recipeProcess.ExitCode -ne 0) { throw "Task failed with exit code $($recipeProcess.ExitCode)" }
  } finally {
    if (-not $recipeProcess.HasExited) { $recipeProcess.Kill() }
    $recipeProcess.Dispose()
  }
} finally { Pop-Location }
