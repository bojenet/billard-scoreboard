const DISCIPLINES = [
            "Freie Partie",
            "Freie Partie 2x",
            "Cadre 35/2",
            "Cadre 52/2",
            "Cadre 47/2",
            "Cadre 47/1",
            "Cadre 71/2",
            "Einband",
            "Dreiband",
            "Birilli"
        ];
        const TABLE_LABELS = { tisch1: "MB1", tisch2: "MB2", mb3: "MB3", mb4: "MB4", tb1: "TB1", tb2: "TB2", tb3: "TB3", tb4: "TB4" };
        const TABLE_IDS = Object.keys(TABLE_LABELS);
        const MATCH_PAGE = window.location.pathname.endsWith("/match_setup.html");
        const APP_PATH = MATCH_PAGE ? "/match_setup.html" : "/scoreboard_app.html";
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{12}$/i;
        let currentUserId = "";
        let isAdmin = false;
        let players = [];
        let matchId = new URLSearchParams(window.location.search).get("match") || "";
        let matchData = null;
        let channel = null;
        let pollId = null;
        let history = [];
        let resultEmailSending = false;
        let finishedAtIso = "";
        let scoreboardAppInitialized = false;
        let canUseAllScoreboardPlayers = false;
        let warmupController = null;
        let advancedSetup = false;

        function setAdvancedSetup(enabled) {
            advancedSetup = Boolean(enabled);
            document.getElementById("advancedSetup").classList.toggle("hidden", !advancedSetup);
            document.getElementById("loadLastSettingsBtn").classList.toggle("hidden", !advancedSetup);
            const button = document.getElementById("advancedSetupBtn");
            button.setAttribute("aria-expanded", String(advancedSetup));
            button.textContent = advancedSetup ? "Einfach" : "Erweitert";
            document.getElementById("setupModeHint").textContent = advancedSetup ? "Spieler, Disziplinen und Spielziele festlegen." : "Tisch wählen und ohne Spielerdaten starten.";
            document.getElementById("startBtn").textContent = advancedSetup ? "Match starten" : "Scoreboard starten";
        }

        function getScoreboardDeviceId() {
            const storageKey = "scoreboard_app_device_id";
            let deviceId = localStorage.getItem(storageKey) || "";
            if (!/^[0-9a-f-]{36}$/i.test(deviceId)) {
                deviceId = typeof crypto.randomUUID === "function"
                    ? crypto.randomUUID()
                    : "10000000-1000-4000-8000-" + String(Date.now()).padStart(12, "0").slice(-12);
                localStorage.setItem(storageKey, deviceId);
            }
            return deviceId;
        }

        function getScoreboardDeviceName() {
            const input = document.getElementById("scoreboardDeviceName");
            const name = String(input?.value || localStorage.getItem("scoreboard_app_device_name") || "").trim().slice(0, 100);
            if (name) localStorage.setItem("scoreboard_app_device_name", name);
            return name;
        }

        function setScoreboardPinMessage(text, type) {
            const element = document.getElementById("scoreboardPinMessage");
            if (!element) return;
            element.textContent = text || "";
            element.className = "message " + (type || "");
        }

        function showScoreboardPinGate() {
            document.getElementById("scoreboardLoading")?.classList.add("hidden");
            document.getElementById("scoreboardPinGate")?.classList.remove("hidden");
            document.getElementById("scoreboardApp")?.classList.add("hidden");
            const nameInput = document.getElementById("scoreboardDeviceName");
            if (nameInput && !nameInput.value) nameInput.value = localStorage.getItem("scoreboard_app_device_name") || "";
            setTimeout(() => (nameInput?.value ? document.getElementById("scoreboardPinInput") : nameInput)?.focus(), 0);
        }

        function showScoreboardApp() {
            document.getElementById("scoreboardLoading")?.classList.add("hidden");
            document.getElementById("scoreboardPinGate")?.classList.add("hidden");
            document.getElementById("scoreboardApp")?.classList.remove("hidden");
        }

        async function invokeScoreboardAuth(body) {
            const { data, error } = await supabaseClient.functions.invoke("scoreboard-app-auth", { body });
            if (error) {
                let message = error.message || "Anmeldung fehlgeschlagen.";
                try {
                    const responseBody = await error.context?.json?.();
                    message = responseBody?.message || message;
                } catch (_) {
                    // Nicht jede Fehlermeldung enthält einen JSON-Body.
                }
                throw new Error(message);
            }
            if (data?.error) throw new Error(data.message || data.error);
            return data || {};
        }

        async function loginWithScoreboardPin() {
            const input = document.getElementById("scoreboardPinInput");
            const button = document.getElementById("scoreboardPinButton");
            const deviceName = getScoreboardDeviceName();
            const pin = String(input?.value || "").replace(/\D/g, "").slice(0, 6);
            if (input) input.value = pin;
            if (!deviceName) {
                setScoreboardPinMessage("Bitte einen Namen eingeben.", "error");
                return;
            }
            if (!/^\d{6}$/.test(pin)) {
                setScoreboardPinMessage("Bitte alle sechs Ziffern eingeben.", "error");
                return;
            }
            if (button) button.disabled = true;
            setScoreboardPinMessage("PIN wird geprüft...", "");
            try {
                const result = await invokeScoreboardAuth({
                    action: "login",
                    pin,
                    deviceId: getScoreboardDeviceId(),
                    deviceName
                });
                const { data, error } = await supabaseClient.auth.verifyOtp({
                    token_hash: result.tokenHash,
                    type: "magiclink"
                });
                if (error || !data?.user) throw error || new Error("Sitzung konnte nicht gestartet werden.");
                if (input) input.value = "";
                await initializeScoreboardApp(data.user);
            } catch (error) {
                setScoreboardPinMessage(String(error?.message || error || "Anmeldung fehlgeschlagen."), "error");
            } finally {
                if (button) button.disabled = false;
            }
        }

        async function registerScoreboardDevice() {
            try {
                await invokeScoreboardAuth({
                    action: "heartbeat",
                    deviceId: getScoreboardDeviceId(),
                    deviceName: getScoreboardDeviceName()
                });
            } catch (_) {
                // Persönliche Sitzungen werden nicht als Scoreboard-Geräte erfasst.
            }
        }

        async function logoutScoreboardApp() {
            warmupController?.destroy();
            warmupController = null;
            try {
                await invokeScoreboardAuth({
                    action: "logout",
                    deviceId: getScoreboardDeviceId()
                });
            } catch (_) {
                // Auch persönliche Anmeldungen dürfen sich lokal abmelden.
            }
            await supabaseClient.auth.signOut({ scope: "local" });
            if (pollId) clearInterval(pollId);
            pollId = null;
            if (channel) await supabaseClient.removeChannel(channel);
            channel = null;
            currentUserId = "";
            isAdmin = false;
            canUseAllScoreboardPlayers = false;
            scoreboardAppInitialized = false;
            matchId = "";
            matchData = null;
            showScoreboardPinGate();
            setScoreboardPinMessage("Abgemeldet. Bitte den Vereins-PIN eingeben.", "");
        }

        function normalizeUuid(value) {
            const raw = String(value || "").trim();
            return uuidRegex.test(raw) ? raw : null;
        }

        function setMessage(text, type) {
            const el = document.getElementById("setupMessage");
            el.innerText = text || "";
            el.className = "message " + (type || "");
        }

        function showSetupError(text) {
            window.alert(text);
            setMessage(text, "error");
        }

        function normalizeEmail(value) {
            return String(value || "").trim().toLowerCase();
        }

        function isValidEmail(value) {
            return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(value));
        }

        function setResultEmailStatus(text, type) {
            const el = document.getElementById("resultEmailStatus");
            if (!el) return;
            el.innerText = text || "";
            el.className = "email-status " + (type || "");
        }

        function setResultEmailSending(isSending) {
            resultEmailSending = Boolean(isSending);
            const btn = document.getElementById("sendResultEmailBtn");
            if (!btn) return;
            btn.disabled = resultEmailSending;
            btn.innerText = resultEmailSending ? "PDF wird gesendet..." : "PDF per E-Mail senden";
        }

        function getMatchDurationSeconds() {
            const startedAt = new Date(matchData?.started_at || "").getTime();
            const finishedAt = new Date(finishedAtIso || "").getTime();
            if (!Number.isFinite(startedAt) || Number.isNaN(startedAt)) return 0;
            const end = Number.isFinite(finishedAt) && !Number.isNaN(finishedAt) ? finishedAt : Date.now();
            return Math.max(0, Math.round((end - startedAt) / 1000));
        }

        function buildResultMailPayload() {
            const series1 = toArray(matchData?.series_log1);
            const series2 = toArray(matchData?.series_log2);
            const innings1 = Number(matchData?.inn1 || 0);
            const innings2 = Number(matchData?.inn2 || 0);
            const score1 = Number(matchData?.score1 || 0);
            const score2 = Number(matchData?.score2 || 0);
            const playedInnings = Math.max(innings1, innings2, series1.length, series2.length, Number(matchData?.totalInnings || 0));

            return {
                matchId,
                player1: matchData?.player1 || "-",
                player2: matchData?.player2 || "-",
                score1,
                score2,
                innings: playedInnings,
                avg1: innings1 > 0 ? (score1 / innings1).toFixed(3) : "0.000",
                avg2: innings2 > 0 ? (score2 / innings2).toFixed(3) : "0.000",
                hs1: Number(matchData?.high1 || 0),
                hs2: Number(matchData?.high2 || 0),
                series1,
                series2,
                duration: getMatchDurationSeconds(),
                discipline1: matchData?.discipline1 || "",
                discipline2: matchData?.discipline2 || "",
                target1: Number(matchData?.target1 || 0),
                target2: Number(matchData?.target2 || 0),
                maxInnings: Number(matchData?.maxInnings || 0),
                startedAt: matchData?.started_at || "",
                finishedAt: finishedAtIso || new Date().toISOString()
            };
        }

        async function sendResultPdfEmail() {
            if (resultEmailSending) return;
            if (!matchData || !isFinished()) {
                window.alert("Bitte die Partie zuerst beenden.");
                return;
            }

            const email = normalizeEmail(document.getElementById("resultEmail")?.value || "");
            if (!isValidEmail(email)) {
                window.alert("Bitte eine gültige E-Mail-Adresse eingeben.");
                setResultEmailStatus("Bitte eine gültige E-Mail-Adresse eingeben.", "error");
                return;
            }

            setResultEmailStatus("");
            setResultEmailSending(true);

            try {
                const matchPayload = buildResultMailPayload();
                const result = await supabaseClient.functions.invoke("send-match-result", {
                    body: {
                        matchId,
                        recipients: [{ email }],
                        match: matchPayload
                    }
                });

                if (result.error) throw result.error;
                setResultEmailStatus("PDF erfolgreich versendet an " + email + ".", "success");
            } catch (error) {
                console.error("Ergebnis-PDF konnte nicht versendet werden:", error);
                const message = "PDF konnte nicht versendet werden: " + String(error?.message || error);
                window.alert(message);
                setResultEmailStatus(message, "error");
            } finally {
                setResultEmailSending(false);
            }
        }

        function selectDisplay(table) {
            document.getElementById("displayTable").value = table;
            const hasSharedTimer = ["tisch1", "tisch2"].includes(table);
            document.getElementById("warmupPanel").hidden = !hasSharedTimer;
            if (hasSharedTimer) warmupController?.setTable(table);
            setMessage("");
            document.querySelectorAll("#displayButtons button").forEach((btn) => {
                btn.classList.toggle("active", btn.dataset.table === table);
            });
        }

        async function loadLastMatchSettings() {
            const table = document.getElementById("displayTable").value;
            const button = document.getElementById("loadLastSettingsBtn");
            button.disabled = true;
            setMessage("");
            try {
                const { data, error } = await supabaseClient
                    .from("matches")
                    .select("player1,player2,player1_id,player2_id,player1_club_name,player2_club_name,discipline1,discipline2,target1,target2,maxInnings")
                    .eq("display_table", table)
                    .order("started_at", { ascending: false, nullsFirst: false })
                    .limit(1)
                    .maybeSingle();
                if (document.getElementById("displayTable").value !== table) return;
                if (error) throw error;
                if (!data) {
                    setMessage(`Für ${tableLabel(table)} ist noch keine letzte Partie vorhanden.`, "");
                    return;
                }

                [1, 2].forEach((number) => {
                    const name = String(data[`player${number}`] || "").trim();
                    const club = String(data[`player${number}_club_name`] || "").trim();
                    const candidates = players.filter((player) => player.name === name && (!club || player.club_name === club));
                    const player = candidates.find((item) => item.user_id && item.user_id === data[`player${number}_id`]) || candidates[0];
                    const clubFilter = document.getElementById(`clubFilter${number}`);
                    clubFilter.value = player?.club_name || "";
                    if (clubFilter.selectedIndex < 0) clubFilter.value = "";
                    fillFilteredPlayerSelect(`player${number}`, `clubFilter${number}`);
                    document.getElementById(`player${number}`).value = player ? String(player.id) : "";
                    document.getElementById(`temporaryPlayer${number}`).value = player ? "" : name;
                    document.getElementById(`discipline${number}`).value = data[`discipline${number}`] || "";
                    document.getElementById(`target${number}`).value = data[`target${number}`] ?? "";
                });
                document.getElementById("maxInnings").value = data.maxInnings ?? "";
            } catch (error) {
                console.error(error);
                if (document.getElementById("displayTable").value === table) {
                    setMessage("Letzte Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.", "error");
                }
            } finally {
                button.disabled = false;
            }
        }

        function swapSetupPlayers() {
            const fields = ["clubFilter", "player", "temporaryPlayer", "discipline", "target"];
            const values = Object.fromEntries(fields.map((field) => [field, [
                document.getElementById(field + "1").value,
                document.getElementById(field + "2").value
            ]]));
            document.getElementById("clubFilter1").value = values.clubFilter[1];
            document.getElementById("clubFilter2").value = values.clubFilter[0];
            applyPlayerFilters();
            fields.filter((field) => field !== "clubFilter").forEach((field) => {
                document.getElementById(field + "1").value = values[field][1];
                document.getElementById(field + "2").value = values[field][0];
            });
            setMessage("");
        }

        function tableLabel(table) {
            return TABLE_LABELS[table] || table;
        }

        function activeMatchTitle(match) {
            return `${match?.player1 || "Spieler 1"} vs ${match?.player2 || "Spieler 2"}`;
        }

        function activeMatchMeta(match) {
            return `${match?.discipline1 || "-"} · ${Number(match?.score1 || 0)} : ${Number(match?.score2 || 0)} · Aufnahme ${Number(match?.totalInnings || 0)}`;
        }

        function fillSelect(select, values, placeholder) {
            select.innerHTML = "";
            select.add(new Option(placeholder, ""));
            values.forEach((value) => select.add(new Option(value.name || value, value.id || value)));
        }

        function getClubFilterOptions() {
            const clubs = new Map();
            players.forEach((player) => {
                const clubName = String(player.club_name || "").trim();
                if (clubName) clubs.set(clubName.toLocaleLowerCase("de"), clubName);
            });
            if (!clubs.has("bg hamburg")) clubs.set("bg hamburg", "BG Hamburg");
            return Array.from(clubs.values()).sort((left, right) => left.localeCompare(right, "de", { sensitivity: "base" }));
        }

        function populateClubFilter(selectId) {
            const select = document.getElementById(selectId);
            if (!select) return;
            const previous = select.value || "BG Hamburg";
            select.innerHTML = "";
            select.add(new Option("Alle Vereine", ""));
            getClubFilterOptions().forEach((clubName) => select.add(new Option(clubName, clubName)));
            select.value = Array.from(select.options).some((option) => option.value === previous)
                ? previous
                : "BG Hamburg";
        }

        function fillFilteredPlayerSelect(selectId, clubFilterId) {
            const select = document.getElementById(selectId);
            const clubFilter = String(document.getElementById(clubFilterId)?.value || "").trim().toLocaleLowerCase("de");
            if (!select) return;
            const previous = select.value;
            const filteredPlayers = !clubFilter
                ? players
                : players.filter((player) => String(player.club_name || "").trim().toLocaleLowerCase("de") === clubFilter);
            fillSelect(select, filteredPlayers, "Spieler wählen");
            if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
        }

        function applyPlayerFilters() {
            fillFilteredPlayerSelect("player1", "clubFilter1");
            fillFilteredPlayerSelect("player2", "clubFilter2");
        }

        function comparePlayerNames(a, b) {
            return String(a?.name || "").trim().localeCompare(String(b?.name || "").trim(), "de", {
                sensitivity: "base",
                numeric: true
            });
        }

        async function fetchActiveTableMatches() {
            const { data, error } = await supabaseClient
                .from("matches")
                .select("id,player1,player2,discipline1,score1,score2,totalInnings,display_table,started_at")
                .eq("status", 1)
                .eq("finished", 0)
                .in("display_table", TABLE_IDS)
                .order("started_at", { ascending: false });

            if (error) {
                console.error(error);
                setMessage("Laufende Partien konnten nicht geladen werden.", "error");
                return [];
            }
            return data || [];
        }

        async function findActiveMatchForTable(table) {
            const matches = await fetchActiveTableMatches();
            return matches.find((item) => item.display_table === table) || null;
        }

        async function openExistingMatch(id) {
            if (!id) return;
            window.location.assign(APP_PATH + "?match=" + encodeURIComponent(id));
        }

        async function loadActiveTableMatches() {
            const panel = document.getElementById("activeTablesPanel");
            const container = document.getElementById("activeTableMatches");
            if (!container) return;
            container.innerHTML = "";

            const matches = await fetchActiveTableMatches();
            if (panel) panel.classList.toggle("hidden", matches.length === 0);

            const byTable = new Map();
            matches.forEach((item) => {
                if (!byTable.has(item.display_table)) byTable.set(item.display_table, item);
            });

            TABLE_IDS.forEach((table) => {
                const item = byTable.get(table);
                const card = document.createElement("button");
                card.type = "button";
                card.className = "table-match-card " + (item ? "active" : "empty");
                card.disabled = !item;

                const label = document.createElement("span");
                label.className = "table-match-label";
                label.innerText = tableLabel(table);
                card.appendChild(label);

                const title = document.createElement("span");
                title.className = "table-match-title";
                title.innerText = item ? activeMatchTitle(item) : "frei";
                card.appendChild(title);

                const meta = document.createElement("span");
                meta.className = "table-match-meta";
                meta.innerText = item ? activeMatchMeta(item) : "Keine laufende Partie";
                card.appendChild(meta);

                if (item) {
                    card.onclick = () => openExistingMatch(item.id);
                }

                container.appendChild(card);
            });
        }

        async function loadPlayers() {
            let query = supabaseClient
                .from("players")
                .select("id,name,user_id,country_code,club_name")
                .order("name", { ascending: true });
            if (!isAdmin && !canUseAllScoreboardPlayers) query = query.eq("user_id", currentUserId);
            let { data, error } = await query;

            if (error && (String(error.message || "").toLowerCase().includes("user_id") || String(error.message || "").toLowerCase().includes("club_name"))) {
                const fallback = await supabaseClient
                    .from("players")
                    .select("id,name")
                    .order("name", { ascending: true });
                data = fallback.data;
                error = fallback.error;
            }

            if (error) {
                console.error(error);
                setMessage("Spieler konnten nicht geladen werden.", "error");
                return;
            }

            const byName = new Map();
            (data || []).forEach((row) => {
                const name = String(row.name || "").trim();
                if (!name || name === "?") return;
                const clubName = String(row.club_name || "").trim();
                const key = `${name.toLowerCase()}|${clubName.toLocaleLowerCase("de")}`;
                if (!byName.has(key) || (!byName.get(key).user_id && row.user_id)) {
                    byName.set(key, {
                        id: row.id,
                        name,
                        user_id: row.user_id || null,
                        country_code: String(row.country_code || "").trim().toUpperCase(),
                        club_name: clubName
                    });
                }
            });
            players = Array.from(byName.values()).sort(comparePlayerNames);
            populateClubFilter("clubFilter1");
            populateClubFilter("clubFilter2");
            applyPlayerFilters();
        }

        function loadDisciplines() {
            fillSelect(document.getElementById("discipline1"), DISCIPLINES, "Disziplin wählen");
            fillSelect(document.getElementById("discipline2"), DISCIPLINES, "Disziplin wählen");
            document.getElementById("discipline1").value = "Dreiband";
            document.getElementById("discipline2").value = "Dreiband";
            [1, 2].forEach((number) => {
                document.getElementById(`discipline${number}`).onchange = (event) => {
                    if (event.target.value === "Birilli") {
                        document.getElementById(`target${number}`).value = 60;
                        document.getElementById("maxInnings").value = 100;
                    }
                };
            });
        }

        function showSetup() {
            document.getElementById("setupView").classList.remove("hidden");
            document.getElementById("controlView").classList.add("hidden");
            document.getElementById("endView").classList.add("hidden");
            document.getElementById("newMatchBtn").classList.add("hidden");
            setResultEmailStatus("");
            setResultEmailSending(false);
            loadActiveTableMatches();
        }

        function showControl() {
            document.getElementById("setupView").classList.add("hidden");
            document.getElementById("controlView").classList.remove("hidden");
            document.getElementById("endView").classList.add("hidden");
            document.getElementById("newMatchBtn").classList.remove("hidden");
        }

        function showEnd() {
            document.getElementById("setupView").classList.add("hidden");
            document.getElementById("controlView").classList.add("hidden");
            document.getElementById("endView").classList.remove("hidden");
            document.getElementById("newMatchBtn").classList.add("hidden");
        }

        async function startMatch() {
            setMessage("");
            const p1Id = document.getElementById("player1").value;
            const p2Id = document.getElementById("player2").value;
            const temporaryPlayer1 = document.getElementById("temporaryPlayer1").value.trim();
            const temporaryPlayer2 = document.getElementById("temporaryPlayer2").value.trim();
            const selectedPlayer1 = players.find((x) => String(x.id) === String(p1Id));
            const selectedPlayer2 = players.find((x) => String(x.id) === String(p2Id));
            const p1 = !advancedSetup ? { id: null, name: "Weiß", user_id: null } : temporaryPlayer1
                ? { id: null, name: temporaryPlayer1, user_id: null }
                : selectedPlayer1;
            const p2 = !advancedSetup ? { id: null, name: "Gelb", user_id: null } : temporaryPlayer2
                ? { id: null, name: temporaryPlayer2, user_id: null }
                : selectedPlayer2;
            const d1 = advancedSetup ? document.getElementById("discipline1").value : "";
            const d2 = advancedSetup ? document.getElementById("discipline2").value : "";
            const target1 = advancedSetup ? parseInt(document.getElementById("target1").value, 10) : 0;
            const target2 = advancedSetup ? parseInt(document.getElementById("target2").value, 10) : 0;
            const maxInnings = advancedSetup ? parseInt(document.getElementById("maxInnings").value, 10) : 0;
            const displayTable = document.getElementById("displayTable").value;

            if (!p1 || !p2 || p1.name.trim().toLowerCase() === p2.name.trim().toLowerCase()) {
                return showSetupError("Bitte zwei unterschiedliche Spieler wählen oder eingeben.");
            }
            if (advancedSetup && (!d1 || !d2)) return showSetupError("Bitte Disziplinen wählen.");
            if (!TABLE_IDS.includes(displayTable)) return showSetupError("Bitte einen Tisch wählen.");
            if (advancedSetup && (!Number.isInteger(target1) || target1 < 1 || !Number.isInteger(target2) || target2 < 1)) {
                return showSetupError("Bitte gültige Punkte eingeben.");
            }
            if (advancedSetup && (!Number.isInteger(maxInnings) || maxInnings < 1)) {
                return showSetupError("Bitte gültige Aufnahmen eingeben.");
            }

            const activeTableMatch = await findActiveMatchForTable(displayTable);
            if (activeTableMatch) {
                const openMatch = window.confirm(`${tableLabel(displayTable)} ist bereits belegt:\n${activeMatchTitle(activeTableMatch)}\n\nLaufende Partie öffnen?`);
                if (openMatch) await openExistingMatch(activeTableMatch.id);
                return;
            }

            document.getElementById("startBtn").disabled = true;
            const payload = {
                player1: p1.name,
                player2: p2.name,
                discipline1: d1,
                discipline2: d2,
                target1,
                target2,
                maxInnings,
                score1: 0,
                score2: 0,
                series1: 0,
                series2: 0,
                high1: 0,
                high2: 0,
                inn1: 0,
                inn2: 0,
                totalInnings: 1,
                activePlayer: 1,
                started_at: new Date().toISOString(),
                status: 1,
                finished: false,
                controlMode: "remote",
                display_table: displayTable,
                created_by: currentUserId,
                player1_id: normalizeUuid(p1.user_id),
                player2_id: normalizeUuid(p2.user_id),
                player1_country_code: p1.country_code || null,
                player2_country_code: p2.country_code || null,
                player1_club_name: p1.club_name || null,
                player2_club_name: p2.club_name || null,
                shot_clock_running: false,
                shot_clock_started_at: null,
                shot_clock_remaining_seconds: 40,
                shot_clock_timeouts1: 0,
                shot_clock_timeouts2: 0,
                series_log1: [],
                series_log2: []
            };

            const { data, error } = await supabaseClient
                .from("matches")
                .insert([payload])
                .select()
                .single();

            document.getElementById("startBtn").disabled = false;
            if (error) {
                console.error(error);
                showSetupError("Match konnte nicht gestartet werden.");
                return;
            }

            window.location.assign(APP_PATH + "?match=" + encodeURIComponent(data.id));
        }

        async function loadMatch() {
            if (!matchId) {
                showSetup();
                return;
            }
            const { data, error } = await supabaseClient
                .from("matches")
                .select("*")
                .eq("id", matchId)
                .single();
            if (error || !data) {
                console.error(error);
                setMessage("Match wurde nicht gefunden.", "error");
                showSetup();
                return;
            }
            matchData = data;
            if (data.display_table) selectDisplay(data.display_table);
            history = [];
            finishedAtIso = data.updated_at || "";
            if (isFinished()) {
                showEnd();
            } else {
                showControl();
                updateDisplay();
            }
            subscribe();
        }

        function toArray(value) {
            if (Array.isArray(value)) return value.map((x) => Number(x || 0));
            if (typeof value === "string") {
                try {
                    const parsed = JSON.parse(value);
                    return Array.isArray(parsed) ? parsed.map((x) => Number(x || 0)) : [];
                } catch (_) {
                    return [];
                }
            }
            return [];
        }

        function avg(score, inn) {
            return Number(inn || 0) > 0 ? (Number(score || 0) / Number(inn || 0)).toFixed(3) : "0.000";
        }

        function isFinished() {
            return !!(matchData && matchData.finished);
        }

        function activeDiscipline() {
            if (!matchData) return "";
            return Number(matchData.activePlayer || 1) === 1 ? matchData.discipline1 : matchData.discipline2;
        }

        function isDreiband() {
            return String(activeDiscipline() || "").toLowerCase() === "dreiband";
        }

        function getShotClockRemaining() {
            if (!matchData) return 40;
            const base = Number(matchData.shot_clock_remaining_seconds ?? 40);
            if (!matchData.shot_clock_running || !matchData.shot_clock_started_at) return base;
            const elapsed = Math.floor((Date.now() - new Date(matchData.shot_clock_started_at).getTime()) / 1000);
            return Math.max(0, base - elapsed);
        }

        function shotClockReset(update) {
            if (!isDreiband()) return update;
            return {
                ...update,
                shot_clock_running: false,
                shot_clock_started_at: null,
                shot_clock_remaining_seconds: 40
            };
        }

        function updateDisplay() {
            if (!matchData) return;
            if (isFinished()) {
                showEnd();
                return;
            }
            document.getElementById("name1").innerText = matchData.player1 || "Spieler 1";
            document.getElementById("name2").innerText = matchData.player2 || "Spieler 2";
            document.getElementById("disc1").innerText = [matchData.discipline1, Number(matchData.target1) > 0 ? matchData.target1 : ""].filter(Boolean).join(" · ");
            document.getElementById("disc2").innerText = [matchData.discipline2, Number(matchData.target2) > 0 ? matchData.target2 : ""].filter(Boolean).join(" · ");
            document.getElementById("score1").innerText = matchData.score1 || 0;
            document.getElementById("score2").innerText = matchData.score2 || 0;
            document.getElementById("inn1").innerText = matchData.inn1 || 0;
            document.getElementById("inn2").innerText = matchData.inn2 || 0;
            document.getElementById("avg1").innerText = avg(matchData.score1, matchData.inn1);
            document.getElementById("avg2").innerText = avg(matchData.score2, matchData.inn2);
            document.getElementById("high1").innerText = matchData.high1 || 0;
            document.getElementById("high2").innerText = matchData.high2 || 0;

            document.getElementById("card1").classList.toggle("active", Number(matchData.activePlayer || 1) === 1);
            document.getElementById("card2").classList.toggle("active", Number(matchData.activePlayer || 1) === 2);
            const currentSeries = Number(matchData.activePlayer || 1) === 1
                ? Number(matchData.series1 || 0)
                : Number(matchData.series2 || 0);
            document.getElementById("seriesInfo").innerText = isFinished()
                ? "Partie beendet"
                : "Serie: " + (currentSeries > 0 ? "+" + currentSeries : "0");

            const timerControls = document.getElementById("timerControls");
            timerControls.classList.toggle("hidden", !isDreiband() || isFinished());
            const timerBtn = document.getElementById("timerBtn");
            timerBtn.innerText = matchData.shot_clock_running
                ? "Pause Timer · " + getShotClockRemaining()
                : "Start Timer · " + getShotClockRemaining();

            document.getElementById("swapMatchPlayersBtn").classList.toggle("hidden", !canSwapMatchPlayers());
            document.querySelectorAll("#controlView button").forEach((btn) => {
                if (btn.id === "newMatchBtn") return;
                btn.disabled = isFinished() || (btn.id === "swapMatchPlayersBtn" && swappingMatchPlayers);
            });
        }

        const playerSideFields = [
            ["player1", "player2"], ["player1_id", "player2_id"],
            ["player1_country_code", "player2_country_code"], ["player1_club_name", "player2_club_name"],
            ["discipline1", "discipline2"], ["target1", "target2"]
        ];
        let swappingMatchPlayers = false;

        function canSwapMatchPlayers(state = matchData) {
            return !!state && !state.finished &&
                ["score1", "score2", "series1", "series2", "inn1", "inn2", "high1", "high2"].every(key => Number(state[key] || 0) === 0) &&
                toArray(state.series_log1).length === 0 && toArray(state.series_log2).length === 0;
        }

        async function swapMatchPlayers() {
            if (!matchId || swappingMatchPlayers || !canSwapMatchPlayers()) return;
            const snapshot = { ...matchData };
            const previous = createUndoState(snapshot);
            const update = {};
            for (const [left, right] of playerSideFields) {
                update[left] = snapshot[right] ?? null;
                update[right] = snapshot[left] ?? null;
            }
            // White keeps the first turn; only the players' side assignments change.
            update.activePlayer = 1;
            swappingMatchPlayers = true;
            const button = document.getElementById("swapMatchPlayersBtn");
            const message = document.getElementById("swapMatchMessage");
            button.disabled = true;
            message.textContent = "";
            try {
                if (await updateMatch(shotClockReset(update), snapshot)) {
                    history.push(previous);
                } else {
                    message.textContent = "Spieler konnten nicht getauscht werden. Bitte aktuellen Spielstand und Verbindung prüfen.";
                }
            } catch (error) {
                console.error(error);
                message.textContent = "Spieler konnten nicht getauscht werden. Bitte erneut versuchen.";
            } finally {
                swappingMatchPlayers = false;
                button.disabled = !canSwapMatchPlayers();
            }
        }

        function createUndoState(state) {
            if (!state) return null;
            return {
                ...Object.fromEntries(playerSideFields.flat().filter(key => key in state).map(key => [key, state[key]])),
                score1: Number(state.score1 || 0),
                score2: Number(state.score2 || 0),
                series1: Number(state.series1 || 0),
                series2: Number(state.series2 || 0),
                high1: Number(state.high1 || 0),
                high2: Number(state.high2 || 0),
                activePlayer: Number(state.activePlayer || 1),
                inn1: Number(state.inn1 || 0),
                inn2: Number(state.inn2 || 0),
                totalInnings: Number(state.totalInnings || 1),
                finished: Boolean(state.finished),
                status: Number(state.status || 1),
                series_log1: toArray(state.series_log1),
                series_log2: toArray(state.series_log2),
                shot_clock_running: Boolean(state.shot_clock_running),
                shot_clock_started_at: state.shot_clock_started_at || null,
                shot_clock_remaining_seconds: Number(state.shot_clock_remaining_seconds || 40),
                shot_clock_timeouts1: Number(state.shot_clock_timeouts1 || 0),
                shot_clock_timeouts2: Number(state.shot_clock_timeouts2 || 0)
            };
        }

        let scoreEditorSnapshot = null;
        let scoreEditorMatchId = null;
        const correctionFields = ["score1", "score2", "inn1", "inn2", "high1", "high2", "series1", "series2", "activePlayer", "totalInnings", "finished", "status", ...playerSideFields.flat()];

        function openScoreEditor() {
            if (!matchData || !matchId) return;
            scoreEditorSnapshot = { ...matchData };
            scoreEditorMatchId = matchId;
            for (const player of [1, 2]) {
                const name = matchData["player" + player] || "Spieler " + player;
                document.getElementById("editName" + player).textContent = name;
                document.getElementById("editActivePlayer").options[player - 1].textContent = name;
                for (const key of ["score", "inn", "high", "series"]) {
                    document.getElementById("edit" + key + player).value = Number(matchData[key + player] || 0);
                    document.getElementById("edit" + key + player).disabled = key === "series" && isFinished();
                }
            }
            document.getElementById("editActivePlayer").value = Number(matchData.activePlayer || 1);
            document.getElementById("editActivePlayer").disabled = isFinished();
            document.getElementById("scoreEditorMessage").textContent = "";
            document.getElementById("scoreEditor").showModal();
            document.getElementById("editscore1").focus();
        }

        async function saveScoreCorrection(event) {
            event.preventDefault();
            const message = document.getElementById("scoreEditorMessage");
            const button = document.getElementById("saveScoreCorrectionBtn");
            if (button.disabled) return;
            if (!matchData || !scoreEditorSnapshot || matchId !== scoreEditorMatchId) return;
            const update = {};
            for (const player of [1, 2]) {
                for (const key of ["score", "inn", "high", "series"]) {
                    const raw = document.getElementById("edit" + key + player).value;
                    const value = Number(raw);
                    if (!raw.trim() || !Number.isSafeInteger(value) || value < 0 || value > 2147483647) {
                        message.textContent = "Bitte nur ganze Zahlen ab 0 eingeben.";
                        return;
                    }
                    update[key + player] = value;
                }
            }
            update.activePlayer = Number(document.getElementById("editActivePlayer").value);
            if (![1, 2].includes(update.activePlayer)) return;
            update.totalInnings = Math.max(1, update.inn1, update.inn2,
                scoreEditorSnapshot.finished ? 1 : (update.activePlayer === 1 ? update.inn2 : update.inn1) + 1);
            if (update.totalInnings > 2147483647) {
                message.textContent = "Die Aufnahmezahl ist zu groß.";
                return;
            }
            // Refuse to overwrite a score changed by another controller while the dialog was open.
            if (correctionFields.some(key => matchData[key] !== scoreEditorSnapshot[key])) {
                message.textContent = "Der Spielstand wurde inzwischen geändert. Bitte schließen und erneut öffnen.";
                return;
            }
            button.disabled = true;
            const previous = createUndoState(matchData);
            try {
                const saved = await updateMatch(shotClockReset(update), scoreEditorSnapshot);
                if (!saved) {
                    message.textContent = "Nicht gespeichert. Der Spielstand wurde geändert oder die Verbindung ist gestört. Bitte schließen und erneut öffnen.";
                    return;
                }
                history.push(previous);
                document.getElementById("scoreEditor").close();
            } catch (error) {
                console.error(error);
                message.textContent = "Speichern fehlgeschlagen. Bitte erneut versuchen.";
            } finally {
                button.disabled = false;
            }
        }

        async function updateMatch(update, expectedState = null) {
            if (!matchId) return;
            const payload = {
                ...update,
                undo_state: createUndoState(matchData)
            };
            let query = supabaseClient.from("matches").update(payload).eq("id", matchId);
            if (expectedState) {
                for (const key of correctionFields) {
                    query = expectedState[key] == null ? query.is(key, null) : query.eq(key, expectedState[key]);
                }
                query = query.select("id");
            }
            const { data, error } = await query;
            if (error || (expectedState && !data?.length)) {
                if (error) console.error(error);
                return false;
            }
            matchData = { ...matchData, ...payload };
            if (isFinished()) {
                showEnd();
            } else {
                updateDisplay();
            }
            return true;
        }

        function saveHistory() {
            if (!matchData) return;
            history.push(createUndoState(matchData));
        }

        async function addPoints(delta) {
            if (!matchData || isFinished()) return;
            saveHistory();
            const active = Number(matchData.activePlayer || 1);
            const update = {};
            if (active === 1) {
                const max = Number(matchData.target1) > 0 ? Math.max(0, Number(matchData.target1) - Number(matchData.score1 || 0)) : Infinity;
                update.series1 = Math.min(max, Math.max(0, Number(matchData.series1 || 0) + Number(delta || 0)));
            } else {
                const max = Number(matchData.target2) > 0 ? Math.max(0, Number(matchData.target2) - Number(matchData.score2 || 0)) : Infinity;
                update.series2 = Math.min(max, Math.max(0, Number(matchData.series2 || 0) + Number(delta || 0)));
            }
            await updateMatch(shotClockReset(update));
        }

        function detectWinner(state) {
            const score1 = Number(state.score1 || 0);
            const score2 = Number(state.score2 || 0);
            const inn1 = Number(state.inn1 || 0);
            const inn2 = Number(state.inn2 || 0);
            const target1 = Number(state.target1 || 0);
            const target2 = Number(state.target2 || 0);
            const maxInnings = Number(state.maxInnings || 0);
            if (inn1 === inn2) {
                if (target1 > 0 && score1 >= target1 && score2 < target2) return 1;
                if (target2 > 0 && score2 >= target2 && score1 < target1) return 2;
                if (target1 > 0 && target2 > 0 && score1 >= target1 && score2 >= target2) {
                    if (score1 > score2) return 1;
                    if (score2 > score1) return 2;
                    return 0;
                }
            }
            if (maxInnings > 0 && inn1 === inn2 && inn1 >= maxInnings && inn2 >= maxInnings) {
                const p1 = target1 > 0 ? score1 / target1 : 0;
                const p2 = target2 > 0 ? score2 / target2 : 0;
                if (p1 > p2) return 1;
                if (p2 > p1) return 2;
                return 0;
            }
            return null;
        }

        async function switchPlayer() {
            if (!matchData || isFinished()) return;
            saveHistory();
            let active = Number(matchData.activePlayer || 1);
            let score1 = Number(matchData.score1 || 0);
            let score2 = Number(matchData.score2 || 0);
            let series1 = Number(matchData.series1 || 0);
            let series2 = Number(matchData.series2 || 0);
            let high1 = Number(matchData.high1 || 0);
            let high2 = Number(matchData.high2 || 0);
            let inn1 = Number(matchData.inn1 || 0);
            let inn2 = Number(matchData.inn2 || 0);
            let totalInnings = Number(matchData.totalInnings || 1);
            const log1 = toArray(matchData.series_log1);
            const log2 = toArray(matchData.series_log2);

            if (active === 1) {
                score1 += series1;
                high1 = Math.max(high1, series1);
                log1.push(series1);
                series1 = 0;
                inn1++;
                active = 2;
            } else {
                score2 += series2;
                high2 = Math.max(high2, series2);
                log2.push(series2);
                series2 = 0;
                inn2++;
                totalInnings++;
                active = 1;
            }

            const next = {
                score1,
                score2,
                series1,
                series2,
                high1,
                high2,
                activePlayer: active,
                inn1,
                inn2,
                totalInnings,
                series_log1: log1,
                series_log2: log2,
                finished: false
            };
            if (detectWinner({ ...matchData, ...next }) !== null) next.finished = true;
            await updateMatch(shotClockReset(next));
        }

        async function undo() {
            if (!matchData) return;
            const prev = history.pop() || createUndoState(matchData.undo_state);
            if (!prev) {
                setMessage("Keine Aktion zum Rückgängig machen.", "error");
                return;
            }
            await updateMatch(shotClockReset(prev));
        }

        async function finishMatch() {
            if (!matchData || isFinished()) return;
            if (!window.confirm("Wirklich beenden?")) return;
            saveHistory();
            finishedAtIso = new Date().toISOString();
            await updateMatch(buildFinalState());
        }

        function buildFinalState() {
            let score1 = Number(matchData.score1 || 0);
            let score2 = Number(matchData.score2 || 0);
            let series1 = Number(matchData.series1 || 0);
            let series2 = Number(matchData.series2 || 0);
            let high1 = Number(matchData.high1 || 0);
            let high2 = Number(matchData.high2 || 0);
            let inn1 = Number(matchData.inn1 || 0);
            let inn2 = Number(matchData.inn2 || 0);
            let totalInnings = Number(matchData.totalInnings || 1);
            const active = Number(matchData.activePlayer || 1);
            const log1 = toArray(matchData.series_log1);
            const log2 = toArray(matchData.series_log2);

            if (active === 1 || series1 > 0) {
                score1 += series1;
                high1 = Math.max(high1, series1);
                log1.push(series1);
                series1 = 0;
                inn1++;
            }
            if (active === 2 || series2 > 0) {
                score2 += series2;
                high2 = Math.max(high2, series2);
                log2.push(series2);
                series2 = 0;
                inn2++;
            }
            totalInnings = Math.max(totalInnings, inn1, inn2, 1);

            return {
                score1,
                score2,
                series1,
                series2,
                high1,
                high2,
                inn1,
                inn2,
                totalInnings,
                series_log1: log1,
                series_log2: log2,
                finished: true,
                status: 1,
                shot_clock_running: false,
                shot_clock_started_at: null,
                shot_clock_remaining_seconds: 40
            };
        }

        async function confirmCloseMatch() {
            if (matchId) {
                const { error } = await supabaseClient
                    .from("matches")
                    .update({
                        display_table: "",
                        status: 0,
                        shot_clock_running: false,
                        shot_clock_started_at: null
                    })
                    .eq("id", matchId);
                if (error) {
                    console.error(error);
                    setResultEmailStatus("Partie konnte nicht geschlossen werden: " + error.message, "error");
                    return;
                }
            }
            resetToSetup();
        }

        async function newMatch() {
            if (!matchId) {
                resetToSetup();
                return;
            }

            const confirmed = window.confirm("Laufende Partie wirklich beenden und eine neue Partie vorbereiten?");
            if (!confirmed) return;

            const currentMatchId = matchId;
            const newBtn = document.getElementById("newMatchBtn");
            if (newBtn) newBtn.disabled = true;

            const { error } = await supabaseClient
                .from("matches")
                .update({
                    display_table: "",
                    status: 0,
                    shot_clock_running: false,
                    shot_clock_started_at: null
                })
                .eq("id", currentMatchId);

            if (newBtn) newBtn.disabled = false;

            if (error) {
                console.error(error);
                setMessage("Alte Partie konnte nicht geschlossen werden.", "error");
                return;
            }

            resetToSetup();
        }

        async function toggleShotClock() {
            if (!matchData || isFinished() || !isDreiband()) return;
            if (matchData.shot_clock_running) {
                await updateMatch({
                    shot_clock_running: false,
                    shot_clock_started_at: null,
                    shot_clock_remaining_seconds: getShotClockRemaining()
                });
                return;
            }
            const remaining = getShotClockRemaining();
            const timeoutKey = Number(matchData.activePlayer || 1) === 1 ? "shot_clock_timeouts1" : "shot_clock_timeouts2";
            if (remaining <= 0 && Number(matchData[timeoutKey] || 0) >= 2) return;
            await updateMatch({
                shot_clock_running: true,
                shot_clock_started_at: new Date().toISOString(),
                shot_clock_remaining_seconds: remaining > 0 ? remaining : 40
            });
        }

        async function useTimeout() {
            if (!matchData || isFinished() || !isDreiband()) return;
            saveHistory();
            const active = Number(matchData.activePlayer || 1);
            const key = active === 1 ? "shot_clock_timeouts1" : "shot_clock_timeouts2";
            const used = Number(matchData[key] || 0);
            if (used >= 2) return;
            await updateMatch({
                [key]: used + 1,
                shot_clock_running: true,
                shot_clock_started_at: new Date().toISOString(),
                shot_clock_remaining_seconds: 40
            });
        }

        function subscribe() {
            if (!matchId) return;
            if (channel) supabaseClient.removeChannel(channel);
            channel = supabaseClient
                .channel("club-mobile-" + matchId)
                .on("postgres_changes", {
                    event: "UPDATE",
                    schema: "public",
                    table: "matches",
                    filter: "id=eq." + matchId
                }, (payload) => {
                    matchData = payload.new;
                    if (isFinished()) {
                        showEnd();
                    } else {
                        updateDisplay();
                    }
                })
                .subscribe();
        }

        async function pollMatch() {
            if (!matchId) return;
            const { data, error } = await supabaseClient
                .from("matches")
                .select("*")
                .eq("id", matchId)
                .single();
            if (!error && data) {
                matchData = data;
                if (isFinished()) {
                    showEnd();
                } else {
                    updateDisplay();
                }
            }
        }

        function resetToSetup() {
            window.location.assign(APP_PATH);
        }

        async function initializeScoreboardApp(user) {
            if (scoreboardAppInitialized || !user) return;
            currentUserId = user.id;
            isAdmin = await hasAdminAccess(user);
            const clubAccess = await getClubMobileAccess(user);
            const matchAccess = MATCH_PAGE ? await getMatchAccess(user) : "hidden";
            if (!isClubMobileVisible(clubAccess) && !isMatchEditable(matchAccess)) {
                setScoreboardPinMessage("Dieses Konto hat keinen Zugriff auf die Scoreboard App.", "error");
                showScoreboardPinGate();
                return;
            }
            canUseAllScoreboardPlayers = true;
            scoreboardAppInitialized = true;
            showScoreboardApp();
            warmupController = WarmupTimer.mountControls(document.getElementById("warmupPanel"), supabaseClient);
            await warmupController.setTable(document.getElementById("displayTable").value);
            void registerScoreboardDevice();
            loadDisciplines();
            await loadPlayers();
            await loadMatch();
            pollId = setInterval(() => {
                pollMatch();
                if (matchData && matchData.shot_clock_running) updateDisplay();
            }, 1000);
        }

        window.addEventListener("DOMContentLoaded", async () => {
            document.getElementById("scoreboardPinInput")?.addEventListener("keydown", (event) => {
                if (event.key === "Enter") loginWithScoreboardPin();
            });
            document.getElementById("scoreboardDeviceName")?.addEventListener("keydown", (event) => {
                if (event.key === "Enter") document.getElementById("scoreboardPinInput")?.focus();
            });
            try {
                const user = await getCurrentUser();
                if (!user && MATCH_PAGE) {
                    window.location.replace("/login.html?next=" + encodeURIComponent(window.location.pathname + window.location.search));
                    return;
                }
                if (!user) {
                    showScoreboardPinGate();
                    return;
                }
                await initializeScoreboardApp(user);
            } catch (error) {
                console.error(error);
                showScoreboardPinGate();
                setScoreboardPinMessage("App konnte nicht geladen werden. Bitte erneut versuchen.", "error");
            }
        });

        window.addEventListener("beforeunload", () => {
            warmupController?.destroy();
            if (pollId) clearInterval(pollId);
            if (channel) supabaseClient.removeChannel(channel);
        });
