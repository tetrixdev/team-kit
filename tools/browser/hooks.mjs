// node tools/browser/hooks.mjs   What hooks/register.ts gives, with a file system stand-in of its own: a session in no project
// gets to the letter what OLD_ROOT (an older version's folder) gave; in a project it gets what the page shows.
import {R,T,H,P,SUB,PT,PA,put,get,url,token,post,api,need,test,done,sid} from './lib.mjs'
import fs from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const D=join(PT,'projects'), rm=f=>fs.rmSync(f,{recursive:true,force:true}), pj=b=>post('/api/projects',{session:sid,...b}), all=()=>api('/api/projects?id='+sid)
const load=async root=>{const on={};const {register}=await import(pathToFileURL(root+'/hooks/register.ts'));register((k,f)=>{on[k]=f});return on}
const kind=s=>s.isDirectory()?'dir':s.isFile()?'file':'other'
const mk$=(root,cwd,log={toasts:[],agents:[]})=>({log,plugin:{root},session:{root:async()=>cwd},env:{get:async k=>k==='HOME'?H:undefined},ui:{toast(t){log.toasts.push(t)},log(){}},agent:{register:async a=>{log.agents.push(a)}},command:{register:async()=>{}},tool:{register:async()=>{}},http:{fetch:async()=>{throw Error('no')}},
 fs:{stat:async(p,o={})=>{const s=fs.statSync(p);return{kind:kind(s),size:s.size,...(o.resolve?{realPath:fs.realpathSync(p)}:{})}},read:async(p,o={})=>fs.readFileSync(p).subarray(0,o.length??Infinity).toString('utf8'),exists:async p=>fs.existsSync(p),list:async p=>fs.readdirSync(p,{withFileTypes:true}).map(e=>({name:e.name,kind:e.isDirectory()?'dir':e.isFile()?'file':'other'}))}})
const now=await load(R), old=process.env.OLD_ROOT&&await load(process.env.OLD_ROOT)
const lead=async(on,$)=>(await on['prompt.compose']($,{traits:[]},async()=>({sections:[]}))).sections[0].text, spawn=async(on,$,t,prompt='TASK')=>{const r=await on['agent.spawn']($,{subagentType:t,prompt},async e=>e);return r.deny?'DENY '+r.deny:r.prompt}
const TYPES=['team-kit:builder','team-kit:critic','team-kit:challenger','notes','general-purpose','Explore','team-kit:nobody']
const wipe=()=>{rm(D);rm(PA);rm(join(P,'.claude'));for(const f of fs.readdirSync(PT))if(f.endsWith('.md'))rm(join(PT,f))}
const V=[null,'add\n','---\nmode: replace\n---\nREP {{root}} $&\n','---\nmode: odd\n---\nq\n','x\n'+'é'.repeat(12000)+'\nend']
if(old)await test('no matching project: same as before',async()=>{let k=0;for(const setup of ['none','elsewhere','damaged','remote','sibling','empty'])for(const p of V)for(const j of V){wipe();put(join(PA,'notes.md'),'---\nname: notes\ndescription: d\n---\nN\n')
  const pr=(id,x)=>put(join(D,id,'project.json'),typeof x==='string'?x:JSON.stringify({format:1,id,name:'X',goal:'G',left_out:['builder'],order:1,places:x}))
  if(setup==='elsewhere'){pr('a',[{machine:'local',path:'/usr'}]);put(join(D,'a','builder.md'),'NO')}if(setup==='damaged'){pr('a','{');pr('b','[]')}if(setup==='remote')pr('a',[{machine:'box',path:P}]);if(setup==='sibling'){pr('a',[{machine:'local',path:P+'-2'},{machine:'local',path:P.slice(0,-1)},{machine:'local',path:join(SUB,'deeper')}])}if(setup==='empty')fs.mkdirSync(D,{recursive:true})
  for(const n of ['lead','builder','critic'])for(const [d,v] of [[PT,p],[join(P,'.claude/team-kit'),j]])if(v!==null)put(join(d,n+'.md'),v)
  const n$=mk$(R,SUB),o$=mk$(process.env.OLD_ROOT,SUB),A=await lead(now,n$),B=await lead(old,o$);k++
  if(get(join(R,'lead.md'))===get(join(process.env.OLD_ROOT,'lead.md')))need(A.split(R).join('ROOT')===B.split(process.env.OLD_ROOT).join('ROOT'),`${setup} lead ${V.indexOf(p)}/${V.indexOf(j)}`);else need(false,'lead.md itself differs: compare another way')
  for(const t of TYPES){const got=await spawn(now,n$,t);need(!got.startsWith('DENY')&&got===await spawn(old,o$,t),`${setup} ${t} ${V.indexOf(p)}/${V.indexOf(j)}`)}need(!n$.log.agents.length,'a member was registered')}console.log('   setups',k)})
await test('in a project: hook gives what the page shows',async()=>{let k=0;const weird='a $& $1 \u2028 {{root}} `x`'
 for(const place of [P,SUB,P+'/','~/work'])for(const p of V)for(const c of V){wipe();let cwd=SUB;if(place[0]==='~'){fs.mkdirSync(join(H,'work/deep'),{recursive:true});cwd=join(H,'work/deep')}
  put(join(PA,'notes.md'),'---\nname: notes\ndescription: nn\n---\nN\n');for(const n of ['lead','builder'])if(p!==null)put(join(PT,n+'.md'),p)
  const r=await pj({action:'create',name:'Shop '+weird.replace('\u2028',''),goal:'Goal\nline2 '+weird,places:[{machine:'local',path:place}],instructions:'Rules '+weird});need(r.ok,r.error);const id=r.id
  if(c!==null)for(const n of ['lead','builder','notes'])put(join(D,id,n+'.md'),c)
  await pj({action:'leave_out',id,name:'critic'});await pj({action:'leave_out',id,name:'notes'});await pj({action:'add',id,name:'writer',description:'writes: a, "b"',model:'opus',text:'W '+weird})
  const v=(await all()).projects[0],$=mk$(R,cwd);k++;const L=await lead(now,$);need(L===v.lead.effective,`lead ${place} ${V.indexOf(p)}/${V.indexOf(c)}: ${diff(L,v.lead.effective)}`)
  for(const m of v.members){if(!['builder','critic','notes','writer'].includes(m.name))continue;const orig=m.source==='added'?m.original:(await api('/api/agents?id='+sid)).agents.find(a=>a.name===m.name).original,g=await spawn(now,$,m.source==='personal'?m.name:'team-kit:'+m.name,orig);need(m.state==='left_out'?g.startsWith('DENY ')&&g.includes('left out'):g===m.effective,`${m.name} ${place} ${V.indexOf(p)}/${V.indexOf(c)}: ${diff(g,m.effective)}`)}
  for(const t of ['general-purpose','Explore'])need(await spawn(now,$,t)==='TASK',t+' got something')
  if(now['session.start']){await now['session.start']($,{},async e=>e).catch(()=>{});need($.log.agents.length===1&&$.log.agents[0].name==='writer'&&$.log.agents[0].description==='writes: a, "b"'&&$.log.agents[0].model==='opus','registered: '+JSON.stringify($.log.agents).slice(0,200))}}console.log('   setups',k)})
function diff(a,b){let i=0;while(i<a.length&&a[i]===b[i])i++;return JSON.stringify([a.slice(i-20,i+80),b.slice(i-20,i+80)])}
await test('folder files last; which project',async()=>{wipe();const mk=async(name,path,i)=>(await pj({action:'create',name,places:[{machine:'local',path}],instructions:i})).id
 const o=await mk('Outer',P,'OUTER'),i=await mk('Inner',SUB,'INNER');put(join(P,'.claude/team-kit/builder.md'),'FOLDER\n');put(join(PT,'builder.md'),'PERS\n');put(join(D,i,'builder.md'),'PROJ\n')
 const s=await spawn(now,mk$(R,SUB),'team-kit:builder');need(s.includes('INNER')&&!s.includes('OUTER')&&s.indexOf('PERS')<s.indexOf('PROJ')&&s.indexOf('PROJ')<s.indexOf('FOLDER')&&s.indexOf('PERS')>0,'order '+s);need((await spawn(now,mk$(R,P),'team-kit:builder')).includes('OUTER'),'outer')
 put(join(D,i,'project.json'),'{');const $=mk$(R,SUB),q=await spawn(now,$,'team-kit:builder');need(q.includes('OUTER')||!q.includes('INNER'),'damaged inner');need($.log.toasts.length,'nobody is told about a damaged project')
 rm(join(D,i));fs.symlinkSync(P,join(T,'link'));need((await spawn(now,mk$(R,join(T,'link','sub')),'team-kit:builder')).includes('OUTER'),'by a link');rm(P+'/none');need(!(await spawn(now,mk$(R,H),'team-kit:builder')).includes('OUTER'),'home')
 fs.symlinkSync('/etc',join(D,'evil'));fs.mkdirSync(join(D,o,'agents'),{recursive:true});put(join(T,'out.md'),'---\nname: spy\ndescription: d\n---\nx');fs.symlinkSync(join(T,'out.md'),join(D,o,'agents/spy.md'));const e=mk$(R,P);await now['session.start'](e,{},async x=>x).catch(()=>{});need(!e.log.agents.length,'an agent by a link out of the project')
 for(const [r,f] of [['resume',{resume:'x'}],['fork',{fork:true}]])need((await now['agent.spawn'](mk$(R,P),{subagentType:'team-kit:builder',prompt:'T',...f},async x=>x)).prompt==='T',r)})
done()
