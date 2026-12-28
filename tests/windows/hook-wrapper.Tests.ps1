BeforeAll {
    $wrapper = Join-Path $PSScriptRoot '..\..\windows\Invoke-MultiVisionHook.ps1'
}

Describe 'MultiVision hook wrapper input validation' {
    It 'rejects a missing Node executable with a path containing spaces and Unicode' {
        $missing = Join-Path $TestDrive 'missing node é\node.exe'
        { & $wrapper -Event start -Node $missing } | Should -Throw '*could not locate Node.js*'
    }

    It 'rejects invalid lifecycle events before invoking Node' {
        { & $wrapper -Event invalid -Node 'C:\missing\node.exe' } | Should -Throw
    }
}
