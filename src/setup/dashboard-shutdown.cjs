'use strict';
const { emitKeypressEvents } = require('node:readline');

function confirmDashboardShutdown(server, {
 input = process.stdin, output = process.stdout, lifecycle = process,
 chooseHerdr, stopPrompt = () => chooseHerdr
  ? 'Do you want to continue the Herdr session? [Y/n] ' : 'Stop the dashboard? [y/N] '
} = {}) {
 if (input.isTTY !== true || output.isTTY !== true || typeof input.setRawMode !== 'function' ||
     input.destroyed || input.readableEnded) return false;

 const wasRaw = input.isRaw === true;
 const wasFlowing = input.readableFlowing === true;
 // In raw mode Ctrl+C is a key, not a console event sent to Node and cmd.exe.
 // Keep the mode active until this dashboard closes, even when the user says N.
 try {
  if (!wasRaw) input.setRawMode(true);
 } catch {
  return false;
 }

 let awaitingAnswer = false, closing = false, disposed = false;
 function dispose() {
  if (disposed) return;
  disposed = true;
  input.removeListener('keypress', onKey);
  input.removeListener('end', dispose);
  server.removeListener('close', dispose);
  lifecycle.removeListener('exit', dispose);
  try {
   if (!wasRaw && !input.destroyed) input.setRawMode(false);
  } catch {
   // The console may already be detached during process teardown.
  } finally {
   if (!wasFlowing) input.pause();
  }
 }
 function onKey(_text, key) {
  if (closing || !key) return;
  if (key.ctrl && key.name === 'c') {
   if (!awaitingAnswer) {
    awaitingAnswer = true;
    output.write('\n'+stopPrompt());
   }
   return;
  }
  if (!awaitingAnswer || key.ctrl || (key.meta && key.name !== 'escape')) return;
  if (chooseHerdr && ['y','n','return','enter','escape'].includes(key.name)) {
   closing = true;
   Promise.resolve().then(()=>chooseHerdr(key.name==='n')).then(message=>{
    if(message&&!disposed)output.write('\n'+message+'\n');
   },error=>{if(!disposed)output.write('\nHerdr shutdown was not verified: '+error.message+'\n');})
    .finally(()=>{if(!disposed)server.close();});
   return;
  }
  if (key.name === 'y') {
   closing = true;
   output.write('\nStopping dashboard.\n');
   server.close();
  } else if (['n', 'return', 'enter', 'escape'].includes(key.name)) {
   awaitingAnswer = false;
   output.write('\nDashboard stays running.\n');
  }
 }

 emitKeypressEvents(input);
 server.once('close', dispose);
 lifecycle.once('exit', dispose);
 input.once('end', dispose);
 input.on('keypress', onKey);
 input.resume();
 return true;
}

module.exports = { confirmDashboardShutdown };
