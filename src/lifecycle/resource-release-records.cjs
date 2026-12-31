'use strict';
// Recorded resource receipts and summaries, not live worker verification.
function publicReceipt(r){return {id:r.id,role:r.role,harness:r.harness||'codex',assignment_id:r.assignmentId,status:r.status,requested_at:r.requestedAt,exit_requested_at:r.exitRequestedAt||null,exit_verified_at:r.exitVerifiedAt||null,observed_runtime_ms:r.runtimeMs??null,resume_context_archived:r.resumeArchived??null,report_file:r.report.file,report_sha256:r.report.sha256};}
function view(t){return {reserved_roles:[...new Set(t.specialists||[])],retired_roles:[...new Set(t.retiredRoles||[])],release_pending:t.lifecycleRequest?.action==='release'?t.lifecycleRequest.role:null,releases:(t.resourceReleases||[]).map(publicReceipt),memory_bytes:null,note:'Reservations are not process counts. Runtime is observed startup-to-verified-exit time when available; memory usage is not measured.'};}
function latestReleased(t,role){return (t.resourceReleases||[]).findLast(r=>r.role===role&&r.status==='verified');}
module.exports={publicReceipt,view,latestReleased};
