'use strict';
const {SUBMIT_TOOL,canonicalTool}=require('./config/owner-mcp.cjs');
// Owner-enrolled, local stdio MCP client profiles. No network listener, no
// remote authentication claim, no secret issuance through MCP tools.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const c=()=>require('./common.cjs');
const {CLIENT_PREFIX: PREFIX,reservedClientId: reserved,validClientId}=require('./session-identity.cjs');
const TOKEN=/^[a-f0-9]{64}$/;
const ACCESS=new Set(['read','submit','edit']),ACTIVE=new Set(['queued','starting','running','awaiting_report']);
const TTL_MS=7*24*60*60*1000,MAX_PROFILES=32;
const VERIFIED_PRIVATE_ACLS=new Map();
// Windows PowerShell cold startup under CI/AV load can exceed 10s. Keep
// one bounded creation attempt: a timeout may already have created the target.
const PRIVATE_ACL_CREATE_TIMEOUT_MS=30000;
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
const READ=new Set(['herdr_tasks_list','herdr_task_status','herdr_task_report','herdr_orchestration_status','herdr_orchestration_report','herdr_orchestration_wait']);
const MUTATE=new Set([SUBMIT_TOOL,'herdr_task_cancel','herdr_orchestration_resume','herdr_orchestration_release_worker','herdr_orchestration_end']);
const digest=(id,token)=>crypto.createHash('sha256').update('herdr-local-mcp-v1\0'+id+'\0'+token).digest('hex');
const root=()=>path.join(c().DATA_DIR,'clients');
function publicProfile(s){const p=s.clientProfile;return {session_id:s.id,project_key:s.projectKey,access:p.access,created_at:p.createdAt,expires_at:p.expiresAt,revoked_at:p.revokedAt||null,active:!p.revokedAt&&!s.parentEndedAt&&Date.parse(p.expiresAt)>Date.now()};}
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
  encoding:'utf8',windowsHide:true,timeout:5000,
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
function assertActive(s){
 if(!s||!validClientId(s.id)||s.source!=='local_mcp_client'||s.ownerId!==c().localOwnerId()||!s.clientProfile||!ACCESS.has(s.clientProfile.access)||!TOKEN.test(s.clientProfile.tokenHash||'')||s.clientProfile.revokedAt||s.parentEndedAt||!(Date.parse(s.clientProfile.expiresAt)>Date.now()))throw new Error('Local MCP client is not enrolled, has expired or has been revoked');
 require('./project-identity.cjs').assertBinding(s.projectKey,s.projectIdentity);
 return s.clientProfile;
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
function checkPrivateDir(create=false,verifyAcl=true){
 const dir=root();
 if(create){
  if(process.platform!=='win32')fs.mkdirSync(dir,{recursive:true,mode:0o700});
  else if(!fs.existsSync(dir)){
   fs.mkdirSync(c().DATA_DIR,{recursive:true,mode:0o700});
   createPrivateWindowsTarget(dir);
  }
 }
 const st=fs.lstatSync(dir);
 if(!st.isDirectory()||st.isSymbolicLink()||!samePath(fs.realpathSync(dir),path.join(fs.realpathSync(c().DATA_DIR),'clients')))throw new Error('Local client credential directory is not a private regular directory');
 if(process.platform!=='win32'&&((st.mode&0o077)!==0||typeof process.getuid==='function'&&st.uid!==process.getuid()))throw new Error('Local client credential directory permissions are not private');
 if(verifyAcl)assertPrivateWindowsAcl(dir);
 return dir;
}
async function enroll(project,access){
 if(!ACCESS.has(access))throw new Error('Client access must be read, submit or edit');
 const identity=require('./project-identity.cjs').resolve(project).identity;
 const id=PREFIX+crypto.randomBytes(16).toString('hex'),token=crypto.randomBytes(32).toString('hex');
 // Derive creation and expiry from the same clock sample: the lease is
 // exactly TTL_MS even if the system clock advances between operations.
 const issuedAt=Date.now(),now=new Date(issuedAt).toISOString(),expiresAt=new Date(issuedAt+TTL_MS).toISOString();
 const file=path.join(checkPrivateDir(true),id+'.json');
 const contents=JSON.stringify({schema:1,session_id:id,token})+'\n';
 if(process.platform==='win32')createPrivateWindowsTarget(file,contents);
 else fs.writeFileSync(file,contents,{flag:'wx',mode:0o600});
 let result;
 try{
  assertPrivateWindowsAcl(file);
  result=await c().withState(st=>{
   const sessions=Object.values(st.sessions).filter(s=>reserved(s.id)&&s.ownerId===c().localOwnerId()&&s.clientProfile&&!s.clientProfile.revokedAt&&Date.parse(s.clientProfile.expiresAt)>Date.now());
   if(sessions.length>=MAX_PROFILES)throw new Error('Local MCP client profile limit reached; revoke unused profiles');
   if(st.sessions[id])throw new Error('Client identity collision');
   require('./project-identity.cjs').assertBinding(project,identity);
   const s={id,tag:c().sessionTag(id),ownerId:c().localOwnerId(),source:'local_mcp_client',registeredAt:now,lastTouchedAt:now,projectKey:project,projectIdentity:identity,status:'dormant',endRequestedAt:null,ceo:null,workers:{},tasks:[],runnerPid:null,clientProfile:{access,createdAt:now,expiresAt,tokenHash:digest(id,token)}};
   st.sessions[id]=s;return publicProfile(s);
  });
 }catch(e){try{fs.unlinkSync(file);}catch{}throw e;}
 // Return a path, not the credential. The secret is never a tool argument.
 return {...result,credential_file:file,notice:'Configure this private file in the MCP server environment; never paste its contents into a conversation.'};
}
function readCredential(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||!validClientId(path.basename(file,'.json'))||path.extname(file)!=='.json')throw new Error('Invalid local MCP client credential file');
 try{
  const dir=fs.realpathSync(checkPrivateDir(false,false)),st=fs.lstatSync(file);
  if(!samePath(path.dirname(fs.realpathSync(file)),dir)||!st.isFile()||st.isSymbolicLink()||st.size>4096||st.nlink!==1||process.platform!=='win32'&&((st.mode&0o077)!==0||typeof process.getuid==='function'&&st.uid!==process.getuid()))throw Error();
  assertPrivateWindowsAcl(dir,file);
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(value.schema!==1||!validClientId(value.session_id||'')||path.basename(file)!==value.session_id+'.json'||!TOKEN.test(value.token||'')||Object.keys(value).length!==3)throw Error();
  return Object.freeze({id:value.session_id,tokenHash:digest(value.session_id,value.token)});
 }catch{throw new Error('Cannot read a valid private local MCP client credential');}
}
function authenticate(binding,state=c().readState()){
 if(!binding||!validClientId(binding.id||'')||!TOKEN.test(binding.tokenHash||''))throw new Error('Invalid local MCP client binding');
 const s=state.sessions[binding.id],p=assertActive(s);
 if(!crypto.timingSafeEqual(Buffer.from(p.tokenHash,'hex'),Buffer.from(binding.tokenHash,'hex')))throw new Error('Local MCP client credential does not match enrollment');
 return s;
}
function assertBinding(s,binding,state){if(!binding||authenticate(binding,state)!==s)throw new Error('Local MCP client identity changed or no bound credential was supplied');return s;}
function permittedTool(s,name){const p=assertActive(s);return READ.has(name)||p.access!=='read'&&MUTATE.has(canonicalTool(name));}
function requireMutation(s){const p=assertActive(s);if(p.access==='read')throw new Error('Client profile has read-only access');return p;}
function requireSubmission(s,arg){
 const p=assertActive(s);
 if(p.access==='read')throw new Error('Client profile has read-only access; task submission is not permitted');
 if(arg.project_key!==s.projectKey)throw new Error('Client profile is limited to its enrolled project');
 if(arg.mode!==undefined||!arg.task_scope||typeof arg.allow_file_edits!=='boolean')throw new Error('Local MCP submission requires explicit task_scope and allow_file_edits; legacy mode is not allowed');
 if(arg.allow_file_edits&&p.access!=='edit')throw new Error('Client profile does not permit file edits');
}
function requireContinuation(s,t){
 const p=assertActive(s);
 if(p.access==='read'||!t||t.projectKey!==s.projectKey||!require('./project-identity.cjs').equal(s.projectIdentity,t.projectIdentity)||t.allowFileEdits&&p.access!=='edit')throw new Error('Client profile does not authorize this continuation');
}
function authorize(binding,name,args){
 const state=c().readState(),s=authenticate(binding,state);
 if(!permittedTool(s,name))throw new Error('This tool is not permitted for this local MCP client profile');
 if(canonicalTool(name)===SUBMIT_TOOL)requireSubmission(s,args);
 if(name==='herdr_tasks_list'){
  if(args.project_key!==undefined&&args.project_key!==s.projectKey)throw new Error('Client profile is limited to its enrolled project');
  args={...args,project_key:s.projectKey};
 }
 if(['herdr_task_status','herdr_task_report','herdr_task_cancel'].includes(name)){
  const found=require('./tasks/task-history.cjs').locate(args.task_id,s.ownerId);
  if(found.task.projectKey!==s.projectKey||!require('./project-identity.cjs').equal(s.projectIdentity,found.task.projectIdentity)||name==='herdr_task_cancel'&&found.session.id!==s.id)throw new Error('Task is outside this client profile');
 }
 if(name==='herdr_orchestration_resume')requireContinuation(s,s.tasks.find(t=>t.id===args.task_id));
 return {...args,session_id:s.id};
}
function endProfile(s,now){
 if(s.parentEndedAt)return false;
 s.parentEndedAt=now;
 if(s.tasks.some(t=>ACTIVE.has(t.state))){s.detachedAt=now;return true;}
 if(s.status!=='closed'){s.endRequestedAt=s.endRequestedAt||now;s.status='ending';}
 return false;
}
function expireProfiles(state,now=c().ISO()){
 const ended=[];
 for(const s of Object.values(state.sessions)){
  if(!reserved(s.id)||s.source!=='local_mcp_client'||!s.clientProfile||Date.parse(s.clientProfile.expiresAt)>Date.parse(now)&&!s.clientProfile.revokedAt)continue;
  if(!s.parentEndedAt){endProfile(s,now);ended.push(s.tag+':client_profile_ended');}
  else if(!s.endRequestedAt&&s.status!=='closed'&&!s.tasks.some(t=>ACTIVE.has(t.state))){s.endRequestedAt=now;s.status='ending';ended.push(s.tag+':client_background_settled');}
 }
 return ended;
}
async function revoke(id){
 if(!validClientId(id||''))throw new Error('Invalid local MCP client session ID');
 const result=await c().withState(st=>{
  const s=st.sessions[id];
  if(!s||s.source!=='local_mcp_client'||s.ownerId!==c().localOwnerId()||!s.clientProfile)throw new Error('Local MCP client profile not found');
  const now=c().ISO();s.clientProfile.revokedAt=s.clientProfile.revokedAt||now;
  const background=endProfile(s,now)||s.tasks.some(t=>ACTIVE.has(t.state));
  return {...publicProfile(s),background_preserved:background};
 });
 if(!result.background_preserved&&process.env.HSO_TEST_MODE!=='1')c().spawnRunner(null,true);
 return result;
}
// Same-task explicit cleanup remains separate from credential revocation.
async function endTeam(binding){
 const result=await c().withState(st=>{
  const s=authenticate(binding,st);requireMutation(s);
  if(s.tasks.some(t=>ACTIVE.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('Active background task: cancel it explicitly before ending this team');
  if(s.status==='closed')return {found:true,closing:false,status:'closed'};
  s.endRequestedAt=s.endRequestedAt||c().ISO();s.status='ending';
  return {found:true,closing:true,message:'Verified cleanup requested'};
 });
 if(result.closing&&process.env.HSO_TEST_MODE!=='1')c().spawnRunner(binding.id,true);
 return result;
}
function list(){return Object.values(c().readState().sessions).filter(s=>reserved(s.id)&&s.source==='local_mcp_client'&&s.clientProfile&&s.ownerId===c().localOwnerId()).map(publicProfile);}
module.exports={reserved,enroll,readCredential,authenticate,authorize,assertActive,requireSubmission,requireContinuation,revoke,list,expireProfiles,publicProfile,permittedTool,requireMutation,endTeam,assertBinding,createPrivateWindowsDirectory,assertPrivateWindowsAcl};
