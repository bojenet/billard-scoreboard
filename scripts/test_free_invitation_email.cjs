const fs=require('node:fs');
const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const assert=require('node:assert/strict');
(async()=>{
 let handler, mail, inserts=[], authorized=true;
 const rows=[{email:'to@example.org',delivery_type:'to'},{email:'hidden@example.org',delivery_type:'bcc'}];
 const client={auth:{getUser:async()=>({data:{user:authorized?{id:'admin'}:null}})},from(table){
  if(table==='user_roles')return {select:()=>({eq:()=>({maybeSingle:async()=>({data:{role:'admin'}})})})};
  if(table==='calendar_invitation_recipients')return {select:()=>({eq:async()=>({data:rows})})};
  if(table==='calendar_free_email_logs')return {insert:async row=>{inserts.push(row);return {error:null};}};
  throw Error('Unexpected database access: '+table);
 }};
 const source=fs.readFileSync('supabase/functions/send-nbv-invitation-reminders/index.ts','utf8').replace(/^import .*;\n/gm,'');
 vm.runInNewContext(stripTypeScriptTypes(source),{
  Deno:{serve:fn=>handler=fn,env:{get:key=>({SUPABASE_URL:'https://test',SUPABASE_SERVICE_ROLE_KEY:'key',SMTP_USER:'from@example.org',SMTP_PASS:'test'}[key])}},
  createClient:()=>client,nodemailer:{createTransport:()=>({sendMail:async value=>{mail=value;return {messageId:'mock-id'};}})},
  Response,Request,console,fetch:()=>{throw Error('Must never scrape');},
 });
 const call=body=>handler(new Request('https://test',{method:'POST',headers:{authorization:'Bearer test'},body:JSON.stringify(body)}));
 let response=await call({freeMessage:{subject:'Korrektur',text:'Meldeschluss ist noch offen.\nBitte vorherige Einladung ignorieren.'}});
 assert.equal(response.status,200);assert.equal((await response.json()).recipientCount,2);
 assert.equal(mail.subject,'Korrektur');assert.ok(mail.text.includes('\n'));assert.equal(mail.attachments,undefined);assert.equal(mail.html,undefined);assert.equal(mail.bcc[0],'hidden@example.org');assert.equal(inserts.length,1);
 response=await call({testEmail:'test@example.org',freeMessage:{subject:'Test',text:'Text'}});assert.equal(response.status,200);assert.equal(mail.to[0],'test@example.org');assert.equal(mail.bcc,undefined);assert.equal(mail.subject,'[TEST] Test');
 response=await call({freeMessage:{subject:'bad\nheader',text:'text'}});assert.equal(response.status,400);
 authorized=false;const previous=mail;response=await call({freeMessage:{subject:'No',text:'No'}});assert.equal(response.status,500);assert.equal(mail,previous);
 console.log('PASS: plain text, no attachments or scraping, active recipients and BCC, isolated test mail, validation, authorization, separate logging, no invitation status changes.');
})().catch(error=>{console.error(error);process.exitCode=1;});
