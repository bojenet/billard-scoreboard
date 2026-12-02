const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('calendar.html','utf8');
const code=html.slice(html.indexOf('        function bindInvitationParticipantDragAndDrop('),html.indexOf('        function getResultWorkbookParticipants('));
function fixture(){
 const c={currentInvitationDraft:{selectedModeCode:'T21',participants:Array.from({length:11},(_,i)=>({number:String(i+1),name:'Spieler '+(i+1),passNo:'pass-'+i,club:'Club '+i,ballCount:String(10+i)}))},renderInvitationParticipantEditor(){this.rendered=(this.rendered||0)+1;},renderInvitationModeSelect(){},getSportordnungModeCode:()=> 'T18'};
 // Functions called from the VM do not use a receiver.
 c.renderInvitationParticipantEditor=()=>c.rendered=(c.rendered||0)+1;
 vm.createContext(c);vm.runInContext(code,c);return c;
}
const c=fixture(),original=JSON.parse(JSON.stringify(c.currentInvitationDraft.participants));
c.reorderInvitationParticipant(0,10);
assert.equal(c.currentInvitationDraft.participants[10].name,'Spieler 1');
assert.equal(c.currentInvitationDraft.participants[10].passNo,'pass-0');
assert.equal(c.currentInvitationDraft.participants[10].ballCount,'10');
assert.equal(c.currentInvitationDraft.selectedModeCode,'T21');
assert.deepEqual(Array.from(c.currentInvitationDraft.participants,p=>p.number),Array.from({length:11},(_,i)=>String(i+1)));
c.reorderInvitationParticipant(10,0);assert.deepEqual(JSON.parse(JSON.stringify(c.currentInvitationDraft.participants)),original);
c.moveInvitationParticipant(0,1);assert.equal(c.currentInvitationDraft.participants[1].name,'Spieler 1');
const before=JSON.stringify(c.currentInvitationDraft);const renders=c.rendered;
for(const pair of [[-1,0],[0,11],[11,0],[0,-1],[0,0],[0,NaN]])c.reorderInvitationParticipant(...pair);
assert.equal(JSON.stringify(c.currentInvitationDraft),before);assert.equal(c.rendered,renders);
function row(index){
 const listeners={},handleListeners={},classes=new Set();
 return{dataset:{participantIndex:String(index)},listeners,handleListeners,classList:{add:x=>classes.add(x),remove:(...xs)=>xs.forEach(x=>classes.delete(x))},classes,contains:()=>false,getBoundingClientRect:()=>({top:index*100,height:100}),addEventListener:(type,fn)=>listeners[type]=fn,querySelector:()=>({addEventListener:(type,fn)=>handleListeners[type]=fn})};
}
function drag(from,to,after){
 const context=fixture(),rows=Array.from({length:11},(_,i)=>row(i));context.bindInvitationParticipantDragAndDrop({querySelectorAll:()=>rows});
 const event={preventDefault(){this.prevented=true;},clientY:to*100+(after?75:25),dataTransfer:{setData(){}}};
 rows[from].handleListeners.dragstart(event);assert(rows[from].classes.has('dragging'));
 rows[to].listeners.dragover(event);assert(event.prevented);assert(rows[to].classes.has(after?'drop-after':'drop-before'));
 rows[to].listeners.drop(event);rows[from].handleListeners.dragend();assert(rows.every(r=>r.classes.size===0));
 return context;
}
assert.equal(drag(0,10,true).currentInvitationDraft.participants[10].name,'Spieler 1');
assert.equal(drag(10,0,false).currentInvitationDraft.participants[0].name,'Spieler 11');
assert.equal(drag(0,3,false).currentInvitationDraft.participants[2].name,'Spieler 1');
assert.equal(drag(0,0,true).rendered,undefined);
const cancelled=fixture(),rows=Array.from({length:11},(_,i)=>row(i));cancelled.bindInvitationParticipantDragAndDrop({querySelectorAll:()=>rows});
const event={preventDefault(){throw Error('External/cancelled drag must be ignored');},clientY:0,dataTransfer:{setData(){}}};
rows[0].listeners.drop(event);rows[0].handleListeners.dragstart(event);rows[0].handleListeners.dragend();rows[1].listeners.drop(event);
assert.equal(cancelled.rendered,undefined);
for(const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g))new vm.Script(script[1]);
console.log('PASS: drag before/after, first/last, cancelled/external/no-op drops, stable player data, sequential seeds, preserved mode, arrow buttons and syntax');
