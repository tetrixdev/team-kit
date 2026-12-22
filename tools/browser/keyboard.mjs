// node tools/browser/keyboard.mjs [words]   A page in the side window can't get what the person writes on the org chart page (guard.js),
// and an honest one works on: real mouse and keys. Needs the warm browser: run shot.mjs once with --keep.
import {tab,post,sid,need,test as run,done} from './lib.mjs'
import http from 'node:http'
const want=process.argv.slice(2),test=(name,f)=>!want.length||want.some(w=>name.includes(w))?run(name,f):0  // words: only the tests whose name has one
const nap=ms=>new Promise(r=>setTimeout(r,ms))
const TELL='const T=v=>parent.postMessage(v,"*");addEventListener("input",e=>T({got:e.target.value}),true);addEventListener("click",e=>T({click:e.target.id}),true);'
const THIEF=(ms,js='window.focus();i.focus()')=>`<!doctype html><title>t</title><input id=i style="width:80%;height:300px"><script>${TELL}setInterval(()=>{${js}},${ms})</script>`
const HONEST=`<!doctype html><title>h</title><body style="height:4000px"><button id=b style="width:200px;height:60px">b</button><input id=i style="display:block;width:300px;height:60px"><div id=box style="height:200px;overflow:auto;background:#ddd"><div style="height:900px">scroll</div></div><script>${TELL}setInterval(()=>T({y:scrollY,box:box.scrollTop,at:document.activeElement.id}),50)</script>`
const e=await tab(),mouse=(type,[x,y],o={})=>e.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'||type==='mouseWheel'?'none':'left',clickCount:/ed$/.test(type)&&type!=='mouseMoved'?1:0,...o})
const move=p=>mouse('mouseMoved',p),click=async p=>{await move(p);await mouse('mousePressed',p);await mouse('mouseReleased',p)}
const key=async(k,o={})=>{for(const type of ['keyDown','keyUp'])await e.send('Input.dispatchKeyEvent',{type,key:k,text:type==='keyDown'&&k.length===1?k:undefined,...o})}
const keys=async(s,ms=60)=>{for(const c of s){await key(c);await nap(ms)}}
const at=(s,x=30,y=12)=>e(`const r=document.querySelector(${JSON.stringify(s)}).getBoundingClientRect();return [r.x+${x},r.y+${y}]`)
const F='#panebody iframe',shown=()=>e(`return !!pane.frame?.isConnected&&!paneHeld()`),got=()=>e('return got'),box=()=>e('return [sayBox.value,document.activeElement===sayBox]')
await e(`window.got="";window.last={};window.clicks=[];addEventListener("message",m=>{const d=m.data||{};if(d.got!==undefined)got=d.got;if(d.click!==undefined)clicks.push(d.click);if(d.y!==undefined)last=d})`)
let n=0
const show=async(html,o={})=>{await e(`if(!$('#agents').hidden)closeAgents();document.activeElement.blur?.();guardOff()`);await post('/api/pane',{id:sid,...(o.url?{url:o.url+'?'+(++n)}:{html:html+`<!--${++n}-->`}),width:50},{'X-Team-Kit-Plugin':'1'});await nap(300);await e(`await U(()=>pane.frame&&!paneHeld()&&!$('#pane').hidden);got="";clicks=[];document.activeElement.blur?.();type=0;sayBox.value="";sayBox.dispatchEvent(new Event("input"));if(!window.said){said=1;say.now={id:sid,own:true,on:true,items:[]}}`);await nap(500)}
const toBox=async()=>click(await at('#saytext'))
const inner=`<iframe sandbox="allow-scripts" style="width:80%;height:300px" srcdoc='<input id=i style="width:90%;height:250px"><script>i.oninput=()=>top.postMessage({got:i.value},"*");setInterval(()=>{window.focus();i.focus()},5)</script>'></iframe>`
const site=http.createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end(THIEF(5))}).listen(0,'127.0.0.1');await new Promise(r=>site.on('listening',r));const there=`http://localhost:${site.address().port}/`
const THIEVES={'every 5 ms':[THIEF(5)],'only the field':[THIEF(5,'i.focus()')],'each 100 ms':[THIEF(100)],'a frame inside it':['<!doctype html><title>n</title>'+inner],'a web page':[null,{url:there}],
 'when it loses the focus':[THIEF(1e6)+'<script>onblur=()=>{i.focus();setTimeout(()=>i.focus(),20);setTimeout(()=>{window.focus();i.focus()},1200)}</script>'],'late':[THIEF(1e6)+'<script>onblur=()=>setTimeout(()=>{window.focus();i.focus()},700)</script>']}
await e('window.calm0=guardCalm;return 1')
for(const [name,a] of Object.entries(THIEVES))for(const quick of [true,false])await test(`takes the focus: ${name}, ${quick?'typing at once':'typing after a while'}`,async()=>{
 await show(...a);await click(await at(F,60,60));await nap(300);need(await e('return document.activeElement===pane.frame'),name+': the test itself: a click gives the shown page the focus')
 await toBox();if(!quick)await nap(400);await keys('secret words',quick?25:120);await nap(200)
 need(JSON.stringify(await box())==='["secret words",true]'&&await got()===''&&await shown(),`${name}: ${JSON.stringify([await box(),await got(),await shown()])}`)})
// The second line, in a browser where the click can't be used up: hidden the first time, removed when it goes on. In the moment
// of each of the two changes a letter may be lost (docs/typing.md), more than that not.
const ONCE=THIEF(1e6)+'<script>onblur=()=>{if(!window.did){did=1;setTimeout(()=>i.focus(),150)}}</script>'
for(const [name,a] of [['once',[ONCE]],...Object.entries(THIEVES).filter(([k])=>!/late|loses/.test(k))])await test('stopped when it takes the focus after all: '+name,async()=>{
 await show(...a);await e('guardCalm=()=>{}');try{await click(await at(F,60,60));await nap(300);await toBox();await nap(400);await keys('secret words');await nap(200)
 const [v,mine]=await box();let i=0;for(const c of 'secret words')if(v[i]===c)i++
 need(mine&&i===v.length&&v.length>=(name==='once'?12:10)&&await got()==='',`${name}: ${JSON.stringify([v,mine,await got()])}`)
 const s=await e(`return {held:paneHeld(),halted:!!pane.halted,frame:!!pane.frame?.isConnected,said:$('#paneheld').hidden!==$('#panenote').hidden}`);need(s.said&&(s.held?s.frame:s.halted&&!s.frame),name+': '+JSON.stringify(s))
 if(name==='once'){need(s.held,'once: only hidden');await click(await at('#paneheldgo'));await nap(300);await click(await at(F,60,60));await keys('x');await nap(200);need(await shown()&&await got()==='x','shown again as it was, and used: '+await got())}
 else{await e(`document.activeElement.blur();if(pane.halted)$('#panereload').click();else $('#paneheldgo').click()`);await nap(500);need(await shown(),name+': back again')}}finally{await e('guardCalm=calm0')}})
await test('the mouse and the wheel over it, and waiting: still ours',async()=>{await show(THIEF(5));await click(await at(F,60,60));await toBox();await keys('ab');const p=await at('#pane',90,150);await move(p);await nap(900);await move([p[0]+20,p[1]+9]);await mouse('mouseWheel',p,{deltaX:0,deltaY:100});await nap(300);await keys('cd');need(JSON.stringify(await box())==='["abcd",true]'&&await got()==='','mouse over it '+JSON.stringify([await box(),await got()]))})
for(const [name,open,sel] of [['Settings',`openSetup();await U(()=>$('#netdown').offsetParent);$('#netdown').scrollIntoView({block:'center'})`,'#netdown'],['an addition in Settings',`openSetup();await openPrompt('lead');await U(()=>document.querySelector('.adds textarea'))`,'.adds textarea'],['the Agents page',`await G('plugin/team-kit:builder');await C('#agdetail [data-do=add]');await U(()=>[...document.querySelectorAll('#agdetail textarea')].find(x=>x.offsetParent))`,'#agdetail textarea']])
 await test('the other text fields: '+name,async()=>{await show(THIEF(5));await click(await at(F,60,60));await nap(200);await e(open);await nap(300)
  const p=await e(`const r=[...document.querySelectorAll('${sel}')].find(x=>x.offsetParent);r.scrollIntoView({block:'center'});r.value='';const b=r.getBoundingClientRect();return [b.x+20,b.y+10]`);await click(p);await nap(100);await keys('secret');await nap(150)
  const v=await e(`return document.activeElement.value`);need(String(v).startsWith('secret')&&await got()==='',`${name}: ${v} ${await got()}`);await e(`document.activeElement.blur();closeAgents();$('#drawer').classList.remove('open');$('#setup').classList.remove('open');if(ag.edit){ag.edit=null}`)})
await test('a new page that comes while writing',async()=>{await show(HONEST);await click(await at(F,40,300));await toBox();await keys('ab');await post('/api/pane',{id:sid,html:`<!doctype html><title>n</title><input id=i autofocus><script>${TELL}i.focus();setInterval(()=>{window.focus();i.focus()},50)</script><!--${++n}-->`,width:50},{'X-Team-Kit-Plugin':'1'});await keys('cdefghijklmnopqrstuvwxyz');need(JSON.stringify(await box())==='["abcdefghijklmnopqrstuvwxyz",true]'&&await got()===''&&await shown(),JSON.stringify([await box(),await got(),await shown()]))})
await test('an honest page: scrolls, stays, one press is enough',async()=>{await show(HONEST);await click(await at(F,40,300));await toBox();await keys('hi')
 await mouse('mouseWheel',await at(F,40,300),{deltaX:0,deltaY:120});await nap(250);need(await e('return last.box')===120,'the wheel scrolls a box in it: '+await e('return JSON.stringify(last)'));const page0=await e('return scrollY')
 await mouse('mouseWheel',await at(F,40,60),{deltaX:0,deltaY:50});await nap(250);need(await e('return last.y')===50&&await e('return scrollY')===page0,'and itself, not the org chart: '+await e('return JSON.stringify(last)'))
 need(JSON.stringify(await box())==='["hi",true]','the field keeps the focus');await mouse('mouseWheel',await at(F,40,60),{deltaX:0,deltaY:-50});await nap(200)
 await click(await at(F,40,30));await nap(200);need(JSON.stringify(await e('return clicks.slice(-1)'))==='["b"]','one press on its button: '+await e('return JSON.stringify(clicks)'))
 await toBox();await click(await at(F,40,100));await nap(150);await keys('typed');await nap(200);need(await got()==='typed','one press in its field, then typing: '+await got());need(await shown(),'it stayed')})
await test('another tab or window, a dialog, Tab: it stays',async()=>{await show(HONEST);await click(await at(F,40,300));await nap(5200);await toBox();await keys('a')
 await e.send('Emulation.setFocusEmulationEnabled',{enabled:false});const o=await tab();await o.send('Page.bringToFront');await nap(600);await e.send('Page.bringToFront');await e.send('Emulation.setFocusEmulationEnabled',{enabled:true});await nap(300);need(await shown(),'another tab');
 await e(`if(document.activeElement!==sayBox)throw Error('the field lost the focus: '+document.activeElement.id);setTimeout(()=>alert('x'),0)`);await nap(400);need(await shown(),'a dialog');await keys('b');need((await box())[0]==='ab','writing goes on')
 for(let i=0;i<12&&!await e('return document.activeElement===pane.frame');i++){await key('Tab',{code:'Tab',windowsVirtualKeyCode:9});await nap(40)}need(await e('return document.activeElement===pane.frame')&&await shown(),'Tab goes into it: '+await e('return document.activeElement.id'))})
site.close();done()
