const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('calendar.html', 'utf8');
for (const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(script[1]);
const modes = source.slice(source.indexOf('        const SPORTORDNUNG_MODES ='), source.indexOf('        const SPORTORDNUNG_MODES =') + source.slice(source.indexOf('        const SPORTORDNUNG_MODES =')).indexOf('\n        };') + 11);
const groups = source.slice(source.indexOf('        function getInvitationModeGroups('), source.indexOf('        function drawInvitationGroups('));
const cells = source.slice(source.indexOf('        function getModeRowRound('), source.indexOf('        function splitModeCellText('));
const info = source.slice(source.indexOf('        function renderInvitationModeInfo('), source.indexOf('        function renderInvitationParticipantEditor('));
const elements = {invitationEditorModeInfo: {}, invitationGroupPreview: {}};
const context = {getPdfText: s => s, escapeHtml: s => String(s), formatInvitationModeDisplayText: s => s, document: {getElementById: id => elements[id]}};
vm.createContext(context);
vm.runInContext(modes + '\nfunction getInvitationMode(i){return SPORTORDNUNG_MODES[i.selectedModeCode];}\n' + groups + cells + info, context);
const invitation = {selectedModeCode: 'T21', participants: Array.from({length: 11}, (_, i) => ({number: String(i + 1), name: `Spieler ${i + 1}`}))};
context.currentInvitationDraft = invitation;
const actual = JSON.parse(JSON.stringify(context.getInvitationModeGroups(invitation)));
assert.deepEqual(actual, [{label:'Gruppe 1', seeds:[1,4,7]}, {label:'Gruppe 2', seeds:[2,5,8,11]}, {label:'Gruppe 3', seeds:[3,6,9,10]}]);
const rows = context.getInvitationGroupRows(invitation);
assert.deepEqual(Array.from(rows, r => r[1].length), [3,4,4]);
assert.equal(rows[1][1][3], '4. Spieler 11');
assert.equal(rows[2][1][3], '4. Spieler 10');
context.renderInvitationModeInfo();
assert.match(elements.invitationEditorModeInfo.innerHTML, /Partien im Detail/);
assert.match(elements.invitationEditorModeInfo.innerHTML, /Halbfinale 1/);
assert.match(elements.invitationEditorModeInfo.innerHTML, /colspan="4"/);
assert.match(elements.invitationGroupPreview.innerHTML, /Gruppe 3/);
// Both compact and explicitly named STO group definitions must remain supported.
for (const code of ['T13','T16','T18','T24']) {
 const g=context.getInvitationModeGroups({...invitation,selectedModeCode:code});
 assert(g.length >= 2); assert(g.every(x => /^Gruppe \d+$/.test(x.label)));
}
assert(vm.runInContext('SPORTORDNUNG_MODES.T21.mergeSpannedCells',context));
console.log('PASS: T21 3/4/4 groups and seeds, player labels, match details, PDF merged finals, other STO groups, inline script syntax');
