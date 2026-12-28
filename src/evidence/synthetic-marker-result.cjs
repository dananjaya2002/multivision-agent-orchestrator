'use strict';
// The caller must independently verify the actual native result and the
// immutable assignment receipt. This only normalizes the reported token.
const TOKEN=/(?<![A-Za-z0-9_-])MV-(?:[A-Z]{2,12}-)?[A-Za-z0-9]{8,64}(?![A-Za-z0-9_-])/gi;
const expected=/^MV-(?:QA-)?[0-9A-F]{24}$/;
const negativeStatus=/^\s*(?:\*\*)?(?:(?:final )?(?:status|outcome|result|checks?|read|qa|marker)\s*:\s*)?(?:failed|blocked|unavailable|denied|missing|incomplete|invalid|incorrect|unverified|not (?:run|verified|read|returned|received))(?=[\s.!:*]|$)/i;
const negativeAction=/\b(?:the\s+)?(?:native\s+)?(?:tool(?: call)?|read(?:[_ ]fixture)?|(?:fixed )?(?:qa |fixture )?check|assignment|marker|operation)\s+(?:has |was |is |did |did not |didn['’]t |has not |had not |never )?(?:failed|blocked|unavailable|denied|missing|incomplete|not (?:run|verified|read|returned|found)|could not (?:run|verify|read|return|find)|(?:couldn['’]t|cannot) (?:run|verify|read|return|find))\b/i;
const negativeToken=/\b(?:missing|invalid|incorrect|unverified|placeholder|wrong marker|no (?:actual|verified) marker|would (?:have )?(?:returned|return)|not returned|never returned|did not (?:return|receive|read)|didn['’]t (?:return|receive|read)|could not (?:return|receive|read)|(?:couldn['’]t|cannot) (?:return|receive|read))\b/i;
function hasSyntheticMarker(value,marker){
 if(typeof value!=='string'||value.length>32768||!expected.test(marker||''))return false;
 let count=0;
 for(const line of value.split(/\r?\n/)){
  if(/^\s*HERDR_ASSIGNMENT_RESULT\b/.test(line))continue;
  if(negativeStatus.test(line)||negativeAction.test(line))return false;
  const matches=line.match(TOKEN)||[];
  if(matches.some(token=>token!==marker)||matches.length&&(negativeToken.test(line)||/\bexpected\b[^\r\n]{0,160}\bbut\b/i.test(line)||/^\s*EXPECTED(?:\s+MARKER)?\s*:/i.test(line)))return false;
  count+=matches.length;
  if(count>2)return false;
 }
 return count>=1;
}
module.exports={hasSyntheticMarker};