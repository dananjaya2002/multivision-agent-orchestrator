'use strict';
// Windows-only adapter. Inline PowerShell reads typed scheduler state and normalizes
// the XML exactly as the previous receipt writer did. No script files or policy flags.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const taskName = '\\Herdr Session Orchestrator - Idle Cleanup';
const description = 'MultiVision CLI managed cleanup';
const sha256 = /^[a-f0-9]{64}$/;
const query = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$path = '\'
$name = 'Herdr Session Orchestrator - Idle Cleanup'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$tasks = @(Get-ScheduledTask | Where-Object { $_.TaskPath -eq $path -and $_.TaskName -eq $name })
if ($tasks.Count -eq 0) {
    @{state='absent'; revision='absent'; sid=$identity.User.Value} | ConvertTo-Json -Compress
    exit
}
if ($tasks.Count -ne 1) { throw 'Ambiguous cleanup task.' }
$task = $tasks[0]
$status = [string]$task.State
if ($status -notin 'Ready','Disabled','Running','Queued') { throw 'Unknown cleanup task state.' }
$xml = Export-ScheduledTask -TaskPath $path -TaskName $name
$definition = [xml]$xml
$namespace = [Xml.XmlNamespaceManager]::new($definition.NameTable)
$namespace.AddNamespace('t','http://schemas.microsoft.com/windows/2004/02/mit/task')
$enabled = $definition.SelectSingleNode('/t:Task/t:Settings/t:Enabled',$namespace)
if ($enabled) { $enabled.InnerText = 'true' }
function Hash([string]$text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}
$owner = $task.Principal.UserId -eq $identity.Name -or $task.Principal.UserId -eq $identity.User.Value
$trigger = @($task.Triggers)[0]
$matches = $task.Description -ceq 'MultiVision CLI managed cleanup' -and $owner -and
    $task.Principal.LogonType -eq 'Interactive' -and $task.Principal.RunLevel -eq 'Limited' -and
    @($task.Actions).Count -eq 1 -and $task.Actions[0].Execute -ieq $env:MULTIVISION_TASK_EXECUTE -and
    $task.Actions[0].Arguments -ceq $env:MULTIVISION_TASK_ARGUMENTS -and
    $task.Actions[0].WorkingDirectory -ieq $env:MULTIVISION_TASK_DIRECTORY -and
    @($task.Triggers).Count -eq 1 -and $trigger.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and
    $trigger.Repetition.Interval -eq 'PT5M' -and $task.Settings.MultipleInstances -eq 'IgnoreNew'
@{state='present'; revision=(Hash $xml); definition=(Hash $definition.OuterXml);
  matchesRegistration=$matches; running=($status -in 'Running','Queued');
  disabled=($status -eq 'Disabled'); xml=$xml} | ConvertTo-Json -Compress
`;

const escapeXml = value => value.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));

function createScheduler({root,node,systemRoot,run}) {
  const system = path.win32.join(systemRoot,'System32');
  const powershell = path.win32.join(system,'WindowsPowerShell','v1.0','powershell.exe');
  const schtasks = path.win32.join(system,'schtasks.exe');
  const execute = path.win32.join(system,'wscript.exe');
  const script = path.win32.join(root,'windows','Cleanup.js');
  const cli = path.win32.join(root,'src','cli.cjs');
  const argumentsText = '//B //Nologo "'+script+'" "'+node+'" "'+cli+'"';
  const options = {env:{...process.env,MULTIVISION_TASK_EXECUTE:execute,
    MULTIVISION_TASK_ARGUMENTS:argumentsText,MULTIVISION_TASK_DIRECTORY:root},timeoutMs:15000};

  async function inspect(owned) {
    const record = JSON.parse(await run(powershell,['-NoProfile','-NonInteractive','-Command',query],options));
    if (record?.state==='absent' && record.revision==='absent' && /^S-1-(?:\d+-)*\d+$/.test(record.sid)) {
      return {state:'absent',revision:'absent',running:false,sid:record.sid};
    }
    if (record?.state!=='present' || !sha256.test(record.revision) || !sha256.test(record.definition) ||
        typeof record.running!=='boolean' || typeof record.disabled!=='boolean' ||
        typeof record.matchesRegistration!=='boolean' || typeof record.xml!=='string' || !record.xml.trim()) {
      throw new Error('Invalid cleanup-task status');
    }
    return {...record,state:record.matchesRegistration && record.definition===owned?'owned':'foreign'};
  }

  async function register(sid) {
    for (const file of [execute,script,node,cli]) {
      if (!/^[A-Za-z]:\\/.test(file) || /["%\r\n]/.test(file) || !fs.statSync(file).isFile()) {
        throw new Error('Invalid MultiVision cleanup executable or script path');
      }
    }
    const start = new Date(Date.now()+5*60000).toISOString().replace(/\.\d{3}Z$/,'Z');

    const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${description}</Description></RegistrationInfo>
  <Triggers><TimeTrigger><Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>${start}</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>
  <Principals><Principal id="Owner"><UserId>${sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><Enabled>true</Enabled><Hidden>true</Hidden></Settings>
  <Actions Context="Owner"><Exec><Command>${escapeXml(execute)}</Command><Arguments>${escapeXml(argumentsText)}</Arguments><WorkingDirectory>${escapeXml(root)}</WorkingDirectory></Exec></Actions>
</Task>`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'MultiVision task '));
    const file = path.join(dir,'task.xml');
    try {
      fs.writeFileSync(file,Buffer.from('\uFEFF'+xml,'utf16le'),{flag:'wx'});
      await run(schtasks,['/Create','/TN',taskName,'/XML',file],{timeoutMs:15000});
    } finally {
      fs.rmSync(file,{force:true});
      fs.rmdirSync(dir);
    }
  }

  return async function task(action, expected, owned) {
    if (!['inspect','install','enable','remove'].includes(action)) throw new Error('Unknown cleanup-task operation');
    const current = await inspect(owned);
    if (action==='inspect') return current;
    if (!expected || current.revision!==expected) throw new Error('Cleanup task changed after plan review');
    if (action==='install') {
      if (current.state!=='absent') throw new Error('Cleanup task name is already in use');
      await register(current.sid);
      const installed = await inspect();
      if (!installed.matchesRegistration || installed.disabled || installed.running) {
        throw new Error('Registered cleanup task could not be verified. Review it manually');
      }
      return {definition:installed.definition};
    }
    if (current.state!=='owned' || current.running) throw new Error('Cleanup task is foreign or running');
    if (action==='enable') {
      if (!current.disabled) throw new Error('Cleanup task is already enabled');
      await run(schtasks,['/Change','/TN',taskName,'/Enable'],{timeoutMs:15000});
      const repaired = await inspect(owned);
      if (repaired.state!=='owned' || repaired.disabled) throw new Error('Could not verify repair. Review the cleanup task manually');
    } else {
      await run(schtasks,['/Delete','/TN',taskName,'/F'],{timeoutMs:15000});
      if ((await inspect()).state!=='absent') throw new Error('Could not verify removal. Review the cleanup task manually');
    }
    return {};
  };
}

module.exports = {createScheduler};
