import {createServer} from 'vite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWorkspace} from './workspace.mjs';
import {createThumbnails} from './thumbnails.mjs';
import {viteConfig,projectRoot,localRoot} from './config.mjs';

export async function startExplorer({port=Number(process.env.UI_EXPLORER_PORT||5200)}={}){
 if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid UI_EXPLORER_PORT');
 const origin=`http://127.0.0.1:${port}`,key=crypto.randomBytes(32).toString('hex');
 const workspace=createWorkspace(projectRoot,path.join(localRoot,'backups'));
 const thumbnails=createThumbnails(path.join(localRoot,'thumbnails'),origin);
 const readCatalog=()=>{
  const source=workspace.catalog();
  const hash=crypto.createHash('sha256').update(source.revision);
  for(const name of ['catalog.mjs','fixtures.tsx','fixture-data.ts','adapters.tsx','preview.tsx','preview.html','config.mjs']){
   const file=fileURLToPath(new URL('./'+name,import.meta.url));
   if(fs.existsSync(file))hash.update(fs.readFileSync(file));
  }
  return {...source,revision:hash.digest('hex')};
 };
 let catalog=readCatalog();
 const plugin={name:'xpeed-explorer-local-api',configureServer(server){
  server.middlewares.use(async(req,res,next)=>{
   const send=(status,data)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.end(JSON.stringify(data));};
   const url=new URL(req.url,'http://127.0.0.1');
   if(req.headers.host!==`127.0.0.1:${port}`||req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')return send(403,{error:'Use the local UI Explorer address.'});
   res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:${port}; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`);
   res.setHeader('Referrer-Policy','no-referrer');
   res.setHeader('Permissions-Policy','geolocation=(), camera=(), microphone=(), usb=(), serial=(), bluetooth=(), payment=()');
   if(/^\/(?:api|rest|storage)(?:\/|$)/.test(url.pathname)||/^\/(?:sw|service-worker)\.js$/.test(url.pathname))return send(403,{error:'Application services are disabled in UI Explorer.'});
   if(!url.pathname.startsWith('/__ui-explorer/'))return next();
   try{
    if(req.method==='GET'){
     if(url.pathname==='/__ui-explorer/catalog'){catalog=readCatalog();return send(200,{...catalog,key,projectRoot,identity:'xpeed-ui-explorer'});}
     if(url.pathname==='/__ui-explorer/source')return send(200,workspace.read(url.searchParams.get('file')));
     if(url.pathname==='/__ui-explorer/thumbnail'){
      const item=[...catalog.screens,...catalog.components].find(x=>x.id===url.searchParams.get('id'));
      const width=Number(url.searchParams.get('width')),revision=url.searchParams.get('revision');
      if(!item||!item.fixture||![390,768,1440].includes(width)||!/^[a-f0-9]{64}$/.test(revision||''))return send(400,{error:'Unknown preview or capture revision.'});
      let capture=thumbnails.state(item,width,revision);
      if(!capture.fresh&&capture.status!=='failed'){void thumbnails.get(item,width,revision).catch(e=>console.error('Thumbnail:',e.message));capture=thumbnails.state(item,width,revision);}
      res.setHeader('X-UI-Explorer-Preview',capture.fresh?'ready':capture.status);
      if(!capture.file)return send(capture.status==='failed'?503:202,{status:capture.status,position:capture.position});
      res.setHeader('Content-Type','image/png');res.setHeader('X-UI-Explorer-Capture',path.basename(capture.file));res.setHeader('Cache-Control',capture.fresh?'private,max-age=3600':'no-store');
      return res.end(fs.readFileSync(capture.file));
     }
    }
    if(req.method==='POST'&&['/__ui-explorer/source','/__ui-explorer/tokens'].includes(url.pathname)){
     if(url.pathname.endsWith('/tokens'))return send(403,{error:'Approved Xpeed colors are read-only. Use preview experiments without saving.'});
     if(req.headers.origin!==origin||req.headers['x-ui-explorer-key']!==key||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(403,{error:'Reload the local workspace before saving.'});
     const chunks=[];let size=0;
     for await(const c of req){size+=c.length;if(size>1100000)return send(413,{error:'Request too large.'});chunks.push(c);}
     let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(400,{error:'Invalid JSON.'});}
     if(!data||typeof data!=='object'||Array.isArray(data))return send(400,{error:'Expected a workspace operation.'});
     const result=workspace.save(data.file,data.revision,()=>data.content);
     return send(200,result);
    }
    return send(404,{error:'Unknown workspace operation.'});
   }catch(e){send(e.status||500,{error:e.status?e.message:'Workspace operation failed. Check the local terminal.'});}
  });
 }};
 const server=await createServer({...viteConfig([plugin]),server:{host:'127.0.0.1',port,strictPort:true,open:false,cors:false,hmr:false,watch:{ignored:[path.join(localRoot,'**').replaceAll('\\','/')]},fs:{allow:[projectRoot,path.resolve(fileURLToPath(new URL('..',import.meta.url)))],deny:['**/.env','**/.env.*','**/*.{pem,key,p12,pfx,sql}','**/.git/**','**/ACCESS.md','**/server/**','**/scripts/**','**/script/**','**/tests/**','**/.planning/**','**/.paul/**','**/docs/**']}}});
 await server.listen();
 let closing;const close=()=>closing??=(async()=>{await thumbnails.close();await server.close();})();
 return {server,workspace,origin,close};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const app=await startExplorer();console.log(`UI Explorer ready: ${app.origin}/ui-explorer/`);
 console.log('Fictional fixtures only. Source saves update real shared files with backups.');
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void app.close().then(()=>process.exit(0)));
}
