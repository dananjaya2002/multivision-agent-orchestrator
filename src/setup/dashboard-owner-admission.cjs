'use strict';
// Internal in-process owner marker, never derived from CLI flags or environment.
// Only the private background bootstrap calls admit after proving the one-time
// parent receipt and exact native child identity. Browser auth remains separate.
let admission;
function admit(mode){
 if(admission!==undefined||!['unbound','overview','edit','preview'].includes(mode))throw Error('Invalid owner admission.');
 admission=mode;
}
function isAdmittedOwner(){return admission!==undefined&&admission!=='preview';}
module.exports={admit,isAdmittedOwner};
