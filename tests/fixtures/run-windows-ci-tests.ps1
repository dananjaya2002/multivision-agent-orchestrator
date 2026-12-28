# Run in a dedicated PowerShell process. Change only its default object owner,
# inherited by the Node test workers; leave the runner account and ACL policy intact.
[CmdletBinding()]
param([Parameter(ValueFromRemainingArguments)][string[]]$TestPath = @('tests/*.test.cjs'))

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

public static class MultiVisionTestOwner {
    private const int TokenOwner = 4;

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(SafeAccessTokenHandle token,
        int informationClass, ref IntPtr sid, int length);

    public static void Set(WindowsIdentity identity, SecurityIdentifier owner) {
        var bytes = new byte[owner.BinaryLength];
        owner.GetBinaryForm(bytes, 0);
        var buffer = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try {
            var sid = buffer.AddrOfPinnedObject();
            if (!SetTokenInformation(identity.AccessToken, TokenOwner, ref sid, IntPtr.Size))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally {
            buffer.Free();
        }
    }
}
'@

$rights = [Security.Principal.TokenAccessLevels]::Query -bor [Security.Principal.TokenAccessLevels]::AdjustDefault
$identity = [Security.Principal.WindowsIdentity]::GetCurrent($rights)
$previous = $identity.Owner
try {
    [MultiVisionTestOwner]::Set($identity, $identity.User)
    & node --test --test-concurrency=2 @TestPath
    $code = $LASTEXITCODE
} finally {
    try { [MultiVisionTestOwner]::Set($identity, $previous) }
    finally { $identity.Dispose() }
}
exit $code
