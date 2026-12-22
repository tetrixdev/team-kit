// Shared by the browser checks here: a server with a made-up home, project and session, and tabs in the warm browser of
// tools/shot.mjs (started when it isn't there). Each tab has a context of its own; no window is shown.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { warm } from './open.mjs'
export const R=process.env.TK_ROOT||join(import.meta.dirname,'../..')
export const T=fs.mkdtempSync(join(tmpdir(),'tk-br-')), H=join(T,'home'), P=join(T,'proj'), SUB=join(P,'sub'), sid='aaaaaaaa-0000-4000-8000-00000000000b'
export const put=(f,b,m)=>{fs.mkdirSync(dirname(f),{recursive:true});fs.writeFileSync(f,b);if(m)fs.chmodSync(f,m)}
export const get=f=>fs.existsSync(f)?fs.readFileSync(f,'utf8'):null
fs.mkdirSync(join(P,'.git'),{recursive:true});fs.mkdirSync(SUB,{recursive:true})
export const PT=join(H,'.claude/team-kit'), JT=join(P,'.claude/team-kit'), PA=join(H,'.claude/agents'), JA=join(P,'.claude/agents')
put(join(PT,'resources.json'),JSON.stringify({sources:[{name:'local',disabled:true},{name:'claude',disabled:true}]}))
put(join(T,`projects/-p/${sid}.jsonl`),JSON.stringify({type:'user',uuid:'u1',timestamp:new Date().toISOString(),cwd:SUB,sessionId:sid,message:{role:'user',content:'hello'}})+'\n')
const port=21000+process.pid%8000
let srv
export const url='http://127.0.0.1:'+port
export async function start(){srv=spawn('python3',['-I',R+'/orgchart.py',sid,'--port',String(port)],{env:{...process.env,HOME:H,TEAM_CHART_PROJECTS:join(T,'projects'),PATH:R+'/tools/fake:'+process.env.PATH,TK_GPU_DIR:join(T,'gpu'),TK_WINLOAD:'0'},stdio:['ignore','ignore',fs.openSync(join(T,'err'),'a')]})
 for(let i=0;i<200;i++){try{const r=await fetch(url+'/api/whoami',{headers:{'X-Team-Kit-Plugin':'1'}});if(r.ok){token=(await r.json()).token;return}}catch{}await new Promise(r=>setTimeout(r,40))}throw Error('server: '+get(join(T,'err')))}
export const stop=()=>new Promise(r=>{srv.on('exit',r);srv.kill()})
export let token
await start()
export const api=async p=>(await fetch(url+p,{headers:{'X-Team-Kit-Token':token}})).json()
export const post=async(p,b,h={})=>{const r=await fetch(url+p,{method:'POST',headers:{'Content-Type':'application/json','X-Team-Kit-Token':token,...h},body:JSON.stringify(b)});return r.json().catch(()=>({status:r.status}))}
const ws=await warm({gone:why=>{console.log('ERR',why);srv.kill();fs.rmSync(T,{recursive:true,force:true});process.exit(1)}})
let id=0;const w=new Map(),errs=[]
ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id){const[a,b]=w.get(d.id);d.error?b(Error(d.error.message)):a(d.result)}else if(d.method==='Runtime.exceptionThrown')errs.push(d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text)
 else if(d.method==='Page.javascriptDialogOpening'){const shut=()=>send('Page.handleJavaScriptDialog',{accept:true},d.sessionId);dialogs.wait?dialogs.open.push({type:d.params.type,shut}):shut()}}
// Dialogs are answered at once, unless `wait`: then they stay open, as before a person, and are listed.
export const dialogs={wait:false,open:[]}
const send=(method,params={},sessionId)=>new Promise((a,b)=>{w.set(++id,[a,b]);ws.send(JSON.stringify({id,method,params,sessionId}))})
export {errs}
const HELP=`window.U=async(f,ms=5000)=>{const t=Date.now();for(;;){let v;try{v=f()}catch{};if(v)return v;if(Date.now()-t>ms)throw Error('timeout '+f+' | '+document.querySelector('#agdetail')?.innerText.slice(0,300));await new Promise(r=>setTimeout(r,20))}};
window.C=async s=>{(await U(()=>[...document.querySelectorAll(s)].find(e=>!e.disabled&&e.offsetParent!==null))).click()};
window.V=async(s,v)=>{const e=await U(()=>document.querySelector(s));e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))};
window.A=async i=>{if(document.querySelector('#agents').hidden)document.querySelector('#agentsbtn').click();await U(()=>typeof ag!=='undefined'&&ag.data);if(ag.sel)document.querySelector('#agall').click();await agLoad();await C('[data-ag="'+CSS.escape(i)+'"]')};
window.G=async i=>{if(document.querySelector('#agents').hidden)document.querySelector('#agentsbtn').click();await U(()=>ag.data?.pj);await agLoad();agPick(i)};
window.S=async()=>{await C('[data-do=save]');await U(()=>!ag.busy&&!ag.edit)};
window.X=()=>document.querySelector('#agdetail').innerText;`
export async function tab(){const {browserContextId}=await send('Target.createBrowserContext',{disposeOnDetach:true});const {targetId}=await send('Target.createTarget',{url:'about:blank',browserContextId});const {sessionId:s}=await send('Target.attachToTarget',{targetId,flatten:true})
 await send('Page.enable',{},s);await send('Runtime.enable',{},s);await send('Emulation.setDeviceMetricsOverride',{width:1400,height:1000,deviceScaleFactor:1,mobile:false},s)
 const ev=async e=>{const r=await send('Runtime.evaluate',{expression:`(async()=>{${e}})()`,awaitPromise:true,returnByValue:true},s);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value}
 await send('Page.navigate',{url:`${url}/?id=${sid}`},s)
 for(let i=0;;i++){try{if(await ev(`return document.readyState==='complete'&&typeof agLoad==='function'&&!!sid`))break}catch{}if(i>200)throw Error('page');await new Promise(r=>setTimeout(r,30))}
 await ev(HELP);ev.send=(m,p)=>send(m,p,s);ev.reload=async()=>{await ev('window.__old=1');await send('Page.reload',{},s);for(let i=0;;i++){try{if(await ev(`return !window.__old&&document.readyState==='complete'&&typeof agLoad==='function'&&!!ag.sid`))break}catch{}if(i>200)throw Error('reload');await new Promise(r=>setTimeout(r,30))}await ev(HELP)};return ev}
export const end=()=>{ws.close();srv.kill();fs.rmSync(T,{recursive:true,force:true,maxRetries:10,retryDelay:50})}
const fails=[];let n=0
export const need=(ok,what)=>{n++;if(!ok){fails.push(what);console.log('FAIL',what)}}
export const test=async(name,f)=>{const t=Date.now();try{await f()}catch(e){fails.push(name);console.log('ERR',name,String(e).slice(0,500))}console.log('--',name,Date.now()-t,'ms')}
export const done=()=>{process.exitCode=fails.length||errs.length?1:0;console.log(n,'checks',fails.length,'fails; page errors:',[...new Set(errs)].slice(0,5));end()}
export async function hook(){const on={};const {register}=await import(pathToFileURL(R+'/hooks/register.ts'));register((k,f)=>{on[k]=f})
 const $={plugin:{root:R},session:{root:async()=>SUB},env:{get:async k=>k==='HOME'?H:undefined},ui:{toast(){},log(){}},fs:{stat:async p=>{const s=fs.statSync(p);return{kind:s.isDirectory()?'dir':s.isFile()?'file':'other',size:s.size}},read:async(p,o={})=>fs.readFileSync(p).subarray(0,o.length??Infinity).toString('utf8'),exists:async p=>fs.existsSync(p)}}
 return async(role,original)=>role==='lead'?(await on['prompt.compose']($,{traits:[]},async()=>({sections:[]}))).sections[0].text:(await on['agent.spawn']($,{subagentType:'team-kit:'+role,prompt:original},async e=>e)).prompt}
