// Disposable local reporting rehearsal. Only use with check_mongo.py.
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const backend=resolve(process.argv[2]),frontend=resolve(backend,'../frontend');
const load=file=>import(pathToFileURL(resolve(backend,file)));
const require=createRequire(resolve(backend,'package.json'));
const {default:db}=await load('app/models/index.js');
const {connect,migrate}=await load('app/db/connect.js');
const {createApp}=await load('app/api/app.js');
const {createClient}=await load('app/clients/ml.js');
const {seed}=await load('app/seed.js');
const {workOnce}=await load('app/workers/replay.js');
const {createServer}=await load('../frontend/node_modules/vite/dist/node/index.js');
const uri=process.env.TEST_MONGODB_URI;
assert.match(uri,/^mongodb:\/\/127\.0\.0\.1:\d+\/epiwatch_test\?replicaSet=demo[a-f0-9]+&directConnection=true$/);
const password=randomUUID(),client=createClient({}),logger=require('pino')({level:'warn'});
const port=5191,origin='http://127.0.0.1:'+port;
let api,vite,timer,worker;
try {
  await connect(uri,{dbName:'portal_'+randomUUID().replaceAll('-','')});
  await migrate();
  await seed(password);
  api=createApp({origin,secret:randomUUID(),secure:false},client,logger).listen(0,'127.0.0.1');
  await once(api,'listening');
  timer=setInterval(()=>{
    if(!worker) worker=workOnce(client,logger).catch(e=>logger.error(e.message)).finally(()=>{worker=null});
  },500);
  process.env.VITE_DATA_MODE='backend';
  const target='http://127.0.0.1:'+api.address().port;
  vite=await createServer({root:frontend,server:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target,changeOrigin:false}}}});
  await vite.listen();
  if(process.argv[3]==='portal-serve'){
    console.log('Temporary reporting rehearsal',origin);
    console.log('Use run_portal. This is a separate fictional reporting exercise.');
    for(const role of ['hospital_reporter','laboratory_reporter','state_admin','district_officer','analyst'])
      console.log(role+'@demo.invalid');
    console.log('Temporary password for these demo accounts:',password);
    console.log('Ctrl+C stops the rehearsal and clears the temporary database.');
    await new Promise(done=>process.once('SIGINT',done));
  } else {
  const child=spawn(process.execPath,['scripts/live-integration.mjs'],{cwd:frontend,stdio:'inherit',
    env:{...process.env,EPIWATCH_TEST_ORIGIN:origin,EPIWATCH_DEMO_PASSWORD:password,
      EPIWATCH_CHROMIUM_PATH:process.env.EPIWATCH_CHROMIUM_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'}});
  const [code]=await once(child,'exit');
  assert.equal(code,0,'Reporting rehearsal failed');
  }
} finally {
  clearInterval(timer);
  await worker;
  await vite?.close();
  api?.close();
  await db.runs.db.close();
}
