'use strict';
// Shared prompt construction; no process, state changes or native calls.
const scope=require('../tasks/task-scope.cjs'),assignments=require('./assignment-evidence.cjs'),verification=require('../evidence/execution-verification.cjs');
const {isDeepStrictEqual}=require('node:util');
function standard({task,role,rec,detail,reviewHandoff,assignmentId,adapter,scoped,env}){
 return [
    `TASK ${task.id} / PROJECT ${task.projectKey} / ROLE ${role} / MODE ${task.mode}`,
    `Assigned working directory: ${rec.cwd}`,
    task.directoryReadOnly||task.checkoutMode==='plain_folder'?'Return the report in this chat. Do not write report or artifact files.':
      `Task artifact directory: ${task.artifactPath}. Write local outputs there only when already authorized. Return your durable task report in the normal broker workflow.`,
    `Delegated objective: ${detail}`,
    reviewHandoff,
    'Do not work outside this project or disclose secrets. Follow local AGENTS.md and the current harness permission prompts. Never auto-approve, launch subagents, or use hosted connectors.',
    'You are a managed child. Owner SessionStart credentials are intentionally absent; do not request or invent them, and do not use owner orchestration MCP tools. Their absence is not a task blocker.',
    scoped?scope.workerPolicy(task,role):task.mode==='read_only'
      ? 'STRICT READ-ONLY: no file edits, tests that write, builds, deployments, pushes, Git changes, or infrastructure changes.'
      : 'IMPLEMENTATION was approved in the isolated task worktree. QA may write tests after Engineer handoff. Do not stage, commit, reset, stash, deploy, push, merge, edit permissions, or modify production. Ask for approvals if required.',
    verification.required(task)&&scope.isCheckRole(task,role)&&!scope.coordinatorReports(task)?'Use authorized shell execution tools in the current assignment; report the exact command string and actual exit code for each claimed check, in execution order including repeated commands. Structured native execution events must corroborate the result. Do not claim browser/tool checks without a supported receipt; report limitations. Do not bypass normal approvals.':null,
    scope.nativeReadPath(task,role)?'Use the native OpenCode read tool once on this approved file: '+scope.nativeReadPath(task,role)+'. Report the observed result.':null,
    task.approvedTeam?'Analyze exactly the owner-supplied text below without reading files, running commands, invoking other tools, or requesting replacement agents.':null,
    task.opencodeCeoProbeMarker&&env.ceoMcpBinding?.runtime==='opencode-v2'?require('../runtimes/opencode-v2-ceo-probe.cjs').workerMarkerInstruction(task.opencodeCeoProbeMarker):null,
    scoped?assignments.assignmentInstruction(assignmentId,role,scope.isCheckRole(task,role),rec.reportTool===true?adapter.id:false,scope.coordinatorReports(task),scope.coordinatorReports(task)?Object.values(task.directoryAgentPlan||{}).filter(a=>a.role!==role&&scope.allowed(task,a.role)).map(a=>({agent_id:a.id,name:a.name,capabilities:a.capabilities})):null):'Return a concise report with evidence, tests actually run, and limitations. QA must include one machine-readable line HERDR_QA_RESULT: followed by JSON with passed (boolean), commands (nonempty array of commands actually executed), and exitCodes (matching array of integer exit codes). Report failures accurately; never claim unrun tests.'
  ].join('\n\n');
}
// Initial reviewed parallel lane: the exact reviewed step, not coordinator free text.
function parallelRead(task,role,rec,step,assignmentId){
 const agent=task.directoryAgentPlan?.[role];
 const reviewed=task.workflow?.ledger?.plan?.steps?.find(row=>row.id===step?.id);
 if(task.checkoutMode!=='plain_folder'||task.workflow?.ledger?.plan?.schema!==2||!isDeepStrictEqual(reviewed,step)||step?.capability!=='read'||!step.candidateAgentIds?.includes(agent?.id)||!isDeepStrictEqual(agent?.capabilities,['read'])||agent.runtime!=='codex'||rec?.harness!=='codex'||rec.role!==role||rec.agentId!==agent.id||rec.sandboxMode!=='read-only'||scope.assignmentIdentity(task,role)?.purpose!=='read'||scope.isCheckRole(task,role)||scope.nativeReadPath(task,role)||scope.fixedQa(task,role)||typeof step.goal!=='string'||step.goal.length<8||!(/^[a-f0-9]{24}$/).test(assignmentId))throw Error('Parallel workflow prompt requires the exact reviewed read-only specialist and goal');
 return standard({task,role,rec,detail:step.goal,reviewHandoff:null,assignmentId,adapter:{id:'codex'},scoped:true,env:{}});
}
module.exports={standard,parallelRead};
