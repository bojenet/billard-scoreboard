const {readFileSync}=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const vm=require('node:vm');
const assert=require('node:assert/strict');
(async()=>{
 let handler, fetches=0, allowed=false, fetchOptions;
 const rows=[{discipline_id:'8',events:[{id:'saved',date:'2026-12-01',title:'Saved'}],fetched_at:'2026-12-01'}];
 const context={Request,Response,URL,console,setTimeout:(fn)=>fn(),
  Deno:{serve:fn=>handler=fn},
  readCalendar:async()=>rows,
  canRefreshCalendar:async()=>allowed,
  calendarStore:()=>({from:()=>({upsert:async row=>{rows[0]={...row};return {error:null};}})}),
  fetch:async(_url,options)=>{fetches++;fetchOptions=options;throw Error('offline');},
 };
 const source=readFileSync('supabase/functions/get-nbv-calendar/index.ts','utf8').replace(/^import .*;\n/m,'');
 vm.runInNewContext(stripTypeScriptTypes(source),context);
 const call=body=>handler(new Request('https://example.test',{method:'POST',body:JSON.stringify({season:'2026/2027',disciplineId:'8',...body})}));
 let response=await call({});assert.equal(response.status,200);assert.equal((await response.json()).events[0].id,'saved');assert.equal(fetches,0);
 response=await call({refresh:true});assert.equal(response.status,403);assert.equal(fetches,0);
 allowed=true;response=await call({refresh:true});assert.equal(response.status,200);assert.equal(fetches,1);assert.equal((await response.json()).events[0].id,'saved');
 assert.equal(fetchOptions.redirect,'follow','NBV redirects must be followed');
 rows.length=0;response=await call({});assert.equal(response.status,200);assert.equal((await response.json()).missingDisciplines.length,1);assert.equal(fetches,1);
 for(const path of ['supabase/functions/get-nbv-calendar-ics/index.ts','supabase/functions/_shared/nbv-calendar-store.ts'])stripTypeScriptTypes(readFileSync(path,'utf8'));
 const html=readFileSync('calendar.html','utf8');for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1]);
 assert.ok(!readFileSync('supabase/functions/get-nbv-calendar-ics/index.ts','utf8').includes('await fetch('));
 console.log('PASS: cached and missing reads never scrape; refresh requires permission; failed refresh preserves data; TS and browser scripts parse; ICS has no outgoing fetch.');
})().catch(error=>{console.error(error);process.exitCode=1;});
