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

test("shared dice excludes eliminated positions and forces longest missed live position", () => {
    const miss = { 1: 0, 2: 9, 3: 0, 4: 0, 5: 0 };
    assert.equal(rollDie(miss, [2], () => 0), 2);
    assert.equal(miss[2], 0);

    const allMiss = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let longest = 0;
    for (let i = 0; i < 10000; i++) {
        rollDie(allMiss, [1, 2, 3, 4, 5], (min, max) => min + (i % (max - min)));
        longest = Math.max(longest, ...Object.values(allMiss));
    }
    assert.ok(longest <= 12);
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
    assert.equal(rolled.room.players[0].positions[1], 1);
    assert.equal((await emitAck(host, "roll_dice")).ok, false);

    const turnUpdate = waitForRoomState(guest, packet => packet.event?.type === "turn_changed");
    assert.equal((await emitAck(host, "next_turn")).ok, true);
    assert.equal((await turnUpdate).room.currentPlayer, 1);
});

test("attacks require a live enemy gun position and reject self-targeting", async t => {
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
    attacker.ammo[1] = 1;
    target.positions[1] = 3;
    target.positions[2] = 4;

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
    await attackUpdate;
    assert.equal(target.eliminated[2], true);
    assert.equal(attacker.ammo[1], 0);
});

test("bullet transfer is restricted to the affected player's available gun positions", async t => {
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
    attacker.ammo[1] = 1;
    target.positions[1] = 5;
    target.ammo[1] = 2;
    target.positions[2] = 4;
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

test("leaving mid-game continues with three players and forfeits all positions", async t => {
    const harness = await createHarness();
    t.after(harness.close);
    const host = await harness.connect();
    const guest = await harness.connect();
    const third = await harness.connect();
    const created = await emitAck(host, "create_room", { playerName: "Host", maxPlayers: 3 });
    await emitAck(guest, "join_room", { roomCode: created.roomCode, playerName: "Guest" });
    await emitAck(third, "join_room", { roomCode: created.roomCode, playerName: "Third" });
    await emitAck(host, "start_game");

    const left = waitForRoomState(guest, packet => packet.event?.type === "player_left");
    assert.equal((await emitAck(host, "leave_room")).ok, true);
    const update = await left;
    assert.equal(update.room.phase, "playing");
    assert.equal(update.room.players[0].left, true);
    assert.equal(update.room.players.filter(player => !player.left).length, 2);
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
