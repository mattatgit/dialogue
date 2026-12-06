const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { createInterface } = require('node:readline');

function compileReturn(directory) {
  const root=path.resolve(__dirname,'../..');
  const exe=path.join(directory,'workspace-return');
  execFileSync('/usr/bin/xcrun',['swiftc','-D','DIALOGUE_WORKSPACE_LOOPBACK','-module-cache-path',
    path.join(directory,'swift-modules'),'mac/WorkspaceLoopback.swift','mac/WorkspaceSessionStore.swift',
    'mac/tests/WorkspaceReturn.swift','-o',exe],{cwd:root,timeout:90000});
  return exe;
}

async function startReturn(exe,state,seconds=20) {
  const worker=spawn(exe,['listen',state,String(seconds)],{stdio:['ignore','pipe','pipe']});
  const lines=createInterface({input:worker.stdout})[Symbol.asyncIterator]();
  let error='';
  worker.stderr.on('data',chunk=>{error+=chunk});
  const exit=once(worker,'close');
  const first=await lines.next();
  if(first.done) throw Error(error || 'No native return listener');
  const port=Number(first.value);
  return {port,url:'http://127.0.0.1:'+port+'/dialogue/callback',
    async result(){const [status]=await exit; const code=await lines.next();return {status,error,code:code.value}}};
}

module.exports={compileReturn,startReturn};
