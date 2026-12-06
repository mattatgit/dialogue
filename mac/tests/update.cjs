// Drive the actual Sparkle installer and relaunched app through the QA-only host.
const fs=require('node:fs/promises');
const nativeFs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const exec=require('node:util').promisify(execFile);
const {once}=require('node:events');
const [dir,profile,older,newer,keyDir,signer,targetBuild='20001',fromVersion='2.0.0',toVersion='2.0.1'] = process.argv.slice(2);
const archive='Dialogue-'+toVersion+'.dmg';
const origin='http://127.0.0.1:46333/';
const installed=path.join(dir,'Applications','Dialogue.app');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function stage(dmg,target) {
  const mount=await fs.mkdtemp(path.join(dir,'mount-'));
  await exec('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,dmg]);
  try {await exec('/usr/bin/ditto',[path.join(mount,'Dialogue.app'),target]);}
  finally {await exec('/usr/bin/hdiutil',['detach',mount]);}
}
const feed=path.join(dir,'feed'), events=[];
async function checkStatus(expected,deadline=120000){
  const end=Date.now()+deadline;let last;
  while(Date.now()<end){
    try{last=JSON.parse(await fs.readFile(path.join(profile,'native-status.json'),'utf8'));}catch{}
    if(last && expected(last))return last;
    await sleep(300);
  }
  throw Error('Native acceptance timed out: '+JSON.stringify(last));
}
async function command(operation,version){
  const file=path.join(profile,'test-command.json');
  await fs.writeFile(file+'.new',JSON.stringify({operation,version}));
  await fs.rename(file+'.new',file);
}
async function quit(version,pid){
  await command('quit',version);
  for(let i=0;i<150;i++){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return;throw e;}await sleep(100);}
  throw Error('The QA app is still running');
}
async function main() {
  assert.ok(path.resolve(dir).startsWith('/private/tmp/') && path.resolve(profile).startsWith('/private/tmp/'));
  await fs.mkdir(dir,{recursive:false,mode:0o700});
  await fs.mkdir(path.dirname(installed));
  await stage(older,installed);
  await exec(process.execPath,[path.resolve(__dirname,'../review-feed.cjs'),'publish',keyDir,signer,newer,feed,toVersion,targetBuild,origin+'appcast.xml']);
  const xml=await fs.readFile(path.join(feed,'appcast.xml'),'utf8');
  const signature=xml.match(/sparkle:edSignature="([^"]+)"/)[1];
  await assert.rejects(exec(signer,['--ed-key-file',path.join(keyDir,'ed25519.seed'),'--verify',older,signature]));
  await fs.rm(path.join(profile,'native-status.json'),{force:true});
  const server=http.createServer(async(req,res)=>{
    const filename=req.url==='/appcast.xml'?'appcast.xml':req.url==='/'+archive?archive:null;
    if(!filename){res.writeHead(404).end();return;}
    const file=path.join(feed,filename);
    events.push(filename);
    res.writeHead(200,{'Content-Type':filename.endsWith('.xml')?'application/rss+xml':'application/octet-stream','Content-Length':(await fs.stat(file)).size,'Cache-Control':'no-store'});
    nativeFs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  });
  try{
    server.listen(46333,'127.0.0.1');await once(server,'listening');
    await command('open',fromVersion);await exec('/usr/bin/open',['-n',installed]);
    const first=await checkStatus(s=>s.version===fromVersion && s.project.includes('Pocket dock') && s.chip==='V'+fromVersion);
    await command('editor',fromVersion);
    await checkStatus(s=>s.path==='/workspace.html'&&s.managed==='1');
    await command('update',fromVersion);
    const transfer=await checkStatus(s=>s.version===fromVersion&&s.phase==='installing'&&s.phases.includes('downloading'));
    const next=await checkStatus(s=>s.version===toVersion&&s.phase==='complete'&&s.chip==='V'+toVersion&&s.project.includes('Pocket dock'),240000);
    assert.notEqual(first.process,next.process);
    assert.ok(events.includes('appcast.xml') && events.includes(archive));
    await quit(toVersion,next.process);
    await exec('/usr/bin/codesign',['--verify','--deep','--strict',installed]);
    await exec(process.execPath,[path.resolve(__dirname,'workflow.cjs'),installed,profile,'verify']);
    // Preserve the updated app alongside the rollback candidate until the restored app passes.
    const backup=path.join(dir,'verified-update.app');
    await fs.rename(installed,backup);
    await stage(older,installed);
    await command('open',fromVersion);await fs.unlink(path.join(profile,'native-status.json'));
    await exec('/usr/bin/open',['-n',installed]);
    const restored=await checkStatus(s=>s.version===fromVersion&&s.chip==='V'+fromVersion&&s.project.includes('Pocket dock'));
    await quit(fromVersion,restored.process);
    await exec('/usr/bin/codesign',['--verify','--deep','--strict',installed]);
    await exec(process.execPath,[path.resolve(__dirname,'workflow.cjs'),installed,profile,'verify']);
    const result={initial:first.version,installed:next.version,confirmed:next.detail,rollback:restored.version,project:'Pocket dock',managedWebKitInteraction:true,phases:transfer.phases,requests:[...new Set(events)],provider:'bundled OMP with local fixture'};
    await fs.writeFile(path.join(dir,'results.json'),JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify(result));
  }finally{server.closeAllConnections();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
