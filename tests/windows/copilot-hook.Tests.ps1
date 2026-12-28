BeforeAll {
    $hook = Join-Path $env:USERPROFILE '.copilot\hooks\herdr-agent-state.ps1'
    $hostExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $oldEnv = @{}
    foreach ($key in @('HERDR_ENV','HERDR_PANE_ID','HERDR_SOCKET_PATH','HERDR_BIN_PATH','MV_HOOK_CAPTURE')) {
        $oldEnv[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    }
}
AfterAll {
    foreach ($key in $oldEnv.Keys) { [Environment]::SetEnvironmentVariable($key, $oldEnv[$key], 'Process') }
}
Describe 'Installed Copilot SessionStart hook with a synthetic reporter' {
    BeforeEach {
        $env:HERDR_ENV = '1'
        $env:HERDR_PANE_ID = 'fixture-pane'
        $env:HERDR_SOCKET_PATH = 'fixture-socket'
        $env:MV_HOOK_CAPTURE = Join-Path $TestDrive 'calls.txt'
        Remove-Item -LiteralPath $env:MV_HOOK_CAPTURE -ErrorAction SilentlyContinue
        $env:HERDR_BIN_PATH = Join-Path $TestDrive 'fake-herdr.cmd'
        Set-Content -LiteralPath $env:HERDR_BIN_PATH -Encoding ASCII -Value '@echo off', 'echo %*>>"%MV_HOOK_CAPTURE%"'
    }
    It 'forwards a synthetic session and pane to the fake reporter' {
        '{"hook_event_name":"SessionStart","session_id":"fixture-session"}' | & $hostExe -NoProfile -NonInteractive -File $hook
        $LASTEXITCODE | Should -Be 0
        $text = Get-Content -LiteralPath $env:MV_HOOK_CAPTURE -Raw
        $text | Should -Match 'report-agent-session fixture-pane'
        $text | Should -Match 'herdr:copilot'
        $text | Should -Match 'fixture-session'
    }
    It 'does not report missing session or missing Herdr context' {
        '{"hook_event_name":"SessionStart"}' | & $hostExe -NoProfile -NonInteractive -File $hook
        Test-Path -LiteralPath $env:MV_HOOK_CAPTURE | Should -BeFalse
        $env:HERDR_ENV = '0'
        '{"hook_event_name":"SessionStart","session_id":"fixture-session"}' | & $hostExe -NoProfile -NonInteractive -File $hook
        Test-Path -LiteralPath $env:MV_HOOK_CAPTURE | Should -BeFalse
    }
    It 'propagates a simulated reporter failure' -Skip {
        Set-Content -LiteralPath $env:HERDR_BIN_PATH -Encoding ASCII -Value '@echo off', 'echo invoked>"%MV_HOOK_CAPTURE%"', 'exit /b 1'
        '{"hook_event_name":"SessionStart","session_id":"fixture-session"}' | & $hostExe -NoProfile -NonInteractive -File $hook
        Test-Path -LiteralPath $env:MV_HOOK_CAPTURE | Should -BeTrue
        $LASTEXITCODE | Should -Not -Be 0
    }
}
