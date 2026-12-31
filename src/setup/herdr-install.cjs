'use strict';

const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {runCommand}=require('../process-command.cjs');
const {findExecutable}=require('../executable-discovery.cjs');

const manifestUrl='https://herdr.dev/latest.json', target='windows-x86_64';
const redirectHosts=new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com']);
const archiveLimit=128*1024*1024;

function releaseFromManifest(manifest){
 const {version}=manifest||{};
 if(typeof version!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version))throw new Error('Expected a stable Herdr release.');
 const url='https://github.com/herdrdev/herdr/releases/download/v'+version+'/herdr-windows-x86_64.zip';
 const sha256=manifest.sha256?.[target];
 if(manifest.assets?.[target]!==url||typeof sha256!=='string'||!/^[a-f0-9]{64}$/i.test(sha256))
  throw new Error('Official Herdr Windows asset or checksum is missing.');
 return {version,url,sha256:sha256.toLowerCase()};
}

async function fetchBytes(address,{fetchImpl=fetch,max,redirects=false,timeoutMs=180000}){
 const signal=AbortSignal.timeout(timeoutMs);
 let url=new URL(address);
 for(let i=0;i<5;i++){
  const response=await fetchImpl(url,{signal,redirect:'manual',credentials:'omit'});
  if([301,302,303,307,308].includes(response.status)){
   await response.body?.cancel();
   const location=response.headers.get('location');
   if(!redirects||!location)throw new Error('Unexpected Herdr download redirect.');
   url=new URL(location,url);
   if(url.protocol!=='https:'||url.port||url.username||url.password||!redirectHosts.has(url.hostname))
    throw new Error('Unexpected Herdr download redirect.');
   continue;
  }
  if(!response.ok||!response.body)throw new Error('Herdr download was unavailable.');
  if(Number(response.headers.get('content-length'))>max){
   await response.body.cancel();throw new Error('Herdr download exceeded its size limit.');
  }
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try{
   for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>max)throw new Error('Herdr download exceeded its size limit.');
    chunks.push(value);
   }
  }finally{await reader.cancel();reader.releaseLock();}
  return Buffer.concat(chunks,size);
 }
 throw new Error('Too many Herdr download redirects.');
}

async function readStableRelease(){
 if(process.platform!=='win32'||process.arch!=='x64')throw new Error('Automatic Herdr setup requires Windows x64.');
 const raw=await fetchBytes(manifestUrl,{max:2*1024*1024,timeoutMs:15000});
 return releaseFromManifest(JSON.parse(raw.toString('utf8')));
}

const extraction=[
 "$ErrorActionPreference='Stop'",
 "Add-Type -AssemblyName System.IO.Compression",
 "Add-Type -AssemblyName System.IO.Compression.FileSystem",
 "$zip=[IO.Compression.ZipFile]::OpenRead($env:MV_HERDR_ZIP)",
 "try {",
 "  if ($zip.Entries.Count -gt 500) { throw 'Too many archive entries.' }",
 "  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)",
 "  $total=0L",
 "  foreach($entry in $zip.Entries) {",
 "    $name=$entry.FullName.Replace('\\','/').TrimEnd('/')",
 "    if (!$name -or $name -notmatch '^[A-Za-z0-9_./ -]+$' -or !$seen.Add($name)) {throw 'Invalid archive entry.'}",
 "    foreach($segment in $name.Split('/')) {",
 "      if (!$segment -or $segment.EndsWith('.') -or $segment.EndsWith(' ') -or $segment -match '^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\\.|$)') {throw 'Unsafe archive path.'}",
 "    }",
 "    $total+=$entry.Length",
 "    if ($total -gt 268435456) {throw 'Archive exceeds the unpacked size limit.'}",
 "  }",
 "} finally {$zip.Dispose()}",
 "[IO.Compression.ZipFile]::ExtractToDirectory($env:MV_HERDR_ZIP,$env:MV_HERDR_STAGE)"
].join('\n');

const pathUpdate=[
 "$ErrorActionPreference='Stop'",
 "$key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
 "try {",
 "  $options=[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames",
 "  $old=$key.GetValue('Path',$null,$options)",
 "  $kind=if($null -eq $old){[Microsoft.Win32.RegistryValueKind]::ExpandString}else{$key.GetValueKind('Path')}",
 "  if ($null -ne $old -and ($old -isnot [string] -or $kind -notin 'String','ExpandString')) {throw 'Unexpected user PATH type.'}",
 "  $dir=$env:MV_HERDR_DEST",
 "  foreach($item in ([string]$old -split ';')) {",
 "    if (!$item.Trim()) {continue}",
 "    $entry=[Environment]::ExpandEnvironmentVariables($item.Trim().Trim([char]34)).TrimEnd('\\')",
 "    if ($entry -ieq $dir) {throw 'Destination already on user PATH.'}",
 "    if (Test-Path -LiteralPath ([IO.Path]::Combine($entry,'herdr.exe')) -PathType Leaf) {throw 'Another Herdr is already on user PATH.'}",
 "  }",
 "  $value=if([string]::IsNullOrEmpty($old)){$dir}else{$old+';'+$dir}",
 "  if ($value.Length -gt 30000) {throw 'User PATH is too long.'}",
 "  $key.SetValue('Path',$value,$kind)",
 "} finally {$key.Dispose()}",
 "try {",
 "  Add-Type -Name Broadcast -Namespace MultiVision -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"user32.dll\", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint message, System.UIntPtr wParam, string area, uint flags, uint timeout, out System.UIntPtr result);'",
 "  $result=[UIntPtr]::Zero",
 "  [void][MultiVision.Broadcast]::SendMessageTimeout([IntPtr]0xffff,0x1a,[UIntPtr]::Zero,'Environment',2,1000,[ref]$result)",
 "} catch {}"
].join('\n');

function powershell(script,variables){
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return runCommand(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {cwd:os.homedir(),env:{...process.env,...variables},timeoutMs:60000});
}
const extractZip=(zip,stage)=>powershell(extraction,{MV_HERDR_ZIP:zip,MV_HERDR_STAGE:stage});
const addUserPath=dest=>powershell(pathUpdate,{MV_HERDR_DEST:dest});

function present(file){
 try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function assertAbsent(parent,destination,find,home){
 if(present(destination)||find(['herdr.exe','herdr.cmd','herdr.bat'])||
  present(path.join(parent,'Herdr','bin','herdr.exe'))||
  present(path.join(home,'.herdr','packages','standalone','current','herdr.exe')))
  throw new Error('An existing Herdr installation was detected. Use it or repair its PATH instead.');
}
function removeOwnChild(parent,child){
 // Only remove a direct child at an exact, unchanged, non-reparse path.
 const resolved=fs.realpathSync.native(child);
 if(resolved.toLowerCase()!==child.toLowerCase()||path.dirname(resolved).toLowerCase()!==parent.toLowerCase())
  throw new Error('Could not safely clean up the Herdr staging directory.');
 fs.rmSync(child,{recursive:true,force:true});
}

function writeHerdrReceipt(root){
 const files=[];
 function visit(directory){
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,entry.name);
   if(entry.isDirectory()&&!entry.isSymbolicLink()){visit(file);continue;}
   if(!entry.isFile()||entry.isSymbolicLink()||entry.name==='.multivision-herdr-files')
    throw new Error('Unexpected Herdr archive file type.');
   files.push(createHash('sha256').update(fs.readFileSync(file)).digest('base64')+' '+
    path.relative(root,file).split(path.sep).join('/'));
  }
 }
 visit(root);
 fs.writeFileSync(path.join(root,'.multivision-herdr-files'),files.join('\n'),{flag:'wx'});
}

async function installHerdr(release,{localAppData=process.env.LOCALAPPDATA,find=findExecutable,
 download=url=>fetchBytes(url,{max:archiveLimit,redirects:true}),extract=extractZip,
 verify=(exe)=>runCommand(exe,['--version'],{cwd:os.homedir(),timeoutMs:5000}),updatePath=addUserPath,
 env=process.env,home=os.homedir()}={}){
 const checked=releaseFromManifest({version:release.version,assets:{[target]:release.url},sha256:{[target]:release.sha256}});
 if(!localAppData||!path.isAbsolute(localAppData)||/[;\r\n]/.test(localAppData))throw new Error('Invalid per-user install directory.');
 const base=fs.realpathSync.native(localAppData);
 const programs=path.join(base,'Programs');
 if(!present(programs))fs.mkdirSync(programs,{recursive:true});
 if(fs.realpathSync.native(programs).toLowerCase()!==programs.toLowerCase())throw new Error('User Programs is redirected.');
 const destination=path.join(programs,'MultiVision Herdr');
 assertAbsent(programs,destination,find,home);
 const bytes=await download(checked.url);
 if(!Buffer.isBuffer(bytes)||bytes.length>archiveLimit||createHash('sha256').update(bytes).digest('hex')!==checked.sha256)
  throw new Error('Herdr archive checksum mismatch. Nothing was installed.');
 const temp=fs.mkdtempSync(path.join(programs,'.mv-herdr-'));
 const zip=path.join(temp,'herdr.zip'), stage=path.join(temp,'app');
 try{
  fs.writeFileSync(zip,bytes,{flag:'wx'});
  await extract(zip,stage);
  const exe=path.join(stage,'herdr.exe');
  if(!fs.lstatSync(exe).isFile()||fs.realpathSync.native(exe).toLowerCase()!==exe.toLowerCase())
   throw new Error('Verified archive did not contain the expected Herdr launcher.');
  const version=String(await verify(exe)).trim().match(/^herdr(?:-tui)?\s+v?(\d+\.\d+\.\d+)(?:\s.*)?$/i)?.[1];
  if(version!==checked.version)throw new Error('Installed Herdr version did not match the verified release.');
  assertAbsent(programs,destination,find,home);
  writeHerdrReceipt(stage);
  fs.renameSync(stage,destination);
  try{await updatePath(destination);}catch(e){removeOwnChild(programs,destination);throw e;}
  const {pathValue,writePath}=require('../windows-path-environment.cjs'),oldPath=pathValue(env,'win32');
  writePath(env,destination+(oldPath?path.delimiter+oldPath:''),'win32');
  return {version,directory:destination};
 }finally{removeOwnChild(programs,temp);}
}

module.exports={releaseFromManifest,fetchBytes,readStableRelease,installHerdr,extractZip};
