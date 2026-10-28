const http=require('http'),fs=require('fs'),path=require('path');
process.chdir(path.resolve(__dirname, '../../../..'));
let seq=0;
function rpc(method,params,timeout=10000){return new Promise((resolve,reject)=>{const req=http.request('http://127.0.0.1:3000/mcp',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream'},timeout},res=>{let s='';res.on('data',x=>s+=x);res.on('end',()=>{try{resolve(JSON.parse(s))}catch(e){reject(e)}});});req.on('timeout',()=>req.destroy(new Error('RPC timeout '+method)));req.on('error',reject);req.end(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params}));});}
async function call(name,args,timeout){const r=await rpc('tools/call',{name,arguments:args},timeout);const text=r.result?.content?.find(x=>x.type==='text')?.text;return text?JSON.parse(text):r;}
const names=['__srf_probe_20261028_a.json','__srf_probe_20261028_b.json'];
(async()=>{
const init=await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'srf-real-move-probe',version:'1'}});const list=await rpc('tools/list',{});const info=await call('debug_system',{action:'getEditorInfo'});if(!init.result?.protocolVersion||!list.result?.tools?.length||!info.success||fs.realpathSync(path.resolve(info.data.projectPath))!==fs.realpathSync(process.cwd()))throw new Error('Editor project mismatch');
console.log('VERIFIED_PROJECT',info.data.projectPath);
for(const n of names.concat(names.map(n=>n.replace('.json','_moved.json'))))if(fs.existsSync(path.join('assets',n)))throw new Error('Probe name occupied '+n);
try{
 for(const n of names){console.log('CREATE',n,JSON.stringify(await call('asset_operations',{action:'create',sourcePath:'db://assets/'+n,targetPath:'{"srfMoveProbe":true}'})));}
 for(const n of names){const source='db://assets/'+n,target=source.replace('.json','_moved.json');let done=false;const start=Date.now();const moving=call('asset_operations',{action:'move',sourceUuid:source,targetPath:target},8000).then(r=>{done=true;return {response:r,ms:Date.now()-start}}).catch(e=>({error:e.message,ms:Date.now()-start}));await new Promise(r=>setTimeout(r,500));console.log('AFTER_500MS',JSON.stringify({name:n,requestResolved:done,sourceExists:fs.existsSync(path.join('assets',n)),targetExists:fs.existsSync(path.join('assets',n.replace('.json','_moved.json')))}));console.log('MOVE_RESULT',JSON.stringify(await moving));console.log('QUERY',JSON.stringify(await call('asset_query',{action:'getInfo',assetPath:target})));}
}finally{
 for(const n of names.concat(names.map(n=>n.replace('.json','_moved.json')))){if(fs.existsSync(path.join('assets',n)))console.log('CLEAN',n,JSON.stringify(await call('asset_manage',{action:'delete',assetPath:'db://assets/'+n},10000)));}
}
})().catch(e=>{console.error(e);process.exitCode=1});
