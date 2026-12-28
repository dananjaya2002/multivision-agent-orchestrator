'use strict';
// A synthetic rehearsal verifies both the delegated answer and its return.
const MARKER=/^MV-[A-F0-9]{8}$/;
const validProbeMarker=value=>typeof value==='string'&&MARKER.test(value);
const markerLine=value=>validProbeMarker(value)?'MARKER: '+value:null;
function containsMarker(text,marker){
 if(typeof text!=='string'||!validProbeMarker(marker)||text.length>25000)return false;
 const exact=markerLine(marker);
 const lines=text.trim().split(/\r?\n/);
 // Require the actual value in a standalone line, not a prose claim.
 return lines.filter(line=>line===exact).length===1;
}
function workerMarkerInstruction(marker){
 if(!validProbeMarker(marker))throw new Error('Invalid synthetic CEO test marker');
 return 'This is a text-only diagnostic. Find the marker in the assigned detail. '+
  'In your final response, put its literal value in a standalone line with the format MARKER: <value>. '+
  'Do not say you returned the marker without printing it. Do not use tools or read files. '+
  'Keep the required assignment-result JSON footer after the marker. If the detail omitted the marker, report blocked.';
}
module.exports={validProbeMarker,markerLine,containsMarker,workerMarkerInstruction};