const path = require('node:path');
const { createWorkspaceServer } = require('../server/workspaces/http');
const { WorkspaceIdentity } = require('../server/workspaces/identity');
const origin = process.env.DIALOGUE_WORKSPACE_ORIGIN;
const directory = process.env.DIALOGUE_WORKSPACE_DATA;
if (!origin || !path.isAbsolute(directory || '')) throw Error('Set the workspace origin and an absolute, private V2 data directory.');
if (process.argv[2]==='admit') {
  const store=new WorkspaceIdentity({directory,origin});
  const {token}=store.grant('admit');
  console.log(origin+'/admit#'+token);
  store.close();
} else {
  const {server}=createWorkspaceServer({directory,origin,applicationId:process.env.DIALOGUE_WORKSPACE_APP_ID,behindProxy:process.env.DIALOGUE_WORKSPACE_PROXY==='nginx'});
  const port=Number(process.env.DIALOGUE_WORKSPACE_PORT || 4291);
  server.listen(port,'127.0.0.1');
  for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close());
}
