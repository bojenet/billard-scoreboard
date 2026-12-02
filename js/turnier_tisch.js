/* Isolated table scoring: tournament or free play. Original app matches are untouched. */
(async () => {
    'use strict';
    const table = new URLSearchParams(location.search).get('tisch');
    const validTables = ['tb01', 'tb02', 'tb03', 'tb04', 'mb01', 'mb02'];
    const el = id => document.getElementById(id);
    const text = (id, value) => { el(id).textContent = value; };
    let device, event, reading = false, writing = false, connected = false, generation = 0, readyAt = 0, transitionTimer;
    let endscreen = null, endscreenUntil = 0;
    const warmupStorage = 'tournament-warmup-' + table;
    let warmup = null;
    try { warmup = JSON.parse(sessionStorage.getItem(warmupStorage)); } catch (_) {}
    const overlay = document.createElement('div');
    overlay.id = 'table-warmup';overlay.hidden = true;
    const warmupCard = document.createElement('div');
    const warmupLabel = document.createElement('div');warmupLabel.textContent = 'Einspielzeit';
    const warmupPlayer = document.createElement('strong');
    const warmupTime = document.createElement('div');warmupTime.className = 'warmup-countdown';
    const warmupActions = document.createElement('div');warmupActions.className = 'warmup-actions';
    const warmupStart = document.createElement('button');warmupStart.type = 'button';warmupStart.textContent = 'Start';
    const warmupEnd = document.createElement('button');warmupEnd.type = 'button';warmupEnd.textContent = 'Beenden';
    const warmupError = document.createElement('p');
    warmupError.setAttribute('role', 'status');
    const syncWarmup = deadline => rpc('tournament_sync_warmup', {
        p_table: table, p_event: device.event_id, p_key: device.assignment.key,
        p_deadline: deadline ? new Date(deadline).toISOString() : null
    });
    warmupStart.onclick = async () => {
        if (!warmup?.key || warmup.deadline || !connected || device.paused || writing) return;
        const deadline = Date.now() + 300000;
        writing = true;
        try {
            await syncWarmup(deadline);
        } catch (error) {
            warmupError.textContent = error.message;
            return;
        } finally { writing = false; }
        warmup.side ??= 1;
        warmupError.textContent = '';
        warmup.deadline = deadline;storeWarmup();updateWarmup();
    };
    warmupEnd.onclick = async () => {
        if (!warmup?.key || writing) return;
        if (warmup.deadline) {
            writing = true;
            try {
                await syncWarmup(null);
            } catch (error) {
                warmupError.textContent = error.message;
                return;
            } finally { writing = false; }
        }
        warmupError.textContent = '';
        finishWarmup();
    };
    warmupActions.append(warmupStart, warmupEnd);
    warmupCard.append(warmupLabel, warmupPlayer, warmupTime, warmupActions, warmupError);overlay.appendChild(warmupCard);document.body.appendChild(overlay);
    function storeWarmup() {
        try { if (warmup) sessionStorage.setItem(warmupStorage, JSON.stringify(warmup));else sessionStorage.removeItem(warmupStorage); } catch (_) {}
    }
    function finishWarmup() {
        if (warmup.side === 1) warmup = { key: warmup.key, side: 2, deadline: null };
        else warmup = { key: warmup.key, side: 0 };
        storeWarmup();render();
    }
    function updateWarmup() {
        overlay.hidden = true;
        if (!warmup || endscreen) return;
        if (!device?.event_id || event?.status === 'completed') { warmup = null;storeWarmup();return; }
        const key = device.event_id + ':' + device.assignment?.key;
        if (!device.assignment) return;
        if (!warmup.key) { warmup = { key, side: null, deadline: null };storeWarmup(); }
        if (warmup.key !== key) { warmup = null;storeWarmup();return; }
        if (warmup.side === 0) return;
        if (warmup.deadline && Date.now() >= warmup.deadline) { finishWarmup();return; }
        const side = warmup.side;
        const upcoming = side == null;
        const assignment = device.assignment;
        overlay.classList.toggle('next-match', upcoming);
        warmupLabel.textContent = upcoming ? 'Nächste Partie · ' + (assignment.roundLabel || assignment.label) : 'Einspielzeit';
        warmupStart.textContent = upcoming ? 'Einspielzeit starten' : 'Start';
        warmupStart.disabled = !connected || device.paused;
        warmupEnd.hidden = upcoming;
        warmupTime.hidden = upcoming;
        const remaining = warmup.deadline ? Math.ceil((warmup.deadline - Date.now()) / 1000) : 300;
        warmupStart.hidden = !!warmup.deadline;
        warmupPlayer.textContent = upcoming ? [playerName(1), '-', playerName(2)].join('\n') : playerName(side);
        warmupTime.textContent = Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
        overlay.hidden = false;
        for (const button of document.querySelectorAll('#table-input button')) button.disabled = true;
    }
    const nextButton = document.createElement('button');
    nextButton.id = 'input-next';nextButton.className = 'input-primary';nextButton.textContent = 'Weiter';nextButton.hidden = true;
    el('endActions').appendChild(nextButton);
    nextButton.onclick = () => { endscreen = null;warmup = null;storeWarmup();render(); };
    const rpc = async (name, args) => {
        const { data, error } = await supabaseClient.rpc(name, args);
        if (error) throw error;
        return data;
    };
    function wait(message, title = '') {
        el('waiting').hidden = false;
        text('message', message);text('waiting-title', title);
        el('table-input').hidden = true;
    }
    if (!validTables.includes(table)) { wait('Ungültiger Tisch. Erlaubt: ' + validTables.join(', ')); return; }
    text('table-name', table.toUpperCase());text('gameTime', table.toUpperCase());
    if (!await requireAdmin()) return;
    const playerName = side => device?.event_id ? device.assignment?.snapshot.participants.find(p => Number(p.seed) === Number(device.assignment['seed' + (device.live_state?.swapped ? 3 - side : side)]))?.name || 'Spieler' : side === 1 ? 'Weiß' : 'Gelb';
    function adopt(next, nextEvent, previousEvent = nextEvent) {
        const previousKey = device?.assignment?.key;
        const completed = previousKey && previousEvent?.results?.[previousKey];
        const result = next.assignment && nextEvent?.results?.[next.assignment.key];
        const changed = next.assignment?.key !== previousKey || next.event_id !== device?.event_id || next.mode_version !== device?.mode_version;
        const previousAssignment = next.completion?.event_id === next.event_id && next.completion.assignment;
        const roundEnds = previousAssignment ? Date.parse(next.completion.ended_at) + 60000 : 0;
        if (roundEnds > Date.now() && nextEvent?.results?.[previousAssignment.key]) {
            endscreen = { device: { ...next, assignment: previousAssignment }, event: nextEvent };
            endscreenUntil = roundEnds;
        }
        if (result) {
            if (endscreen?.device.assignment?.key !== next.assignment.key || endscreen.device.event_id !== next.event_id) {
                endscreenUntil = Date.now() + 5000;
            }
            endscreen = { device: next, event: nextEvent };
        } else if (next.assignment && changed && (device || warmup || previousAssignment)) {
            if (completed && !endscreen) {
                endscreen = { device, event: previousEvent };
                endscreenUntil = roundEnds || Date.now() + 60000;
            }
            const key = next.event_id + ':' + next.assignment.key;
            if (warmup?.key !== key && next.live_version === 0) {
                warmup = { key, side: null, deadline: null };
                storeWarmup();
            }
        } else if (!next.assignment && completed && (!next.event_id || !roundEnds)) {
            endscreen = { device, event: previousEvent };
        }
        if (changed) {
            el('input-winner').value = '0';text('input-error', '');clearTimeout(transitionTimer);
            readyAt = device && (next.assignment || !next.event_id) ? Date.now() + 3000 : 0;
            if (readyAt) transitionTimer = setTimeout(() => { if (connected) render(); }, 3100);
        }
        device = next;event = nextEvent;connected = true;
    }
    function renderEndscreen() {
        const a = endscreen.device.assignment, r = endscreen.event.results[a.key];
        const name = side => a.snapshot.participants.find(p => Number(p.seed) === Number(a['seed' + side]))?.name || 'Spieler';
        const winner = ResultScoring.winner(endscreen.event.snapshot,a,r);
        text('winnerText', winner ? name(winner) + ' gewinnt' : 'Unentschieden');
        for (const side of [1, 2]) {
            const innings = Number(r['innings' + side] || 0), score = Number(r['score' + side] || 0);
            text('endName' + side, name(side));text('endDisc' + side, a.snapshot.discipline || '');
            text('endScore' + side, score);text('endInnings' + side, innings);
            text('endAvg' + side, innings ? (score / innings).toFixed(3).replace('.', ',') : '0,000');
            text('endHs' + side, r['high' + side] || 0);
        }
    }
    function endscreenElapsed() {
        return endscreen && device.event_id &&
            device.assignment?.key !== endscreen.device.assignment.key &&
            Date.now() >= endscreenUntil;
    }
    function render() {
        if (endscreenElapsed()) endscreen = null;
        el('endScreen').style.display = endscreen ? 'flex' : 'none';
        if (!endscreen) { nextButton.hidden = true;renderBoard();updateWarmup();return; }
        overlay.hidden = true;
        const currentDevice = device, currentEvent = event;
        try {
            device = endscreen.device;event = endscreen.event;renderBoard();renderEndscreen();
            text('input-active', 'Partie beendet · Ergebnis gespeichert');
            for (const button of document.querySelectorAll('#table-input button')) button.disabled = true;
            nextButton.hidden = !!currentDevice.event_id;nextButton.disabled = false;
        } finally { device = currentDevice;event = currentEvent; }
    }
    function renderBoard() {
        const a = device?.assignment, free = !!device && !device.event_id;
        document.body.classList.toggle('free-play', free);
        el('input-reset').hidden = !free;
        if (!free && !a) {
            if (device?.paused) wait('Turnier pausiert');
            else wait('', 'Warte auf die nächste Partie');
            return;
        }
        const snapshot = free ? {} : a.snapshot, result = free ? null : event.results?.[a.key];
        const s = (free ? device.free_state : result ? { ...result, ...Object.fromEntries(['score','innings','high'].flatMap(k => [1,2].map(side => [k + side, result[k + (device.live_state?.swapped ? 3 - side : side)]]))) } : device.live_state) || {};
        el('input-swap').hidden = free || !!s.started || !!result || !!s.saved || !!s.done || !!s.score1 || !!s.score2 || !!s.innings1 || !!s.innings2;
        el('input-swap').disabled = writing || !connected || device.paused || (warmup && warmup.side !== 0) || Date.now() < readyAt;
        const target = side => free ? Infinity : ResultScoring.playerTarget(snapshot,a['seed'+(device.live_state?.swapped ? 3-side : side)]);
        const saved = !free && (!!result || !!s.saved), done = !free && !!s.done, active = Number(s.active || 1);
        const changing = Date.now() < readyAt;
        const disabled = changing || writing || !connected || device.paused || saved || (!free && event.status === 'completed');
        for (const side of [1, 2]) {
            text('player' + side + 'Name', free ? '' : playerName(side));text('player' + side + 'Info', free ? '' : 'Ziel ' + target(side));
            text('score' + side, s['score' + side] ?? 0);
            el('score' + side).style.setProperty('--score-digits', Math.max(2, String(s['score' + side] ?? 0).length));
            const innings = Number(s['innings' + side] ?? 0), score = Number(s['score' + side] ?? 0);
            text('inn' + side + 'Display', innings);
            text('hs' + side, Math.max(Number(s['high' + side] || 0), Number(s['series' + side] || 0)));
            text('avg' + side, innings ? (score / innings).toFixed(3).replace('.', ',') : '0,000');
            text('discipline' + side + 'Big', snapshot.discipline || '');
            el('p' + side).className = 'player ' + (active === side && !saved ? 'active-' : 'inactive-') + (side === 1 ? 'white' : 'yellow');
        }
        text('totalInnings', saved || done ? Math.max(Number(s.innings1 || 0), Number(s.innings2 || 0)) : Number(s.innings2 || 0) + 1);
        text('currentSeries', !saved && !done && Number(s['series' + active] || 0) ? '+' + s['series' + active] : '');
        text('disciplineInfo', free ? '' : 'Max. ' + snapshot.playingTargetInnings + ' Aufnahmen');
        document.querySelector('.game-label').textContent = free ? 'FREIES SPIEL' : 'TURNIER';
        const reply = !free && !saved && !done && active === 2 && (Number(s.score1 || 0) >= target(1) || Number(s.innings1 || 0) >= Number(snapshot.playingTargetInnings));
        el('nachstossLabel').style.display = reply ? 'block' : 'none';
        text('input-active', changing ? (free ? 'Freies Spiel · Gleich geht es weiter' : 'Nächste Partie · Gleich geht es weiter') : device.paused ? 'Turnier pausiert' : saved ? 'Ergebnis gespeichert · Korrekturen über die Turnierleitung' : done ? 'Partie beendet' : playerName(active) + ' am Spiel' + (reply ? ' · Nachstoß' : ''));
        const remaining = free ? Infinity : target(active) - Number(s['score' + active] || 0);
        for (const button of document.querySelectorAll('[data-points]')) {
            const delta = Number(button.dataset.points);
            button.disabled = disabled || done || delta > remaining || (delta < 0 && Number(s['series' + active] || 0) < -delta);
        }
        el('input-turn').disabled = disabled || done;text('input-turn', 'Wechsel');
        el('input-undo').disabled = disabled || !(free ? device.free_can_undo : device.can_undo);
        el('input-reset').disabled = disabled;
        el('input-completion').hidden = saved || !done;
        const tied = !free && a?.stage === 'final' && ResultScoring.compare(snapshot,{...a,seed1:a['seed'+(device.live_state?.swapped?2:1)],seed2:a['seed'+(device.live_state?.swapped?1:2)]},{score1:s.score1 || 0,score2:s.score2 || 0})===0;
        text('input-completion-message', tied ? 'Gleichstand – Sieger nach Entscheid auswählen.' : 'Ergebnis wird automatisch gespeichert.');
        el('input-winner-label').hidden = !(done && tied);
        el('input-winner').disabled = disabled;
        el('input-finish').disabled = disabled;
        document.title = table.toUpperCase() + ' · ' + (free ? 'Freies Spiel' : a.title);
        el('waiting').hidden = true;el('table-input').hidden = false;
    }
    async function refresh() {
        if (reading || writing) return;
        reading = true;const revision = generation;
        try {
            const next = await rpc('tournament_operation', { p_action: 'heartbeat', p_table: table });
            const nextEvent = next.event_id ? await rpc('get_t15_result_event', { p_id: next.event_id }) : null;
            if (revision !== generation) return;
            const previousEvent = device?.event_id && device.event_id !== next.event_id ? await rpc('get_t15_result_event', { p_id: device.event_id }) : nextEvent;
            adopt(next, nextEvent, previousEvent);
            if (next.assignment && warmup?.key === next.event_id + ':' + next.assignment.key &&
                warmup.deadline > Date.now() && !(Date.parse(next.warmup_until) > Date.now())) {
                try { await syncWarmup(warmup.deadline); }
                catch (error) { warmupError.textContent = error.message; }
            }
            render();
        } catch (error) {
            if (revision === generation) { connected = false;wait('Verbindung unterbrochen · erneuter Versuch …', error.message); }
        } finally { reading = false; }
    }
    async function input(action, value = 0) {
        if (endscreen || (warmup && warmup.side !== 0) || writing || Date.now() < readyAt || !connected || !device || (device.event_id && (!device.assignment || device.paused))) return;
        const free = !device.event_id;
        if (action === 'reset' && (!free || !confirm('Neues freies Spiel? Punkte und Aufnahmen dieses Tisches zurücksetzen.'))) return;
        writing = true;generation++;text('input-error', '');render();
        try {
            const next = free ? await rpc('table_free_input', { p_table: table, p_version: device.free_version || 0, p_mode_version: device.mode_version, p_action: action, p_value: value }) : await rpc('tournament_table_input', { p_table: table, p_event: device.event_id, p_key: device.assignment.key, p_version: device.live_version || 0, p_action: action, p_value: value });
            const changed = next.assignment?.key !== device.assignment?.key || next.event_id !== device.event_id;
            const nextEvent = next.event_id ? (changed || next.live_state?.saved || action === 'finish' ? await rpc('get_t15_result_event', { p_id: next.event_id }) : event) : null;
            const previousEvent = device.event_id && device.event_id !== next.event_id ? await rpc('get_t15_result_event', { p_id: device.event_id }) : nextEvent;
            adopt(next, nextEvent, previousEvent);
        } catch (error) {
            connected = false;
            text('input-error', error.message + ' · Der aktuelle Stand wird neu geladen.');
        } finally { writing = false;render();if (!connected) await refresh(); }
    }
    for (const button of document.querySelectorAll('[data-points]')) button.onclick = () => input('points', Number(button.dataset.points));
    el('input-swap').onclick = () => input('swap');
    el('input-turn').onclick = () => input('turn');el('input-undo').onclick = () => input('undo');
    el('input-reset').onclick = () => input('reset');
    el('input-finish').onclick = () => input('finish', Number(el('input-winner').value));
    await refresh();setInterval(refresh, 3000);setInterval(() => {
        if (endscreenElapsed()) render();
        else updateWarmup();
    }, 250);
})();
