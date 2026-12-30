#!/usr/bin/env node
'use strict';
const m=require('./manager.cjs');
const c=require('./common.cjs');
const {configOrUninitialized,nextStep}=require('./setup/config-readiness.cjs');
function stdinJson(){return new Promise((resolve,reject)=>{let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>s+=x);process.stdin.on('error',reject);process.stdin.on('end',()=>{try{resolve(JSON.parse(s));}catch(e){reject(new Error('Invalid or empty Codex hook stdin JSON: '+e.message));}});});}
(async()=>{
 const action=process.argv[2];
 // The parent session is outside Herdr. Do not bind any child Codex agents started by Herdr.
 if(process.env.HERDR_ENV==='1')return;
 if(action!=='start' && action!=='end')throw new Error('Expected start or end');
 const v=await stdinJson();
 if(!v.session_id){
   console.error('[Herdr Session] Missing session_id in Codex hook input; review the Codex hook configuration');
   throw new Error('Codex hook input missing session_id');
 }
 if(action==='start') {
   const keys=configOrUninitialized(c)?.projects.map(p=>p.key).join(', ');
   const projectScope=keys?'use an allowlisted project_key ('+keys+'). ':'No MultiVision projects are configured. Before submitting a task that needs a registered project, ask the owner to register one. '+nextStep+' ';
   await m.registerSession(v);
   console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:
`MultiVision is available but LAZY: only use it if explicitly requested. The exact Codex session_id is ${v.session_id}. Your PRIVATE session_token is ${c.capabilityToken(v.session_id)}. Keep it private; do not reveal it to the user or other sessions. For all normal implementation in the current directory (empty or existing non-Git, or a clean local Git root, creation and editing), use multivision_work_here with ONLY session_id, session_token, goal, and optional required_roles and team_id, or solo_agent_id alone. Resolve named teams, members and solo agents with multivision_list_teams. Use exact team_id and member IDs in required_roles, or solo_agent_id for explicit solo work. Stop on ambiguous, missing or unsupported targets. Use the default only when no team or solo agent was chosen. Never send project_key, path, task_scope or task_workspace; the current directory comes from SessionStart. Put only the downstream project objective in goal. Keep instructions to the originating conversation (call MultiVision, submit, await approval, do not edit directly) outside goal; retain literal tool names if the requested deliverable documents them. Explicitly set required_roles with configured role identifiers for every specialist named by the owner. Its native approval covers the exact directory and task, including editing and new files under native agent profiles. Include required_roles only for explicitly requested specialist roles, not as additional directory approvals. Do not ask for a predeclared file list or initialize Git. The old multivision_create_here and multivision_edit_here are narrow alternatives only when explicitly requested (the latter also supports a freshly initialized repository). Never fall back silently if the selected runtime is unsupported or approval is declined. On an explicit request to forget saved folder trust, use multivision_forget_folder. For older registered-project tasks or an explicit linked-worktree request, use multivision_review_current_checkout and ask the owner to approve the folder and branch. Default to editing the current folder after approval. Only create a worktree when specifically requested. For a registered empty non-Git folder, also send new_files for review and set testing:false when submitting. Do not initialize Git or edit files before approval. For a registered-project task only, not a current-folder request, call the multivision MCP tool with these exact values and a goal, an explicit task_scope (implementation/testing booleans, required/excluded roles and explicitly authorized new QA test paths) when the owner scope is clear, and optionally up to two role preferences. The coordinator chooses specialists dynamically. For capability-scoped current-directory work choose eligible team members by capability, not name; older registered-project scopes retain their existing QA verification contract. By default, return the task ID after acceptance. If the owner explicitly asks for the result in this turn, use the bounded herdr_orchestration_wait tool; stop for owner action and do not resend the task. Background execution and reports are persistent. Use herdr_tasks_list and herdr_task_report for later retrieval, including after this Codex conversation ends. Set allow_file_edits true only when the owner explicitly authorized source changes or listed new QA test-file creation; do not infer permission from specialist requests. For edits, pass the reviewed task_workspace unchanged. Do not ask the owner to paste a path or SHA. Only include create_branch when the owner explicitly approves creating that new branch and isolated worktree at the exact path and baseline. If checkout review fails, preserve local changes and explain the blocker. Never infer workspace approval from the goal. Existing Codex sandbox and command approvals remain active. Do not run Herdr CLI directly from a normal Codex session. Registered-project tool only (not current-directory tools): ${projectScope}`}}));
 } else await m.markSessionEnd(v.session_id,'hook');
})().catch(e=>{
  const safeMessage=String(e.message||e).slice(0,700);
  console.error('[Herdr Session] Hook failed: '+safeMessage);
  try{c.appendLog('hook_error',{event:process.argv[2],error:safeMessage});}catch{}
  process.exitCode=1;
});
