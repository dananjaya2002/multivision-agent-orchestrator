'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {hasSyntheticMarker}=require('../src/evidence/synthetic-marker-result.cjs');
const m='MV-'+'A'.repeat(24),other='MV-'+'B'.repeat(24),qa='MV-QA-'+'C'.repeat(24);
const tick=String.fromCharCode(96);
const inline='Called '+tick+'mcp__mvread__read_fixture'+tick+' once with no arguments. It returned '+tick+m+tick+'. No files were changed. No tests or builds were run.';
test('current Luna marker inline, prior marker label, identical bounded repetition and plain result',()=>{
 for(const value of [inline,'MARKER: '+m,m,inline+'\n\nMARKER: '+m,'The read returned the expected marker '+m+'.'])assert.ok(hasSyntheticMarker(value,m),value);
 assert.ok(hasSyntheticMarker('The fixed check returned '+tick+qa+tick+'.',qa));
 assert.ok(hasSyntheticMarker('CHECK: '+qa,qa));
});
test('normalization refuses conflicting markers, substrings, claimed failed or missing results and excessive repetition',()=>{
 for(const value of [inline+'\nMARKER: '+other,'The tool returned '+other+'.','MARKER: '+m+'-extra','prefix-'+m,
  'MARKER: '+m.toLowerCase(),'MARKER: '+m+'\n '+m+'\n '+m,'MARKER: '+m+'\n MV-OTHER-12345678',
  'The native check failed.\nMARKER: '+m,'The worker did not return '+m+'.','EXPECTED: '+m,
  'I expected '+m+' but received something else.','Result: unavailable\nMARKER: '+m,
  'Incorrect marker: '+m,'HERDR_ASSIGNMENT_RESULT synthetic:{"outcome":"completed","marker":"'+m+'"}'])
  assert.equal(hasSyntheticMarker(value,m),false,value);
});
