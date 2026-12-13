(() => {
    const $ = id => document.getElementById(id);
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const params = new URLSearchParams(location.search);
    const eventId = params.get('turnier');
    let event = null, view = 'A', selected = 'A1', dirty = false, busy = false, pendingReload = null, reloadVersion = null;
    let sortingMatches = false;
    const displayTables = ['tb01', 'tb02', 'tb03', 'tb04', 'mb01', 'mb02'];
    const removedParticipantSeeds = new Set();
    const pendingPassNumbers = new Map();
    const restoredParticipantIds = new Set();
    const player = seed => event?.snapshot.participants.find(p => p.seed === Number(seed));
    const name = seed => player(seed)?.name ? formatPlayerName(player(seed).name) : 'Paarung noch offen';
    const mode = () => ResultModes.get(event.snapshot.selectedModeCode);
    const roundRobin = () => mode().kind === 'roundRobin';
    const groups = () => mode().groups || (roundRobin() ? ['A'] : ['A','B']);
    const gd = (points, innings) => (innings ? Math.trunc(points / innings * 1000) / 1000 : 0).toFixed(3).replace('.', ',');
    function notice(text = '', error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
    async function rpc(fn, args) { const { data, error } = await supabaseClient.rpc(fn, args); if (error) throw error; return data; }
    function failure(error, target = 'message') {
        const text = error?.message || String(error);
        const message = text.includes('VERSION_CONFLICT') ? 'Jemand anderes hat zwischenzeitlich gespeichert. Bitte neu laden; deine Eingabe wurde nicht überschrieben.' : text;
        $(target).textContent = message; $(target).classList.add('error');
    }
    function canLeave() {
        if(!dirty && !pendingPassNumbers.size)return true;
        if(!window.confirm('Die aktuelle Eingabe wurde noch nicht gespeichert. Eingabe verwerfen?'))return false;
        pendingPassNumbers.clear();return true;
    }
    async function load() {
        const next = await rpc('get_t15_result_event', { p_id: eventId });
        event = next; dirty = false; removedParticipantSeeds.clear(); restoredParticipantIds.clear(); render();
        if (view === 'history') await history();
    }
    function render() {
        const clubCloudLink=$('clubCloudLink');
        clubCloudLink.hidden=true;
        clubCloudLink.removeAttribute('href');
        try {
            const source=new URL(event.source_url || event.snapshot.sourceUrl);
            if(['https:','http:'].includes(source.protocol)) {
                clubCloudLink.href=source.href;
                clubCloudLink.hidden=false;
            }
        } catch (_) {}
        $('automaticEntryLink').hidden = event.can_delete !== true;
        $('automaticEntryLink').href = `turnier_displaybetrieb.html?turnier=${encodeURIComponent(event.id)}`;
        $('modeForm').hidden=event.can_change_mode!==true || event.status!=='open' || !!event.archived_ranking;
        $('changeModeBtn').disabled=busy;
        $('rosterTab').hidden=(event.can_change_mode!==true && event.can_delete!==true) || event.status!=='open' || !!event.archived_ranking;
        $('participantEditor').hidden=view!=='roster' || event.can_change_mode!==true || event.status!=='open' || !!event.archived_ranking;
        renderTableEditor();
        renderParticipantGroups();
        renderRemovalModes();
        $('eventTitle').textContent = event.title;
        $('eventMeta').textContent = [event.event_date, event.snapshot.locationName, event.snapshot.discipline, `${event.snapshot.selectedModeCode} · ${event.snapshot.participants.length} Spieler`, ResultScoring.isVorgabepokal(event.snapshot) ? `Persönliche Ballvorgaben · Prozentwertung / ${event.snapshot.playingTargetInnings} Aufnahmen` : `Ziel ${event.snapshot.playingTargetPoints} / ${event.snapshot.playingTargetInnings} Aufnahmen`].filter(Boolean).join(' · ');
        $('accessTab').hidden = !event.can_manage;
        $('deleteTournamentBtn').hidden=event.can_delete!==true;
        document.querySelector('[data-view="history"]').hidden=!event.can_manage;
        $('exportCsvBtn').hidden=!event.can_manage;
        if(!event.can_manage && ['history','access'].includes(view))view='A';
        $('reloadClubCloudBtn').hidden = !event.can_reload;
        if (!event.can_reload) { pendingReload=null; $('clubCloudPreview').hidden=true; }
        $('completeBtn').hidden = !event.can_manage || !!event.archived_ranking;
        $('completeBtn').textContent = event.status === 'completed' ? 'Für Korrektur wieder öffnen' : 'Turnier abschließen';
        if(roundRobin() && ['B','C','final'].includes(view))view='A';
        document.querySelector('[data-view="A"]').textContent=roundRobin() ? 'Partien' : 'Gruppe A';
        document.querySelector('[data-view="B"]').hidden=roundRobin();
        document.querySelector('[data-view="C"]').hidden=!groups().includes('C');
        if(view==='C' && !groups().includes('C'))view='A';
        document.querySelector('[data-view="final"]').hidden=roundRobin();
        $('progress').max=event.schedule.length;
        $('progress').value = Object.keys(event.results).length;
        $('progressLabel').textContent = `${Object.keys(event.results).length} von ${event.schedule.length} Partien erfasst`;
        document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));
        $('entryView').hidden = !['A', 'B', 'C', 'final'].includes(view);
        $('standingsView').hidden = view !== 'standings'; $('accessView').hidden = view !== 'access'; $('historyView').hidden = view !== 'history';
        if (['A','B','C','final'].includes(view)) renderMatches();
        if (view === 'standings') renderStandings();
        if (view === 'access') renderMembers();
    }
    function suggestedTables() {
        const used = new Set();
        let simultaneous = 0;
        for (const game of event.schedule) {
            if (!game.ready || event.results[game.key] || used.has(game.seed1) || used.has(game.seed2)) continue;
            used.add(game.seed1);
            used.add(game.seed2);
            simultaneous++;
        }
        const preferred = (event.snapshot.tableIds || []).filter(id => displayTables.includes(id));
        return [...new Set([...preferred, ...displayTables])].slice(0, simultaneous);
    }
    function renderTableEditor() {
        $('tableEditor').hidden = view !== 'roster' || event.can_delete !== true || event.status !== 'open' || !!event.archived_ranking;
        if ($('tableEditor').hidden) return;
        const saved = event.snapshot.tableIds || [];
        const count = suggestedTables().length;
        $('tableSuggestion').textContent = count
            ? `Vorschlag für den gespeicherten Spielplan: ${count} ${count === 1 ? 'Tisch' : 'Tische'}. Änderungen an Teilnehmern oder Modus zuerst speichern.`
            : 'Aktuell sind keine offenen Paarungen spielbereit.';
        $('applyTableSuggestion').disabled = !count;
        $('tableChoices').innerHTML = displayTables.map(id => {
            const label = id.startsWith('tb') ? `Tisch ${Number(id.slice(2))}` : id.toUpperCase();
            return `<label><input type="checkbox" name="tables" value="${id}"${saved.includes(id) ? ' checked' : ''}> ${label}</label>`;
        }).join('');
    }
    $('applyTableSuggestion').onclick = () => {
        const suggestion = suggestedTables();
        for (const input of $('tableChoices').querySelectorAll('input')) input.checked = suggestion.includes(input.value);
    };
    $('tableForm').onsubmit = async e => {
        e.preventDefault();
        if (busy || !canLeave()) return;
        if (removedParticipantSeeds.size || restoredParticipantIds.size) {
            notice('Bitte zuerst die Änderungen an der Teilnehmerliste übernehmen.', true);
            return;
        }
        const chosen = new FormData(e.currentTarget).getAll('tables');
        if (!chosen.length) { notice('Bitte mindestens einen Tisch auswählen.', true); return; }
        // Retain the dispatch priority of tables already in the saved selection.
        const tables = [...new Set([...(event.snapshot.tableIds || []), ...chosen])].filter(id => chosen.includes(id));
        busy = true;
        try {
            await rpc('select_result_event_tables', { p_id: eventId, p_tables: tables, p_version: event.version });
            await load();
            notice('Tischauswahl für den Displaybetrieb gespeichert.');
        } catch (error) { failure(error); }
        finally { busy = false; renderRemovalModes(); }
    };
    function absentSeeds() {
        return Array.from(removedParticipantSeeds);
    }
    function formatPlayerName(value) {
        const text=String(value ?? '').trim().replace(/\s+/g,' ');
        if(text.includes(','))return text.replace(/\s*,\s*/g,', ');
        return text.replace(/^(\S+)\s+(.+)$/,'$1, $2');
    }
    function renderParticipantGroups() {
        const participants=[...event.snapshot.participants].sort((a,b)=>a.seed-b.seed);
        $('absentParticipants').innerHTML=groups().map(group=>{
            const seeds=new Set((event.standings?.[group] || []).map(p=>Number(p.seed)));
            for(const game of event.schedule || [])if(game.stage===group){seeds.add(Number(game.seed1));seeds.add(Number(game.seed2));}
            const roster=participants.filter(p=>(roundRobin() || seeds.has(Number(p.seed))) && !removedParticipantSeeds.has(Number(p.seed)));
            return `<section class="participant-group"><h3>${roundRobin() ? 'Teilnehmer · Jeder gegen jeden' : `Gruppe ${esc(group)}`}</h3><div class="table-wrap"><table><thead><tr><th>Setz.</th><th>Name</th><th>Verein</th><th>Pass-Nr.</th><th>GD Setzliste</th><th><span class="result-sr-only">Entfernen</span></th></tr></thead><tbody>${roster.map(p=>`<tr><td>${p.seed}</td><td>${esc(formatPlayerName(p.name))}</td><td>${esc(p.club || '—')}</td><td><input type="text" maxlength="64" data-pass-seed="${p.seed}" aria-label="Passnummer ${esc(formatPlayerName(p.name))}" value="${esc(pendingPassNumbers.get(p.seed) ?? p.passNo ?? '')}"${busy ? ' disabled' : ''}><button type="button" data-save-pass="${p.seed}"${busy ? ' disabled' : ''}>Speichern</button></td><td>${esc(p.gd ?? '—')}</td><td><button type="button" class="remove-participant" data-remove-seed="${p.seed}" aria-label="${esc(formatPlayerName(p.name))} entfernen" title="Spieler entfernen"${busy ? ' disabled' : ''}>×</button></td></tr>`).join('') || '<tr><td colspan="6">Keine Spieler verbleiben in dieser Gruppe.</td></tr>'}</tbody></table></div></section>`;
        }).join('');
        $('removedParticipants').innerHTML=absentSeeds().map(seed=>`<span class="removed-participant">${esc(name(seed))} <button type="button" data-restore-seed="${seed}"${busy ? ' disabled' : ''} aria-label="${esc(name(seed))} wieder aufnehmen">Rückgängig</button></span>`).join('');
        $('removedParticipants').innerHTML+=(event.snapshot.removedParticipants || []).map(p=>`<span class="removed-participant">${esc(formatPlayerName(p.name))}${restoredParticipantIds.has(p.attendance_id) ? ' · Wiederherstellung vorgemerkt' : ''} <button type="button" data-restore-id="${esc(p.attendance_id)}"${busy ? ' disabled' : ''}>${restoredParticipantIds.has(p.attendance_id) ? 'Rückgängig' : 'Wiederherstellen'}</button></span>`).join('');
        $('attendanceChanges').hidden=removedParticipantSeeds.size===0 && !(event.snapshot.removedParticipants || []).length;
    }
    async function saveParticipantPassNumber(seed) {
        if(busy)return;
        const participant=player(seed);
        if(!participant)return;
        const passNo=String(pendingPassNumbers.get(seed) ?? participant.passNo ?? '').trim();
        busy=true;renderParticipantGroups();
        try {
            await rpc('update_result_pass_number',{p_id:eventId,p_seed:seed,p_pass_no:passNo,p_version:event.version});
            pendingPassNumbers.delete(seed);
            await load();notice('Passnummer gespeichert.');
        }catch(error){failure(error);}
        finally{busy=false;renderParticipantGroups();}
    }

    function renderRemovalModes() {
        const removed=absentSeeds().length,changed=removed+restoredParticipantIds.size,count=event.snapshot.participants.length-removed+restoredParticipantIds.size;
        const previous=$('resultMode').value || event.snapshot.selectedModeCode;
        const choices=ResultModes.forCount(count);
        $('remainingParticipants').textContent=`${count} Spieler verbleiben`+(changed && !choices.length ? ' · Für diese Teilnehmerzahl ist kein Modus verfügbar.' : '');
        const selectedMode=choices.some(m=>m.code===previous) ? previous : choices.some(m=>m.code===event.snapshot.selectedModeCode) ? event.snapshot.selectedModeCode : choices[0]?.code || '';
        $('resultMode').innerHTML=ResultModes.list().map(m=>`<option value="${m.code}"${m.code===selectedMode?' selected':''}${m.count!==count?' disabled':''}>${m.code} · ${esc(m.label)}${m.count!==count ? ` (${m.count} Teilnehmer erforderlich)` : ''}</option>`).join('');
        $('resultMode').value=selectedMode;
        $('changeModeBtn').disabled=busy || (changed>0 && !choices.length);
        $('changeModeBtn').textContent=changed ? 'Änderungen übernehmen' : 'Modus ändern';
    }
    async function applyParticipantChanges(e) {
            e.preventDefault();if(busy || !canLeave())return;
            const seeds=absentSeeds(),code=$('resultMode').value;
            if((!seeds.length && !restoredParticipantIds.size) || !ResultModes.forCount(event.snapshot.participants.length-seeds.length+restoredParticipantIds.size).some(m=>m.code===code))return;
            const names=[...seeds.map(seed=>name(seed)+' entfernen'),...(event.snapshot.removedParticipants || []).filter(p=>restoredParticipantIds.has(p.attendance_id)).map(p=>formatPlayerName(p.name)+' wiederherstellen')].join(', ');
            if(!confirm(`${names} und den Spielplan mit Modus ${code} neu bilden?`))return;
            busy=true;$('changeModeBtn').disabled=true;
            const restoring=restoredParticipantIds.size>0;
            const fn=restoring ? 'adjust_result_participants' : 'remove_result_participants';
            const args={p_id:eventId,p_seeds:seeds,p_mode:code,p_version:event.version,p_reset:false,...(restoring ? {p_restore_ids:Array.from(restoredParticipantIds)} : {})};
            try {
                try { await rpc(fn,args); }
                catch(error) {
                    if(!error.message?.includes('RESET_REQUIRED'))throw error;
                    if(!confirm('Teilnehmerliste und Modus ändern und ALLE bisherigen Ergebnisse und Live-Spielstände dieses Turniers zurücksetzen?'))return;
                    await rpc(fn,{...args,p_reset:true});
                }
                dirty=false;view=event.can_delete === true ? 'roster' : 'A';selected='';pendingReload=null;
                await load();notice('Teilnehmerliste gespeichert. Modus, Gruppen und Spielplan wurden angepasst.');
            }catch(error){failure(error);}finally{busy=false;renderRemovalModes();}
        }
    function matchOrderStorageKey() {
        return 'result_match_order:' + eventId + ':' + view;
    }
    function matchOrderFingerprint() {
        return JSON.stringify([event.snapshot.selectedModeCode,event.snapshot.participants.map(p=>[p.seed,p.name,p.passNo])]);
    }
    function orderedMatches() {
        const games=event.schedule.filter(m=>m.stage===view);
        try {
            const saved=JSON.parse(localStorage.getItem(matchOrderStorageKey()) || 'null');
            if(saved?.fingerprint!==matchOrderFingerprint() || !Array.isArray(saved.keys))return games;
            const keys=[...new Set(saved.keys)];
            return [...keys.map(key=>games.find(m=>m.key===key)).filter(Boolean),...games.filter(m=>!keys.includes(m.key))];
        } catch (_) { return games; }
    }
    function moveMatch(key,direction) {
        if(busy || ![-1,1].includes(direction))return;
        const games=orderedMatches(),index=games.findIndex(m=>m.key===key),other=index+direction;
        if(index<0 || other<0 || other>=games.length)return;
        [games[index],games[other]]=[games[other],games[index]];
        try {
            localStorage.setItem(matchOrderStorageKey(),JSON.stringify({fingerprint:matchOrderFingerprint(),keys:games.map(m=>m.key)}));
            renderMatches(false);
        } catch (_) { notice('Die Sortierung konnte auf diesem Gerät nicht gespeichert werden.',true); }
    }
    function matchPlayerLabel(match, side) {
        if(match.ready)return name(match[`seed${side}`]);
        if(event.snapshot.selectedModeCode==='T21' && match.stage==='final') {
            const positions={
                P9:['Bester Gruppenvierter','Schlechtester Gruppendritter'],
                P7:['Bester Gruppendritter','Zweitbester Gruppendritter'],
                HF1:['Bester Gruppenzweiter','Bester Gruppenerster'],
                HF2:['Zweitbester Gruppenerster','Drittbester Gruppenerster'],
                P5:['Zweitbester Gruppenzweiter','Drittbester Gruppenzweiter'],
                P3:['Verlierer Halbfinale 1','Verlierer Halbfinale 2'],
                F:['Sieger Halbfinale 1','Sieger Halbfinale 2']
            };
            return positions[match.key]?.[side-1] || 'Paarung noch offen';
        }
        return 'Paarung noch offen';
    }

    function renderMatches(updateEntry = true) {
        const games = orderedMatches();
        $('sortMatchesBtn').setAttribute('aria-pressed',String(sortingMatches));
        $('sortMatchesBtn').textContent=sortingMatches ? 'Sortieren beenden' : 'Spiele sortieren';
        if (!games.some(m => m.key === selected)) selected = games[0]?.key;
        $('matchListHeading').textContent = view === 'final' ? 'Platzierung & Finale' : roundRobin() ? 'Jeder gegen jeden' : `Gruppe ${view}`;
        $('matchList').innerHTML = games.map((m,index) => {
            const r = event.results[m.key];
            const winner = r && m.ready ? ResultScoring.winner(event.snapshot,m,r) : 0;
            const rows = [1,2].map(side => {
                const won = winner === side;
                const label = matchPlayerLabel(m, side);
                const points = !r ? '—' : winner ? (won ? 2 : 0) : 1;
                return `<span class="match-player${won ? ' winner' : ''}"><span class="match-player-name">${won ? `<strong>${esc(label)}</strong>` : esc(label)}${won ? '<span class="result-sr-only"> · Sieger</span>' : ''}${m.ready && ResultScoring.isVorgabepokal(event.snapshot) ? ` · Vorgabe ${ResultScoring.playerTarget(event.snapshot,m[`seed${side}`])}${r ? ` · ${ResultScoring.percentage(event.snapshot,m[`seed${side}`],r[`score${side}`]).toFixed(1).replace('.',',')} %` : ''}` : ''}</span><span class="match-number" aria-label="Partiepunkte">${points}</span><span class="match-number" aria-label="Bälle">${r?.[`score${side}`] ?? '—'}</span><span class="match-number" aria-label="Aufnahmen">${r?.[`innings${side}`] ?? '—'}</span><span class="match-number" aria-label="GD">${r ? gd(r[`score${side}`], r[`innings${side}`]) : '—'}</span><span class="match-number" aria-label="Höchstserie">${r?.[`high${side}`] ?? '—'}</span></span>`;
            }).join('');
            return `<div class="match-item"><button class="match" type="button" data-key="${m.key}" aria-pressed="${selected === m.key}"><span class="match-meta"><span>${event.snapshot.selectedModeCode==='T21' && m.stage==='final' ? `Runde ${m.round} · ` : ''}${esc(m.label)}</span><span class="${r ? 'saved' : ''}">${r ? 'Erfasst' : m.ready ? 'Offen' : 'Paarung offen'}</span></span><span class="match-player-head" aria-hidden="true"><span>Spieler</span><abbr title="Partiepunkte">PP</abbr><span>Bälle</span><abbr title="Aufnahmen">Aufn.</abbr><abbr title="Generaldurchschnitt">GD</abbr><abbr title="Höchstserie">HS</abbr></span>${rows}</button>${sortingMatches ? `<div class="match-order-controls"><button type="button" data-move-key="${m.key}" data-direction="-1" aria-label="${esc(m.label)} nach oben"${index===0 || busy ? ' disabled' : ''}>↑</button><button type="button" data-move-key="${m.key}" data-direction="1" aria-label="${esc(m.label)} nach unten"${index===games.length-1 || busy ? ' disabled' : ''}>↓</button></div>` : ''}</div>`;
        }).join('');
        $('matchList').querySelectorAll('[data-key]').forEach(button => button.onclick = () => {
            if (busy || !canLeave()) return;
            dirty = false;
            selected = button.dataset.key;
            renderMatches();
            const panel = $('entryPanel');
            const bounds = panel.getBoundingClientRect();
            if (bounds.top < 0 || bounds.bottom > window.innerHeight) {
                panel.scrollIntoView({
                    block: 'start',
                    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
                });
            }
        });
        $('matchList').querySelectorAll('[data-move-key]').forEach(b=>b.onclick=()=>{
            moveMatch(b.dataset.moveKey,Number(b.dataset.direction));
            $('matchList').querySelector(`[data-move-key="${b.dataset.moveKey}"][data-direction="${b.dataset.direction}"]`)?.focus();
        });
        if(updateEntry)renderEntry();
    }
    function renderEntry() {
        const match = event.schedule.find(m => m.key === selected), result = event.results[selected];
        $('entryTitle').textContent = result ? 'Ergebnis bearbeiten' : 'Ergebnis erfassen'; $('entryMeta').textContent = match.label;
        $('resultForm').hidden = !match.ready; $('notReady').hidden = match.ready;
        $('notReady').textContent = mode().kind !== 'groupFinal' && (selected === 'F' || selected === 'P3') ? 'Zuerst beide Halbfinalspiele erfassen.' : 'Zuerst alle Gruppenpartien erfassen. Bei identischen Partiepunkten, GD und HS bleiben die betroffenen Plätze geteilt.';
        $('entryMessage').textContent = ''; $('entryMessage').className = '';
        if (!match.ready) return;
        $('playerInputs').innerHTML = [1,2].map(side => {
            const p = player(match[`seed${side}`]);
            return `<div class="player-input"><div class="player-name">${esc(formatPlayerName(p.name))}${ResultScoring.isVorgabepokal(event.snapshot) ? ` · Ballvorgabe ${ResultScoring.playerTarget(event.snapshot,p.seed)}` : ''}</div><div class="fields">${[['score','Bälle',0],['innings','Aufnahmen',1],['high','HS',0]].map(([key,label,min]) => `<label for="${key}${side}">${label}<input id="${key}${side}" type="number" inputmode="numeric" min="${min}" step="1" required value="${result?.[key + side] ?? ''}" ${event.status === 'completed' ? 'disabled' : ''}></label>`).join('')}</div></div>`;
        }).join('');
        $('winnerSelect').innerHTML = '<option value="">Sieger nach Entscheid wählen</option>' + [1,2].map(side => `<option value="${side}">${esc(name(match[`seed${side}`]))}</option>`).join('');
        $('winnerSelect').value = result?.winner || '';
        $('winnerSelect').disabled = event.status === 'completed';
        $('saveBtn').disabled = event.status === 'completed';
        $('deleteBtn').hidden = !result || event.status === 'completed';
        updateWinnerSelection();
    }
    function updateWinnerSelection() {
        if ($('resultForm').hidden) return;
        const match = event.schedule.find(m => m.key === selected);
        const entered = $('score1').value !== '' && $('score2').value !== '';
        const tie = entered && ResultScoring.compare(event.snapshot,match,{score1:$('score1').value,score2:$('score2').value})===0;
        $('winnerField').hidden = match.stage !== 'final' || !tie;
        $('winnerSelect').required = !$('winnerField').hidden;
    }
    async function saveResult(result, reset = false) {
        return rpc('save_t15_result', { p_id: eventId, p_key: selected, p_result: result, p_version: event.version, p_reset_dependents: reset });
    }
    async function withDependencyConfirmation(fn) {
        try { return await fn(false); } catch (error) {
            if (!error.message?.includes('DEPENDENTS_EXIST')) throw error;
            if (!window.confirm('Diese Änderung betrifft bereits erfasste Folgepartien. Deren Ergebnisse werden gelöscht; sie bleiben im Änderungsverlauf erhalten. Fortfahren?')) return false;
            return fn(true);
        }
    }
    async function submitResult(result) {
        if (busy) return;
        busy = true; $('saveBtn').disabled = true; $('deleteBtn').disabled = true;
        $('resultForm').querySelectorAll('input,select').forEach(input => input.disabled = true);
        try {
            const saved = await withDependencyConfirmation(reset => saveResult(result, reset));
            if (saved === false) return;
            await load(); $('entryMessage').textContent = result ? 'Ergebnis gespeichert.' : 'Ergebnis gelöscht.';
        } catch (error) { failure(error, 'entryMessage'); }
        finally { busy = false; $('saveBtn').disabled = event.status === 'completed'; $('deleteBtn').disabled = false; $('resultForm').querySelectorAll('input,select').forEach(input => input.disabled = event.status === 'completed'); }
    }
    function bed(seed,scope) {
        const value=ResultStatistics.bestIndividualAverage(event.schedule,event.results,seed,scope,event.snapshot);
        return value===null ? '—' : (Math.trunc(value*1000)/1000).toFixed(3).replace('.', ',');
    }
    function statsTable(rows,scope='all') {
        return `<div class="table-wrap"><table class="standings-table"><colgroup><col class="col-rank"><col class="col-player"><col class="col-played"><col class="col-points"><col class="col-balls"><col class="col-innings"><col class="col-gd"><col class="col-bed"><col class="col-high"></colgroup><thead><tr><th>Pl.</th><th>Spieler</th><th class="number">Sp.</th><th class="number">PP</th><th class="number">Bälle</th><th class="number">Aufn.</th><th class="number">GD</th><th class="number"><abbr title="Bester Einzeldurchschnitt aus gewonnenen oder unentschiedenen Partien">BED</abbr></th><th class="number">HS</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r.rank}${r.tied ? '*' : ''}</td><td>${esc(name(r.seed))}</td><td class="number">${r.played}</td><td class="number">${r.points}</td><td class="number">${r.balls}</td><td class="number">${r.innings}</td><td class="number">${gd(r.balls,r.innings)}</td><td class="number">${bed(r.seed,scope)}</td><td class="number">${r.high}</td></tr>`).join('')}</tbody></table></div>`;
    }
    function groupRows(group) {
        const stats=event.standings[group];
        return stats.map(r=>({...r,tied:!event.archived_ranking && r.tied && r.played===stats.length-1}));
    }
    function renderStandings() {
        $('finalRoundPanel').hidden=roundRobin();
        $('finalStandingsHeading').textContent=roundRobin() ? 'Tabelle' : 'Endplatzierungen';
        if(roundRobin()) {
            $('groupStandings').innerHTML='';
            $('finalStandings').innerHTML=statsTable(groupRows('A'),'A');
            return;
        }
        $('groupStandings').innerHTML=groups().map(group=>{
            const rows=groupRows(group);
            const fullTie=rows.some(r=>r.tied) && rows.every(r=>r.played===rows.length-1);
            return `<section class="panel"><div class="panel-heading"><h2>Gruppe ${group}</h2></div>${statsTable(rows,group)}${fullTie ? '<p class="form-content muted">* Partiepunkte, GD und HS sind identisch. Diese Spieler teilen sich den Platz; die Folgepaarungen stehen noch nicht eindeutig fest.</p>' : ''}</section>`;
        }).join('');
        if(event.snapshot.selectedModeCode==='T16b') {
            const seconds=groups().map(group=>event.standings[group][1]);
            const compare=(a,b)=>b.points-a.points || Number(b.gd)-Number(a.gd) || b.high-a.high;
            seconds.sort(compare);
            const complete=groups().every(group=>event.standings[group].every(r=>r.played===2 && !r.tied));
            const rows=seconds.map(r=>({...r,rank:complete ? 1+seconds.filter(s=>compare(s,r)<0).length : '—',tied:complete && seconds.some(s=>s.seed!==r.seed && compare(s,r)===0)}));
            $('groupStandings').innerHTML+=`<section class="panel"><div class="panel-heading"><h2>Vergleich der Gruppenzweiten</h2></div>${statsTable(rows,'groups')}<p class="form-content muted">${complete ? 'Wertung: Partiepunkte, GD (3 Stellen), HS.' : 'Die Wertung steht nach Abschluss der Gruppenspiele fest.'}</p></section>`;
        }
        if(event.snapshot.selectedModeCode==='T21') {
            const complete=groups().every(group=>event.standings[group].every(r=>r.played===event.standings[group].length-1 && !r.tied));
            for(const [position,label] of [[1,'Gruppenersten'],[2,'Gruppenzweiten'],[3,'Gruppendritten'],[4,'Gruppenvierten']]) {
                const rows=ResultStatistics.positionRanking(event,position).map(r=>({...r,rank:complete ? r.rank : '—',tied:complete && r.tied}));
                $('groupStandings').innerHTML+=`<section class="panel"><div class="panel-heading"><h2>Vergleich der ${label}</h2></div>${statsTable(rows,'groups')}<p class="form-content muted">${complete ? 'Wertung: Partiepunkte, GD (3 Stellen), HS. Bei vollständigem Gleichstand bleibt die Endrunde gesperrt.' : 'Die Wertung steht nach Abschluss aller Gruppenspiele fest.'}</p></section>`;
            }
        }
        const { ranks, totals, finalTotals } = ResultStatistics.finalStandings(event);
        const finalSeeds=new Set(event.schedule.filter(m=>m.stage==='final' && m.ready).flatMap(m=>[m.seed1,m.seed2]));
        const finalRows=[...finalSeeds].map(seed=>({seed,rank:ranks.find(r=>r.seed===seed)?.rank ?? '—',...finalTotals.get(seed)}))
            .sort((a,b)=>(typeof a.rank==='number' ? a.rank : 99)-(typeof b.rank==='number' ? b.rank : 99) || a.seed-b.seed);
        $('finalRoundStandings').innerHTML=finalRows.length ? statsTable(finalRows,'final') : '<p class="form-content">Die Endrunde steht nach Abschluss der Gruppenspiele fest.</p>';
        $('finalStandings').innerHTML=ranks.length ? statsTable(ranks.map(r=>({...r,...totals.get(r.seed)}))) : '<p class="form-content">Die Endplatzierungen stehen nach den jeweiligen Final- und Platzierungsspielen fest.</p>';
    }
    function renderMembers() {
        $('membersList').innerHTML = event.members.length ? event.members.map(m=>`<div class="member-row"><span>${esc(m.email)}</span><button type="button" data-revoke="${esc(m.user_id)}">Zugang entziehen</button></div>`).join('') : '<p class="muted">Noch keine weiteren Personen zugeordnet.</p>';
        $('membersList').querySelectorAll('[data-revoke]').forEach(b=>b.onclick=async()=>{
            if(!confirm('Diesen Turnierzugang entziehen?'))return;b.disabled=true;
            try{await rpc('revoke_t15_access',{p_id:eventId,p_user:b.dataset.revoke});await load();}catch(error){failure(error,'accessMessage');b.disabled=false;}
        });
    }
    async function history() {
        if(!event?.can_manage)return;
        const {data,error}=await supabaseClient.from('result_event_history').select('id,action,created_at,before_state,after_state').eq('event_id',eventId).order('created_at',{ascending:false}).limit(100);
        if(error)throw error;
        $('historyList').innerHTML=(data||[]).map(h=>`<div class="history-row"><strong>${esc(h.action)}</strong> · ${new Date(h.created_at).toLocaleString('de-DE')}<details><summary>Gespeicherte Änderung ansehen</summary><pre>${esc(JSON.stringify({vorher:h.before_state,nachher:h.after_state},null,2))}</pre></details></div>`).join('')||'<p>Noch keine Ergebnisse geändert.</p>';
    }
    function renderReloadParticipants() {
        if(!pendingReload)return;
        pendingReload.participants.forEach((p,i)=>{p.seed=i+1;p.number=String(i+1);});
        const count=pendingReload.participants.length;
        pendingReload.selectedModeCode=T15ClubCloudReload.suggestMode(pendingReload.selectedModeCode,count);
        $('reloadMode').innerHTML=ResultModes.forCount(count).map(m=>`<option value="${m.code}"${m.code===pendingReload.selectedModeCode?' selected':''}>${m.code} · ${esc(m.label)}</option>`).join('') || '<option value="">Kein passender Modus</option>';
        $('applyClubCloudBtn').disabled=!pendingReload.selectedModeCode;
        $('clubCloudParticipants').innerHTML=`<table class="reload-players"><thead><tr><th>Setzplatz</th><th>Spieler</th><th>Verein</th><th>Pass-Nr.</th>${ResultScoring.isVorgabepokal(pendingReload) ? '<th>Ballzahl</th>' : ''}<th>Reihenfolge</th></tr></thead><tbody>`+pendingReload.participants.map((p,i)=>`<tr data-index="${i}"><td>${i+1}</td><td><input data-player-field="name" aria-label="Name Setzplatz ${i+1}" value="${esc(p.name)}" required></td><td><input data-player-field="club" aria-label="Verein Setzplatz ${i+1}" value="${esc(p.club)}"></td><td><input data-player-field="passNo" aria-label="Passnummer Setzplatz ${i+1}" value="${esc(p.passNo)}"></td>${ResultScoring.isVorgabepokal(pendingReload) ? `<td><input data-player-field="ballCount" type="number" min="1" max="1000000" step="1" required aria-label="Ballzahl Setzplatz ${i+1}" value="${esc(p.ballCount || '')}"></td>` : ''}<td><button type="button" data-roster-action="up" aria-label="Spieler nach oben"${i===0?' disabled':''}>↑</button><button type="button" data-roster-action="down" aria-label="Spieler nach unten"${i===count-1?' disabled':''}>↓</button><button type="button" data-roster-action="remove" aria-label="Spieler entfernen">Entfernen</button></td></tr>`).join('')+'</tbody></table>';
    }
    async function init() {
        const user = await requireAuth(); if (!user) return;
        const resultContext=await getResultEntryContext();
        const restricted=resultContext.result_only || resultContext.can_manage!==true;
        document.querySelectorAll('[data-full-navigation]').forEach(link=>link.hidden=restricted);
        if(restricted){$('resultsBrand').textContent='Turnierergebnisse';$('resultListTitle').textContent='Meine Turniere';document.title='Meine Turniere · Billard Studio Slim';}
        if (params.get('zugang') === '1') $('passwordSection').hidden = false;
        if (!eventId) {
            $('listView').hidden=false;
            let events;
            if(restricted)events=resultContext.events;
            else {
                const {data,error}=await supabaseClient.from('result_events').select('id,title,event_date,status,updated_at,snapshot').order('updated_at',{ascending:false});
                if(error)throw error;
                events=(data||[]).map(e=>({...e,mode:e.snapshot.selectedModeCode,location:e.snapshot.locationName}));
            }
            $('eventList').innerHTML=events.map(e=>`<a class="event-link" href="turnier_ergebnisse.html?turnier=${encodeURIComponent(e.id)}"><strong>${esc(e.title)}</strong><span>${esc(e.event_date)} · ${esc(e.mode)}${e.location ? ` · ${esc(e.location)}` : ''} · ${e.status==='completed'?'Abgeschlossen':'Erfassung offen'}</span></a>`).join('')||'<p>Für dein Konto ist noch kein Turnier freigegeben.</p>';
            return;
        }
        await load();
        const requestedMatch=event.schedule.find(m=>m.key===params.get('partie'));
        if(requestedMatch){view=requestedMatch.stage;selected=requestedMatch.key;render();}
        $('eventView').hidden=false;
        $('sortMatchesBtn').onclick=()=>{
            if(busy)return;
            sortingMatches=!sortingMatches;renderMatches(false);
        };
        $('absentParticipants').oninput=e=>{
            const seed=Number(e.target.dataset.passSeed);
            if(busy || !player(seed))return;
            if(e.target.value.trim()===String(player(seed).passNo || ''))pendingPassNumbers.delete(seed);
            else pendingPassNumbers.set(seed,e.target.value);
        };
        $('absentParticipants').onclick=e=>{
            const save=e.target.closest('[data-save-pass]');
            if(save){saveParticipantPassNumber(Number(save.dataset.savePass));return;}

            const button=e.target.closest('[data-remove-seed]');if(!button || busy)return;
            removedParticipantSeeds.add(Number(button.dataset.removeSeed));
            renderParticipantGroups();renderRemovalModes();
        };
        $('removedParticipants').onclick=e=>{
            const button=e.target.closest('[data-restore-seed], [data-restore-id]');if(!button || busy)return;
            if(button.dataset.restoreId) {
                const id=button.dataset.restoreId;
                if(!(event.snapshot.removedParticipants || []).some(p=>p.attendance_id===id))return;
                if(restoredParticipantIds.has(id))restoredParticipantIds.delete(id);else restoredParticipantIds.add(id);
            } else removedParticipantSeeds.delete(Number(button.dataset.restoreSeed));
            renderParticipantGroups();renderRemovalModes();
        };
        $('modeForm').onsubmit=async e=>{
            if(absentSeeds().length || restoredParticipantIds.size)return applyParticipantChanges(e);
            e.preventDefault();if(busy || !canLeave())return;
            const code=$('resultMode').value;
            if(code===event.snapshot.selectedModeCode)return;
            busy=true;$('changeModeBtn').disabled=true;
            const args={p_id:eventId,p_mode:code,p_version:event.version,p_reset:false};
            try {
                try { await rpc('change_result_mode',args); }
                catch(error) {
                    if(!error.message?.includes('RESET_REQUIRED'))throw error;
                    if(!confirm('Modus ändern und alle bisherigen Ergebnisse und Live-Spielstände dieses Turniers zurücksetzen?'))return;
                    await rpc('change_result_mode',{...args,p_reset:true});
                }
                dirty=false;view='A';await load();notice('Modus geändert. Gruppen und Spielplan wurden neu gebildet.');
            }catch(error){failure(error);}finally{busy=false;$('changeModeBtn').disabled=false;}
        };
        document.querySelectorAll('[data-view]').forEach(b=>b.onclick=async()=>{
            if(busy||!canLeave()||(!event.can_manage && ['history','access'].includes(b.dataset.view)))return;dirty=false;view=b.dataset.view;render();if(view==='history'){try{await history();}catch(error){failure(error);}}
        });
        $('resultForm').oninput=()=>{dirty=true;updateWinnerSelection();};
        $('resultForm').onsubmit=e=>{e.preventDefault();const result={};for(const side of [1,2])for(const field of ['score','innings','high'])result[field+side]=Number($(field+side).value);if(!$('winnerField').hidden)result.winner=Number($('winnerSelect').value);submitResult(result);};
        $('deleteBtn').onclick=()=>{if(confirm('Dieses Ergebnis löschen?'))submitResult(null);};
        $('reloadClubCloudBtn').onclick=async()=>{
            if(busy || !event.can_reload || !canLeave())return;
            busy=true;$('reloadClubCloudBtn').disabled=true;
            try{
                pendingReload=null;$('clubCloudPreview').hidden=true;
                const saved=await rpc('get_t15_result_event',{p_id:eventId});
                if(!saved.can_reload)throw new Error('Turnierdaten können nur vor der ersten Ergebniserfassung neu geladen werden.');
                notice('Aktuelle ClubCloud-Daten werden geladen …');
                const {data,error}=await supabaseClient.functions.invoke('get-nbv-tournament-invitation',{body:{sourceUrl:saved.source_url,disciplineId:saved.snapshot.disciplineId || '',disciplineLabel:saved.snapshot.discipline || '',rankingSeason:saved.snapshot.rankingSeason || ''}});
                if(error)throw error;
                if(data?.error)throw new Error(data.error);
                const response=await fetch('data/player-pass-numbers.json',{cache:'no-cache'});
                if(!response.ok)throw new Error('Die Passnummernliste konnte nicht geladen werden. Bitte erneut versuchen.');
                pendingReload=T15ClubCloudReload.prepare(saved,data?.invitation,await response.json());reloadVersion=saved.version;
                $('clubCloudMeta').textContent=[pendingReload.title,pendingReload.date,pendingReload.startTime,pendingReload.locationName,pendingReload.discipline].filter(Boolean).join(' · ');
                renderReloadParticipants();
                $('reloadTarget').type=ResultScoring.isVorgabepokal(pendingReload) ? 'text' : 'number';
                $('reloadTarget').value=pendingReload.playingTargetPoints;$('reloadInnings').value=pendingReload.playingTargetInnings;
                $('clubCloudPreview').hidden=false;notice('ClubCloud-Daten geladen. Bitte Teilnehmer, Modus und Spielziel prüfen und übernehmen.');
            }catch(error){failure(error);}finally{busy=false;$('reloadClubCloudBtn').disabled=false;}
        };
        $('clubCloudParticipants').oninput=e=>{
            const field=e.target.dataset.playerField,index=Number(e.target.closest('[data-index]')?.dataset.index);
            if(pendingReload && ['name','club','passNo','ballCount'].includes(field) && pendingReload.participants[index])pendingReload.participants[index][field]=e.target.value;
        };
        $('clubCloudParticipants').onclick=e=>{
            const button=e.target.closest('[data-roster-action]');if(!button || busy || !pendingReload)return;
            const index=Number(button.closest('[data-index]').dataset.index),players=pendingReload.participants;
            if(button.dataset.rosterAction==='remove')players.splice(index,1);
            else { const other=index+(button.dataset.rosterAction==='up'?-1:1);if(other>=0 && other<players.length)[players[index],players[other]]=[players[other],players[index]]; }
            renderReloadParticipants();
        };
        $('addReloadPlayerBtn').onclick=()=>{if(busy || !pendingReload)return;pendingReload.participants.push({name:'',club:'',passNo:''});renderReloadParticipants();};
        $('reloadMode').onchange=()=>{if(pendingReload)pendingReload.selectedModeCode=$('reloadMode').value;};
        $('cancelClubCloudBtn').onclick=()=>{pendingReload=null;$('clubCloudPreview').hidden=true;notice();};
        $('clubCloudForm').onsubmit=async e=>{
            e.preventDefault();if(busy || !pendingReload)return;
            if(!canLeave())return;
            busy=true;$('applyClubCloudBtn').disabled=true;
            try{
                const invitation={...pendingReload,participants:pendingReload.participants.map(p=>({...p})),selectedModeCode:$('reloadMode').value,playingTargetPoints:$('reloadTarget').value,playingTargetInnings:$('reloadInnings').value};
                await rpc('refresh_t15_event_data',{p_id:eventId,p_invitation:invitation,p_version:reloadVersion});
                pendingReload=null;$('clubCloudPreview').hidden=true;
                view='A';dirty=false;await load();notice('Aktuelle Turnierdaten übernommen. Die versendete Einladung bleibt unverändert.');
            }catch(error){failure(error);}finally{busy=false;$('applyClubCloudBtn').disabled=false;}
        };
        $('exportCsvBtn').onclick=async()=>{
            if(busy || !event?.can_manage)return;
            busy=true;$('exportCsvBtn').disabled=true;
            try{
                const saved=await rpc('get_t15_result_event',{p_id:eventId});
                if(!saved.can_manage)throw new Error('Nur die Turnierleitung darf CSV exportieren.');
                const csv=T15CsvExport.build(saved);
                const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
                const link=document.createElement('a');
                link.href=url;
                link.download=`${(saved.title || 'Turnier').replace(/[^a-zA-Z0-9äöüÄÖÜß_-]+/g,'_')}_Ergebnisse.csv`;
                document.body.appendChild(link);link.click();link.remove();
                setTimeout(()=>URL.revokeObjectURL(url),1000);
                notice(`CSV mit ${Object.keys(saved.results).length} gespeicherten Partien exportiert.${dirty ? ' Deine ungespeicherte Eingabe ist nicht enthalten.' : ''}`);
            }catch(error){failure(error);}finally{busy=false;$('exportCsvBtn').disabled=false;}
        };
        $('deleteTournamentBtn').onclick=async()=>{
            if(busy || event.can_delete!==true)return;
            const confirmation=window.prompt(`Turnier „${event.title}“ endgültig löschen? Alle Ergebnisse, Turnierzugänge und Verlaufseinträge werden gelöscht. Der Einladungsentwurf bleibt erhalten.

Zur Bestätigung bitte den vollständigen Turniernamen eingeben:`);
            if(confirmation===null)return;
            if(confirmation!==event.title){notice('Der Turniername stimmt nicht überein. Das Turnier wurde nicht gelöscht.',true);return;}
            busy=true;$('deleteTournamentBtn').disabled=true;
            try {
                await rpc('delete_result_tournament',{p_id:eventId,p_version:event.version,p_confirmation:confirmation});
                dirty=false;window.location.replace('turnier_ergebnisse.html');
            }catch(error){failure(error);}finally{busy=false;$('deleteTournamentBtn').disabled=false;}
        };
        $('completeBtn').onclick=async()=>{
            if(busy||!canLeave()||!confirm(event.status==='open'?'Turnier mit allen Ergebnissen abschließen?':'Turnier für Korrekturen wieder öffnen?'))return;busy=true;
            try{await rpc('set_t15_status',{p_id:eventId,p_status:event.status==='open'?'completed':'open',p_version:event.version});await load();notice('Turnierstatus gespeichert.');}catch(error){failure(error);}finally{busy=false;}
        };
        $('accessForm').onsubmit=async e=>{
            e.preventDefault();if(busy)return;busy=true;$('grantBtn').disabled=true;
            try{
                const email=$('accessEmail').value.trim();
                const existing=await rpc('grant_t15_access',{p_id:eventId,p_email:email});
                if(!existing){
                    if(!$('inviteNewUser').checked)throw new Error('Für diese E-Mail ist noch kein Konto vorhanden. Zum Anlegen und Versenden einer Zugangseinladung bitte die Option aktivieren.');
                    const {data,error}=await supabaseClient.functions.invoke('tournament-result-access',{body:{eventId,email}});
                    if(error||!data?.ok)throw new Error(data?.error||error?.message||'Zugangseinladung fehlgeschlagen.');
                    $('accessMessage').textContent='Persönliche Zugangseinladung versendet.';
                }else $('accessMessage').textContent='Zugang erteilt. Die Person kann ihren bestehenden Login verwenden.';
                $('accessMessage').classList.remove('error');$('accessEmail').value='';await load();
            }catch(error){failure(error,'accessMessage');}finally{busy=false;$('grantBtn').disabled=false;}
        };
        $('copyLinkBtn').onclick=async()=>{try{await navigator.clipboard.writeText(`${location.origin}${location.pathname}?turnier=${encodeURIComponent(eventId)}`);$('accessMessage').textContent='Link kopiert.';}catch(error){failure(new Error('Link konnte nicht kopiert werden. Bitte die Adresse aus dem Browser kopieren.'),'accessMessage');}};
        window.addEventListener('beforeunload',e=>{if(dirty || pendingPassNumbers.size){e.preventDefault();e.returnValue='';}});
    }
    $('passwordForm').onsubmit=async e=>{
        e.preventDefault();const password=$('newPassword').value;
        if(password!==$('confirmPassword').value){notice('Die beiden Passwörter stimmen nicht überein.',true);return;}
        try{const {error}=await supabaseClient.auth.updateUser({password});if(error)throw error;$('passwordSection').hidden=true;params.delete('zugang');window.history.replaceState(null,'',`${location.pathname}?${params}`);notice('Persönliches Passwort gespeichert.');}catch(error){failure(error);}
    };
    $('logoutBtn').onclick = async () => { if (!busy && canLeave()) await signOutAndRedirect(); };
    init().catch(error=>{failure(error);$('eventView').hidden=true;});
})();
