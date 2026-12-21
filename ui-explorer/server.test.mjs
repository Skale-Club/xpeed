import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('HTTP boundary rejects foreign callers and saves only revision-pinned UI files',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xpeed-explorer-http-'));
 fs.mkdirSync(path.join(root,'src'),{recursive:true});fs.mkdirSync(path.join(root,'src/components/ui'),{recursive:true});
 const original='export function Button(){return <button>Fixture</button>}\n';
 fs.writeFileSync(path.join(root,'src/components/ui/button.tsx'),original);
 fs.writeFileSync(path.join(root,'src/index.css'),':root {--primary: 224 86% 60%;}\n.dark {--primary: 0 0% 100%;}\n');
 const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
 const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
 const origin=`http://127.0.0.1:${port}`;
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],{env:{...process.env,UI_EXPLORER_PORT:String(port),UI_EXPLORER_PROJECT_ROOT:root},windowsHide:true,stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
 try{
  const deadline=Date.now()+30000;
  while(!logs.includes('UI Explorer ready:')){if(child.exitCode!==null||Date.now()>deadline)throw Error('Service did not start: '+logs.slice(-3000));await new Promise(r=>setTimeout(r,100));}
  const request=(url,init)=>fetch(origin+url,init);
  const response=await request('/__ui-explorer/catalog'),catalog=await response.json();
  assert.equal(catalog.name,'Xpeed');assert.equal(catalog.key.length,64);
  assert.match(response.headers.get('content-security-policy'),/form-action 'none'/);
  assert.match(response.headers.get('permissions-policy'),/geolocation=\(\)/);
  assert.equal((await request('/__ui-explorer/catalog',{headers:{Origin:'https://example.invalid'}})).status,403);
  assert.equal((await request('/__ui-explorer/catalog',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  assert.equal((await request('/api/health')).status,403);
  assert.equal((await request('/__ui-explorer/source?file=.env.local')).status,403);
  assert.equal((await request('/__ui-explorer/source?file=..%2Fsecret.tsx')).status,403);
  const source=await(await request('/__ui-explorer/source?file=src/components/ui/button.tsx')).json();
  const payload={file:source.file,revision:source.revision,content:original+'// Local review\n'};
  const save=(data,headers={})=>request('/__ui-explorer/source',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'x-ui-explorer-key':catalog.key,...headers},body:JSON.stringify(data)});
  assert.equal((await save(payload,{'x-ui-explorer-key':'wrong'})).status,403);
  assert.equal((await save(payload,{Origin:''})).status,403);
  assert.equal((await save(payload,{'Content-Type':'text/plain'})).status,403);
  assert.equal((await save({...payload,content:'export function {'})).status,422);
  const saved=await save(payload);assert.equal(saved.status,200);
  const changed=await saved.json();assert.equal(fs.readFileSync(path.join(root,source.file),'utf8'),payload.content);
  assert.equal((await save(payload)).status,409);
  const undo=await save({...payload,revision:changed.revision,content:original});assert.equal(undo.status,200);
  assert.equal(fs.readFileSync(path.join(root,source.file),'utf8'),original);
  assert.equal((await request('/__ui-explorer/thumbnail?id=no&width=390&revision='+'a'.repeat(64))).status,400);
  const css=await(await request('/__ui-explorer/source?file=src/index.css')).json();
  const token=await request('/__ui-explorer/tokens',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'x-ui-explorer-key':catalog.key},body:JSON.stringify({revision:css.revision,changes:{'--primary':'120 50% 50%'}})});
  assert.equal(token.status,403);
  const editedCss=fs.readFileSync(path.join(root,'src/index.css'),'utf8');
  assert.match(editedCss,/:root \{--primary: 224 86% 60%;\}/);
  assert.match(editedCss,/\.dark \{--primary: 0 0% 100%;\}/);
 }finally{
  child.kill('SIGTERM');await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,5000))]);
  // root is created by this test under the system temporary directory.
  assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^xpeed-explorer-http-/);
  fs.rmSync(root,{recursive:true,force:true});
 }
});
