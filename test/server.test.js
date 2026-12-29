"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { io: createClient } = require("socket.io-client");
const { createGameServer } = require("../server");
const { rollDie } = require("../dice");

async function createHarness(options = {}) {
    const game = createGameServer(options);
    await new Promise((resolve, reject) => {
        game.server.once("error", reject);
        game.server.listen(0, "127.0.0.1", resolve);
    });
    const address = game.server.address();
    const url = `http://127.0.0.1:${address.port}`;
    const clients = new Set();

    async function connect() {
        const client = createClient(url, {
            transports: ["websocket"],
            reconnection: false
        });
        clients.add(client);
        await new Promise((resolve, reject) => {
            client.once("connect", resolve);
            client.once("connect_error", reject);
        });
        return client;
    }

    async function close() {
        for (const client of clients) client.disconnect();
        await new Promise(resolve => game.io.close(resolve));
    }

    return { game, connect, close };
}

function emitAck(socket, event, ...args) {
    return new Promise(resolve => socket.emit(event, ...args, resolve));
}

function emitAckWithTimeout(socket, event, payload, timeoutMs = 1000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            settled = true;
            reject(new Error(`Timed out waiting for ${event} acknowledgement.`));
        }, timeoutMs);
        socket.emit(event, payload, result => {
            if (settled) return;
            clearTimeout(timer);
            resolve(result);
        });
    });
}

function waitForRoomState(socket, predicate = () => true) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            socket.off("room_state", onState);
            reject(new Error("Timed out waiting for room state."));
        }, 1000);
        const onState = packet => {
            if (!predicate(packet)) return;
            clearTimeout(timeout);
            socket.off("room_state", onState);
            resolve(packet);
        };
        socket.on("room_state", onState);
    });
}

async function startTwoPlayerGame(harness) {
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", {
        playerName: "Host",
        maxPlayers: 2
    });
    assert.equal(created.ok, true);
    const joined = await emitAck(guest, "join_room", {
        roomCode: created.roomCode,
        playerName: "Guest"
    });
    assert.equal(joined.ok, true);
    assert.equal((await emitAck(host, "start_game")).ok, true);
    return {
        host,
        guest,
        created,
        room: harness.game.rooms.get(created.roomCode)
    };
}

test("shared dice excludes eliminated positions and forces longest missed live position", () => {
    const miss = { 1: 0, 2: 9, 3: 0, 4: 0, 5: 0 };
    assert.equal(rollDie(miss, [2], () => 0), 2);
    assert.equal(miss[2], 0);

    const overdue = { 1: 8, 2: 10, 3: 2, 4: 0, 5: 0 };
    assert.equal(rollDie(overdue, [1, 2, 3], () => 0), 2);
    assert.equal(overdue[2], 0);

    const onlyLive = { 1: 40, 2: 30, 3: 20, 4: 0, 5: 50 };
    assert.equal(rollDie(onlyLive, [4], minimum => minimum), 4);
    assert.throws(() => rollDie(onlyLive, [], () => 0), /at least one live position/);

    let longest = 0;
    for (let liveCount = 1; liveCount <= 5; liveCount++) {
        const live = [1, 2, 3, 4, 5].slice(0, liveCount);
        const allMiss = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        for (let i = 0; i < 10000; i++) {
            const roll = rollDie(allMiss, live, (min, max) => min + (i % (max - min)));
            assert.ok(live.includes(roll));
            longest = Math.max(longest, ...live.map(position => allMiss[position]));
        }
    }
    assert.ok(longest <= 8);
});

test("rooms normalize codes, protect host actions, and enforce one roll per turn", async t => {
    const harness = await createHarness({ rollRandomInt: minimum => minimum });
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();

    const created = await emitAck(host, "create_room", {
        playerName: "Host",
        maxPlayers: 2
    });
    assert.equal(created.ok, true);
    assert.equal(created.room.players.length, 1);
    assert.equal("tokenHash" in created.room.players[0], false);
    assert.equal("socketId" in created.room.players[0], false);

    const hostUpdate = waitForRoomState(host, packet => packet.event?.type === "player_joined");
    const joined = await emitAck(guest, "join_room", {
        roomCode: created.roomCode.toLowerCase(),
        playerName: "Guest"
    });
    assert.equal(joined.ok, true);
    assert.equal(joined.roomCode, created.roomCode);
    assert.equal(joined.room.players.length, 2);
    await hostUpdate;

    assert.equal((await emitAck(guest, "start_game")).ok, false);
    const startUpdate = waitForRoomState(host, packet => packet.event?.type === "game_started");
    assert.equal((await emitAck(host, "start_game")).ok, true);
    assert.equal((await startUpdate).room.phase, "playing");

    assert.equal((await emitAck(guest, "roll_dice")).ok, false);
    const rollUpdate = waitForRoomState(host, packet => packet.event?.type === "roll");
    assert.equal((await emitAck(host, "roll_dice")).ok, true);
    const rolled = await rollUpdate;
    assert.equal(rolled.event.roll, 1);
    assert.equal(rolled.room.players[0].positions[1], 0);
    assert.deepEqual(rolled.room.pendingDraw, {
        playerId: created.playerId,
        position: 1,
        step: "head_face"
    });
    assert.equal((await emitAck(host, "roll_dice")).ok, false);
    assert.equal((await emitAck(host, "next_turn")).ok, false);

    const drawingUpdate = waitForRoomState(guest, packet =>
        packet.event?.type === "drawing_submitted"
    );
    assert.equal((await emitAck(host, "submit_drawing", {
        position: 1,
        parts: {
            head: [[{ x: 0.5, y: 0.06 }, { x: 0.25, y: 0.31 }]],
            face: [[{ x: 0.4, y: 0.2 }, { x: 0.6, y: 0.2 }]]
        }
    })).ok, true);
    const drawn = await drawingUpdate;
    assert.equal(drawn.room.players[0].positions[1], 1);
    const turnUpdate = waitForRoomState(guest, packet => packet.event?.type === "turn_changed");
    assert.equal((await emitAck(host, "next_turn")).ok, true);
    assert.equal((await turnUpdate).room.currentPlayer, 1);
});

test("online dice only develops the player's remaining live position", async t => {
    const harness = await createHarness({ rollRandomInt: minimum => minimum });
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(host, "start_game");

    const room = harness.game.rooms.get(created.roomCode);
    const player = room.players[room.currentPlayer];
    player.eliminated[1] = true;
    player.eliminated[2] = true;
    player.eliminated[3] = true;
    player.eliminated[5] = true;
    player.miss[1] = 20;
    player.miss[2] = 20;
    player.miss[3] = 20;
    player.miss[5] = 20;

    const rollUpdate = waitForRoomState(host, packet => packet.event?.type === "roll");
    assert.equal((await emitAck(host, "roll_dice")).ok, true);
    const result = await rollUpdate;
    assert.equal(result.event.roll, 4);
    assert.equal(result.room.players[room.currentPlayer].positions[4], 0);
    assert.equal(result.room.players[room.currentPlayer].eliminated[4], false);
    assert.equal(result.room.players[room.currentPlayer].positions[1], 0);
    assert.deepEqual(result.room.pendingDraw, {
        playerId: player.id,
        position: 4,
        step: "head_face"
    });
    assert.equal((await emitAck(host, "submit_drawing", {
        position: 4,
        parts: {
            head: [[{ x: 0.5, y: 0.06 }, { x: 0.25, y: 0.31 }]],
            face: [[{ x: 0.4, y: 0.2 }, { x: 0.6, y: 0.2 }]]
        }
    })).ok, true);
    assert.equal(room.players[room.currentPlayer].positions[4], 1);
});

test("attacks require a live enemy weapon position and reject self-targeting", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    const joined = await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(host, "start_game");

    const room = harness.game.rooms.get(created.roomCode);
    const attacker = room.players[0];
    const target = room.players[1];
    attacker.positions[1] = 5;
    attacker.weapons[1] = "knife";
    attacker.weaponSelected[1] = true;
    attacker.ammo[1] = 1;
    attacker.drawings[1] = { head: [[{ x: 0.5, y: 0.2 }]] };
    target.positions[1] = 3;
    target.positions[2] = 4;
    target.weaponSelected[2] = true;
    target.drawings[2] = { body: [[{ x: 0.5, y: 0.55 }]] };

    assert.equal((await emitAck(host, "attack", {
        fromPos: 1,
        targetPlayerId: target.id,
        targetPos: 1
    })).ok, false);
    assert.equal((await emitAck(host, "attack", {
        fromPos: 1,
        targetPlayerId: attacker.id,
        targetPos: 1
    })).ok, false);
    assert.equal(attacker.ammo[1], 1);
    assert.equal(target.eliminated[1], false);

    const attackUpdate = waitForRoomState(host, packet => packet.event?.type === "attack");
    assert.equal((await emitAck(host, "attack", {
        fromPos: 1,
        targetPlayerId: target.id,
        targetPos: 2
    })).ok, true);
    const attack = await attackUpdate;
    assert.equal(attack.event.weapon, "knife");
    assert.deepEqual(attack.event.attackerDrawings[1], attacker.drawings[1]);
    assert.deepEqual(attack.event.targetDrawings[2], target.drawings[2]);
    assert.equal(target.eliminated[2], true);
    assert.equal(attacker.ammo[1], 0);
});

test("weapon selection is required at stage four and locks after one choice", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(host, "start_game");

    const room = harness.game.rooms.get(created.roomCode);
    const hostState = room.players[0];
    const initialWeapon = hostState.weapons[1];
    hostState.positions[1] = 4;
    hostState.positions[2] = 3;
    hostState.positions[3] = 4;
    hostState.eliminated[3] = true;

    const beforeRoll = await emitAck(host, "set_weapon", {
        position: 1,
        weapon: "knife"
    });
    assert.equal(beforeRoll.ok, false);
    assert.equal(hostState.weapons[1], initialWeapon);
    assert.equal(hostState.weaponSelected[1], false);

    room.hasRolled = true;
    room.canEndTurn = true;

    const invalidPosition = await emitAck(host, "set_weapon", {
        position: 6,
        weapon: "knife"
    });
    assert.equal(invalidPosition.ok, false);
    assert.equal(hostState.weapons[1], initialWeapon);
    assert.equal(hostState.weaponSelected[1], false);

    const eliminatedPosition = await emitAck(host, "set_weapon", {
        position: 3,
        weapon: "knife"
    });
    assert.equal(eliminatedPosition.ok, false);
    assert.equal(hostState.weapons[3], "gun");
    assert.equal(hostState.weaponSelected[3], false);

    room.phase = "finished";
    const wrongPhase = await emitAck(host, "set_weapon", {
        position: 1,
        weapon: "knife"
    });
    assert.equal(wrongPhase.ok, false);
    assert.equal(hostState.weapons[1], initialWeapon);
    assert.equal(hostState.weaponSelected[1], false);
    room.phase = "playing";

    const required = await emitAck(host, "next_turn");
    assert.equal(required.ok, false);
    assert.match(required.error, /weapon/i);
    assert.equal((await emitAck(guest, "set_weapon", {
        position: 1,
        weapon: "knife"
    })).ok, false);
    assert.equal((await emitAck(host, "set_weapon", {
        position: 2,
        weapon: "knife"
    })).ok, false);
    assert.equal((await emitAck(host, "set_weapon", {
        position: 1,
        weapon: "laser"
    })).ok, false);

    const weaponUpdate = waitForRoomState(guest, packet =>
        packet.event?.type === "weapon_selected"
    );
    const selected = await emitAck(host, "set_weapon", {
        position: 1,
        weapon: "saw"
    });
    assert.equal(selected.ok, true);
    const update = await weaponUpdate;
    assert.equal(update.room.players[0].weapons[1], "saw");
    assert.equal(update.room.players[0].weaponSelected[1], true);
    assert.equal((await emitAck(host, "set_weapon", {
        position: 1,
        weapon: "knife"
    })).ok, false);
    assert.equal(hostState.weapons[1], "saw");

    const turnUpdate = waitForRoomState(guest, packet =>
        packet.event?.type === "turn_changed"
    );
    assert.equal((await emitAck(host, "next_turn")).ok, true);
    assert.equal((await turnUpdate).room.currentPlayer, 1);
});

test("bullet transfer is restricted to the affected player's available weapon positions", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    const joined = await emitAck(guest, "join_room", {
        roomCode: created.roomCode,
        playerName: "Guest"
    });
    await emitAck(host, "start_game");

    const room = harness.game.rooms.get(created.roomCode);
    const attacker = room.players[0];
    const target = room.players[1];
    attacker.positions[1] = 5;
    attacker.weaponSelected[1] = true;
    attacker.ammo[1] = 1;
    target.positions[1] = 5;
    target.weaponSelected[1] = true;
    target.ammo[1] = 2;
    target.positions[2] = 4;
    target.weaponSelected[2] = true;
    await emitAck(host, "attack", {
        fromPos: 1,
        targetPlayerId: target.id,
        targetPos: 1
    });

    assert.equal(room.pendingTransfer.playerId, target.id);
    assert.equal((await emitAck(host, "transfer_bullets", { toPos: 2 })).ok, false);
    assert.equal((await emitAck(guest, "transfer_bullets", { toPos: 3 })).ok, false);
    assert.equal((await emitAck(guest, "transfer_bullets", { toPos: 2 })).ok, true);
    assert.equal(target.positions[2], 5);
    assert.equal(target.ammo[2], 2);
    assert.equal(room.pendingTransfer, null);
    assert.equal(joined.playerId, target.id);

    attacker.ammo[1] = 1;
    target.ammo[2] = 2;
    target.positions[3] = 4;
    target.weaponSelected[3] = true;
    await emitAck(host, "attack", {
        fromPos: 1,
        targetPlayerId: target.id,
        targetPos: 2
    });
    assert.equal(room.pendingTransfer.playerId, target.id);
    assert.equal((await emitAck(host, "skip_transfer")).ok, false);
    assert.equal((await emitAck(guest, "skip_transfer")).ok, true);
    assert.equal(room.pendingTransfer, null);
    assert.equal(target.ammo[3], 0);
});

test("reconnect tokens restore the same player across repeated connections", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const first = await harness.connect();
    const created = await emitAck(first, "create_room", { playerName: "Host", maxPlayers: 2 });
    const observer = await harness.connect();
    await emitAck(observer, "join_room", {
        roomCode: created.roomCode,
        playerName: "Observer"
    });
    const disconnected = waitForRoomState(observer, packet =>
        packet.event?.type === "player_disconnected"
    );
    first.disconnect();
    await disconnected;

    const second = await harness.connect();
    const reconnect = await emitAck(second, "reconnect_room", {
        roomCode: created.roomCode.toLowerCase(),
        token: created.token
    });
    assert.equal(reconnect.ok, true);
    assert.equal(reconnect.playerId, created.playerId);

    const nextDisconnect = waitForRoomState(observer, packet =>
        packet.event?.type === "player_disconnected"
    );
    second.disconnect();
    await nextDisconnect;
    const third = await harness.connect();
    const reconnectedAgain = await emitAck(third, "reconnect_room", {
        roomCode: created.roomCode,
        token: created.token
    });
    assert.equal(reconnectedAgain.ok, true);
    assert.equal(reconnectedAgain.playerId, created.playerId);
});

test("room creation rejects invalid player limits", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const client = await harness.connect();
    const result = await emitAck(client, "create_room", {
        playerName: "Host",
        maxPlayers: 6
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /2 and 5/);
    assert.equal(harness.game.rooms.size, 0);
});

test("leaving a lobby removes the player and frees the socket for a new room", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    const joined = await emitAck(guest, "join_room", {
        roomCode: created.roomCode,
        playerName: "Guest"
    });
    assert.equal(joined.ok, true);

    const leaveUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "player_left" && packet.event.playerId === joined.playerId
    );
    assert.equal((await emitAck(guest, "leave_room")).ok, true);
    const update = await leaveUpdate;
    assert.equal(update.room.players.length, 1);
    assert.equal(update.room.players.some(player => player.id === joined.playerId), false);
    assert.equal(update.room.hostPlayerId, created.playerId);

    const nextRoom = await emitAck(guest, "create_room", {
        playerName: "Guest Again",
        maxPlayers: 2
    });
    assert.equal(nextRoom.ok, true);
    assert.notEqual(nextRoom.roomCode, created.roomCode);
});

test("leaving mid-game forfeits the player and lets the remaining players continue", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const third = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 3 });
    const joined = await emitAck(guest, "join_room", {
        roomCode: created.roomCode,
        playerName: "Guest"
    });
    await emitAck(third, "join_room", { roomCode: created.roomCode, playerName: "Third" });
    await emitAck(host, "start_game");

    const left = waitForRoomState(guest, packet => packet.event?.type === "player_left");
    assert.equal((await emitAck(host, "leave_room")).ok, true);
    const update = await left;
    assert.equal(update.room.phase, "playing");
    const departedPlayer = update.room.players.find(player => player.id === created.playerId);
    assert.equal(departedPlayer.left, true);
    assert.equal(departedPlayer.connected, false);
    assert.ok(Object.values(departedPlayer.eliminated).every(Boolean));
    assert.ok(Object.values(departedPlayer.positions).every(position => position === 0));
    assert.ok(Object.values(departedPlayer.ammo).every(ammo => ammo === 0));
    assert.equal(update.room.players.filter(player => !player.left).length, 2);
    assert.equal(update.room.hostPlayerId, joined.playerId);
    assert.equal(update.room.players[update.room.currentPlayer].id, joined.playerId);
    assert.equal((await emitAck(guest, "roll_dice")).ok, true);

    const nextRoom = await emitAck(host, "create_room", {
        playerName: "Host Again",
        maxPlayers: 2
    });
    assert.equal(nextRoom.ok, true);
    assert.notEqual(nextRoom.roomCode, created.roomCode);

    const reconnectingClient = await harness.connect();
    const reconnect = await emitAck(reconnectingClient, "reconnect_room", {
        roomCode: created.roomCode,
        token: created.token
    });
    assert.equal(reconnect.ok, false);
});

test("a disconnected active player forfeits and the remaining player wins", async t => {
    const harness = await createHarness({ turnDisconnectGraceMs: 25 });
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 2 });
    const joined = await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(host, "start_game");

    const forfeited = waitForRoomState(guest, packet => packet.event?.type === "turn_skipped");
    host.disconnect();
    const update = await forfeited;
    assert.equal(update.room.phase, "finished");
    assert.equal(update.room.winnerId, joined.playerId);
    assert.equal(update.room.players[0].left, true);
});

test("rematches preserve disconnected players until they successfully reconnect", async t => {
    const harness = await createHarness({ turnDisconnectGraceMs: 60000 });
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const offline = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 3 });
    const joinedGuest = await emitAck(guest, "join_room", {
        roomCode: created.roomCode,
        playerName: "Guest"
    });
    const joinedOffline = await emitAck(offline, "join_room", {
        roomCode: created.roomCode,
        playerName: "Offline",
    });
    await emitAck(host, "start_game");

    const offlineUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "player_disconnected"
        && packet.event.playerId === joinedOffline.playerId
    );
    offline.disconnect();
    await offlineUpdate;

    const room = harness.game.rooms.get(created.roomCode);
    room.phase = "finished";
    room.winnerId = created.playerId;
    room.winnerName = "Host";

    assert.equal((await emitAck(guest, "restart_game")).ok, false);
    const guestDisconnectUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "player_disconnected"
        && packet.event.playerId === joinedGuest.playerId
    );
    guest.disconnect();
    await guestDisconnectUpdate;
    assert.equal((await emitAck(host, "restart_game")).ok, false);

    const reconnectedGuest = await harness.connect();
    const guestReconnectUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "player_reconnected"
        && packet.event.playerId === joinedGuest.playerId
    );
    const guestReconnect = await emitAck(reconnectedGuest, "reconnect_room", {
        roomCode: created.roomCode,
        token: joinedGuest.token
    });
    assert.equal(guestReconnect.ok, true);
    await guestReconnectUpdate;

    const rematchUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "game_started"
    );
    assert.equal((await emitAck(host, "restart_game")).ok, true);
    const rematch = await rematchUpdate;
    assert.equal(rematch.room.phase, "playing");
    assert.equal(rematch.room.players.find(player =>
        player.id === created.playerId
    ).connected, true);
    assert.equal(rematch.room.players.find(player =>
        player.id === joinedGuest.playerId
    ).connected, true);
    const offlinePlayer = rematch.room.players.find(player =>
        player.id === joinedOffline.playerId
    );
    assert.equal(offlinePlayer.connected, false);
    assert.ok(Object.values(offlinePlayer.positions).every(position => position === 0));
    assert.ok(Object.values(offlinePlayer.eliminated).every(eliminated => !eliminated));
    assert.equal(room.players.find(player => player.id === joinedOffline.playerId).socketId, null);

    const reconnectedOffline = await harness.connect();
    const offlineReconnectUpdate = waitForRoomState(host, packet =>
        packet.event?.type === "player_reconnected"
        && packet.event.playerId === joinedOffline.playerId
    );
    const offlineReconnect = await emitAck(reconnectedOffline, "reconnect_room", {
        roomCode: created.roomCode,
        token: joinedOffline.token
    });
    assert.equal(offlineReconnect.ok, true);
    assert.equal(offlineReconnect.playerId, joinedOffline.playerId);
    const afterReconnect = await offlineReconnectUpdate;
    assert.equal(afterReconnect.room.players.find(player =>
        player.id === joinedOffline.playerId
    ).connected, true);
});

test("online drawing accepts head, body, and limb strokes in order", async t => {
    const harness = await createHarness({ rollRandomInt: minimum => minimum });
    t.after(harness.close);
    const { host, guest, room } = await startTwoPlayerGame(harness);
    const validStrokes = {
        head: [[{ x: 0.5, y: 0.06 }, { x: 0.25, y: 0.31 }]],
        face: [[{ x: 0.4, y: 0.2 }, { x: 0.6, y: 0.2 }]],
        body: [[{ x: 0.5, y: 0.42 }, { x: 0.5, y: 0.71 }]],
        arms: [[{ x: 0.5, y: 0.46 }, { x: 0.32, y: 0.54 }, { x: 0.16, y: 0.64 }]],
        legs: [[{ x: 0.5, y: 0.74 }, { x: 0.38, y: 0.96 }]]
    };
    const steps = [
        {
            player: host, observer: guest, playerIndex: 0,
            parts: { head: validStrokes.head, face: validStrokes.face }
        },
        {
            player: guest, observer: host, playerIndex: 1,
            parts: { head: validStrokes.head, face: validStrokes.face }
        },
        { player: host, observer: guest, playerIndex: 0, parts: { body: validStrokes.body } },
        { player: guest, observer: host, playerIndex: 1, parts: { body: validStrokes.body } },
        {
            player: host, observer: guest, playerIndex: 0,
            parts: { arms: validStrokes.arms, legs: validStrokes.legs }
        }
    ];

    for (const [index, step] of steps.entries()) {
        const rollUpdate = waitForRoomState(step.observer, packet =>
            packet.event?.type === "roll"
        );
        assert.equal((await emitAck(step.player, "roll_dice")).ok, true);
        const rolled = await rollUpdate;
        assert.equal(room.pendingDraw?.playerId, room.players[step.playerIndex].id);
        assert.equal(room.pendingDraw?.position, 1);
        assert.deepEqual(rolled.room.pendingDraw, {
            playerId: room.players[step.playerIndex].id,
            position: 1,
            step: ["head_face", "head_face", "body", "body", "arms_legs"][index]
        });
        assert.equal("drawTimer" in rolled.room, false);
        if (index === 0) {
            assert.equal((await emitAck(host, "next_turn")).ok, false);
        }
        if (index === steps.length - 1) {
            const invalidBridge = await emitAckWithTimeout(step.player, "submit_drawing", {
                position: 1,
                parts: {
                    arms: [[{ x: 0.3, y: 0.55 }, { x: 0.7, y: 0.55 }]],
                    legs: validStrokes.legs
                }
            });
            assert.equal(invalidBridge.ok, false);
            assert.equal(room.pendingDraw?.step, "arms_legs");
            assert.equal(room.players[0].positions[1], 2);
        }

        const submitted = waitForRoomState(step.observer, packet => {
            const player = packet.room.players[step.playerIndex];
            return Object.keys(step.parts).every(part =>
                player.drawings[1][part]?.length > 0
            );
        });
        const result = await emitAckWithTimeout(step.player, "submit_drawing", {
            position: 1,
            parts: step.parts
        });
        assert.equal(result.ok, true);
        const update = await submitted;
        for (const [part, strokes] of Object.entries(step.parts)) {
            assert.deepEqual(update.room.players[step.playerIndex].drawings[1][part], strokes);
        }
        assert.equal(room.pendingDraw, null);
        assert.equal(room.drawTimer, null);

        if (index < steps.length - 1) {
            assert.equal((await emitAck(step.player, "next_turn")).ok, true);
        }
    }
});

test("online drawing rejects wrong turns, positions, parts, malformed points, and oversized payloads", async t => {
    const harness = await createHarness({ rollRandomInt: minimum => minimum });
    t.after(harness.close);
    const { host, guest, room } = await startTwoPlayerGame(harness);
    assert.equal((await emitAck(host, "roll_dice")).ok, true);

    const validParts = {
        head: [[{ x: 0.5, y: 0.06 }, { x: 0.25, y: 0.31 }]],
        face: [[{ x: 0.4, y: 0.2 }, { x: 0.6, y: 0.2 }]]
    };
    const oversizedStroke = Array.from({ length: 10001 }, () => ({ x: 0.5, y: 0.5 }));
    const invalidSubmissions = [
        { socket: guest, payload: { position: 1, parts: validParts } },
        { socket: host, payload: { position: 0, parts: validParts } },
        { socket: host, payload: { position: 6, parts: validParts } },
        { socket: host, payload: { position: 2, parts: validParts } },
        { socket: host, payload: { position: 1, parts: { body: validParts.head } } },
        { socket: host, payload: { position: 1, parts: { tail: validParts.head } } },
        {
            socket: host,
            payload: { position: 1, parts: { head: [[{ x: -0.01, y: 0.5 }]] } }
        },
        {
            socket: host,
            payload: { position: 1, parts: { head: [[{ x: 1.01, y: 0.5 }]] } }
        },
        {
            socket: host,
            payload: { position: 1, parts: { head: [[{ x: 0.5, y: "0.5" }]] } }
        },
        {
            socket: host,
            payload: { position: 1, parts: { head: [[{ x: 0.4, y: 0.2 }, { x: 0.4, y: 0.6 }]] } }
        },
        {
            socket: host,
            payload: { position: 1, parts: { head: ["not-a-stroke"] } }
        },
        {
            socket: host,
            payload: { position: 1, parts: { head: [oversizedStroke] } }
        }
    ];
    const initialDrawings = JSON.stringify(room.players.map(player => ({
        positions: player.positions,
        drawings: player.drawings
    })));

    for (const submission of invalidSubmissions) {
        const result = await emitAckWithTimeout(
            submission.socket,
            "submit_drawing",
            submission.payload
        );
        assert.equal(result.ok, false);
        assert.equal(JSON.stringify(room.players.map(player => ({
            positions: player.positions,
            drawings: player.drawings
        }))), initialDrawings);
    }
});

test("online drawing timeout stores built-in point strokes and clears its pending state", async t => {
    const harness = await createHarness({
        rollRandomInt: minimum => minimum,
        drawingTimeoutMs: 25
    });
    t.after(harness.close);
    const { host, guest, room } = await startTwoPlayerGame(harness);
    const fallbackUpdate = waitForRoomState(guest, packet => {
        const player = packet.room.players.find(candidate => candidate.id === room.players[0].id);
        return player?.drawings[1].head?.length > 0;
    });

    assert.equal((await emitAck(host, "roll_dice")).ok, true);
    const update = await fallbackUpdate;
    const drawing = update.room.players[0].drawings[1];
    assert.ok(Array.isArray(drawing.head));
    assert.ok(Array.isArray(drawing.face));
    assert.ok(drawing.head.every(stroke => stroke.every(point =>
        point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
    )));
    assert.equal(room.players[0].positions[1], 1);
    assert.equal(room.canEndTurn, true);
    assert.equal(room.pendingDraw, null);
    assert.equal(room.drawTimer, null);
});

test("another player leaving does not cancel the active player's pending drawing", async t => {
    const harness = await createHarness({
        rollRandomInt: minimum => minimum,
        drawingTimeoutMs: 60000
    });
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const leaver = await harness.connect();
    const created = await emitAck(host, "create_room", {
        playerName: "Host",
        maxPlayers: 3
    });
    await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(leaver, "join_room", { roomCode: created.roomCode, playerName: "Leaver" });
    await emitAck(host, "start_game");

    const room = harness.game.rooms.get(created.roomCode);
    assert.equal((await emitAck(host, "roll_dice")).ok, true);
    const pendingDraw = room.pendingDraw;
    const drawTimer = room.drawTimer;
    assert.ok(pendingDraw);
    assert.ok(drawTimer);

    assert.equal((await emitAck(leaver, "leave_room")).ok, true);
    assert.deepEqual(room.pendingDraw, pendingDraw);
    assert.equal(room.drawTimer, drawTimer);
});

test("pending drawing and timer are cleared when the player leaves and the room is deleted", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const { host, room } = await startTwoPlayerGame(harness);

    room.pendingDraw = { playerId: room.players[0].id, position: 1 };
    room.drawTimer = setTimeout(() => {}, 60000);
    assert.equal((await emitAck(host, "leave_room")).ok, true);
    assert.equal(room.pendingDraw, null);
    assert.equal(room.drawTimer, null);

    const nextRoom = await emitAck(host, "create_room", {
        playerName: "Host Again",
        maxPlayers: 2
    });
    const abandonedRoom = harness.game.rooms.get(nextRoom.roomCode);
    abandonedRoom.pendingDraw = { playerId: nextRoom.playerId, position: 1 };
    abandonedRoom.drawTimer = setTimeout(() => {}, 60000);

    assert.equal((await emitAck(host, "leave_room")).ok, true);
    assert.equal(harness.game.rooms.has(nextRoom.roomCode), false);
    assert.equal(abandonedRoom.pendingDraw, null);
    assert.equal(abandonedRoom.drawTimer, null);
});
