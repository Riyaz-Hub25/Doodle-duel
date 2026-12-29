"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const { Server } = require("socket.io");
const { rollDie } = require("./dice");

const POSITIONS = [1, 2, 3, 4, 5];
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH = 6;
const NAME_LIMIT = 18;
const DRAWING_STEPS = [
    { key: "head_face", parts: ["head", "face"], label: "head and face" },
    { key: "body", parts: ["body"], label: "body" },
    { key: "arms_legs", parts: ["arms", "legs"], label: "arms and legs" }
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
const MAX_DRAWING_STROKES = 128;
const MAX_DRAWING_POINTS = 5000;
const BUILT_IN_DRAWINGS = {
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
    arms: [[
        { x: 0.5, y: 0.46 }, { x: 0.32, y: 0.54 }, { x: 0.16, y: 0.64 }
    ], [
        { x: 0.5, y: 0.46 }, { x: 0.68, y: 0.54 }, { x: 0.84, y: 0.64 }
    ]],
    legs: [
        [{ x: 0.5, y: 0.74 }, { x: 0.38, y: 0.96 }],
        [{ x: 0.5, y: 0.74 }, { x: 0.62, y: 0.96 }]
    ]
};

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

function createGameServer(options = {}) {
    const app = express();
    const server = http.createServer(app);
    const socketOptions = {};
    const allowedOrigins = (options.allowedOrigins || process.env.ALLOWED_ORIGINS || "")
        .split(",")
        .map(origin => origin.trim())
        .filter(Boolean);
    if (allowedOrigins.length) {
        socketOptions.cors = { origin: allowedOrigins };
    }
    const io = new Server(server, socketOptions);
    const rooms = new Map();
    const requestWindows = new Map();
    const turnDisconnectGraceMs = options.turnDisconnectGraceMs ?? 60000;
    const transferTimeoutMs = options.transferTimeoutMs ?? 60000;
    const drawingTimeoutMs = options.drawingTimeoutMs ?? 45000;
    const idleRoomMs = options.idleRoomMs ?? 2 * 60 * 1000;
    const rollRandomInt = options.rollRandomInt || crypto.randomInt;

    app.get("/health", (_request, response) => {
        response.json({ ok: true });
    });

    app.get("/", sendWorkspaceFile("index.html"));
    app.get("/index.html", sendWorkspaceFile("index.html"));
    app.get("/style.css", sendWorkspaceFile("style.css"));
    app.get("/script.js", sendWorkspaceFile("script.js"));
    app.get("/dice.js", sendWorkspaceFile("dice.js"));
    app.get("/kill-fx.js", sendWorkspaceFile("kill-fx.js"));
    app.get("/favicon.ico", (_request, response) => response.status(204).end());

    function sendWorkspaceFile(fileName) {
        const filePath = path.join(__dirname, fileName);
        return (_request, response, next) => {
            response.set("Cache-Control", "no-store");
            response.sendFile(filePath, error => {
                if (error) next(error);
            });
        };
    }

    function acknowledge(callback, result) {
        if (typeof callback === "function") callback(result);
    }

    function withinRateLimit(socket, action, maximum, windowMs) {
        const now = Date.now();
        const address = socket.handshake.address || "unknown";
        const key = `${address}:${action}`;
        const recent = (requestWindows.get(key) || []).filter(timestamp =>
            now - timestamp < windowMs
        );
        if (recent.length >= maximum) {
            requestWindows.set(key, recent);
            return false;
        }
        recent.push(now);
        requestWindows.set(key, recent);
        if (requestWindows.size > 5000) {
            for (const [entry, timestamps] of requestWindows) {
                if (!timestamps.length || now - timestamps[timestamps.length - 1] >= windowMs) {
                    requestWindows.delete(entry);
                }
            }
        }
        return true;
    }

    function fail(callback, error) {
        acknowledge(callback, { ok: false, error });
    }

    function validObject(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function makeToken() {
        return crypto.randomBytes(32).toString("hex");
    }

    function tokenHash(token) {
        return crypto.createHash("sha256").update(token).digest();
    }

    function tokenMatches(token, storedHash) {
        if (typeof token !== "string" || !storedHash || !/^[a-f0-9]{64}$/i.test(token)) return false;
        return crypto.timingSafeEqual(tokenHash(token), storedHash);
    }

    function normalizeName(value, fallback) {
        if (typeof value !== "string") return fallback;
        const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f]/g, "").trim())
            .slice(0, NAME_LIMIT)
            .join("");
        return cleaned || fallback;
    }

    function emptyPlayerState() {
        return {
            positions: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            eliminated: { 1: false, 2: false, 3: false, 4: false, 5: false },
            ammo: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            miss: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            weapons: { 1: "gun", 2: "gun", 3: "gun", 4: "gun", 5: "gun" },
            weaponSelected: { 1: false, 2: false, 3: false, 4: false, 5: false },
            drawings: { 1: {}, 2: {}, 3: {}, 4: {}, 5: {} }
        };
    }

    function makePlayer(name, index, socket, token) {
        return {
            id: crypto.randomUUID(),
            tokenHash: tokenHash(token),
            socketId: socket.id,
            connected: true,
            left: false,
            name: normalizeName(name, `Player ${index + 1}`),
            ...emptyPlayerState()
        };
    }

    function isEliminated(player) {
        return POSITIONS.every(position => player.eliminated[position]);
    }

    function hasAmmo(player) {
        return POSITIONS.some(position =>
            player.ammo[position] > 0 && !player.eliminated[position]
        );
    }

    function pendingWeaponPosition(player) {
        return POSITIONS.find(position =>
            player.positions[position] === 4
            && !player.eliminated[position]
            && !player.weaponSelected[position]
        ) || null;
    }

    function publicRoom(room) {
        const pendingTransfer = room.pendingTransfer
            ? {
                playerId: room.pendingTransfer.playerId,
                playerName: room.players.find(player =>
                    player.id === room.pendingTransfer.playerId
                )?.name || "Player",
                fromPos: room.pendingTransfer.fromPos,
                bullets: room.pendingTransfer.bullets,
                options: [...room.pendingTransfer.options]
            }
            : null;
        const pendingDraw = room.pendingDraw
            ? {
                playerId: room.pendingDraw.playerId,
                position: room.pendingDraw.position,
                step: room.pendingDraw.step
            }
            : null;

        return {
            code: room.code,
            hostPlayerId: room.hostPlayerId,
            maxPlayers: room.maxPlayers,
            phase: room.phase,
            players: room.players.map(player => ({
                id: player.id,
                name: player.name,
                connected: player.connected,
                left: player.left,
                positions: { ...player.positions },
                eliminated: { ...player.eliminated },
                ammo: { ...player.ammo },
                weapons: { ...player.weapons },
                weaponSelected: { ...player.weaponSelected },
                drawings: Object.fromEntries(Object.entries(player.drawings).map(([position, parts]) =>
                    [position, JSON.parse(JSON.stringify(parts))]
                ))
            })),
            currentPlayer: room.currentPlayer,
            hasRolled: room.hasRolled,
            canEndTurn: room.canEndTurn,
            lastRoll: room.lastRoll ? { ...room.lastRoll } : null,
            pendingTransfer,
            pendingDraw,
            winnerId: room.winnerId,
            winnerName: room.winnerName
        };
    }

    function emitRoom(room, event = null) {
        io.to(room.code).emit("room_state", {
            room: publicRoom(room),
            event
        });
    }

    function normalizedRoomCode(value) {
        if (typeof value !== "string") return null;
        const code = value.trim().toUpperCase();
        const allowed = new RegExp(`^[${ROOM_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);
        return allowed.test(code) ? code : null;
    }

    function generateRoomCode() {
        let code;
        do {
            code = Array.from({ length: ROOM_CODE_LENGTH }, () =>
                ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)]
            ).join("");
        } while (rooms.has(code));
        return code;
    }

    function getMembership(socket) {
        const code = socket.data.roomCode;
        const playerId = socket.data.playerId;
        const room = typeof code === "string" ? rooms.get(code) : null;
        const player = room?.players.find(candidate => candidate.id === playerId);
        if (!room || !player || !player.connected || player.socketId !== socket.id) {
            return null;
        }
        return { room, player };
    }

    function isCurrentPlayer(room, player) {
        return room.players[room.currentPlayer]?.id === player.id;
    }

    function clearRoomTimer(room, key) {
        if (room[key]) {
            clearTimeout(room[key]);
            room[key] = null;
        }
    }

    function clearPendingDraw(room) {
        clearRoomTimer(room, "drawTimer");
        room.pendingDraw = null;
    }

    function clearTimers(room) {
        clearRoomTimer(room, "turnTimer");
        clearRoomTimer(room, "transferTimer");
        clearPendingDraw(room);
        clearRoomTimer(room, "idleTimer");
    }

    function deleteRoom(room) {
        clearTimers(room);
        rooms.delete(room.code);
    }

    function scheduleIdleCleanup(room) {
        clearRoomTimer(room, "idleTimer");
        if (room.players.some(player => player.connected)) return;
        room.idleTimer = setTimeout(() => {
            if (!room.players.some(player => player.connected)) deleteRoom(room);
        }, idleRoomMs);
        room.idleTimer.unref?.();
    }

    function scheduleDisconnectedTurn(room) {
        clearRoomTimer(room, "turnTimer");
        const player = room.players[room.currentPlayer];
        if (!player || player.connected || room.phase !== "playing" || room.pendingTransfer) return;

        room.turnTimer = setTimeout(() => {
            const current = room.players[room.currentPlayer];
            if (room.phase !== "playing" || current?.id !== player.id || current.connected) return;
            markPlayerLeft(room, current, "turn_skipped");
        }, turnDisconnectGraceMs);
        room.turnTimer.unref?.();
    }

    function markPlayerLeft(room, player, eventType = "player_left") {
        if (!player || player.left) return;
        player.left = true;
        player.connected = false;
        player.socketId = null;
        player.tokenHash = null;
        for (const position of POSITIONS) {
            player.eliminated[position] = true;
            player.positions[position] = 0;
            player.ammo[position] = 0;
            player.weaponSelected[position] = false;
        }
        if (room.pendingDraw?.playerId === player.id) {
            clearPendingDraw(room);
        }
        if (room.pendingTransfer?.playerId === player.id) {
            clearRoomTimer(room, "transferTimer");
            room.pendingTransfer = null;
        }
        if (room.hostPlayerId === player.id) {
            room.hostPlayerId = room.players.find(candidate =>
                candidate.connected && !candidate.left
            )?.id || null;
        }
        const remaining = room.players.filter(candidate =>
            !candidate.left && !isEliminated(candidate)
        );
        if (remaining.length === 1) {
            const winner = remaining[0];
            room.phase = "finished";
            room.winnerId = winner.id;
            room.winnerName = winner.name;
            room.canEndTurn = false;
            clearTimers(room);
            emitRoom(room, { type: eventType, playerId: player.id });
        } else if (room.phase === "playing") {
            const wasCurrent = isCurrentPlayer(room, player);
            if (wasCurrent) advanceTurn(room, eventType);
            else emitRoom(room, { type: eventType, playerId: player.id });
        } else {
            emitRoom(room, { type: eventType, playerId: player.id });
        }
        scheduleIdleCleanup(room);
    }

    function advanceTurn(room, eventType = "turn_changed") {
        if (!room.players.length || room.phase !== "playing") return;
        clearRoomTimer(room, "turnTimer");

        for (let offset = 1; offset <= room.players.length; offset++) {
            const candidateIndex = (room.currentPlayer + offset) % room.players.length;
            if (!room.players[candidateIndex].left && !isEliminated(room.players[candidateIndex])) {
                room.currentPlayer = candidateIndex;
                break;
            }
        }
        room.hasRolled = false;
        room.canEndTurn = false;
        room.lastRoll = null;
        scheduleDisconnectedTurn(room);
        emitRoom(room, { type: eventType, playerId: room.players[room.currentPlayer]?.id });
    }

    function createRoom(socket, payload, callback) {
        if (typeof callback !== "function") return;
        if (!validObject(payload)) return fail(callback, "Invalid room details.");
        if (!withinRateLimit(socket, "create", 6, 60000)) {
            return fail(callback, "Too many rooms created. Please wait a minute.");
        }
        if (socket.data.roomCode) return fail(callback, "Leave your current room first.");
        if (!Number.isInteger(payload.maxPlayers) || payload.maxPlayers < 2 || payload.maxPlayers > 5) {
            return fail(callback, "Choose between 2 and 5 players.");
        }

        const code = generateRoomCode();
        const token = makeToken();
        const player = makePlayer(payload.playerName, 0, socket, token);
        const room = {
            code,
            hostPlayerId: player.id,
            maxPlayers: payload.maxPlayers,
            phase: "lobby",
            players: [player],
            currentPlayer: 0,
            hasRolled: false,
            canEndTurn: false,
            lastRoll: null,
            pendingTransfer: null,
            pendingDraw: null,
            winnerId: null,
            winnerName: null,
            turnTimer: null,
            transferTimer: null,
            drawTimer: null,
            idleTimer: null
        };
        rooms.set(code, room);
        socket.join(code);
        socket.data.roomCode = code;
        socket.data.playerId = player.id;
        acknowledge(callback, {
            ok: true,
            roomCode: code,
            playerId: player.id,
            token,
            room: publicRoom(room)
        });
    }

    function joinRoom(socket, payload, callback) {
        if (typeof callback !== "function") return;
        if (!validObject(payload)) return fail(callback, "Invalid room details.");
        if (!withinRateLimit(socket, "join", 12, 60000)) {
            return fail(callback, "Too many join attempts. Please wait a minute.");
        }
        if (socket.data.roomCode) return fail(callback, "Leave your current room first.");
        const code = normalizedRoomCode(payload.roomCode);
        if (!code) return fail(callback, "Enter a valid 6-character room code.");
        const room = rooms.get(code);
        if (!room) return fail(callback, "Room not found. Check the code and try again.");
        if (room.phase !== "lobby") return fail(callback, "This game has already started.");
        if (room.players.length >= room.maxPlayers) return fail(callback, "This room is full.");

        const token = makeToken();
        const player = makePlayer(payload.playerName, room.players.length, socket, token);
        if (!room.players.some(candidate => candidate.connected)) {
            room.hostPlayerId = player.id;
        }
        room.players.push(player);
        clearRoomTimer(room, "idleTimer");
        socket.join(code);
        socket.data.roomCode = code;
        socket.data.playerId = player.id;

        acknowledge(callback, {
            ok: true,
            roomCode: code,
            playerId: player.id,
            token,
            room: publicRoom(room)
        });
        emitRoom(room, { type: "player_joined", playerId: player.id });
    }

    function startGame(socket, callback) {
        if (typeof callback !== "function") return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (room.phase !== "lobby") return fail(callback, "This room is not waiting to start.");
        if (room.hostPlayerId !== player.id) return fail(callback, "Only the host can start the game.");
        if (room.players.filter(candidate => candidate.connected && !candidate.left).length < 2) {
            return fail(callback, "At least two connected players are needed.");
        }

        room.phase = "playing";
        room.currentPlayer = room.players.findIndex(candidate => candidate.connected);
        room.hasRolled = false;
        room.canEndTurn = false;
        room.pendingTransfer = null;
        emitRoom(room, { type: "game_started" });
        acknowledge(callback, { ok: true });
    }

    function cloneDrawingParts(parts) {
        return Object.fromEntries(Object.entries(parts).map(([part, strokes]) => [
            part,
            strokes.map(stroke => stroke.map(point => ({ x: point.x, y: point.y })))
        ]));
    }

    function completePendingDraw(room, player, pending, parts, eventType) {
        if (room.pendingDraw !== pending || player.id !== pending.playerId) return false;
        const drawing = player.drawings[pending.position];
        if (!validObject(drawing)) return false;

        Object.assign(drawing, cloneDrawingParts(parts));
        player.positions[pending.position]++;
        clearPendingDraw(room);
        room.canEndTurn = true;
        if (room.lastRoll?.playerId === player.id && room.lastRoll.roll === pending.position) {
            room.lastRoll = {
                ...room.lastRoll,
                message: eventType === "drawing_timeout"
                    ? `Position ${pending.position}: drawing completed automatically.`
                    : `Position ${pending.position}: drawing saved.`
            };
        }
        emitRoom(room, {
            type: eventType,
            playerId: player.id,
            position: pending.position,
            step: pending.step
        });
        return true;
    }

    function schedulePendingDraw(room) {
        const pending = room.pendingDraw;
        if (!pending) return;
        const step = DRAWING_STEPS.find(candidate => candidate.key === pending.step);
        if (!step) return;
        const parts = Object.fromEntries(step.parts.map(part => [part, BUILT_IN_DRAWINGS[part]]));

        room.drawTimer = setTimeout(() => {
            if (room.pendingDraw !== pending || room.phase !== "playing") return;
            room.drawTimer = null;
            const player = room.players.find(candidate => candidate.id === pending.playerId);
            if (!player || player.left || player.eliminated[pending.position]) {
                clearPendingDraw(room);
                emitRoom(room, {
                    type: "drawing_cancelled",
                    playerId: pending.playerId,
                    position: pending.position
                });
                return;
            }
            completePendingDraw(room, player, pending, parts, "drawing_timeout");
        }, drawingTimeoutMs);
        room.drawTimer.unref?.();
    }

    function rollDice(socket, callback) {
        if (typeof callback !== "function") return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (room.phase !== "playing" || !isCurrentPlayer(room, player)) {
            return fail(callback, "It is not your turn.");
        }
        if (room.pendingTransfer) return fail(callback, "Wait for the bullet transfer to finish.");
        if (room.pendingDraw) return fail(callback, "Finish the pending drawing first.");
        if (room.hasRolled) return fail(callback, "You have already rolled this turn.");

        const live = POSITIONS.filter(position => !player.eliminated[position]);
        const roll = rollDie(player.miss, live, rollRandomInt);
        const stage = player.positions[roll];
        let message;
        if (player.eliminated[roll]) {
            message = `Rolled ${roll} → Position ${roll} was eliminated — no effect.`;
        } else if (stage < DRAWING_STEPS.length) {
            const drawingStep = DRAWING_STEPS[stage];
            room.pendingDraw = {
                playerId: player.id,
                position: roll,
                step: drawingStep.key
            };
            message = `Rolled ${roll} → Position ${roll}: Draw ${drawingStep.label}.`;
        } else if (stage < 5) {
            player.positions[roll]++;
            if (player.positions[roll] === 5) {
                player.ammo[roll] = 1;
                message = `Rolled ${roll} → Position ${roll}: Weapon armed! +1 bullet.`;
            } else {
                message = `Rolled ${roll} → Position ${roll}: Choose a weapon to complete this position.`;
            }
        } else {
            player.ammo[roll]++;
            message = `Rolled ${roll} → Position ${roll}: +1 bullet (${player.ammo[roll]} total).`;
        }

        room.hasRolled = true;
        room.canEndTurn = !room.pendingDraw && pendingWeaponPosition(player) === null;
        room.lastRoll = { playerId: player.id, roll, message };
        if (room.pendingDraw) schedulePendingDraw(room);
        emitRoom(room, { type: "roll", playerId: player.id, roll, message });
        acknowledge(callback, { ok: true });
    }

    function submitDrawing(socket, payload, callback) {
        if (typeof callback !== "function") return;
        if (!validObject(payload)
            || Object.keys(payload).some(key => !["position", "parts"].includes(key))) {
            return fail(callback, "Invalid drawing submission.");
        }
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (room.phase !== "playing" || !isCurrentPlayer(room, player)) {
            return fail(callback, "It is not your turn.");
        }
        const pending = room.pendingDraw;
        if (!pending || pending.playerId !== player.id) {
            return fail(callback, "There is no drawing waiting for you.");
        }
        if (!POSITIONS.includes(payload.position)
            || payload.position !== pending.position
            || player.eliminated[pending.position]) {
            return fail(callback, "Choose the live position with the pending drawing.");
        }
        const step = DRAWING_STEPS.find(candidate => candidate.key === pending.step);
        if (!step || player.positions[pending.position] !== DRAWING_STEPS.indexOf(step)) {
            return fail(callback, "The pending drawing step is no longer valid.");
        }
        if (!validObject(payload.parts)) {
            return fail(callback, "Drawing parts must be an object of point strokes.");
        }

        const partNames = Object.keys(payload.parts);
        if (!partNames.length || partNames.some(part => !step.parts.includes(part))) {
            return fail(callback, "Choose only parts for the pending drawing step.");
        }

        let strokeCount = 0;
        let pointCount = 0;
        for (const part of partNames) {
            const strokes = payload.parts[part];
            if (!Array.isArray(strokes) || !strokes.length) {
                return fail(callback, "Each drawing part must contain point strokes.");
            }
            strokeCount += strokes.length;
            if (strokeCount > MAX_DRAWING_STROKES) {
                return fail(callback, "The drawing contains too many strokes.");
            }
            for (const stroke of strokes) {
                if (!Array.isArray(stroke) || !stroke.length) {
                    return fail(callback, "Each stroke must contain points.");
                }
                pointCount += stroke.length;
                if (pointCount > MAX_DRAWING_POINTS) {
                    return fail(callback, "The drawing contains too many points.");
                }
                for (const point of stroke) {
                    if (!validObject(point)
                        || Object.keys(point).length !== 2
                        || !Object.prototype.hasOwnProperty.call(point, "x")
                        || !Object.prototype.hasOwnProperty.call(point, "y")
                        || !Number.isFinite(point.x)
                        || !Number.isFinite(point.y)
                        || point.x < 0 || point.x > 1
                        || point.y < 0 || point.y > 1) {
                        return fail(callback, "Drawing points must use finite coordinates from 0 to 1.");
                    }
                }
                if (!isDrawingStrokeInRegion(part, stroke)) {
                    return fail(callback, "Drawing strokes must stay inside the highlighted part region.");
                }
            }
        }

        if (!completePendingDraw(room, player, pending, payload.parts, "drawing_submitted")) {
            return fail(callback, "The pending drawing is no longer active.");
        }
        acknowledge(callback, { ok: true });
    }

    function attack(socket, payload, callback) {
        if (typeof callback !== "function") return;
        if (!validObject(payload)) return fail(callback, "Invalid attack.");
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player: attacker } = membership;
        if (room.phase !== "playing" || !isCurrentPlayer(room, attacker)) {
            return fail(callback, "It is not your turn.");
        }
        if (room.pendingTransfer) return fail(callback, "Wait for the bullet transfer to finish.");
        if (pendingWeaponPosition(attacker) !== null) {
            return fail(callback, "Choose a weapon before attacking.");
        }
        const { fromPos, targetPlayerId, targetPos } = payload;
        if (!POSITIONS.includes(fromPos) || !POSITIONS.includes(targetPos)
            || typeof targetPlayerId !== "string") {
            return fail(callback, "Choose valid positions to attack.");
        }
        if (attacker.positions[fromPos] !== 5 || attacker.eliminated[fromPos]
            || !attacker.weaponSelected[fromPos]
            || attacker.ammo[fromPos] <= 0) {
            return fail(callback, "That shooter has no ammunition.");
        }

        const target = room.players.find(candidate => candidate.id === targetPlayerId);
        if (!target || target.id === attacker.id
            || target.positions[targetPos] < 4 || target.eliminated[targetPos]
            || !target.weaponSelected[targetPos]) {
            return fail(callback, "Choose a live enemy position with a weapon.");
        }

        const attackerSnapshot = JSON.parse(JSON.stringify(attacker.drawings));
        const targetSnapshot = JSON.parse(JSON.stringify(target.drawings));
        attacker.ammo[fromPos]--;
        const rescueBullets = target.ammo[targetPos];
        target.positions[targetPos] = 0;
        target.eliminated[targetPos] = true;
        target.ammo[targetPos] = 0;
        target.weaponSelected[targetPos] = false;
        room.canEndTurn = true;

        const allEnemiesOut = room.players.every(candidate =>
            candidate.id === attacker.id || isEliminated(candidate)
        );
        if (allEnemiesOut) {
            room.phase = "finished";
            room.winnerId = attacker.id;
            room.winnerName = attacker.name;
            room.pendingTransfer = null;
            clearPendingDraw(room);
            clearRoomTimer(room, "turnTimer");
            clearRoomTimer(room, "transferTimer");
        } else if (rescueBullets > 0) {
            const otherGuns = POSITIONS.filter(position =>
                position !== targetPos
                && target.positions[position] >= 4
                && !target.eliminated[position]
                && target.weaponSelected[position]
            );
            if (otherGuns.length) {
                room.pendingTransfer = {
                    playerId: target.id,
                    fromPos: targetPos,
                    bullets: rescueBullets,
                    options: otherGuns
                };
                room.transferTimer = setTimeout(() => {
                    if (!room.pendingTransfer || room.pendingTransfer.playerId !== target.id) return;
                    room.pendingTransfer = null;
                    room.transferTimer = null;
                    scheduleDisconnectedTurn(room);
                    emitRoom(room, { type: "transfer_expired", playerId: target.id });
                }, transferTimeoutMs);
                room.transferTimer.unref?.();
            }
        }

        const impactWords = ["POW!", "ZAP!", "BAM!", "ZORCH!", "KA-BOOM!"];
        emitRoom(room, {
            type: "attack",
            attackerId: attacker.id,
            attackerName: attacker.name,
            fromPos,
            weapon: attacker.weapons[fromPos] || "gun",
            targetPlayerId: target.id,
            targetPlayerName: target.name,
            targetPos,
            attackerDrawings: attackerSnapshot,
            targetDrawings: targetSnapshot,
            title: impactWords[crypto.randomInt(impactWords.length)],
            message: `💥 ${target.name.toUpperCase()} — Position ${targetPos} ELIMINATED!`,
            winnerId: allEnemiesOut ? attacker.id : null,
            winnerName: allEnemiesOut ? attacker.name : null
        });
        acknowledge(callback, { ok: true });
    }

    function setWeapon(socket, payload, callback) {
        if (typeof callback !== "function" || !validObject(payload)) return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (!POSITIONS.includes(payload.position) || room.phase !== "playing"
            || !isCurrentPlayer(room, player)) return fail(callback, "Choose a valid weapon position.");
        if (!room.hasRolled) return fail(callback, "Roll before choosing a weapon.");
        if (!["gun", "knife", "driller", "saw"].includes(payload.weapon)) {
            return fail(callback, "Choose a valid weapon.");
        }
        if (player.positions[payload.position] !== 4 || player.eliminated[payload.position]
            || player.weaponSelected[payload.position]) {
            return fail(callback, "That position is not ready for a weapon.");
        }
        player.weapons[payload.position] = payload.weapon;
        player.weaponSelected[payload.position] = true;
        room.canEndTurn = pendingWeaponPosition(player) === null;
        emitRoom(room, { type: "weapon_selected", playerId: player.id, position: payload.position });
        acknowledge(callback, { ok: true });
    }

    function completeTransfer(socket, payload, callback, skip = false) {
        if (typeof callback !== "function") return;
        if (!skip && !validObject(payload)) return fail(callback, "Invalid transfer choice.");
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        const pending = room.pendingTransfer;
        if (!pending || pending.playerId !== player.id) {
            return fail(callback, "There is no bullet transfer waiting for you.");
        }

        if (!skip) {
            const toPos = payload.toPos;
            if (!POSITIONS.includes(toPos) || !pending.options.includes(toPos)
                || player.eliminated[toPos] || player.positions[toPos] < 4
                || !player.weaponSelected[toPos]) {
                return fail(callback, "Choose one of the available weapon positions.");
            }
            player.ammo[toPos] += pending.bullets;
            if (player.positions[toPos] === 4) player.positions[toPos] = 5;
        }

        clearRoomTimer(room, "transferTimer");
        room.pendingTransfer = null;
        scheduleDisconnectedTurn(room);
        emitRoom(room, {
            type: skip ? "transfer_skipped" : "transfer_completed",
            playerId: player.id
        });
        acknowledge(callback, { ok: true });
    }

    function nextTurn(socket, callback) {
        if (typeof callback !== "function") return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (room.phase !== "playing" || !isCurrentPlayer(room, player)) {
            return fail(callback, "It is not your turn.");
        }
        if (room.pendingTransfer) return fail(callback, "Wait for the bullet transfer to finish.");
        if (room.pendingDraw) return fail(callback, "Finish the pending drawing before ending your turn.");
        if (pendingWeaponPosition(player) !== null) {
            return fail(callback, "Choose a weapon before ending your turn.");
        }
        if (!room.canEndTurn) return fail(callback, "Roll or make an attack before ending your turn.");
        advanceTurn(room);
        acknowledge(callback, { ok: true });
    }

    function restartGame(socket, callback) {
        if (typeof callback !== "function") return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are no longer connected to that room.");
        const { room, player } = membership;
        if (room.phase !== "finished") return fail(callback, "The game has not finished.");
        if (room.hostPlayerId !== player.id) return fail(callback, "Only the host can start a rematch.");
        if (room.players.filter(candidate => candidate.connected).length < 2) {
            return fail(callback, "At least two connected players are needed for a rematch.");
        }

        clearPendingDraw(room);
        room.players.filter(candidate => !candidate.left).forEach(candidate => {
            Object.assign(candidate, emptyPlayerState());
            candidate.left = false;
        });
        room.phase = "playing";
        room.currentPlayer = room.players.findIndex(candidate => candidate.connected);
        room.hasRolled = false;
        room.canEndTurn = false;
        room.lastRoll = null;
        room.pendingTransfer = null;
        room.winnerId = null;
        room.winnerName = null;
        emitRoom(room, { type: "game_started" });
        acknowledge(callback, { ok: true });
    }

    function leaveRoom(socket, callback) {
        if (typeof callback !== "function") return;
        const membership = getMembership(socket);
        if (!membership) return fail(callback, "You are not in a room.");
        const { room, player } = membership;
        socket.leave(room.code);
        delete socket.data.roomCode;
        delete socket.data.playerId;
        if (room.phase === "playing") {
            markPlayerLeft(room, player);
        } else {
            room.players = room.players.filter(candidate => candidate.id !== player.id);
            if (room.hostPlayerId === player.id) {
                room.hostPlayerId = room.players.find(candidate => candidate.connected)?.id || null;
            }
            if (room.players.length === 0) deleteRoom(room);
            else emitRoom(room, { type: "player_left", playerId: player.id });
        }
        acknowledge(callback, { ok: true });
    }

    function reconnectRoom(socket, payload, callback) {
        if (typeof callback !== "function") return;
        if (!validObject(payload) || socket.data.roomCode) {
            return fail(callback, "Invalid reconnect request.");
        }
        if (!withinRateLimit(socket, "reconnect", 12, 60000)) {
            return fail(callback, "Too many reconnect attempts. Please wait a minute.");
        }
        const code = normalizedRoomCode(payload.roomCode);
        const room = code ? rooms.get(code) : null;
        if (!room || typeof payload.token !== "string") {
            return fail(callback, "Room or reconnect session not found.");
        }
        const player = room.players.find(candidate => tokenMatches(payload.token, candidate.tokenHash));
        if (!player) return fail(callback, "Reconnect session not found. Create or join a room again.");
        if (player.left) return fail(callback, "This player has left the game.");
        if (player.connected && player.socketId !== socket.id) {
            io.sockets.sockets.get(player.socketId)?.disconnect(true);
        }

        player.socketId = socket.id;
        player.connected = true;
        socket.data.roomCode = room.code;
        socket.data.playerId = player.id;
        socket.join(room.code);
        clearRoomTimer(room, "idleTimer");
        if (room.players[room.currentPlayer]?.id === player.id) {
            clearRoomTimer(room, "turnTimer");
        }
        acknowledge(callback, {
            ok: true,
            roomCode: room.code,
            playerId: player.id,
            room: publicRoom(room)
        });
        emitRoom(room, { type: "player_reconnected", playerId: player.id });
    }

    io.on("connection", socket => {
        socket.on("create_room", (payload, callback) => createRoom(socket, payload, callback));
        socket.on("join_room", (payload, callback) => joinRoom(socket, payload, callback));
        socket.on("start_game", callback => startGame(socket, callback));
        socket.on("roll_dice", callback => rollDice(socket, callback));
        socket.on("submit_drawing", (payload, callback) =>
            submitDrawing(socket, payload, callback)
        );
        socket.on("attack", (payload, callback) => attack(socket, payload, callback));
        socket.on("transfer_bullets", (payload, callback) =>
            completeTransfer(socket, payload, callback)
        );
        socket.on("skip_transfer", callback =>
            completeTransfer(socket, null, callback, true)
        );
        socket.on("set_weapon", (payload, callback) => setWeapon(socket, payload, callback));
        socket.on("next_turn", callback => nextTurn(socket, callback));
        socket.on("restart_game", callback => restartGame(socket, callback));
        socket.on("leave_room", callback => leaveRoom(socket, callback));
        socket.on("reconnect_room", (payload, callback) => reconnectRoom(socket, payload, callback));

        socket.on("disconnect", () => {
            const room = rooms.get(socket.data.roomCode);
            const player = room?.players.find(candidate =>
                candidate.id === socket.data.playerId
            );
            if (!room || !player || player.socketId !== socket.id) return;

            player.connected = false;
            player.socketId = null;
            if (room.hostPlayerId === player.id) {
                room.hostPlayerId = room.players.find(candidate => candidate.connected)?.id || player.id;
            }
            if (room.phase === "playing" && isCurrentPlayer(room, player)) {
                scheduleDisconnectedTurn(room);
            }
            emitRoom(room, { type: "player_disconnected", playerId: player.id });
            scheduleIdleCleanup(room);
        });
    });

    return { app, server, io, rooms };
}

function getLanAddresses() {
    const addresses = [];
    for (const entries of Object.values(os.networkInterfaces())) {
        for (const entry of entries || []) {
            if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
        }
    }
    return addresses;
}

if (require.main === module) {
    const gameServer = createGameServer();
    const port = Number(process.env.PORT) || 3000;
    const host = process.env.HOST || "0.0.0.0";
    gameServer.server.listen(port, host, () => {
        console.log(`Doodle Duel server listening at http://localhost:${port}`);
        getLanAddresses().forEach(address => {
            console.log(`LAN multiplayer: http://${address}:${port}`);
        });
    });
}

module.exports = { createGameServer };
