const {chromium}=require('/Users/philippjuede/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs=require('node:fs'),assert=require('node:assert/strict');
const participants=Array.from({length:5},(_,i)=>({seed:i+1,number:String(i+1),name:['Philipp Jüde','Kemal Alis','Jeffrey Weiss','Hans Benkert','Wilfried Auel'][i]}));
const snapshot={selectedModeCode:'T4',participants,playingTargetPoints:100,playingTargetInnings:20,discipline:'Freie Partie',locationName:'BG Hamburg',tableIds:['tb01','tb02']};
const pairs=[[1,2],[3,4],[1,3],[2,5],[1,4],[2,3],[1,5],[2,4],[3,5],[4,5]];
let event={id:'fixture',title:'Clubturnier · Jeder gegen jeden',event_date:'2026-10-24',snapshot,version:1,results:{R3:{score1:100,score2:66,innings1:15,innings2:15,high1:30,high2:12}},can_delete:true,can_manage:true,can_reload:false,status:'open',members:[],schedule:pairs.map(([seed1,seed2],i)=>({key:'R'+(i+1),stage:'A',ready:true,seed1,seed2,roundLabel:'Hauptrunde',label:'Partie '+(i+1)})),standings:{A:participants.map((p,i)=>({seed:p.seed,rank:i+1,played:0,points:0,balls:0,innings:0,high:0,tied:false})),B:[]}};
let tables=['tb01','tb02','tb03','tb04','mb01','mb02'].map((id,i)=>({id,last_seen:new Date().toISOString(),event_id:i<2?'fixture':null,paused:false,live_state:i<2?{score1:11,score2:8,innings1:2,innings2:1}:null,assignment:i<2?{...event.schedule[i],snapshot,title:event.title}:null}));
const clone=x=>JSON.parse(JSON.stringify(x));
(async()=>{
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const errors=[],calls=[];let admin=true, offline=false;
async function createPage(width=1440,manual=false){const page=await browser.newPage({viewport:{width,height:1000}});page.on('pageerror',e=>errors.push(e.message));
await page.exposeFunction('fixture',async(name,args)=>{calls.push({name,args});if(name==='get_t15_result_event')return {...clone(event),can_delete:admin,can_manage:admin};if(name==='tournament_operation'){tables.forEach(t=>t.last_seen=(offline&&t.id==='tb02')?null:new Date().toISOString());if(args.p_action==='start')tables.forEach(t=>{const index=['tb01','tb02'].indexOf(t.id);if(index>=0){t.event_id='fixture';t.assignment={...event.schedule[index],snapshot,title:event.title};}});if(args.p_action==='pause')tables.forEach(t=>{if(t.event_id==='fixture')t.paused=true;});if(args.p_action==='resume')tables.forEach(t=>t.paused=false);if(args.p_action==='stop')tables.forEach(t=>{t.event_id=null;t.assignment=null;t.paused=false;});return{tables:clone(tables),events:[{id:event.id,title:event.title,status:event.status,tableIds:snapshot.tableIds}]};}throw Error('Unexpected RPC '+name);});
await page.route('**/*',async route=>{const u=new URL(route.request().url());if(u.hostname!=='dashboard.test')return route.fulfill({body:''});
const replacements={'/js/auth.js':'async function requireAuth(){return{id:"admin"}};async function requireAdmin(){return{id:"admin"}};async function signOutAndRedirect(){}', '/js/result_entry_access.js':`async function getResultEntryContext(){return{result_only:${!admin},can_manage:${admin},events:[]}}`, '/js/user_menu.js':'', '/js/supabase.js':'window.supabaseClient={rpc:async(name,args)=>({data:await window.fixture(name,args)})};'};
if(u.pathname in replacements)return route.fulfill({contentType:'text/javascript',body:replacements[u.pathname]});const file=process.cwd()+u.pathname;if(!fs.existsSync(file))return route.fulfill({status:404,body:''});return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':u.pathname.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file)});});
await page.goto('http://dashboard.test/'+(manual?'turnier_ergebnisse.html':'turnier_displaybetrieb.html')+'?turnier=fixture');return page;}
const page=await createPage();await page.waitForFunction(()=>document.getElementById('operationStatus').textContent==='Tischbetrieb gestartet');
assert.equal(await page.locator('#dashboardTables article').count(),2);assert.equal(await page.locator('#dashboardTables article').first().locator('.dashboard-score').first().textContent(),'11');assert.doesNotMatch(await page.locator('#dashboardTables').textContent(),/MB01|TB03/);assert.equal(await page.locator('form').count(),0);assert.equal(await page.locator('#operationStart').isVisible(),false);assert.equal(await page.locator('#operationPause').isVisible(),true);assert.equal(await page.locator('#dashboardSchedule tr').count(),10);assert.equal(await page.locator('#dashboardParticipants span').count(),5);assert.doesNotMatch(await page.locator('#dashboardNext').textContent(),/Partie 1\b|Partie 2\b|Partie 3\b/);
await page.screenshot({path:'/tmp/tournament-dashboard-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.screenshot({path:'/tmp/tournament-dashboard-mobile.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await page.setViewportSize({width:1440,height:1000});
await page.locator('#operationPause').click();await page.waitForFunction(()=>document.getElementById('operationStatus').textContent==='Turnier pausiert');await page.locator('#operationResume').click();page.once('dialog',dialog=>dialog.accept());await page.locator('#operationStop').click();await page.waitForFunction(()=>document.getElementById('operationStatus').textContent==='Bereit zum Start');offline=true;await page.waitForFunction(()=>document.getElementById('operationStart').disabled);offline=false;await page.waitForFunction(()=>!document.getElementById('operationStart').disabled);await page.locator('#operationStart').click();await page.waitForFunction(()=>document.getElementById('operationStatus').textContent==='Tischbetrieb gestartet');const start=calls.find(c=>c.args?.p_action==='start');assert.equal(start.args.p_event,'fixture');assert.equal('p_tables' in start.args,false);
await page.locator('#dashboardSchedule [data-game="R4"]').click();await page.locator('#resultForm').waitFor({state:'visible'});assert.match(page.url(),/turnier_ergebnisse.html.*partie=R4/);assert.equal(await page.locator('#tournamentDashboard').count(),0);assert.equal(await page.locator('#operationStart').count(),0);assert.equal(await page.locator('#automaticEntryLink').isVisible(),true);assert.equal(await page.locator('body').evaluate(n=>n.classList.contains('tournament-dashboard-page')),false);await page.locator('#score1').fill('42');
const manualCalls=calls.filter(c=>c.name==='tournament_operation').length;await page.waitForTimeout(5500);assert.equal(await page.locator('#score1').inputValue(),'42');assert.equal(calls.filter(c=>c.name==='tournament_operation').length,manualCalls);await page.screenshot({path:'/tmp/tournament-manual-desktop.png',fullPage:true});await page.close();
admin=false;const before=calls.filter(c=>c.name==='tournament_operation').length;const editor=await createPage(900,true);await editor.locator('#eventView').waitFor({state:'visible'});assert.equal(await editor.locator('#automaticEntryLink').isVisible(),false);assert.equal(calls.filter(c=>c.name==='tournament_operation').length,before);await editor.close();
const denied=await createPage();await denied.waitForFunction(()=>document.getElementById('message').textContent.includes('Nur Administratoren'));assert.equal(await denied.locator('#automaticEvent').isVisible(),false);assert.equal(calls.filter(c=>c.name==='tournament_operation').length,before);await denied.close();
admin=true;const list=await createPage();await list.goto('http://dashboard.test/turnier_displaybetrieb.html');await list.locator('#automaticEvents a').waitFor({state:'visible'});assert.match(await list.locator('#automaticEvents a').getAttribute('href'),/turnier_displaybetrieb.html\?turnier=fixture/);
event.title='Vorgabepokal';snapshot.title='Vorgabepokal';snapshot.playingTargetPoints='siehe Ballzahl';participants.forEach(p=>p.ballCount=String(50*p.seed));
event.results={R1:{score1:40,score2:60,innings1:20,innings2:20,high1:10,high2:10}};
const handicap=await createPage(1440,true);await handicap.locator('#resultForm').waitFor({state:'visible'});
const won=handicap.locator('[data-key="R1"] .match-player.winner');
assert.match(await won.textContent(),/Philipp, Jüde/);assert.match(await won.textContent(),/80,0 %/);
assert.match(await handicap.locator('#eventMeta').textContent(),/Prozentwertung/);
assert.match(await handicap.locator('#playerInputs').textContent(),/Ballvorgabe 50/);
await handicap.screenshot({path:'/tmp/vorgabepokal-manual-desktop.png',fullPage:true});
await handicap.close();
// T21 Vorgabepokal must replace the previous group view with unresolved finals.
snapshot.selectedModeCode='T21';participants.splice(0,participants.length,...Array.from({length:11},(_,i)=>({seed:i+1,number:String(i+1),name:'T21 Spieler '+(i+1),ballCount:String(50*(i+1))})));
event.results={};event.schedule=[];event.standings={};
for(const [group,seeds] of [['A',[1,4,7]],['B',[2,5,8,11]],['C',[3,6,9,10]]]) {
 event.standings[group]=seeds.map(seed=>({seed,rank:1,played:0,points:0,balls:0,innings:0,high:0,tied:true}));
 let index=0;for(let i=0;i<seeds.length;i++)for(let j=i+1;j<seeds.length;j++)event.schedule.push({key:group+(++index),stage:group,ready:true,seed1:seeds[i],seed2:seeds[j],label:'Partie '+index,roundLabel:'Gruppe '+group});
}
for(const [key,label,round] of [['P9','Spiel um Platz 9',5],['P7','Spiel um Platz 7',5],['HF1','Halbfinale 1',5],['HF2','Halbfinale 2',5],['P5','Spiel um Platz 5',6],['P3','Spiel um Platz 3',6],['F','Finale',6]])event.schedule.push({key,label,round,stage:'final',seed1:null,seed2:null,ready:false});
const t21=await createPage(1440,true);await t21.locator('#resultForm').waitFor({state:'visible'});
assert.match(await t21.locator('#matchList').textContent(),/T21, Spieler/);
await t21.locator('[data-view="final"]').click();
assert.equal(await t21.locator('#matchList [data-key]').count(),7);
assert.doesNotMatch(await t21.locator('#matchList').textContent(),/T21, Spieler|Vorgabe/);
assert.match(await t21.locator('[data-key="P9"]').textContent(),/Bester Gruppenvierter.*Schlechtester Gruppendritter/s);
assert.match(await t21.locator('[data-key="HF1"]').textContent(),/Bester Gruppenzweiter.*Bester Gruppenerster/s);
assert.match(await t21.locator('[data-key="P5"]').textContent(),/Runde 6.*Zweitbester Gruppenzweiter.*Drittbester Gruppenzweiter/s);
assert.match(await t21.locator('[data-key="F"]').textContent(),/Sieger Halbfinale 1.*Sieger Halbfinale 2/s);
assert.equal(await t21.locator('#resultForm').isVisible(),false);
await t21.screenshot({path:'/tmp/t21-open-placement-pairings.png',fullPage:true});
await t21.locator('[data-key="F"]').click();assert.equal(await t21.locator('#resultForm').isVisible(),false);
await t21.close();
assert.deepEqual(errors,[]);await browser.close();console.log('PASS: separate display and manual pages, no forms in display operation, no runtime requests from manual entry, deep-linked match, permissions, start/pause/resume/stop, offline gate, responsive layout, Vorgabepokal percentage winner and unresolved T21 placement pairings');
})().catch(error=>{console.error(error);process.exit(1)});
