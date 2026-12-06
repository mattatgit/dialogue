// Build-side only. Keep the private test key outside both artifacts and the HTTP directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const [action, privateDir, ...args] = process.argv.slice(2);
const seedFile = path.join(privateDir, 'ed25519.seed');
const publicFile = path.join(privateDir, 'ed25519.pub');
if(action==='key') {
  fs.mkdirSync(privateDir,{mode:0o700,recursive:true});
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(seedFile,Buffer.from(privateKey.export({format:'jwk'}).d,'base64url').toString('base64'),{mode:0o600,flag:'wx'});
  fs.writeFileSync(publicFile,Buffer.from(publicKey.export({format:'jwk'}).x,'base64url').toString('base64'),{flag:'wx'});
} else if(action==='publish') {
  const [tool, dmg, feedDir, version, build, address] = args;
  if(!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(build)) throw Error('Invalid version');
  const url = new URL(address);
  if(url.protocol!=='http:' || url.hostname!=='127.0.0.1') throw Error('Use a loopback test feed.');
  fs.mkdirSync(feedDir,{mode:0o700,recursive:true});
  const filename='Dialogue-'+version+'.dmg';
  fs.copyFileSync(dmg,path.join(feedDir,filename),fs.constants.COPYFILE_EXCL);
  const signature=execFileSync(tool,['--ed-key-file',seedFile,'-p',dmg],{encoding:'utf8'}).trim();
  execFileSync(tool,['--ed-key-file',seedFile,'--verify',dmg,signature]);
  const enclosure=new URL(filename,url).href;
  const xml='<?xml version="1.0"?><rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><title>Dialogue local testing</title><item><title>Dialogue '+version+'</title><sparkle:version>'+build+'</sparkle:version><sparkle:shortVersionString>'+version+'</sparkle:shortVersionString><sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion><enclosure url="'+enclosure+'" sparkle:edSignature="'+signature+'" length="'+fs.statSync(dmg).size+'" type="application/octet-stream"/></item></channel></rss>';
  fs.writeFileSync(path.join(feedDir,'appcast.xml.tmp'),xml);
  fs.renameSync(path.join(feedDir,'appcast.xml.tmp'),path.join(feedDir,'appcast.xml'));
} else throw Error('Use key PRIVATE_DIR or publish PRIVATE_DIR SIGN_UPDATE DMG FEED_DIR VERSION BUILD LOOPBACK_URL');
