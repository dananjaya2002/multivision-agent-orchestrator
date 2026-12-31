'use strict';
// Owner-only Windows filesystem operations; no client enrollment or task authority.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const VERIFIED_PRIVATE_ACLS=new Map();
// Windows PowerShell cold startup under CI/AV load can exceed 10s. Keep
// one bounded creation attempt: a timeout may already have created the target.
const PRIVATE_ACL_CREATE_TIMEOUT_MS=30000;
// A clean Windows VM took 7.15s for the unchanged read-only ACL proof.
// Allow cold startup without relaxing the owner, ACE, identity or retry checks.
const PRIVATE_ACL_INSPECT_TIMEOUT_MS=15000;
const PRIVATE_ACL_SCRIPT=[
 "$ErrorActionPreference='Stop'",
 "$ProgressPreference='SilentlyContinue'",
 "$current=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
 "$trusted=@($current,'S-1-5-18','S-1-5-32-544')",
 "$safe=$true",
 "$protected=[int][Security.AccessControl.FileSystemRights]::ReadData -bor [int][Security.AccessControl.FileSystemRights]::ChangePermissions -bor [int][Security.AccessControl.FileSystemRights]::TakeOwnership",
 "foreach($target in @($env:HSO_PRIVATE_ACL_PATH,$env:HSO_PRIVATE_ACL_PATH_2)){if([string]::IsNullOrWhiteSpace($target)){continue};$acl=if([IO.Directory]::Exists($target)){[IO.DirectoryInfo]::new($target).GetAccessControl()}else{[IO.FileInfo]::new($target).GetAccessControl()};$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;$unsafe=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and (($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) -and (([int]$_.FileSystemRights -band $protected) -ne 0) -and ($trusted -notcontains $_.IdentityReference.Value)});if($owner -ne $current -or $unsafe.Count -gt 0){$safe=$false}}",
 "[pscustomobject]@{safe=$safe}|ConvertTo-Json -Compress",
].join(';');
function privateAclFingerprint(target){
 const stat=fs.statSync(target,{bigint:true});
 return {target,key:fs.realpathSync(target),fingerprint:[stat.dev,stat.ino,stat.ctimeNs,stat.size,stat.nlink].join(':')};
}
function assertPrivateWindowsAcl(target,additionalTarget){
 if(process.platform!=='win32')return;
 const states=[target,additionalTarget].filter(Boolean).map(privateAclFingerprint),unverified=states.filter(item=>VERIFIED_PRIVATE_ACLS.get(item.key)!==item.fingerprint);
 if(!unverified.length)return;
 const systemRoot=process.env.SystemRoot||process.env.windir;
 if(!systemRoot)throw new Error('Cannot verify private Windows client credential ACL');
 const powershell=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const inspect=()=>execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',PRIVATE_ACL_SCRIPT],{
  encoding:'utf8',windowsHide:true,timeout:PRIVATE_ACL_INSPECT_TIMEOUT_MS,
  env:{SystemRoot:systemRoot,windir:systemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,PSModulePath:process.env.PSModulePath,HSO_PRIVATE_ACL_PATH:unverified[0].target,HSO_PRIVATE_ACL_PATH_2:unverified[1]?.target||''},
 });
 try{
  let output;
  try{output=inspect();}
  catch(error){
   if(error?.code!=='ETIMEDOUT')throw error;
   // Retry only a stalled inspection, and only against the original targets.
   for(const item of unverified){
    const current=privateAclFingerprint(item.target);
    if(current.key!==item.key||current.fingerprint!==item.fingerprint)throw new Error('ACL target changed during inspection');
   }
   output=inspect();
  }
  if(JSON.parse(output.trim()).safe!==true)throw new Error('unsafe ACL');
 }catch(error){
  const suffix=error?.code==='ETIMEDOUT'?' (inspection timed out)':'';
  throw new Error('Local MCP client credential ACLs are not private or could not be verified'+suffix);
 }
 if(VERIFIED_PRIVATE_ACLS.size>256)VERIFIED_PRIVATE_ACLS.clear();
 for(const item of unverified){const after=privateAclFingerprint(item.target);if(after.fingerprint!==item.fingerprint)throw new Error('Local MCP client credential ACLs changed during verification');VERIFIED_PRIVATE_ACLS.set(item.key,item.fingerprint);}
}
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function createPrivateWindowsTarget(target,contents){
 const systemRoot=process.env.SystemRoot||process.env.windir;
 if(!systemRoot)throw new Error('Cannot create private Windows client credentials');
 const powershell=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const directory=contents===undefined;
 const script=[
  "$ErrorActionPreference='Stop'",
  '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
  '$target=$env:HSO_NEW_CREDENTIAL_TARGET',
  ...(directory?[
   '$acl=[Security.AccessControl.DirectorySecurity]::new()',
   '$acl.SetOwner($sid)',
   '$acl.SetAccessRuleProtection($true,$false)',
   "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
   '[void][IO.Directory]::CreateDirectory($target,$acl)',
  ]:[
   '$acl=[Security.AccessControl.FileSecurity]::new()',
   '$acl.SetOwner($sid)',
   '$acl.SetAccessRuleProtection($true,$false)',
   "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))",
   "$file=[IO.FileStream]::new($target,'CreateNew','Write','None',4096,'None',$acl)",
   'try {$bytes=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd());$file.Write($bytes,0,$bytes.Length)} finally {$file.Dispose()}',
  ]),
 ].join(';');
 try{
  execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
   windowsHide:true,timeout:PRIVATE_ACL_CREATE_TIMEOUT_MS,encoding:'utf8',input:contents,
   stdio:['pipe','ignore','pipe'],
   env:{SystemRoot:systemRoot,windir:systemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,HSO_NEW_CREDENTIAL_TARGET:target},
  });
 }catch(error){
  const reason=error?.code==='ETIMEDOUT'?' (creation timed out; target was not verified)':'';
  throw new Error('Could not create owner-only Windows client '+(directory?'credential directory':'credential file')+reason+'.');
 }
}
function createPrivateWindowsDirectory(target){
 if(process.platform!=='win32'||typeof target!=='string'||!path.isAbsolute(target))
  throw new Error('An absolute Windows path is required for an owner-only scratch directory.');
 const parent=path.dirname(target);
 if(!samePath(fs.realpathSync.native(parent),parent))throw new Error('The owner-only scratch parent is redirected.');
 if(fs.existsSync(target))throw new Error('The owner-only scratch directory already exists.');
 createPrivateWindowsTarget(target);
 const status=fs.lstatSync(target);
 if(!status.isDirectory()||status.isSymbolicLink()||!samePath(fs.realpathSync.native(target),target))
  throw new Error('The owner-only scratch directory is not a regular local folder.');
 assertPrivateWindowsAcl(target);
 return target;
}
module.exports={samePath,createPrivateWindowsTarget,createPrivateWindowsDirectory,assertPrivateWindowsAcl};
