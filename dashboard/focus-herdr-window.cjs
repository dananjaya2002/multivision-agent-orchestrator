'use strict';
const path=require('node:path').win32;
const {runCommand}=require('../src/process-command.cjs');
const script=String.raw`$ErrorActionPreference = 'Stop'
try {
  $session = (Get-Process -Id $PID).SessionId
  $all = @(Get-CimInstance Win32_Process -Filter "SessionId=$session")
  $byId = @{}
  foreach ($p in $all) { $byId[$p.ProcessId] = $p }
  function Match-Path($a,$b) { $a -and $b -and [string]::Equals($a,$b,[StringComparison]::OrdinalIgnoreCase) }
  function Proc-Args($p) {
    if (-not $p.CommandLine) { return }
    foreach ($m in [regex]::Matches($p.CommandLine, '"([^"]*)"|(\S+)')) {
      if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
    }
  }
  $clients = @()
  $servers = @()
  foreach ($p in $all) {
    if ($p.Name -ine 'herdr.exe') { continue }
    $argsList = @(Proc-Args $p)
    if ((Match-Path $p.ExecutablePath $env:MV_HERDR_BINARY) -and (($argsList.Count -eq 2 -and $argsList[1] -ceq 'server') -or ($argsList.Count -eq 4 -and $argsList[1] -ceq '--session' -and $argsList[3] -ceq 'server'))) {
      $servers += $p
    } else { $clients += $p }
  }
  if ($clients.Count -eq 0) { 'none'; exit }
  $defaultSocket = if ($env:APPDATA) { Join-Path $env:APPDATA 'herdr\herdr.sock' }
  function Matches-Endpoint($client) {
    if (-not (Match-Path $client.ExecutablePath $env:MV_HERDR_BINARY) -or -not $client.CreationDate) { return $false }
    $a = @(Proc-Args $client)
    if ($a.Count -eq 1 -and (Match-Path $defaultSocket $env:MV_HERDR_SOCKET) -and @($servers | Where-Object { @(Proc-Args $_).Count -eq 2 -and $_.ParentProcessId -eq $client.ProcessId -and $_.CreationDate -ge $client.CreationDate }).Count -eq 1) { return $true }
    $parent = $byId[$client.ParentProcessId]
    if ($a.Count -ne 2 -or $a[1] -cne 'client' -or -not $parent -or -not $parent.CreationDate -or
        $parent.CreationDate -gt $client.CreationDate) { return $false }
    $pa = @(Proc-Args $parent)
    return ($pa.Count -eq 4 -and (Match-Path $parent.ExecutablePath $env:MV_HERDR_NODE) -and
      (Match-Path $pa[1] $env:MV_HERDR_HELPER) -and (Match-Path $pa[2] $env:MV_HERDR_BINARY) -and
      (Match-Path $pa[3] $env:MV_HERDR_SOCKET))
  }
  $matching = @($clients | Where-Object { Matches-Endpoint $_ })
  if ($matching.Count -ne 1) {
    if ($clients.Count -gt 1) { 'ambiguous' } else { 'unverified' }
    exit
  }
  $client = $matching[0]
  $cursor = $client
  for ($i=0; $i -lt 8 -and $cursor.Name -ine 'WindowsTerminal.exe'; $i++) {
    $parent = $byId[$cursor.ParentProcessId]
    if (-not $parent -or -not $parent.CreationDate -or -not $cursor.CreationDate -or $parent.CreationDate -gt $cursor.CreationDate) { 'switch'; exit }
    $cursor = $parent
  }
  if ($cursor.Name -ine 'WindowsTerminal.exe') { 'switch'; exit }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
  $references = @(
    [Windows.Automation.AutomationElement].Assembly.Location
    [Windows.Automation.ControlType].Assembly.Location
    [System.Windows.Point].Assembly.Location
  ) | Select-Object -Unique
  Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class MultiVisionHerdrFocus {
  delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int count);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int action);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList([Out] uint[] pids, uint count);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetConsoleTitle(StringBuilder title, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool SetConsoleTitle(string title);
  static readonly PropertyCondition TabItem = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem);

  static List<IntPtr> Windows(uint owner) {
    var windows = new List<IntPtr>();
    EnumWindows(delegate(IntPtr window, IntPtr data) {
      uint pid; GetWindowThreadProcessId(window, out pid);
      int cloaked;
      if (pid == owner && IsWindowVisible(window) && DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked == 0) {
        var name = new StringBuilder(256);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() == "CASCADIA_HOSTING_WINDOW_CLASS") windows.Add(window);
      }
      return true;
    }, IntPtr.Zero);
    return windows;
  }

  // Temporarily title the verified client's console. The nonce travels on the
  // very connection that owns the tab, even when other tabs share the process.
  // Never activate a guessed tab, send keystrokes, or persist a tab name.
  public static string Select(uint owner, uint client, bool inspect) {
    if (Windows(owner).Count == 0) return "switch";
    FreeConsole();
    if (!AttachConsole(client)) return "switch";
    string original = null;
    string mark = null;
    bool marked = false;
    try {
      var pids = new uint[64];
      uint count = GetConsoleProcessList(pids, (uint)pids.Length);
      if (count == 0 || count > pids.Length || Array.IndexOf(pids, client, 0, (int)count) < 0) return "switch";
      var title = new StringBuilder(4096);
      uint len = GetConsoleTitle(title, (uint)title.Capacity);
      if (len == 0 || len >= title.Capacity-1) return "switch";
      original = title.ToString();
      mark = "MultiVision Herdr " + Guid.NewGuid().ToString("N");
      if (!(marked = SetConsoleTitle(mark))) return "switch";

      for (int attempt=0; attempt<12; attempt++) {
        AutomationElement target = null;
        IntPtr selectedWindow = IntPtr.Zero;
        foreach (var window in Windows(owner)) {
          var root = AutomationElement.FromHandle(window);
          foreach (AutomationElement tab in root.FindAll(TreeScope.Descendants, TabItem)) {
            if (tab.Current.Name != mark) continue;
            if (target != null) return "switch";
            target = tab;
            selectedWindow = window;
          }
        }
        if (target != null) {
          object pattern;
          if (!target.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) return "switch";
          if (inspect) return "match";
          uint pid; GetWindowThreadProcessId(selectedWindow, out pid);
          if (pid != owner || target.Current.Name != mark) return "switch";
          var select = (SelectionItemPattern)pattern;
          if (IsIconic(selectedWindow)) ShowWindowAsync(selectedWindow, 9);
          select.Select();
          SetForegroundWindow(selectedWindow);
          return select.Current.IsSelected && GetForegroundWindow() == selectedWindow ? "focused" : "switch";
        }
        Thread.Sleep(100);
      }
      return "switch";
    } finally {
      if (marked) {
        var current = new StringBuilder(4096);
        GetConsoleTitle(current, (uint)current.Capacity);
        // A newer title from the shell belongs to the shell.
        if (current.ToString() == mark) SetConsoleTitle(original);
      }
      FreeConsole();
    }
  }
}
'@
  $sameClient = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $client.ProcessId)
  if (-not $sameClient -or $sameClient.CreationDate -ne $client.CreationDate -or
      -not (Match-Path $sameClient.ExecutablePath $env:MV_HERDR_BINARY)) { 'switch'; exit }
  [MultiVisionHerdrFocus]::Select([uint32]$cursor.ProcessId, [uint32]$client.ProcessId, $env:MV_HERDR_INSPECT -eq '1')
} catch { 'switch' }
`;
async function focusWindowsTerminal(plan,{run=runCommand,inspect=false}={}) {
  const root=plan.env.SystemRoot || plan.env.SYSTEMROOT;
  if (typeof root!=='string'||!/^[a-z]:[\\/]/i.test(root)) return 'switch';
  const shell=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {binary,socket,node,helper}=plan.session;
  const env={...plan.env,MV_HERDR_BINARY:binary,MV_HERDR_SOCKET:socket,MV_HERDR_NODE:node,MV_HERDR_HELPER:helper,MV_HERDR_INSPECT:inspect?'1':'0'};
  const result=await run(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env,timeoutMs:6500}).catch(()=> 'switch');
  const state=result.trim();
  return ['focused','none','switch','ambiguous','unverified',...(inspect?['match']:[])].includes(state)?state:'switch';
}
module.exports={focusWindowsTerminal};
