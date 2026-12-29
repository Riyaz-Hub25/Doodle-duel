// ═══════════════════════════════════════════════════════════════════════════════
// DOODLE DUEL — script.js
//
// RULES:
//  • Roll 1–5 → develop the matching position (1, 2, 3, 4, 5)
//  • Stage 5 = Gun Hero (1 bullet). Rolling again on stage-5 adds +1 bullet (infinite).
//  • To attack: player selects their own armed position, then an enemy gun position.
//  • Only opponent positions at stage 4 or 5 can be targeted.
//  • If an eliminated position had bullets → owner can transfer them to another
//    gun-hero they own. Owner chooses via a pop-up.
// ═══════════════════════════════════════════════════════════════════════════════

// ─── STATE ────────────────────────────────────────────────────────────────────
let selectedPlayers = 2;
let currentPlayer   = 0;
let rollSubmitted   = false;
let attackInFlight  = false;
let diceRolling     = false;
let multiplayerMode = false;
let onlineRoom      = null;
let myPlayerId      = null;
let onlineSocket    = null;
let socketClientPromise = null;
let onlineSession   = null;
let onlineRollTimer = 0;
let onlineNeedsReconnect = false;

// Attack mode state machine
// null                              → not attacking
// { phase:'selectShooter' }         → waiting for player to click their own gun slot
// { phase:'selectTarget', from:N }  → waiting for player to click an enemy gun slot
let attackMode = null;

// Transfer state
const playerData = [];
const positions  = [1, 2, 3, 4, 5];
const stages = ["Empty","Head","Body","Face","Gun Hero","Gun Hero (armed)"];

// ─── DOM ──────────────────────────────────────────────────────────────────────
const homeScreen  = document.getElementById("homeScreen");
const lobbyScreen = document.getElementById("lobbyScreen");
const gameScreen  = document.getElementById("gameScreen");
const onlineScreen = document.getElementById("onlineScreen");
const roomScreen = document.getElementById("roomScreen");
const playerInfo  = document.getElementById("playerInfo");
const playerCards = document.getElementById("playerCards");
const msgEl       = () => document.getElementById("gameMessage");

// ─── HOME — PLAYER COUNT ──────────────────────────────────────────────────────
document.querySelectorAll(".player-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".player-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        selectedPlayers = Number(btn.dataset.count);
        playerInfo.textContent = selectedPlayers + " Players Selected";
    });
});

// ─── HOME → LOBBY ─────────────────────────────────────────────────────────────
document.getElementById("playBtn").addEventListener("click", () => {
    homeScreen.classList.add("hidden");
    lobbyScreen.classList.remove("hidden");
    buildLobby();
});

function buildLobby() {
    playerCards.innerHTML = "";
    for (let i = 1; i <= selectedPlayers; i++) {
        const card = document.createElement("div");
        card.className = "player-card";
        card.style.setProperty("--accent", `var(--p${i})`);
        card.innerHTML = `
            <h3>PLAYER ${i}</h3>
            <p class="card-kicker">YOUR HERO</p>
            <canvas class="character-preview-canvas" width="180" height="120" aria-label="Armed hero preview"></canvas>
            <input type="text" class="player-name" placeholder="Player ${i}" maxlength="15">
        `;
        drawCharacter(card.querySelector(".character-preview-canvas"), 5, 1);
        playerCards.appendChild(card);
    }
}

document.getElementById("backBtn").addEventListener("click", () => {
    lobbyScreen.classList.add("hidden");
    homeScreen.classList.remove("hidden");
});

document.getElementById("multiplayerBtn").addEventListener("click", () => {
    homeScreen.classList.add("hidden");
    onlineScreen.classList.remove("hidden");
    setOnlineMessage("");
});

document.getElementById("onlineBackBtn").addEventListener("click", () => {
    onlineScreen.classList.add("hidden");
    homeScreen.classList.remove("hidden");
});

document.getElementById("createRoomForm").addEventListener("submit", async event => {
    event.preventDefault();
    setOnlineMessage("Connecting to the room server...");
    try {
        await ensureOnlineSocket();
        const result = await emitOnline("create_room", {
            playerName: document.getElementById("createPlayerName").value,
            maxPlayers: Number(document.getElementById("roomSize").value)
        });
        if (!result.ok) throw new Error(result.error);
        activateOnlineRoom(result, result.token);
    } catch (error) {
        setOnlineMessage(error.message);
    }
});

document.getElementById("joinRoomForm").addEventListener("submit", async event => {
    event.preventDefault();
    setOnlineMessage("Connecting to the room server...");
    try {
        await ensureOnlineSocket();
        const result = await emitOnline("join_room", {
            roomCode: document.getElementById("joinRoomCode").value,
            playerName: document.getElementById("joinPlayerName").value
        });
        if (!result.ok) throw new Error(result.error);
        activateOnlineRoom(result, result.token);
    } catch (error) {
        setOnlineMessage(error.message);
    }
});

document.getElementById("startOnlineGame").addEventListener("click", async () => {
    try {
        const result = await emitOnline("start_game");
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        document.getElementById("roomStatus").textContent = error.message;
    }
});

document.getElementById("leaveRoom").addEventListener("click", leaveOnlineRoom);
document.getElementById("copyRoomCode").addEventListener("click", async () => {
    if (!onlineRoom) return;
    try {
        await navigator.clipboard.writeText(onlineRoom.code);
        document.getElementById("roomStatus").textContent = "Room code copied.";
    } catch (error) {
        document.getElementById("roomStatus").textContent =
            `Could not copy the code. Share it manually: ${onlineRoom.code}`;
    }
});

function setOnlineMessage(message) {
    document.getElementById("onlineMessage").textContent = message;
}

function loadSocketIoClient() {
    if (typeof window.io === "function") return Promise.resolve();
    if (socketClientPromise) return socketClientPromise;

    socketClientPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/socket.io/socket.io.js";
        script.onload = () => {
            if (typeof window.io === "function") {
                resolve();
            } else {
                socketClientPromise = null;
                reject(new Error("The multiplayer client could not be loaded."));
            }
        };
        script.onerror = () => {
            socketClientPromise = null;
            script.remove();
            reject(new Error("Online play needs the server. In the game folder, run npm start and open http://localhost:3000."));
        };
        document.head.appendChild(script);
    });
    return socketClientPromise;
}

async function ensureOnlineSocket() {
    await loadSocketIoClient();
    if (!onlineSocket) {
        onlineSocket = window.io({
            autoConnect: false,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 5000,
            timeout: 10000
        });
        onlineSocket.on("room_state", packet => {
            if (myPlayerId) handleOnlineRoomState(packet);
        });
        onlineSocket.on("disconnect", () => {
            if (!multiplayerMode) return;
            onlineNeedsReconnect = true;
            setMsg("Connection lost. Reconnecting to your room...");
        });
        onlineSocket.on("connect", () => {
            if (onlineNeedsReconnect && onlineSession) {
                onlineNeedsReconnect = false;
                resumeOnlineRoom();
            }
        });
        onlineSocket.on("connect_error", error => {
            if (multiplayerMode) setMsg(`Connection problem: ${error.message}`);
        });
    }
    if (onlineSocket.connected) return onlineSocket;

    return new Promise((resolve, reject) => {
        const onConnect = () => {
            onlineSocket.off("connect_error", onError);
            resolve(onlineSocket);
        };
        const onError = error => {
            onlineSocket.off("connect", onConnect);
            reject(new Error(`Could not connect to the room server: ${error.message}`));
        };
        onlineSocket.once("connect", onConnect);
        onlineSocket.once("connect_error", onError);
        onlineSocket.connect();
    });
}

function emitOnline(eventName, payload) {
    if (!onlineSocket || !onlineSocket.connected) {
        return Promise.reject(new Error("The room server is not connected."));
    }
    const args = payload === undefined ? [] : [payload];
    return new Promise((resolve, reject) => {
        onlineSocket.timeout(10000).emit(eventName, ...args, (timeoutError, response) => {
            if (timeoutError) {
                reject(new Error("The server did not respond. Please try again."));
            } else if (!response || typeof response.ok !== "boolean") {
                reject(new Error("The server returned an invalid response."));
            } else {
                resolve(response);
            }
        });
    });
}

function persistOnlineSession(session) {
    try {
        localStorage.setItem("doodle-duel-room", JSON.stringify(session));
        return true;
    } catch (error) {
        setOnlineMessage(`Room connected, but this browser could not save reconnection details: ${error.message}`);
        return false;
    }
}

function readSavedOnlineSession() {
    let saved;
    try {
        saved = localStorage.getItem("doodle-duel-room");
    } catch (error) {
        setOnlineMessage(`Saved rooms are unavailable in this browser: ${error.message}`);
        return null;
    }
    if (!saved) return null;

    try {
        const session = JSON.parse(saved);
        if (typeof session.roomCode === "string" && typeof session.token === "string") {
            return session;
        }
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
    }
    localStorage.removeItem("doodle-duel-room");
    return null;
}

function clearSavedOnlineSession() {
    try {
        localStorage.removeItem("doodle-duel-room");
    } catch (error) {
        setOnlineMessage(`Could not clear saved room details: ${error.message}`);
    }
}

function activateOnlineRoom(result, token) {
    multiplayerMode = true;
    onlineRoom = result.room;
    myPlayerId = result.playerId;
    onlineSession = { roomCode: result.roomCode, token };
    const saved = persistOnlineSession(onlineSession);
    handleOnlineRoomState({ room: result.room, event: null });
    if (!saved) {
        document.getElementById("roomStatus").textContent =
            "Room is connected, but reconnection details could not be saved in this browser.";
    }
}

function renderOnlineRoom(room) {
    homeScreen.classList.add("hidden");
    onlineScreen.classList.add("hidden");
    roomScreen.classList.remove("hidden");
    lobbyScreen.classList.add("hidden");
    gameScreen.classList.add("hidden");
    document.getElementById("roomCodeText").textContent = room.code;

    const list = document.getElementById("roomPlayers");
    list.replaceChildren();
    room.players.forEach(player => {
        const row = document.createElement("li");
        row.className = "room-player";
        const name = document.createElement("span");
        name.textContent = `${player.name}${player.id === room.hostPlayerId ? " · HOST" : ""}`;
        const status = document.createElement("span");
        status.className = "room-player-status" + (player.connected ? "" : " offline");
        status.textContent = player.connected ? "CONNECTED" : "RECONNECTING…";
        row.append(name, status);
        list.appendChild(row);
    });

    const isHost = room.hostPlayerId === myPlayerId;
    const startButton = document.getElementById("startOnlineGame");
    startButton.classList.toggle("hidden", !isHost);
    startButton.disabled = room.players.filter(player => player.connected).length < 2;
    document.getElementById("leaveRoom").classList.toggle("hidden", room.phase === "playing");
    document.getElementById("roomStatus").textContent = isHost
        ? (startButton.disabled
            ? `Waiting for players (${room.players.length}/${room.maxPlayers}) — share the room code.`
            : `Ready to start (${room.players.length}/${room.maxPlayers} players).`)
        : `Waiting for the host (${room.players.length}/${room.maxPlayers} players).`;
}

async function leaveOnlineRoom() {
    try {
        const result = await emitOnline("leave_room");
        if (!result.ok) throw new Error(result.error);
        clearSavedOnlineSession();
        onlineRoom = null;
        onlineSession = null;
        myPlayerId = null;
        multiplayerMode = false;
        attackMode = null;
        roomScreen.classList.add("hidden");
        gameScreen.classList.add("hidden");
        const victory = document.getElementById("victoryScreen");
        if (victory) victory.classList.add("hidden");
        onlineScreen.classList.remove("hidden");
        setOnlineMessage("You left the room.");
    } catch (error) {
        document.getElementById("roomStatus").textContent = error.message;
    }
}

async function resumeOnlineRoom() {
    if (!onlineSession) return;
    try {
        const result = await emitOnline("reconnect_room", onlineSession);
        if (!result.ok) {
            clearSavedOnlineSession();
            onlineSession = null;
            multiplayerMode = false;
            onlineRoom = null;
            myPlayerId = null;
            homeScreen.classList.add("hidden");
            onlineScreen.classList.remove("hidden");
            setOnlineMessage(`${result.error} Create a new room or join another one.`);
            return;
        }
        multiplayerMode = true;
        myPlayerId = result.playerId;
        handleOnlineRoomState({ room: result.room, event: null });
    } catch (error) {
        setOnlineMessage(error.message);
    }
}

function restoreSavedOnlineRoom() {
    if (window.location.protocol === "file:") return;
    const saved = readSavedOnlineSession();
    if (!saved) return;
    onlineSession = saved;
    homeScreen.classList.add("hidden");
    onlineScreen.classList.remove("hidden");
    const message = document.getElementById("onlineMessage");
    message.textContent = "A saved Doodle Duel room is available.";
    const choices = document.createElement("div");
    choices.className = "rejoin-actions";
    const rejoin = document.createElement("button");
    rejoin.type = "button";
    rejoin.textContent = "REJOIN";
    rejoin.addEventListener("click", () => {
        choices.remove();
        setOnlineMessage("Rejoining your room...");
        ensureOnlineSocket()
            .then(() => resumeOnlineRoom())
            .catch(error => setOnlineMessage(error.message));
    });
    const leave = document.createElement("button");
    leave.type = "button";
    leave.className = "secondary-btn";
    leave.textContent = "LEAVE OLD GAME";
    leave.addEventListener("click", () => {
        clearSavedOnlineSession();
        onlineSession = null;
        choices.remove();
        homeScreen.classList.remove("hidden");
        onlineScreen.classList.add("hidden");
    });
    choices.append(rejoin, leave);
    message.appendChild(choices);
}

// ─── LOBBY → GAME ─────────────────────────────────────────────────────────────
document.getElementById("continueBtn").addEventListener("click", () => {
    playerData.length = 0;
    document.querySelectorAll(".player-name").forEach((inp, i) => {
        playerData.push({
            name:       inp.value.trim() || `Player ${i + 1}`,
            positions:  { 1:0, 2:0, 3:0, 4:0, 5:0 },
            eliminated: { 1:false, 2:false, 3:false, 4:false, 5:false },
            ammo:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
            miss:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
            drawings:   { 1:{}, 2:{}, 3:{}, 4:{}, 5:{} },
            weapons:    { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" }
        });
    });
    currentPlayer   = 0;
    rollSubmitted   = false;
    attackInFlight  = false;
    attackMode      = null;

    lobbyScreen.classList.add("hidden");
    gameScreen.classList.remove("hidden");
    startTurn();
});

// ─── TURN START ───────────────────────────────────────────────────────────────
function startTurn() {
    rollSubmitted  = false;
    attackInFlight = false;
    diceRolling    = false;
    attackMode     = null;
    updateAttackBanner();

    const diceFace = document.getElementById("diceFace");
    diceFace.classList.remove("rolling");
    diceFace.classList.remove("landed");
    diceFace.querySelector("span").textContent = "?";
    diceFace.setAttribute("aria-label", "Die ready to roll");
    const rollButton = document.getElementById("submitPage");
    rollButton.textContent = "ROLL DICE";
    rollButton.disabled = false;
    rollButton.classList.remove("hidden");
    document.getElementById("nextTurn").classList.add("hidden");

    // Show / hide the Attack Mode button
    updateAttackBtn();

    const p = playerData[currentPlayer];
    document.getElementById("turnTitle").textContent = p.name.toUpperCase() + "'S TURN";
    setMsg(hasAmmo(p)
        ? "🔫 You have armed Gun Heroes! Click ⚔ ATTACK to pick your shooter, or roll the die."
        : "🎲 Roll the die to develop a character.");

    renderBoard();
}

function hasAmmo(p) {
    return positions.some(n => p.ammo[n] > 0 && !p.eliminated[n]);
}

function isEliminated(p) {
    return positions.every(n => p.eliminated[n]);
}

function setMsg(txt) {
    msgEl().textContent = txt;
}

function updateAttackBtn() {
    let btn = document.getElementById("attackModeBtn");
    const p = playerData[currentPlayer];
    const onlineTurn = !multiplayerMode
        || onlineRoom?.players[onlineRoom.currentPlayer]?.id === myPlayerId;
    const transferWaiting = multiplayerMode && Boolean(onlineRoom?.pendingTransfer);
    const canAttack = p && hasAmmo(p) && onlineTurn && !transferWaiting
        && !attackInFlight && !diceRolling;

    if (!btn) {
        btn = document.createElement("button");
        btn.id = "attackModeBtn";
        btn.className = "attack-mode-btn";
        btn.addEventListener("click", toggleAttackMode);
        // Insert before the roll button
        const sp = document.getElementById("submitPage");
        sp.parentNode.insertBefore(btn, sp);
    }

    if (canAttack) {
        btn.classList.remove("hidden");
        if (attackMode) {
            btn.textContent = "✕ CANCEL ATTACK";
            btn.classList.add("cancel-mode");
        } else {
            btn.textContent = "⚔ ATTACK";
            btn.classList.remove("cancel-mode");
        }
    } else {
        btn.classList.add("hidden");
    }
}

function toggleAttackMode() {
    if (diceRolling || attackInFlight
        || !document.getElementById("transferOverlay").classList.contains("hidden")) {
        return;
    }

    if (attackMode) {
        attackMode = null;
        setMsg("Attack cancelled. Roll the die or choose another action.");
    } else {
        attackMode = { phase: "selectShooter" };
        setMsg("Choose one of your armed positions marked SELECT SHOOTER.");
    }
    updateAttackBanner();
    updateAttackBtn();
    renderBoard();
}

function updateAttackBanner() {
    const banner = document.getElementById("attackBanner");
    document.body.classList.toggle("attacking", Boolean(attackMode));
    if (!attackMode) {
        banner.classList.add("hidden");
        return;
    }

    banner.textContent = attackMode.phase === "selectTarget"
        ? "STEP 2  ·  Choose an enemy gun hero"
        : "STEP 1  ·  Choose one of your armed heroes";
    banner.classList.remove("hidden");
}

// ─── BOARD RENDERING ──────────────────────────────────────────────────────────
function renderBoard() {
    const board = document.getElementById("gameBoard");
    board.innerHTML = "";

    playerData.forEach((player, pIdx) => {
        const isActive = pIdx === currentPlayer;

        const col = document.createElement("div");
        col.className = "board-player" + (isActive ? " current" : "");
        col.style.setProperty("--accent", `var(--p${pIdx + 1})`);

        const heading = document.createElement("h3");
        heading.textContent = player.name;
        col.appendChild(heading);
        if (multiplayerMode && !player.connected) {
            const connectionStatus = document.createElement("p");
            connectionStatus.className = "board-player-status offline";
            connectionStatus.textContent = "OFFLINE · RECONNECTING";
            col.appendChild(connectionStatus);
        }

        const slotsRow = document.createElement("div");
        slotsRow.className = "slots-row";

        positions.forEach(num => {
            const stage   = player.positions[num];
            const isElim  = player.eliminated[num];
            const ammo    = player.ammo[num];
            const isGun   = stage >= 4 && !isElim;   // stage 4 = gun, stage 5 = gun+armed
            const isArmed = isGun && ammo > 0;
            const isTargetable = isGun;

            const slot = document.createElement("div");
            slot.className = "slot"
                + (isElim  ? " eliminated" : "")
                + (isArmed ? " complete"   : "");
            slot.dataset.pos = String(num);

            let slotAction = null;
            let isSelectedShooter = false;
            if (!attackInFlight && attackMode) {
                if (attackMode.phase === "selectShooter" && isActive && isArmed) {
                    slotAction = {
                        cue: "SELECT SHOOTER",
                        label: `Select ${player.name}'s Position ${num} as shooter (${stages[stage]}, ${ammo} ${ammo === 1 ? "bullet" : "bullets"})`,
                        action: () => selectShooter(num),
                        stateClass: "selectable-shooter"
                    };
                } else if (attackMode.phase === "selectTarget" && !isActive && isTargetable) {
                    slotAction = {
                        cue: "FIRE AT TARGET",
                        label: `Target ${player.name}'s Position ${num} (${stages[stage]})`,
                        action: () => fireAt(attackMode.from, pIdx, num),
                        stateClass: "selectable-target"
                    };
                } else if (attackMode.phase === "selectTarget" && isActive
                    && isArmed && num === attackMode.from) {
                    slot.classList.add("shooter-active");
                    isSelectedShooter = true;
                }
            }

            // ── Slot content ────────────────────────────────────────────────
            const label = document.createElement("strong");
            label.textContent = "POS " + num;
            slot.appendChild(label);

            const pips = document.createElement("div");
            pips.className = "stage-pips";
            pips.setAttribute("aria-hidden", "true");
            for (let step = 1; step <= 5; step++) {
                const pip = document.createElement("span");
                if (!isElim && step <= stage) pip.className = "on";
                pips.appendChild(pip);
            }
            slot.appendChild(pips);

            const cv = document.createElement("canvas");
            cv.width  = 160;
            cv.height = 120;
            cv.className = "character-canvas";
            slot.appendChild(cv);
            drawCharacter(cv, isElim ? -1 : stage, ammo);

            const info = document.createElement("p");
            if (isElim) {
                info.textContent = "✕ ELIMINATED";
                info.style.color = "#c00";
            } else if (isArmed) {
                info.className = "ammo-status";
                const charges = document.createElement("span");
                charges.className = "ammo-charges";
                charges.setAttribute("aria-hidden", "true");
                for (let charge = 0; charge < Math.min(ammo, 3); charge++) {
                    const icon = document.createElement("span");
                    icon.textContent = "⚡";
                    charges.appendChild(icon);
                }
                const count = document.createElement("span");
                count.className = "ammo-count";
                count.textContent = `×${ammo}`;
                const accessibleStatus = document.createElement("span");
                accessibleStatus.className = "visually-hidden";
                accessibleStatus.textContent = `Armed with ${ammo} bullet${ammo === 1 ? "" : "s"}`;
                info.append(charges, count, accessibleStatus);
            } else if (isGun) {
                info.textContent = "🔫 Gun (no ammo)";
            } else {
                info.textContent = stages[stage];
            }
            slot.appendChild(info);

            if (slotAction) {
                makeSlotAction(slot, slotAction.cue, slotAction.label, slotAction.action, slotAction.stateClass);
            } else if (isSelectedShooter) {
                addSlotCue(slot, "SHOOTER SELECTED");
            }

            slotsRow.appendChild(slot);
        });

        col.appendChild(slotsRow);
        board.appendChild(col);
    });
}

function handleOnlineRoomState(packet) {
    if (!packet || !packet.room || !multiplayerMode) return;
    const room = packet.room;
    const event = packet.event;
    const previousTurnId = onlineRoom?.players[onlineRoom.currentPlayer]?.id || null;
    const nextTurnId = room.players[room.currentPlayer]?.id || null;
    const turnChanged = previousTurnId !== null && previousTurnId !== nextTurnId;

    onlineRoom = room;
    playerData.length = 0;
    room.players.forEach(player => {
        playerData.push({
            id: player.id,
            name: player.name,
            connected: player.connected,
            positions: { ...player.positions },
            eliminated: { ...player.eliminated },
            ammo: { ...player.ammo },
            left: Boolean(player.left),
            miss: { 1:0, 2:0, 3:0, 4:0, 5:0 },
            drawings: player.drawings || { 1:{}, 2:{}, 3:{}, 4:{}, 5:{} },
            weapons: player.weapons || { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" }
        });
    });
    currentPlayer = room.currentPlayer;

    if (room.pendingTransfer === null && !document.getElementById("transferOverlay").classList.contains("hidden")) {
        closeOnlineTransferOverlay();
    }

    if (room.phase === "lobby") {
        attackMode = null;
        renderOnlineRoom(room);
        return;
    }

    if (event?.type === "game_started" || turnChanged) {
        attackMode = null;
        resetOnlineDice();
        if (event?.type === "game_started") {
            const victory = document.getElementById("victoryScreen");
            if (victory) victory.classList.add("hidden");
        }
    }

    if (room.phase === "playing" || room.phase === "finished") {
        roomScreen.classList.add("hidden");
        onlineScreen.classList.add("hidden");
        homeScreen.classList.add("hidden");
        lobbyScreen.classList.add("hidden");
        gameScreen.classList.remove("hidden");

        if (event?.type === "attack") attackInFlight = true;
        renderOnlineGame(room, event);

        if (event?.type === "roll") {
            animateOnlineRoll(event);
        } else if (event?.type === "attack") {
            playOnlineAttackEffect(event, room);
        } else if (room.pendingTransfer && room.pendingTransfer.playerId === myPlayerId
            && document.getElementById("transferOverlay").classList.contains("hidden")) {
            showOnlineTransferOverlay(room.pendingTransfer);
        }

        if (room.phase === "finished" && event?.type !== "attack") {
            showWinner(room.winnerName);
        }
    }
}

function renderOnlineGame(room, event = null) {
    const current = room.players[room.currentPlayer];
    const myTurn = current?.id === myPlayerId;
    const pendingTransfer = Boolean(room.pendingTransfer);
    const diceFace = document.getElementById("diceFace");
    const rollButton = document.getElementById("submitPage");
    const nextButton = document.getElementById("nextTurn");

    document.getElementById("turnTitle").textContent =
        `${current?.name || "PLAYER"}'S TURN`.toUpperCase();
    diceFace.classList.remove("rolling", "landed");
    const shownRoll = room.hasRolled && room.lastRoll?.playerId === current?.id
        ? String(room.lastRoll.roll)
        : "?";
    diceFace.querySelector("span").textContent = shownRoll;
    diceFace.setAttribute("aria-label", shownRoll === "?"
        ? "Die ready to roll"
        : `Die shows ${shownRoll}`);

    rollButton.textContent = room.hasRolled ? "ROLL USED" : "ROLL DICE";
    rollButton.disabled = !myTurn || room.hasRolled || pendingTransfer || diceRolling;
    rollButton.classList.toggle("hidden", Boolean(room.hasRolled));
    nextButton.textContent = "END TURN";
    nextButton.classList.toggle("hidden", !myTurn || !room.canEndTurn || pendingTransfer);
    nextButton.disabled = pendingTransfer;

    if (room.pendingTransfer) {
        setMsg(room.pendingTransfer.playerId === myPlayerId
            ? "Choose where to move the rescued bullets."
            : `Waiting for ${room.pendingTransfer.playerName} to handle a bullet transfer.`);
    } else if (event?.type === "roll") {
        setMsg(event.message);
    } else if (event?.type === "attack") {
        setMsg(event.message);
    } else if (event?.type === "transfer_expired") {
        setMsg("The bullet transfer timed out; the bullets were discarded.");
    } else if (!current?.connected) {
        setMsg(`${current?.name || "The current player"} is offline. Their turn will be skipped if they do not reconnect.`);
    } else if (!myTurn) {
        setMsg(`Waiting for ${current?.name || "the next player"}...`);
    } else if (room.hasRolled) {
        setMsg(hasAmmo(playerData[currentPlayer])
            ? "Roll used. Attack with your remaining bullets or end your turn."
            : "Roll used. End your turn when you are ready.");
    } else {
        setMsg(hasAmmo(playerData[currentPlayer])
            ? "Roll the die, or attack with an armed Gun Hero."
            : "Roll the die to develop one of your characters.");
    }

    renderBoard();
    updateAttackBtn();
}

function resetOnlineDice() {
    if (onlineRollTimer) window.clearTimeout(onlineRollTimer);
    onlineRollTimer = 0;
    diceRolling = false;
    const diceFace = document.getElementById("diceFace");
    diceFace.classList.remove("rolling", "landed");
    document.getElementById("submitPage").classList.remove("hidden");
}

function animateOnlineRoll(event) {
    const diceFace = document.getElementById("diceFace");
    diceRolling = true;
    diceFace.classList.remove("rolling", "landed");
    void diceFace.offsetWidth;
    diceFace.classList.add("rolling");
    updateAttackBtn();
    if (onlineRollTimer) window.clearTimeout(onlineRollTimer);
    onlineRollTimer = window.setTimeout(() => {
        onlineRollTimer = 0;
        diceRolling = false;
        diceFace.classList.remove("rolling");
        diceFace.classList.add("landed");
        diceFace.querySelector("span").textContent = String(event.roll);
        diceFace.setAttribute("aria-label", `Die shows ${event.roll}`);
        window.setTimeout(() => diceFace.classList.remove("landed"), 450);
        updateAttackBtn();
    }, 750);
}

async function rollOnlineDice() {
    if (!onlineRoom || onlineRoom.phase !== "playing"
        || onlineRoom.players[onlineRoom.currentPlayer]?.id !== myPlayerId
        || onlineRoom.hasRolled || onlineRoom.pendingTransfer || diceRolling) {
        return;
    }
    const button = document.getElementById("submitPage");
    button.disabled = true;
    button.textContent = "ROLLING...";
    try {
        const result = await emitOnline("roll_dice");
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        setMsg(error.message);
        renderOnlineGame(onlineRoom);
    }
}

async function submitOnlineAttack(fromPos, targetPlayerId, targetPos) {
    attackMode = null;
    attackInFlight = true;
    updateAttackBanner();
    updateAttackBtn();
    renderBoard();
    try {
        const result = await emitOnline("attack", { fromPos, targetPlayerId, targetPos });
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        attackInFlight = false;
        setMsg(error.message);
        if (onlineRoom) renderOnlineGame(onlineRoom);
    }
}

async function endOnlineTurn() {
    try {
        const result = await emitOnline("next_turn");
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        setMsg(error.message);
    }
}

function playOnlineAttackEffect(event, room) {
    const finish = () => {
        attackInFlight = false;
        if (event.winnerId) {
            showEffect("🏆 VICTORY!", `${event.winnerName} WINS!`, () => {
                showWinner(event.winnerName);
            }, 2000);
            return;
        }
        renderOnlineGame(room);
        if (room.pendingTransfer?.playerId === myPlayerId) {
            showOnlineTransferOverlay(room.pendingTransfer);
        }
    };
    if (window.DoodleKillFx) window.DoodleKillFx.play(document.body, event, finish);
    else showEffect(event.title, event.message, finish);
}

function showOnlineTransferOverlay(transfer) {
    if (!multiplayerMode || transfer.playerId !== myPlayerId) return;
    const overlay = document.getElementById("transferOverlay");
    if (!overlay.classList.contains("hidden")) return;

    const box = document.createElement("div");
    box.className = "transfer-box";
    const icon = document.createElement("div");
    icon.className = "transfer-icon";
    icon.textContent = "↩";
    const title = document.createElement("h2");
    title.id = "transferTitle";
    title.textContent = "BULLET RESCUE!";
    const description = document.createElement("p");
    description.id = "transferDescription";
    description.textContent =
        `Your Position ${transfer.fromPos} was eliminated. Choose a live gun position for ${transfer.bullets} rescued bullet(s):`;
    const options = document.createElement("div");
    options.className = "transfer-options";
    const skip = document.createElement("button");
    skip.className = "transfer-skip-btn";
    skip.textContent = "✗ Discard – lose the bullets";
    box.append(icon, title, description, options, skip);

    transfer.options.forEach(position => {
        const button = document.createElement("button");
        button.className = "transfer-btn";
        button.textContent = `Position ${position} — send all ${transfer.bullets} bullet(s) here`;
        button.addEventListener("click", () => completeOnlineTransfer({ toPos: position }));
        options.appendChild(button);
    });
    skip.addEventListener("click", () => completeOnlineTransfer(null, true));
    overlay.replaceChildren(box);
    overlay.classList.remove("hidden");
    gameScreen.inert = true;
    gameScreen.setAttribute("aria-hidden", "true");
    overlay.onkeydown = event => {
        if (event.key !== "Tab") return;
        const focusable = Array.from(overlay.querySelectorAll("button:not(:disabled)"));
        if (!focusable.length) return;
        if (event.shiftKey && document.activeElement === focusable[0]) {
            event.preventDefault();
            focusable[focusable.length - 1].focus();
        } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
            event.preventDefault();
            focusable[0].focus();
        }
    };
    overlay.querySelector("button").focus();
}

async function completeOnlineTransfer(payload, skip = false) {
    const buttons = document.querySelectorAll("#transferOverlay button");
    buttons.forEach(button => { button.disabled = true; });
    try {
        const result = skip
            ? await emitOnline("skip_transfer")
            : await emitOnline("transfer_bullets", payload);
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        const overlay = document.getElementById("transferOverlay");
        const description = overlay.querySelector("#transferDescription");
        if (description) description.textContent = error.message;
        buttons.forEach(button => { button.disabled = false; });
    }
}

function closeOnlineTransferOverlay() {
    const overlay = document.getElementById("transferOverlay");
    overlay.classList.add("hidden");
    overlay.onkeydown = null;
    overlay.replaceChildren();
    gameScreen.inert = false;
    gameScreen.removeAttribute("aria-hidden");
}

function addSlotCue(slot, text) {
    const cue = document.createElement("span");
    cue.className = "slot-action-cue";
    cue.textContent = text;
    slot.appendChild(cue);
}

function makeSlotAction(slot, cueText, accessibleName, action, stateClass) {
    slot.classList.add(stateClass);
    slot.setAttribute("role", "button");
    slot.setAttribute("aria-label", accessibleName);
    slot.tabIndex = 0;
    addSlotCue(slot, cueText);
    slot.addEventListener("click", action);
    slot.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            action();
        }
    });
}

// ─── ATTACK PHASE 1: SELECT SHOOTER ──────────────────────────────────────────
function selectShooter(fromPos) {
    if (diceRolling || attackInFlight) return;
    attackMode = { phase: "selectTarget", from: fromPos };
    updateAttackBanner();
    setMsg(`Position ${fromPos} selected as shooter! Choose an enemy gun hero marked FIRE AT TARGET.`);
    updateAttackBtn();
    renderBoard();
}

// ─── ATTACK PHASE 2: FIRE AT TARGET ──────────────────────────────────────────
function fireAt(fromPos, targetPlayerIdx, targetPos) {
    if (attackInFlight || diceRolling) return;
    const attacker = playerData[currentPlayer];
    const target   = playerData[targetPlayerIdx];

    if (multiplayerMode) {
        if (target) submitOnlineAttack(fromPos, target.id, targetPos);
        return;
    }

    // Attacks can only eliminate a live enemy position that has developed a gun.
    if (attacker.ammo[fromPos] <= 0)         return;
    if (target.positions[targetPos] < 4)      return;
    if (target.eliminated[targetPos])        return;

    attackInFlight = true;
    attackMode     = null;
    updateAttackBanner();

    // Spend 1 bullet from selected shooter
    attacker.ammo[fromPos]--;

    // Capture target's bullets before wiping
    const rescueBullets = target.ammo[targetPos];

    // Eliminate target's position
    target.positions[targetPos]  = 0;
    target.eliminated[targetPos] = true;
    target.ammo[targetPos]       = 0;

    const words = ["POW!", "ZAP!", "BAM!", "ZORCH!", "KA-BOOM!"];
    showEffect(
        words[Math.floor(Math.random() * words.length)],
        `💥 ${target.name.toUpperCase()} — Position ${targetPos} ELIMINATED!`,
        () => {
            attackInFlight = false;

            // ── Victory check ──────────────────────────────────────────────
            const allEnemiesDone = playerData.every((pl, i) =>
                i === currentPlayer || isEliminated(pl));
            if (allEnemiesDone) {
                showEffect("🏆 VICTORY!", attacker.name.toUpperCase() + " WINS!", () => {
                    showWinner(attacker.name);
                }, 2000);
                return;
            }

            // ── Bullet rescue: does the eliminated owner have other gun-heroes? ──
            if (rescueBullets > 0) {
                const otherGuns = positions.filter(n =>
                    n !== targetPos &&
                    target.positions[n] >= 4 &&
                    !target.eliminated[n]
                );
                if (otherGuns.length > 0) {
                    // Show transfer overlay for the target player
                    showTransferOverlay(target, targetPlayerIdx, targetPos, rescueBullets, otherGuns);
                    return;
                }
                // No other gun-heroes → bullets simply lost
            }

            afterAttack();
        }
    );
}

function afterAttack() {
    renderBoard();
    updateAttackBtn();

    const p   = playerData[currentPlayer];
    const rem = positions.reduce((sum, n) =>
        sum + (p.eliminated[n] ? 0 : p.ammo[n]), 0);

    if (rem > 0) {
        setMsg(`Hit! You still have ${rem} bullet(s). Click ⚔ ATTACK again or end your turn.`);
    } else {
        setMsg("All bullets spent. End your turn.");
    }

    document.getElementById("nextTurn").classList.remove("hidden");
    document.getElementById("nextTurn").focus();
}

// ─── BULLET TRANSFER (rescued from eliminated position) ───────────────────────
function showTransferOverlay(targetPlayer, targetIdx, fromPos, bullets, options) {
    const ov = document.getElementById("transferOverlay");
    const box = document.createElement("div");
    box.className = "transfer-box";
    box.innerHTML = `
        <div class="transfer-icon">↩</div>
        <h2 id="transferTitle">BULLET RESCUE!</h2>
        <p id="transferDescription"></p>
        <div class="transfer-options" id="transferOpts"></div>
        <button id="transferSkip" class="transfer-skip-btn">✗ Discard – lose the bullets</button>
    `;
    const description = box.querySelector("#transferDescription");
    description.textContent =
        `${targetPlayer.name}'s Position ${fromPos} was eliminated. `
        + `Pass the device to ${targetPlayer.name} to choose a live blaster for `
        + `${bullets} rescued bullet(s):`;
    ov.replaceChildren(box);
    ov.classList.remove("hidden");
    gameScreen.inert = true;
    gameScreen.setAttribute("aria-hidden", "true");

    const opts = box.querySelector("#transferOpts");
    options.forEach(pos => {
        const btn = document.createElement("button");
        btn.className = "transfer-btn";
        btn.textContent = `Position ${pos} — send all ${bullets} bullet(s) here`;
        btn.addEventListener("click", () => {
            playerData[targetIdx].ammo[pos] += bullets;
            if (playerData[targetIdx].positions[pos] === 4) {
                playerData[targetIdx].positions[pos] = 5;
            }
            closeTransferOverlay();
        });
        opts.appendChild(btn);
    });

    box.querySelector("#transferSkip").addEventListener("click", () => {
        closeTransferOverlay();
    });

    ov.onkeydown = event => {
        if (event.key !== "Tab") return;
        const focusable = Array.from(ov.querySelectorAll("button:not(:disabled)"));
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };
    ov.querySelector(".transfer-btn, #transferSkip").focus();

    function closeTransferOverlay() {
        ov.classList.add("hidden");
        ov.onkeydown = null;
        gameScreen.inert = false;
        gameScreen.removeAttribute("aria-hidden");
        afterAttack();
    }
}

// ─── DICE ROLL ────────────────────────────────────────────────────────────────
document.getElementById("submitPage").addEventListener("click", () => {
    if (multiplayerMode) {
        rollOnlineDice();
        return;
    }
    if (rollSubmitted) return;

    rollSubmitted = true;
    diceRolling = true;
    const rollButton = document.getElementById("submitPage");
    const diceFace = document.getElementById("diceFace");
    rollButton.disabled = true;
    diceFace.classList.remove("rolling");
    void diceFace.offsetWidth;
    diceFace.classList.add("rolling");

    // Cancel any active attack mode before rolling.
    if (attackMode) { attackMode = null; }
    updateAttackBanner();
    updateAttackBtn();

    const pBeforeRoll = playerData[currentPlayer];
    const live = positions.filter(num => !pBeforeRoll.eliminated[num]);
    const roll = window.DoodleDice.rollDie(
        pBeforeRoll.miss,
        live,
        (min, max) => min + Math.floor(Math.random() * (max - min))
    );
    setMsg("🎲 Rolling...");

    window.setTimeout(() => {
        diceRolling = false;
        diceFace.classList.remove("rolling");
        diceFace.classList.add("landed");
        window.setTimeout(() => diceFace.classList.remove("landed"), 450);
        rollButton.textContent = "ROLL USED";
        rollButton.classList.add("hidden");
        diceFace.querySelector("span").textContent = String(roll);
        diceFace.setAttribute("aria-label", `Die shows ${roll}`);
        document.getElementById("nextTurn").classList.remove("hidden");

        const p = playerData[currentPlayer];
        const num = positions[roll - 1];
        const stage = p.positions[num];
        let floatingLabel = "";

        if (p.eliminated[num]) {
            setMsg(`🎲 Rolled ${roll} → Position ${num} was eliminated — cannot develop.`);
        } else if (stage < 5) {
            p.positions[num]++;
            floatingLabel = "LEVEL UP";
            if (p.positions[num] === 5) {
                p.ammo[num] = 1;
                setMsg(`🎲 Rolled ${roll} → Position ${num}: GUN HERO unlocked! +1 bullet loaded.`);
            } else {
                setMsg(`🎲 Rolled ${roll} → Position ${num}: ${stages[p.positions[num]]} added.`);
            }
        } else {
            // Already fully developed — stack +1 bullet
            p.ammo[num]++;
            floatingLabel = "+1 ⚡";
            setMsg(`🎲 Rolled ${roll} → Position ${num} already a Gun Hero — +1 bullet stacked! (${p.ammo[num]} total)`);
        }

        renderBoard();
        const developedSlot = Array.from(document.querySelectorAll(".board-player.current .slot"))
            .find(slot => slot.dataset.pos === String(num));
        if (developedSlot && floatingLabel) {
            developedSlot.classList.add("character-level-up");
            const floatUp = document.createElement("span");
            floatUp.className = "float-up";
            floatUp.textContent = floatingLabel;
            developedSlot.appendChild(floatUp);
            window.setTimeout(() => {
                developedSlot.classList.remove("character-level-up");
                floatUp.remove();
            }, 950);
        }
        updateAttackBtn();
    }, 750);
});

// ─── LEAVE / NEXT PLAYER ─────────────────────────────────────────────────────
document.getElementById("leaveGameBtn").addEventListener("click", async () => {
    if (!window.confirm("Leave this game? This will forfeit your position.")) return;
    if (multiplayerMode) {
        await leaveOnlineRoom();
        return;
    }
    gameScreen.classList.add("hidden");
    homeScreen.classList.remove("hidden");
});

document.getElementById("nextTurn").addEventListener("click", () => {
    if (multiplayerMode) {
        endOnlineTurn();
        return;
    }
    let next = (currentPlayer + 1) % playerData.length;
    let tries = 0;
    while (isEliminated(playerData[next]) && tries < playerData.length) {
        next = (next + 1) % playerData.length;
        tries++;
    }
    currentPlayer = next;
    startTurn();
});

// ─── HERO DRAWING ─────────────────────────────────────────────────────────────
function drawCharacter(canvas, stage, ammo) {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const sc = canvas.width / 180;
    function s(v) { return v * sc; }
    const cx = canvas.width / 2;
    function x(v) { return cx + s(v - 72); }
    const outline = "#20243a";
    const skin = "#ffd3a1";
    const jacket = "#5269e8";

    ctx.lineWidth = s(3);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = outline;
    ctx.fillStyle = outline;

    if (stage === -1) {
        ctx.strokeStyle = "#c00";
        ctx.lineWidth   = s(5);
        const margin = s(20);
        ctx.beginPath();
        ctx.moveTo(margin, s(10)); ctx.lineTo(canvas.width - margin, s(100));
        ctx.moveTo(canvas.width - margin, s(10)); ctx.lineTo(margin, s(100));
        ctx.stroke();
        ctx.font      = `bold ${s(14)}px Courier New`;
        ctx.fillStyle = "#c00";
        ctx.textAlign = "center";
        ctx.fillText("ELIMINATED", cx, s(115));
        return;
    }

    if (stage === 0) {
        ctx.font      = `${s(13)}px Courier New`;
        ctx.fillStyle = "#bbb";
        ctx.textAlign = "center";
        ctx.fillText("— waiting —", cx, canvas.height / 2 + s(5));
        return;
    }

    ctx.fillStyle = "rgba(32, 36, 58, 0.12)";
    ctx.beginPath();
    ctx.ellipse(cx, s(112), s(35), s(5), 0, 0, Math.PI * 2);
    ctx.fill();

    // Warm face with a swept hair shape makes the evolving figure feel alive.
    ctx.fillStyle = skin;
    ctx.strokeStyle = outline;
    ctx.lineWidth = s(2.5);
    ctx.beginPath();
    ctx.arc(cx, s(24), s(16), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = outline;
    ctx.beginPath();
    ctx.moveTo(cx - s(15), s(20));
    ctx.quadraticCurveTo(cx - s(12), s(3), cx + s(1), s(8));
    ctx.quadraticCurveTo(cx + s(11), s(5), cx + s(16), s(17));
    ctx.quadraticCurveTo(cx + s(4), s(13), cx - s(3), s(18));
    ctx.quadraticCurveTo(cx - s(9), s(22), cx - s(15), s(20));
    ctx.fill();

    // Jacket, articulated arms and boots appear as the character develops.
    if (stage >= 2) {
        ctx.fillStyle = jacket;
        ctx.strokeStyle = outline;
        ctx.lineWidth = s(2.5);
        ctx.beginPath();
        ctx.moveTo(cx - s(10), s(42));
        ctx.quadraticCurveTo(cx, s(37), cx + s(10), s(42));
        ctx.lineTo(cx + s(13), s(69));
        ctx.quadraticCurveTo(cx, s(76), cx - s(13), s(69));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = jacket;
        ctx.lineWidth = s(7);
        ctx.beginPath();
        ctx.moveTo(cx - s(9), s(46));
        ctx.lineTo(cx - s(23), s(64));
        ctx.lineTo(cx - s(29), s(72));
        ctx.moveTo(cx + s(9), s(46));
        ctx.lineTo(cx + s(22), s(57));
        ctx.lineTo(x(111), s(54));
        ctx.stroke();

        ctx.fillStyle = skin;
        ctx.strokeStyle = outline;
        ctx.lineWidth = s(2);
        ctx.beginPath();
        ctx.arc(cx - s(29), s(73), s(4), 0, Math.PI * 2);
        ctx.arc(x(112), s(54), s(4), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.strokeStyle = outline;
        ctx.lineWidth = s(6);
        ctx.beginPath();
        ctx.moveTo(cx - s(6), s(72));
        ctx.lineTo(cx - s(15), s(94));
        ctx.lineTo(cx - s(22), s(105));
        ctx.moveTo(cx + s(6), s(72));
        ctx.lineTo(cx + s(15), s(94));
        ctx.lineTo(cx + s(22), s(105));
        ctx.stroke();

        ctx.strokeStyle = "#f0b938";
        ctx.lineWidth = s(3);
        ctx.beginPath();
        ctx.moveTo(cx - s(26), s(106));
        ctx.lineTo(cx - s(16), s(106));
        ctx.moveTo(cx + s(18), s(106));
        ctx.lineTo(cx + s(28), s(106));
        ctx.stroke();

        ctx.fillStyle = "#f6c84b";
        ctx.fillRect(cx - s(3), s(53), s(6), s(8));
    }

    // FACE
    if (stage >= 3) {
        ctx.fillStyle = outline;
        ctx.beginPath();
        ctx.arc(cx - s(5), s(23), s(1.8), 0, Math.PI * 2);
        ctx.arc(cx + s(5), s(23), s(1.8), 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#b94c52";
        ctx.lineWidth = s(1.8);
        ctx.beginPath();
        ctx.arc(cx, s(27), s(4), 0.15, Math.PI - 0.15);
        ctx.stroke();
    }

    // Comic-style blaster with a bright barrel.
    if (stage >= 4) {
        ctx.fillStyle = "#566176";
        ctx.strokeStyle = outline;
        ctx.lineWidth = s(2);
        ctx.fillRect(x(108), s(47), s(27), s(13));
        ctx.strokeRect(x(108), s(47), s(27), s(13));
        ctx.fillStyle = "#f6c84b";
        ctx.fillRect(x(131), s(50), s(17), s(5));
        ctx.beginPath();
        ctx.moveTo(x(117), s(59));
        ctx.lineTo(x(121), s(67));
        ctx.stroke();
    }

    // Loaded energy shots.
    if (stage >= 4 && ammo > 0) {
        const loaded  = ammo;
        const display = Math.min(loaded, 8);
        for (let i = 0; i < display; i++) {
            const bulletX = x(110) + (i % 4) * s(9);
            const bulletY = s(83) + Math.floor(i / 4) * s(10);
            ctx.beginPath();
            ctx.fillStyle = "#ffb92e";
            ctx.strokeStyle = "#b66c13";
            ctx.lineWidth = s(1);
            ctx.arc(bulletX, bulletY, s(4), 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
        if (loaded > 8) {
            ctx.font      = `${s(10)}px Courier New`;
            ctx.fillStyle = "#555";
            ctx.textAlign = "left";
            ctx.fillText(`+${loaded - 8}`, x(140), s(100));
        }
    }
}

// ─── BATTLE EFFECT OVERLAY ────────────────────────────────────────────────────
function showEffect(title, message, cb, ms = 1800) {
    const ov = document.getElementById("battleEffect");
    const background = Array.from(gameScreen.children);
    document.body.classList.add("shake");
    window.setTimeout(() => document.body.classList.remove("shake"), 500);
    document.getElementById("effectText").textContent    = title;
    document.getElementById("effectMessage").textContent = message;
    background.forEach(child => {
        child.inert = true;
        child.setAttribute("aria-hidden", "true");
    });
    ov.classList.remove("hidden");
    ov.focus();
    setTimeout(() => {
        ov.classList.add("hidden");
        background.forEach(child => {
            child.inert = false;
            child.removeAttribute("aria-hidden");
        });
        if (cb) cb();
        else msgEl().focus();
    }, ms);
}

function createConfetti(container) {
    const colors = ["#22e0ff", "#ff3d9a", "#ffc23d", "#7dff6b", "#a86bff"];
    const pieces = document.createDocumentFragment();
    for (let i = 0; i < 32; i++) {
        const piece = document.createElement("i");
        piece.style.setProperty("--confetti-x", `${Math.random() * 100}%`);
        piece.style.setProperty("--confetti-delay", `${Math.random() * 0.8}s`);
        piece.style.setProperty("--confetti-color", colors[Math.floor(Math.random() * colors.length)]);
        pieces.appendChild(piece);
    }
    container.replaceChildren(pieces);
}

// ─── VICTORY SCREEN ───────────────────────────────────────────────────────────
function showWinner(winnerName) {
    gameScreen.classList.add("hidden");

    let vs = document.getElementById("victoryScreen");
    if (!vs) {
        vs = document.createElement("section");
        vs.id = "victoryScreen";
        document.querySelector(".container").appendChild(vs);
    }

    vs.setAttribute("aria-labelledby", "victoryTitle");
    vs.tabIndex = -1;
    vs.innerHTML = `
        <div class="victory-box">
            <div class="confetti" aria-hidden="true"></div>
            <div class="trophy">🏆</div>
            <h1 id="victoryTitle">VICTORY!</h1>
            <p class="subtitle">The battle is over</p>
            <h2 id="winnerName" class="winner-name"></h2>
            <p class="winner-sub">eliminated every opponent by clearing all five positions</p>
            <div class="victory-hero">
                <canvas id="winnerCanvas" width="180" height="140"></canvas>
            </div>
            <div class="victory-actions">
                <button id="playAgainBtn">⚔ PLAY AGAIN</button>
                <button id="newGameBtn" class="secondary-btn">🏠 HOME</button>
            </div>
            <footer>DRAW • PLAY • BATTLE</footer>
        </div>
    `;
    vs.querySelector("#winnerName").textContent = winnerName;
    vs.classList.remove("hidden");
    createConfetti(vs.querySelector(".confetti"));
    drawCharacter(document.getElementById("winnerCanvas"), 5, 1);

    const playAgainButton = document.getElementById("playAgainBtn");
    const newGameButton = document.getElementById("newGameBtn");
    if (multiplayerMode) {
        const isHost = onlineRoom?.hostPlayerId === myPlayerId;
        playAgainButton.textContent = isHost ? "⚔ PLAY AGAIN" : "WAITING FOR HOST";
        playAgainButton.disabled = !isHost;
        newGameButton.textContent = "LEAVE ROOM";
    }

    playAgainButton.addEventListener("click", async () => {
        if (multiplayerMode) {
            try {
                const result = await emitOnline("restart_game");
                if (!result.ok) throw new Error(result.error);
            } catch (error) {
                setMsg(error.message);
            }
            return;
        }
        vs.classList.add("hidden");
        gameScreen.classList.remove("hidden");
        const names = playerData.map(p => p.name);
        playerData.length = 0;
        names.forEach(name => {
            playerData.push({
                name,
                positions:  { 1:0, 2:0, 3:0, 4:0, 5:0 },
                eliminated: { 1:false, 2:false, 3:false, 4:false, 5:false },
                ammo:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
                miss:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
                drawings:   { 1:{}, 2:{}, 3:{}, 4:{}, 5:{} },
                weapons:    { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" }
            });
        });
        currentPlayer  = 0; rollSubmitted = false; diceRolling = false;
        attackInFlight = false; attackMode = null;
        startTurn();
    });

    newGameButton.addEventListener("click", () => {
        if (multiplayerMode) {
            leaveOnlineRoom();
            return;
        }
        vs.classList.add("hidden");
        homeScreen.classList.remove("hidden");
    });
    playAgainButton.focus();
}

restoreSavedOnlineRoom();
