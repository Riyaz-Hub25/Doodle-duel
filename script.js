// ═══════════════════════════════════════════════════════════════════════════════
// DOODLE DUEL — script.js
//
// RULES:
//  • Roll 1–5 → develop the matching position (1, 2, 3, 4, 5)
//  • Stage 4 selects a weapon; stage 5 grants a bullet. Further rolls add bullets.
//  • To attack: player selects their own armed position, then an enemy weapon position.
//  • Only live opponent positions with a selected weapon can be targeted.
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
let autoDrawEnabled = false;
let onlineRoom      = null;
let myPlayerId      = null;
let onlineSocket    = null;
let socketClientPromise = null;
let onlineSession   = null;
let onlineRollTimer = 0;
let onlineNeedsReconnect = false;
let leaveRequestPending = false;

// Attack mode state machine
// null                              → not attacking
// { phase:'selectShooter' }         → waiting for player to click their own gun slot
// { phase:'selectTarget', from:N }  → waiting for player to click an enemy gun slot
let attackMode = null;

// Transfer state
const playerData = [];
const positions  = [1, 2, 3, 4, 5];
const stages = ["Empty","Head","Body","Face","Weapon selected","Armed character"];
const DRAWING_STAGE_LABELS = [
    "Empty",
    "Head + face",
    "Head + face + body",
    "Character complete",
    "Weapon selected",
    "Armed character"
];
const LOCAL_DRAW_STEPS = [
    { key: "head_face", label: "head and face", parts: ["head", "face"] },
    { key: "body", label: "body", parts: ["body"] },
    { key: "arms_legs", label: "arms and legs", parts: ["arms", "legs"] }
];
const DRAWING_PART_REGIONS = {
    head: [{ left: 0.2, top: 0.04, right: 0.8, bottom: 0.4 }],
    face: [{ left: 0.3, top: 0.14, right: 0.7, bottom: 0.36 }],
    body: [{ left: 0.34, top: 0.38, right: 0.66, bottom: 0.72 }],
    arms: [
        { left: 0.12, top: 0.39, right: 0.42, bottom: 0.72 },
        { left: 0.58, top: 0.39, right: 0.88, bottom: 0.72 },
        { left: 0.42, top: 0.39, right: 0.58, bottom: 0.52 }
    ],
    legs: [{ left: 0.29, top: 0.72, right: 0.71, bottom: 0.98 }]
};
const LOCAL_BUILT_IN_DRAWINGS = {
    head: [[
        { x: 0.5, y: 0.06 }, { x: 0.34, y: 0.09 }, { x: 0.24, y: 0.2 },
        { x: 0.25, y: 0.31 }, { x: 0.38, y: 0.38 }, { x: 0.62, y: 0.38 },
        { x: 0.75, y: 0.31 }, { x: 0.76, y: 0.2 }, { x: 0.66, y: 0.09 },
        { x: 0.5, y: 0.06 }
    ]],
    face: [
        [{ x: 0.4, y: 0.2 }, { x: 0.44, y: 0.2 }],
        [{ x: 0.56, y: 0.2 }, { x: 0.6, y: 0.2 }],
        [{ x: 0.4, y: 0.29 }, { x: 0.5, y: 0.32 }, { x: 0.6, y: 0.29 }]
    ],
    body: [[{ x: 0.5, y: 0.42 }, { x: 0.5, y: 0.71 }]],
    arms: [
        [{ x: 0.5, y: 0.46 }, { x: 0.32, y: 0.54 }, { x: 0.16, y: 0.64 }],
        [{ x: 0.5, y: 0.46 }, { x: 0.68, y: 0.54 }, { x: 0.84, y: 0.64 }]
    ],
    legs: [
        [{ x: 0.5, y: 0.74 }, { x: 0.38, y: 0.96 }],
        [{ x: 0.5, y: 0.74 }, { x: 0.62, y: 0.96 }]
    ]
};
const MAX_LOCAL_DRAWING_STROKES = 128;
const MAX_LOCAL_DRAWING_POINTS = 5000;
let localPendingDraw = null;
let localDrawInterval = 0;
let onlineDrawingDraft = null;
let onlineWeaponSubmissionPosition = null;
const WEAPON_OPTIONS = [
    { value: "gun", label: "Gun", icon: "🔫" },
    { value: "knife", label: "Knife", icon: "🔪" },
    { value: "driller", label: "Driller", icon: "🛠️" },
    { value: "saw", label: "Saw", icon: "🪚" }
];

// ─── DOM ──────────────────────────────────────────────────────────────────────
const homeScreen  = document.getElementById("homeScreen");
const lobbyScreen = document.getElementById("lobbyScreen");
const gameScreen  = document.getElementById("gameScreen");
const onlineScreen = document.getElementById("onlineScreen");
const roomScreen = document.getElementById("roomScreen");
const playerInfo  = document.getElementById("playerInfo");
const playerCards = document.getElementById("playerCards");
const msgEl       = () => document.getElementById("gameMessage");
const autoDrawToggle = document.getElementById("autoDrawToggle");
const gameOptionsButton = document.getElementById("gameOptionsButton");
const gameOptionsMenu = document.getElementById("gameOptionsMenu");

function setGameOptionsOpen(open, focusMenu = false) {
    gameOptionsMenu.classList.toggle("hidden", !open);
    gameOptionsButton.setAttribute("aria-expanded", String(open));
    gameOptionsButton.setAttribute("aria-label", open ? "Close game options" : "Open game options");
    if (focusMenu) autoDrawToggle.focus();
}

gameOptionsButton.addEventListener("click", () => {
    const open = gameOptionsMenu.classList.contains("hidden");
    setGameOptionsOpen(open, open);
});

document.addEventListener("pointerdown", event => {
    if (gameOptionsMenu.classList.contains("hidden")
        || !(event.target instanceof Node)
        || gameOptionsMenu.contains(event.target)
        || gameOptionsButton.contains(event.target)) return;
    setGameOptionsOpen(false);
});

document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || gameOptionsMenu.classList.contains("hidden")) return;
    setGameOptionsOpen(false);
    gameOptionsButton.focus();
});

function updateAutoDrawToggle() {
    autoDrawToggle.setAttribute("aria-pressed", String(autoDrawEnabled));
    autoDrawToggle.textContent = `AUTO DRAW: ${autoDrawEnabled ? "ON" : "OFF"}`;
}

function resetAutoDrawPreference() {
    autoDrawEnabled = false;
    updateAutoDrawToggle();
}

autoDrawToggle.addEventListener("click", () => {
    autoDrawEnabled = !autoDrawEnabled;
    updateAutoDrawToggle();
    if (!autoDrawEnabled) return;

    const pending = activeDrawingDraft();
    if (pending && !pending.submitting) {
        completeDrawingEditor(pending, "auto");
        return;
    }
    setMsg("Auto Draw is on. Drawing steps will complete automatically.");
});
updateAutoDrawToggle();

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
    resetAutoDrawPreference();
    multiplayerMode = true;
    onlineRoom = result.room;
    myPlayerId = result.playerId;
    onlineDrawingDraft = null;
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
    if (leaveRequestPending) return;
    leaveRequestPending = true;
    try {
        const result = await emitOnline("leave_room");
        if (!result.ok) throw new Error(result.error);
        clearSavedOnlineSession();
        onlineRoom = null;
        onlineSession = null;
        myPlayerId = null;
        multiplayerMode = false;
        resetAutoDrawPreference();
        onlineDrawingDraft = null;
        attackMode = null;
        roomScreen.classList.add("hidden");
        gameScreen.classList.add("hidden");
        const victory = document.getElementById("victoryScreen");
        if (victory) victory.classList.add("hidden");
        onlineScreen.classList.remove("hidden");
        setOnlineMessage("You left the room.");
    } catch (error) {
        const status = gameScreen.classList.contains("hidden")
            ? document.getElementById("roomStatus")
            : msgEl();
        status.textContent = error.message;
    } finally {
        leaveRequestPending = false;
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
            onlineDrawingDraft = null;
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
    setGameOptionsOpen(false);
    resetLocalDrawing();
    resetAutoDrawPreference();
    playerData.length = 0;
    document.querySelectorAll(".player-name").forEach((inp, i) => {
        playerData.push({
            name:       inp.value.trim() || `Player ${i + 1}`,
            positions:  { 1:0, 2:0, 3:0, 4:0, 5:0 },
            eliminated: { 1:false, 2:false, 3:false, 4:false, 5:false },
            ammo:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
            miss:       { 1:0, 2:0, 3:0, 4:0, 5:0 },
            drawings:   { 1:{}, 2:{}, 3:{}, 4:{}, 5:{} },
            weapons:    { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" },
            weaponSelected: { 1:false, 2:false, 3:false, 4:false, 5:false }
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
        ? "🔫 You have armed positions! Click ⚔ ATTACK to pick your shooter, or roll the die."
        : "🎲 Roll the die to develop a character.");

    renderBoard();
}

function hasAmmo(p) {
    return positions.some(n => p.ammo[n] > 0 && !p.eliminated[n]);
}

function isWeaponSelected(player, position) {
    return player?.weaponSelected?.[position] === true;
}

function pendingWeaponPosition(player) {
    return positions.find(position =>
        player?.positions[position] === 4
        && !player.eliminated[position]
        && !isWeaponSelected(player, position)
    ) || null;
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
    const drawingWaiting = multiplayerMode && Boolean(onlineRoom?.pendingDraw);
    const canAttack = p && hasAmmo(p) && onlineTurn && !transferWaiting
        && !drawingWaiting && pendingWeaponPosition(p) === null
        && !attackInFlight && !diceRolling && !localPendingDraw;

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
        || localPendingDraw
        || (multiplayerMode && onlineRoom?.pendingDraw)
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
        ? "STEP 2  ·  Choose an enemy weapon position"
        : "STEP 1  ·  Choose one of your armed heroes";
    banner.classList.remove("hidden");
}

function clearLocalDrawingTimer() {
    if (localDrawInterval) window.clearInterval(localDrawInterval);
    localDrawInterval = 0;
}

function resetLocalDrawing() {
    clearLocalDrawingTimer();
    localPendingDraw = null;
}

function createDrawingDraft(playerIndex, position, stage, mode) {
    const step = LOCAL_DRAW_STEPS[stage];
    if (!step) return null;
    return {
        mode,
        playerIndex,
        position,
        stage,
        step,
        activePart: step.parts[0],
        parts: Object.fromEntries(step.parts.map(part => [part, []])),
        history: [],
        activeStroke: null,
        activePointerId: null,
        submitting: false,
        deadline: mode === "local" ? Date.now() + 45000 : null
    };
}

function reconcileOnlineDrawing(room) {
    const pending = room?.phase === "playing" ? room.pendingDraw : null;
    if (!pending || pending.playerId !== myPlayerId) {
        onlineDrawingDraft = null;
        return;
    }

    const stage = LOCAL_DRAW_STEPS.findIndex(step => step.key === pending.step);
    const playerIndex = room.players.findIndex(player => player.id === pending.playerId);
    if (stage < 0 || playerIndex < 0) {
        onlineDrawingDraft = null;
        return;
    }

    if (onlineDrawingDraft?.playerId === pending.playerId
        && onlineDrawingDraft.position === pending.position
        && onlineDrawingDraft.step.key === pending.step) {
        onlineDrawingDraft.playerIndex = playerIndex;
        return;
    }

    onlineDrawingDraft = createDrawingDraft(playerIndex, pending.position, stage, "online");
    if (onlineDrawingDraft) {
        onlineDrawingDraft.playerId = pending.playerId;
        if (autoDrawEnabled) completeDrawingEditor(onlineDrawingDraft, "auto");
    }
}

function activeDrawingDraft() {
    return multiplayerMode ? onlineDrawingDraft : localPendingDraw;
}

function cloneLocalDrawingParts(parts) {
    return Object.fromEntries(Object.entries(parts).map(([part, strokes]) => [
        part,
        strokes.map(stroke => stroke.map(point => ({ x: point.x, y: point.y })))
    ]));
}

function drawingPartsToCommit(pending, completionType) {
    if (completionType === "manual") {
        return Object.fromEntries(Object.entries(pending.parts).map(([part, strokes]) => [
            part,
            strokes.filter(stroke => stroke.length)
        ]).filter(([, strokes]) => strokes.length));
    }
    return Object.fromEntries(pending.step.parts.map(part => [
        part,
        cloneLocalDrawingParts({ [part]: LOCAL_BUILT_IN_DRAWINGS[part] })[part]
    ]));
}

function isDrawingPointInRegion(part, point) {
    return DRAWING_PART_REGIONS[part]?.some(region =>
        point.x >= region.left && point.x <= region.right
        && point.y >= region.top && point.y <= region.bottom
    ) === true;
}

function isDrawingStrokeInRegion(part, stroke) {
    if (!Array.isArray(stroke) || !stroke.length
        || !stroke.every(point => isDrawingPointInRegion(part, point))) {
        return false;
    }
    for (let index = 1; index < stroke.length; index++) {
        const start = stroke[index - 1];
        const end = stroke[index];
        const distance = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
        const samples = Math.ceil(distance / 0.02);
        for (let sample = 1; sample < samples; sample++) {
            const progress = sample / samples;
            const point = {
                x: start.x + (end.x - start.x) * progress,
                y: start.y + (end.y - start.y) * progress
            };
            if (!isDrawingPointInRegion(part, point)) return false;
        }
    }
    return true;
}

function drawingPartsAreInRegions(parts) {
    return Object.entries(parts).every(([part, strokes]) =>
        strokes.every(stroke => isDrawingStrokeInRegion(part, stroke))
    );
}

function localDrawingPointCount(parts) {
    return Object.values(parts).reduce((total, strokes) =>
        total + strokes.reduce((partTotal, stroke) => partTotal + stroke.length, 0), 0
    );
}

function drawPointStrokes(canvas, parts, placeholder = "") {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineWidth = Math.max(2, canvas.width / 90);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const colors = {
        head: "#f6d89b",
        face: "#f3f6ff",
        body: "#8eeaff",
        arms: "#a8f078",
        legs: "#a8f078"
    };
    const hasPoints = drawStrokesOnCanvas(ctx, parts, colors);

    if (!hasPoints && placeholder) {
        ctx.fillStyle = "#64708e";
        ctx.font = `${Math.max(15, canvas.width / 28)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(placeholder, canvas.width / 2, canvas.height / 2);
    }
    return hasPoints;
}

function drawStrokesOnCanvas(ctx, parts, colors, opacity = 1) {
    let hasPoints = false;
    ctx.save();
    ctx.globalAlpha *= opacity;
    for (const [part, strokes] of Object.entries(parts || {})) {
        if (!Array.isArray(strokes)) continue;
        ctx.strokeStyle = colors[part] || "#f3f6ff";
        for (const stroke of strokes) {
            if (!Array.isArray(stroke) || !stroke.length) continue;
            ctx.beginPath();
            stroke.forEach((point, index) => {
                const x = Math.max(0, Math.min(1, point.x)) * ctx.canvas.width;
                const y = Math.max(0, Math.min(1, point.y)) * ctx.canvas.height;
                if (index === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            if (stroke.length === 1) {
                const point = stroke[0];
                ctx.moveTo(point.x * ctx.canvas.width + 0.5, point.y * ctx.canvas.height);
                ctx.lineTo(point.x * ctx.canvas.width + 1, point.y * ctx.canvas.height);
            }
            ctx.stroke();
            hasPoints = true;
        }
    }
    ctx.restore();
    return hasPoints;
}

function drawDrawingEditorCanvas(canvas, pending, savedParts) {
    const ctx = canvas.getContext("2d");
    const colors = {
        head: "#f6d89b",
        face: "#f3f6ff",
        body: "#8eeaff",
        arms: "#a8f078",
        legs: "#a8f078"
    };
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineWidth = Math.max(2, canvas.width / 90);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.fillStyle = "rgba(20, 31, 55, 0.18)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const activeRegions = DRAWING_PART_REGIONS[pending.activePart];
    for (const region of activeRegions) {
        const x = region.left * canvas.width;
        const y = region.top * canvas.height;
        const width = (region.right - region.left) * canvas.width;
        const height = (region.bottom - region.top) * canvas.height;
        ctx.fillStyle = "rgba(53, 221, 242, 0.13)";
        ctx.fillRect(x, y, width, height);
    }

    drawStrokesOnCanvas(ctx, LOCAL_BUILT_IN_DRAWINGS, colors, 0.3);
    drawStrokesOnCanvas(ctx, savedParts, colors, 0.95);
    drawStrokesOnCanvas(ctx, pending.parts, colors);

    ctx.strokeStyle = "#168da0";
    ctx.lineWidth = Math.max(1, canvas.width / 300);
    ctx.setLineDash([canvas.width / 40, canvas.width / 60]);
    for (const region of activeRegions) {
        ctx.strokeRect(
            region.left * canvas.width,
            region.top * canvas.height,
            (region.right - region.left) * canvas.width,
            (region.bottom - region.top) * canvas.height
        );
    }
    ctx.setLineDash([]);
}

function beginLocalDrawing(playerIndex, position, stage) {
    resetLocalDrawing();
    localPendingDraw = createDrawingDraft(playerIndex, position, stage, "local");
    if (!localPendingDraw) return;
    const step = localPendingDraw.step;
    const pending = localPendingDraw;
    if (autoDrawEnabled) {
        completeLocalDrawing("auto");
        return;
    }
    setMsg(`Draw ${step.label} for Position ${position}. You have 45 seconds.`);
    renderBoard();
    updateAttackBtn();
    scrollLocalPositionIntoView(position);

    const canvas = document.getElementById("drawingEditorCanvas");
    if (canvas) canvas.focus({ preventScroll: true });
    localDrawInterval = window.setInterval(() => {
        if (localPendingDraw !== pending) {
            clearLocalDrawingTimer();
            return;
        }
        const remaining = Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000));
        const countdown = document.getElementById("drawingEditorCountdown");
        if (countdown) countdown.textContent = `${remaining}s remaining`;
        if (remaining === 0) completeLocalDrawing("timeout");
    }, 1000);
}

function completeLocalDrawing(completionType = "manual") {
    const pending = localPendingDraw;
    if (!pending) return;
    const player = playerData[pending.playerIndex];
    if (!player || currentPlayer !== pending.playerIndex
        || player.eliminated[pending.position]
        || player.positions[pending.position] !== pending.stage) {
        resetLocalDrawing();
        renderBoard();
        return;
    }

    const parts = drawingPartsToCommit(pending, completionType);
    if (!Object.keys(parts).length) return;
    if (!drawingPartsAreInRegions(parts)) {
        setMsg("Keep each stroke inside the highlighted drawing area.");
        return;
    }

    player.drawings[pending.position] = {
        ...player.drawings[pending.position],
        ...cloneLocalDrawingParts(parts)
    };
    player.positions[pending.position]++;
    resetLocalDrawing();

    const message = completionType === "timeout"
        ? `Position ${pending.position}: drawing completed automatically after the timer.`
        : completionType === "auto"
            ? `Position ${pending.position}: Auto Draw completed ${pending.step.label}.`
            : `Position ${pending.position}: drawing saved.`;
    setMsg(message);
    document.getElementById("nextTurn").classList.remove("hidden");
    document.getElementById("nextTurn").disabled = false;
    renderBoard();
    scrollLocalPositionIntoView(pending.position);
    updateAttackBtn();
}

async function submitOnlineDrawing(pending, completionType) {
    const serverPending = onlineRoom?.pendingDraw;
    if (!multiplayerMode || onlineDrawingDraft !== pending
        || !serverPending || serverPending.playerId !== myPlayerId
        || serverPending.position !== pending.position
        || serverPending.step !== pending.step.key
        || onlineRoom.players[onlineRoom.currentPlayer]?.id !== myPlayerId) {
        setMsg("This drawing is no longer pending on the server.");
        return;
    }
    if (pending.submitting) return;

    const parts = drawingPartsToCommit(pending, completionType);
    if (!Object.keys(parts).length) return;
    if (!drawingPartsAreInRegions(parts)) {
        setMsg("Keep each stroke inside the highlighted drawing area.");
        return;
    }
    pending.submitting = true;
    renderBoard();
    setMsg("Sending the drawing to the server...");
    updateAttackBtn();

    try {
        const result = await emitOnline("submit_drawing", {
            position: pending.position,
            parts
        });
        if (!result.ok) throw new Error(result.error);
        if (onlineDrawingDraft === pending) {
            setMsg("Drawing sent. Waiting for server confirmation.");
        }
    } catch (error) {
        if (onlineDrawingDraft === pending) {
            pending.submitting = false;
            renderBoard();
            updateAttackBtn();
            setMsg(error.message);
        }
    }
}

function completeDrawingEditor(pending, completionType) {
    if (pending.mode === "online") {
        return submitOnlineDrawing(pending, completionType);
    }
    if (pending === localPendingDraw) completeLocalDrawing(completionType);
}

function renderDrawingEditor(slot) {
    const pending = activeDrawingDraft();
    if (!pending) return;
    slot.classList.add("drawing-active");

    const editor = document.createElement("div");
    editor.className = "drawing-editor";

    const heading = document.createElement("div");
    heading.className = "drawing-editor-heading";
    const title = document.createElement("strong");
    title.textContent = `DRAW ${pending.step.label.toUpperCase()}`;
    const countdown = document.createElement("output");
    countdown.id = "drawingEditorCountdown";
    countdown.setAttribute("aria-live", "off");
    countdown.textContent = pending.mode === "online"
        ? "Server-managed 45-second timer"
        : `${Math.max(0, Math.ceil((pending.deadline - Date.now()) / 1000))}s remaining`;
    heading.append(title, countdown);
    editor.appendChild(heading);

    if (pending.step.parts.length > 1) {
        const partPicker = document.createElement("div");
        partPicker.className = "drawing-part-picker";
        for (const part of pending.step.parts) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "drawing-part-btn";
            button.textContent = part.toUpperCase();
            button.setAttribute("aria-pressed", String(pending.activePart === part));
            button.disabled = pending.submitting;
            button.addEventListener("click", () => {
                if (pending.submitting) return;
                pending.activePart = part;
                partPicker.querySelectorAll("button").forEach(candidate => {
                    candidate.setAttribute("aria-pressed", String(candidate === button));
                });
                canvas.setAttribute(
                    "aria-label",
                    `Drawing area for ${part}; draw only inside the highlighted region`
                );
                redraw();
                canvas.focus();
            });
            partPicker.appendChild(button);
        }
        editor.appendChild(partPicker);
    }

    const canvas = document.createElement("canvas");
    canvas.id = "drawingEditorCanvas";
    canvas.className = "drawing-editor-canvas";
    canvas.width = 600;
    canvas.height = 450;
    canvas.tabIndex = 0;
    canvas.setAttribute(
        "aria-label",
        `Drawing area for ${pending.activePart}; draw only inside the highlighted region`
    );
    canvas.setAttribute("aria-describedby", "localDrawingInstructions");
    editor.appendChild(canvas);
    const instructions = document.createElement("span");
    instructions.id = "localDrawingInstructions";
    instructions.className = "visually-hidden";
    instructions.textContent =
        "The full character is visible for reference. Draw only inside the highlighted area.";
    editor.appendChild(instructions);
    const regionHint = document.createElement("p");
    regionHint.className = "drawing-region-hint";
    regionHint.id = "drawingRegionHint";
    regionHint.textContent = "Full figure stays visible; draw only inside the highlight.";
    editor.appendChild(regionHint);
    canvas.setAttribute("aria-describedby", "localDrawingInstructions drawingRegionHint");

    const toolbar = document.createElement("div");
    toolbar.className = "drawing-toolbar";
    const undoButton = document.createElement("button");
    undoButton.type = "button";
    undoButton.className = "drawing-action-btn secondary-btn";
    undoButton.textContent = "UNDO";
    undoButton.setAttribute("aria-label", "Undo the last stroke");
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "drawing-action-btn secondary-btn";
    clearButton.textContent = "CLEAR";
    clearButton.setAttribute("aria-label", "Clear this drawing step");
    const autoButton = document.createElement("button");
    autoButton.type = "button";
    autoButton.className = "drawing-action-btn secondary-btn";
    autoButton.textContent = "AUTO DRAW";
    const doneButton = document.createElement("button");
    doneButton.type = "button";
    doneButton.className = "drawing-action-btn drawing-done-btn";
    doneButton.textContent = "DONE";
    toolbar.append(undoButton, clearButton, autoButton, doneButton);
    editor.appendChild(toolbar);
    slot.appendChild(editor);

    function redraw() {
        const savedParts = playerData[pending.playerIndex]?.drawings[pending.position] || {};
        drawDrawingEditorCanvas(canvas, pending, savedParts);
        undoButton.disabled = pending.submitting || pending.history.length === 0;
        clearButton.disabled = pending.submitting || pending.history.length === 0;
        autoButton.disabled = pending.submitting;
        doneButton.disabled = pending.submitting || localDrawingPointCount(pending.parts) === 0;
        if (pending.submitting) doneButton.textContent = "SENDING...";
    }

    function pointFromEvent(event) {
        const bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return null;
        return {
            x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
            y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
        };
    }

    function finishStroke(event) {
        if (event.pointerId !== pending.activePointerId) return;
        pending.activeStroke = null;
        pending.activePointerId = null;
    }

    function addPoint(event) {
        if (!pending.activeStroke || event.pointerId !== pending.activePointerId) return;
        if (localDrawingPointCount(pending.parts) >= MAX_LOCAL_DRAWING_POINTS) {
            setMsg("Drawing limit reached. Undo or clear strokes to continue.");
            return;
        }
        const point = pointFromEvent(event);
        if (!point) return;
        if (!isDrawingPointInRegion(pending.activePart, point)) {
            setMsg("Draw inside the highlighted area only.");
            finishStroke(event);
            return;
        }
        const previous = pending.activeStroke[pending.activeStroke.length - 1];
        if (previous && !isDrawingStrokeInRegion(pending.activePart, [previous, point])) {
            setMsg("Keep each stroke inside the highlighted area.");
            finishStroke(event);
            return;
        }
        if (!previous || previous.x !== point.x || previous.y !== point.y) {
            pending.activeStroke.push(point);
            redraw();
        }
    }

    canvas.addEventListener("pointerdown", event => {
        if (activeDrawingDraft() !== pending || pending.submitting
            || (event.pointerType === "mouse" && event.button !== 0)
            || pending.history.length >= MAX_LOCAL_DRAWING_STROKES) {
            if (pending.history.length >= MAX_LOCAL_DRAWING_STROKES) {
                setMsg("Drawing stroke limit reached. Undo or clear strokes to continue.");
            }
            return;
        }
        const point = pointFromEvent(event);
        if (!point || !isDrawingPointInRegion(pending.activePart, point)) {
            setMsg("Draw inside the highlighted area only.");
            return;
        }
        event.preventDefault();
        pending.activeStroke = [];
        pending.activePointerId = event.pointerId;
        pending.parts[pending.activePart].push(pending.activeStroke);
        pending.history.push({ part: pending.activePart, stroke: pending.activeStroke });
        canvas.setPointerCapture(event.pointerId);
        addPoint(event);
    });
    canvas.addEventListener("pointermove", addPoint);
    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);

    undoButton.addEventListener("click", () => {
        if (pending.submitting) return;
        const last = pending.history.pop();
        if (!last) return;
        const index = pending.parts[last.part].lastIndexOf(last.stroke);
        if (index >= 0) pending.parts[last.part].splice(index, 1);
        redraw();
        canvas.focus();
    });
    clearButton.addEventListener("click", () => {
        if (pending.submitting) return;
        pending.parts = Object.fromEntries(pending.step.parts.map(part => [part, []]));
        pending.history.length = 0;
        pending.activeStroke = null;
        pending.activePointerId = null;
        redraw();
        canvas.focus();
    });
    autoButton.addEventListener("click", () => completeDrawingEditor(pending, "auto"));
    doneButton.addEventListener("click", () => completeDrawingEditor(pending, "manual"));
    redraw();
}

function scrollLocalPositionIntoView(position) {
    const currentPlayerBoard = document.querySelector(".board-player.current");
    const slot = currentPlayerBoard?.querySelector(`.slot[data-pos="${position}"]`);
    slot?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
}

function renderWeaponPicker(slot, position) {
    const picker = document.createElement("div");
    picker.className = "weapon-picker";

    const heading = document.createElement("strong");
    heading.className = "weapon-picker-title";
    heading.textContent = "CHOOSE A WEAPON";
    picker.appendChild(heading);

    const options = document.createElement("div");
    options.className = "weapon-picker-options";
    WEAPON_OPTIONS.forEach(weapon => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "weapon-choice";
        button.textContent = weapon.label;
        button.setAttribute("aria-label", `${weapon.label} for Position ${position}`);
        button.disabled = multiplayerMode && onlineWeaponSubmissionPosition !== null;
        button.addEventListener("click", () => {
            if (multiplayerMode) submitOnlineWeapon(position, weapon.value);
            else chooseLocalWeapon(position, weapon.value);
        });
        options.appendChild(button);
    });
    picker.appendChild(options);
    slot.appendChild(picker);
}

function chooseLocalWeapon(position, weapon) {
    const player = playerData[currentPlayer];
    if (multiplayerMode || !player || player.positions[position] !== 4
        || player.eliminated[position] || isWeaponSelected(player, position)
        || !WEAPON_OPTIONS.some(option => option.value === weapon)) {
        return;
    }

    player.weapons[position] = weapon;
    player.weaponSelected[position] = true;
    setMsg(`Position ${position}: ${WEAPON_OPTIONS.find(option => option.value === weapon).label} selected.`);
    const nextButton = document.getElementById("nextTurn");
    const hasPendingWeapon = pendingWeaponPosition(player) !== null;
    nextButton.classList.toggle("hidden", hasPendingWeapon);
    nextButton.disabled = hasPendingWeapon;
    renderBoard();
    updateAttackBtn();
}

async function submitOnlineWeapon(position, weapon) {
    const current = onlineRoom?.players[onlineRoom.currentPlayer];
    const player = playerData[currentPlayer];
    if (!multiplayerMode || !onlineRoom || current?.id !== myPlayerId
        || !onlineRoom.hasRolled || !player
        || pendingWeaponPosition(player) !== position
        || onlineWeaponSubmissionPosition !== null) {
        return;
    }

    onlineWeaponSubmissionPosition = position;
    renderBoard();
    updateAttackBtn();
    try {
        const result = await emitOnline("set_weapon", { position, weapon });
        if (!result.ok) throw new Error(result.error);
    } catch (error) {
        onlineWeaponSubmissionPosition = null;
        if (onlineRoom) renderOnlineGame(onlineRoom);
        setMsg(error.message);
    }
}

// ─── BOARD RENDERING ──────────────────────────────────────────────────────────
function renderBoard() {
    const board = document.getElementById("gameBoard");
    const drawingDraft = activeDrawingDraft();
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
            const weaponSelected = isWeaponSelected(player, num);
            const selectedWeapon = weaponSelected
                ? WEAPON_OPTIONS.find(option => option.value === player.weapons[num])
                : null;
            const isWeaponPending = stage === 4 && !isElim && !weaponSelected;
            const isGun   = stage >= 4 && !isElim && weaponSelected;
            const isArmed = isGun && ammo > 0;
            const isTargetable = isGun;
            const isActiveDrawingSlot = drawingDraft?.playerIndex === pIdx
                && drawingDraft.position === num;
            const canChooseWeapon = isActive && isWeaponPending
                && (!multiplayerMode || (player.id === myPlayerId && onlineRoom?.hasRolled));

            const slot = document.createElement("div");
            slot.className = "slot"
                + (isElim  ? " eliminated" : "")
                + (isArmed ? " complete"   : "");
            slot.dataset.pos = String(num);

            let slotAction = null;
            let isSelectedShooter = false;
            if (!attackInFlight && !drawingDraft && attackMode) {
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

            if (isActiveDrawingSlot) {
                renderDrawingEditor(slot);
            } else {
                const cv = document.createElement("canvas");
                cv.width  = 160;
                cv.height = 120;
                cv.className = "character-canvas";
                slot.appendChild(cv);
                const hasSavedDrawing = !isElim
                    && drawPointStrokes(cv, player.drawings[num] || {});
                if (!hasSavedDrawing) {
                    drawCharacter(cv, isElim ? -1 : stage, ammo, null);
                }
                if (!isElim && selectedWeapon) {
                    drawHeldWeapon(cv, selectedWeapon.value, hasSavedDrawing);
                }
            }

            const info = document.createElement("p");
            if (isElim) {
                info.textContent = "✕ ELIMINATED";
                info.style.color = "#c00";
            } else if (isWeaponPending) {
                info.textContent = "WEAPON SELECTION PENDING";
            } else if (isGun && selectedWeapon) {
                info.className = "weapon-status" + (isArmed ? " ammo-status" : "");
                const badge = document.createElement("span");
                badge.className = "weapon-name-badge";
                badge.setAttribute(
                    "aria-label",
                    `${selectedWeapon.label} selected for Position ${num}`
                );
                const icon = document.createElement("span");
                icon.className = "weapon-icon";
                icon.setAttribute("aria-hidden", "true");
                icon.textContent = selectedWeapon.icon;
                const name = document.createElement("span");
                name.textContent = selectedWeapon.label.toUpperCase();
                badge.append(icon, name);
                info.appendChild(badge);

                if (isArmed) {
                    const charges = document.createElement("span");
                    charges.className = "ammo-charges";
                    charges.setAttribute("aria-hidden", "true");
                    for (let charge = 0; charge < Math.min(ammo, 3); charge++) {
                        const chargeIcon = document.createElement("span");
                        chargeIcon.textContent = "⚡";
                        charges.appendChild(chargeIcon);
                    }
                    const count = document.createElement("span");
                    count.className = "ammo-count";
                    count.textContent = `×${ammo}`;
                    const accessibleStatus = document.createElement("span");
                    accessibleStatus.className = "visually-hidden";
                    accessibleStatus.textContent =
                        `${selectedWeapon.label} selected; armed with ${ammo} bullet${ammo === 1 ? "" : "s"}`;
                    info.append(charges, count, accessibleStatus);
                } else {
                    const noAmmo = document.createElement("span");
                    noAmmo.className = "weapon-no-ammo";
                    noAmmo.textContent = "NO AMMO";
                    info.appendChild(noAmmo);
                }
            } else {
                info.textContent = isActiveDrawingSlot
                    ? `DRAWING · ${drawingDraft.step.label}`
                    : DRAWING_STAGE_LABELS[stage] || stages[stage];
            }
            slot.appendChild(info);

            if (canChooseWeapon) {
                renderWeaponPicker(slot, num);
            } else if (slotAction) {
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
    if (event?.type === "game_started") resetAutoDrawPreference();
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
            weapons: player.weapons || { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" },
            weaponSelected: player.weaponSelected
                || { 1:false, 2:false, 3:false, 4:false, 5:false }
        });
    });
    if (onlineWeaponSubmissionPosition !== null
        && playerData.find(player => player.id === myPlayerId)
            ?.weaponSelected[onlineWeaponSubmissionPosition]) {
        onlineWeaponSubmissionPosition = null;
    }
    currentPlayer = room.currentPlayer;
    reconcileOnlineDrawing(room);
    if (room.pendingDraw) attackMode = null;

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
    const pendingDraw = room.pendingDraw;
    const weaponPosition = pendingWeaponPosition(playerData[currentPlayer]);
    const pendingWeapon = room.hasRolled && weaponPosition !== null;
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
    rollButton.disabled = !myTurn || room.hasRolled || pendingTransfer || pendingDraw || diceRolling;
    rollButton.classList.toggle("hidden", Boolean(room.hasRolled));
    nextButton.textContent = "END TURN";
    nextButton.classList.toggle("hidden", !myTurn || !room.canEndTurn
        || pendingTransfer || pendingDraw || pendingWeapon);
    nextButton.disabled = pendingTransfer || Boolean(pendingDraw) || pendingWeapon;

    if (room.pendingTransfer) {
        setMsg(room.pendingTransfer.playerId === myPlayerId
            ? "Choose where to move the rescued bullets."
            : `Waiting for ${room.pendingTransfer.playerName} to handle a bullet transfer.`);
    } else if (pendingDraw) {
        const drawingPlayer = room.players.find(player => player.id === pendingDraw.playerId);
        const step = LOCAL_DRAW_STEPS.find(candidate => candidate.key === pendingDraw.step);
        const stepName = step?.label || "character";
        setMsg(pendingDraw.playerId === myPlayerId
            ? `Draw ${stepName} for Position ${pendingDraw.position}. The server auto-draws when the 45-second timer expires.`
            : `Waiting for ${drawingPlayer?.name || "the current player"} to draw Position ${pendingDraw.position}. The server auto-draws when the 45-second timer expires.`);
    } else if (pendingWeapon) {
        setMsg(myTurn
            ? `Choose a weapon for Position ${weaponPosition} before ending your turn.`
            : `Waiting for ${current?.name || "the current player"} to choose a weapon for Position ${weaponPosition}.`);
    } else if (event?.type === "roll") {
        setMsg(event.message);
    } else if (event?.type === "weapon_selected") {
        const selectedPlayer = room.players.find(player => player.id === event.playerId);
        setMsg(`${selectedPlayer?.name || "Player"} selected a weapon for Position ${event.position}.`);
    } else if (event?.type === "drawing_submitted") {
        setMsg(`Position ${event.position}: drawing saved.`);
    } else if (event?.type === "drawing_timeout") {
        setMsg(`Position ${event.position}: drawing completed automatically.`);
    } else if (event?.type === "drawing_cancelled") {
        setMsg(`Position ${event.position}: pending drawing was cancelled.`);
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
            ? "Roll the die, or attack with an armed position."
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
        || onlineRoom.hasRolled || onlineRoom.pendingTransfer
        || onlineRoom.pendingDraw || diceRolling) {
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
    if (onlineRoom?.pendingDraw || pendingWeaponPosition(playerData[currentPlayer]) !== null) return;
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
    if (onlineRoom?.pendingDraw) {
        setMsg("Finish the pending drawing before ending your turn.");
        return;
    }
    if (pendingWeaponPosition(playerData[currentPlayer]) !== null) {
        setMsg("Choose a weapon before ending your turn.");
        return;
    }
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
    playAttackAnimation(event, finish);
}

function playAttackAnimation(payload, done) {
    if (window.DoodleKillFx) window.DoodleKillFx.play(document.body, payload, done);
    else showEffect(payload.title, payload.message, done);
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
        `Your Position ${transfer.fromPos} was eliminated. Choose a live weapon position for ${transfer.bullets} rescued bullet(s):`;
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
    setMsg(`Position ${fromPos} selected as shooter! Choose a live enemy position with a weapon.`);
    updateAttackBtn();
    renderBoard();
}

// ─── ATTACK PHASE 2: FIRE AT TARGET ──────────────────────────────────────────
function fireAt(fromPos, targetPlayerIdx, targetPos) {
    if (attackInFlight || diceRolling || localPendingDraw
        || (multiplayerMode && onlineRoom?.pendingDraw)) return;
    const attacker = playerData[currentPlayer];
    const target   = playerData[targetPlayerIdx];

    if (multiplayerMode) {
        if (target) submitOnlineAttack(fromPos, target.id, targetPos);
        return;
    }

    // Attacks can only eliminate a live enemy position with a selected weapon.
    if (attacker.ammo[fromPos] <= 0 || !isWeaponSelected(attacker, fromPos)
        || pendingWeaponPosition(attacker) !== null) return;
    if (target.positions[targetPos] < 4 || !isWeaponSelected(target, targetPos)) return;
    if (target.eliminated[targetPos]) return;

    attackInFlight = true;
    attackMode     = null;
    updateAttackBanner();

    // Spend 1 bullet from selected shooter
    attacker.ammo[fromPos]--;

    // Capture target's bullets before wiping
    const rescueBullets = target.ammo[targetPos];
    const attackerDrawing = cloneLocalDrawingParts(attacker.drawings[fromPos] || {});
    const targetDrawing = cloneLocalDrawingParts(target.drawings[targetPos] || {});
    const weapon = attacker.weapons[fromPos] || "gun";

    // Eliminate target's position
    target.positions[targetPos]  = 0;
    target.eliminated[targetPos] = true;
    target.ammo[targetPos]       = 0;
    target.weaponSelected[targetPos] = false;

    const words = ["POW!", "ZAP!", "BAM!", "ZORCH!", "KA-BOOM!"];
    playAttackAnimation({
        title: words[Math.floor(Math.random() * words.length)],
        message: `💥 ${target.name.toUpperCase()} — Position ${targetPos} ELIMINATED!`,
        weapon,
        attackerName: attacker.name,
        targetPlayerName: target.name,
        fromPos,
        targetPos,
        attackerDrawing,
        targetDrawing
    }, () => {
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
                !target.eliminated[n] &&
                isWeaponSelected(target, n)
            );
            if (otherGuns.length > 0) {
                // Show transfer overlay for the target player
                showTransferOverlay(target, targetPlayerIdx, targetPos, rescueBullets, otherGuns);
                return;
            }
            // No other gun-heroes → bullets simply lost
        }

        afterAttack();
    });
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
    if (rollSubmitted || localPendingDraw) return;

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
        document.getElementById("nextTurn").classList.add("hidden");

        const p = playerData[currentPlayer];
        const num = positions[roll - 1];
        const stage = p.positions[num];
        let floatingLabel = "";

        if (p.eliminated[num]) {
            setMsg(`🎲 Rolled ${roll} → Position ${num} was eliminated — cannot develop.`);
        } else if (stage < LOCAL_DRAW_STEPS.length) {
            beginLocalDrawing(currentPlayer, num, stage);
            return;
        } else if (stage < 5) {
            p.positions[num]++;
            floatingLabel = "LEVEL UP";
            if (p.positions[num] === 5) {
                p.ammo[num] = 1;
                setMsg(`🎲 Rolled ${roll} → Position ${num}: Weapon armed! +1 bullet loaded.`);
            } else if (p.positions[num] === 4) {
                setMsg(`🎲 Rolled ${roll} → Position ${num}: Choose a weapon to complete this position.`);
            } else {
                setMsg(`🎲 Rolled ${roll} → Position ${num}: ${stages[p.positions[num]]} added.`);
            }
        } else {
            // Already fully developed — stack +1 bullet
            p.ammo[num]++;
            floatingLabel = "+1 ⚡";
            setMsg(`🎲 Rolled ${roll} → Position ${num} already armed — +1 bullet stacked! (${p.ammo[num]} total)`);
        }

        const nextButton = document.getElementById("nextTurn");
        const hasPendingWeapon = pendingWeaponPosition(p) !== null;
        nextButton.classList.toggle("hidden", hasPendingWeapon);
        nextButton.disabled = hasPendingWeapon;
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
    setGameOptionsOpen(false);
    if (multiplayerMode) {
        await leaveOnlineRoom();
        return;
    }
    resetLocalDrawing();
    gameScreen.classList.add("hidden");
    homeScreen.classList.remove("hidden");
});

document.getElementById("nextTurn").addEventListener("click", () => {
    if (multiplayerMode) {
        endOnlineTurn();
        return;
    }
    if (localPendingDraw) return;
    if (pendingWeaponPosition(playerData[currentPlayer]) !== null) {
        setMsg("Choose a weapon before ending your turn.");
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
function drawCharacter(canvas, stage, ammo, weapon = "gun") {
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
    if (stage >= 4 && weapon === "gun") {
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

function drawHeldWeapon(canvas, weapon, hasSavedDrawing) {
    const ctx = canvas.getContext("2d");
    const width = (hasSavedDrawing ? 0.16 : 0.26) * canvas.width;
    const height = 0.15 * canvas.height;
    const x = (hasSavedDrawing ? 0.82 : 0.70) * canvas.width;
    const y = (hasSavedDrawing ? 0.60 : 0.36) * canvas.height;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width / 40, height / 18);
    ctx.lineWidth = 1.8;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = "#20243a";

    if (weapon === "gun") {
        ctx.fillStyle = "#566176";
        ctx.fillRect(7, 5, 23, 9);
        ctx.strokeRect(7, 5, 23, 9);
        ctx.fillRect(29, 7, 9, 5);
        ctx.strokeRect(29, 7, 9, 5);
        ctx.beginPath();
        ctx.moveTo(12, 14);
        ctx.lineTo(19, 14);
        ctx.lineTo(17, 18);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    } else if (weapon === "knife") {
        ctx.fillStyle = "#f0b938";
        ctx.fillRect(2, 7, 14, 5);
        ctx.strokeRect(2, 7, 14, 5);
        ctx.beginPath();
        ctx.moveTo(15, 5);
        ctx.lineTo(38, 9.5);
        ctx.lineTo(15, 14);
        ctx.closePath();
        ctx.fillStyle = "#dce8f4";
        ctx.fill();
        ctx.stroke();
    } else if (weapon === "driller") {
        ctx.fillStyle = "#f0b938";
        ctx.fillRect(2, 6, 8, 6);
        ctx.strokeRect(2, 6, 8, 6);
        ctx.fillStyle = "#566176";
        ctx.fillRect(10, 4, 20, 10);
        ctx.strokeRect(10, 4, 20, 10);
        ctx.beginPath();
        ctx.moveTo(30, 5);
        ctx.lineTo(39, 9);
        ctx.lineTo(30, 13);
        ctx.closePath();
        ctx.fillStyle = "#dce8f4";
        ctx.fill();
        ctx.stroke();
    } else if (weapon === "saw") {
        ctx.fillStyle = "#f0b938";
        ctx.fillRect(2, 6, 10, 6);
        ctx.strokeRect(2, 6, 10, 6);
        ctx.beginPath();
        ctx.arc(25, 9, 7, 0, Math.PI * 2);
        ctx.fillStyle = "#dce8f4";
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(25, 9, 2, 0, Math.PI * 2);
        ctx.fillStyle = "#566176";
        ctx.fill();
    }

    ctx.restore();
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
    setGameOptionsOpen(false);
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
        resetLocalDrawing();
        resetAutoDrawPreference();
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
                weapons:    { 1:"gun", 2:"gun", 3:"gun", 4:"gun", 5:"gun" },
                weaponSelected: { 1:false, 2:false, 3:false, 4:false, 5:false }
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
