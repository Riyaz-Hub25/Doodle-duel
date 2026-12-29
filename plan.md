# Doodle Duel Improvements — Implementation Plan

**Date**: 2026-12-29

**Specification source**: User-provided Doodle Duel requirements in this conversation

## Summary

Improve the existing pass-and-play and online Doodle Duel game without replacing its plain HTML/CSS/JavaScript and Node/Express/Socket.IO stack. First, preserve and regression-test the existing exit, fair-dice, and mobile turn-control behavior, and correct rematches so disconnected players are not falsely shown as connected. Then implement staged player-drawn characters, server-validated online drawing, weapon choice, and a weapon-specific cartoon elimination animation using the actual saved strokes.

The repository already has:

- Explicit leave/forfeit handling and reconnect support in `server.js`.
- A shared weighted die in `dice.js`; the server and local game both use it.
- Mobile turn-box and Leave Game styles in `style.css`.
- Weapon state and `set_weapon` validation on the server, but no player-facing weapon picker.
- Empty `drawings` state and drawing-timer cleanup scaffolding, but no drawing submission event or drawing editor.
- Attack drawing snapshots in the server; `kill-fx.js` currently renders generic shapes rather than the players' strokes.

Do not rebuild existing functionality that passes its regression checks. Fix only verified gaps.

## Technical Context

- **Language/Runtime**: Plain browser JavaScript; Node.js `>=20`
- **Server/Protocol**: Express 5, Socket.IO 4
- **Storage**: In-memory room state; no database
- **Existing tests**: `node --test` through `npm test`
- **Baseline**: Node.js v24.18.0; `npm test` passed 8/8 tests on 2026-12-29
- **Target**: Browser; local pass-and-play and online room multiplayer
**Constraints**:

- No new app framework or build step.
- `index.html` must continue to work when opened directly for local play.
- Online game state and validation remain server-authoritative.
- Dice results remain 1–5; only a live enemy position that has a weapon can be attacked.
- Keep saved drawings as point-based strokes, not raster images.
- Any new browser-served file must have an Express route in `server.js`.
- The current explicit Leave Game action remains the permanent exit. This plan does not add a browser-tab-close forfeit; existing reconnect behavior remains unchanged.

## Constitution Check

No `constitution.md` was found in the repository. The plan follows the constraints stated by the user and the existing project README. No new framework, database, or build pipeline is introduced.

## Applied Guidelines

None. This is feature work in the existing plain JavaScript stack, not a framework migration.

## Implementation Steps

### Step 1: [Cross-cutting] Preserve exit, dice, and mobile behavior; fix rematch connection state

- **Requirements**: REQ-001, REQ-002, REQ-003, REQ-004
- **Design inputs**: Existing behavior in `server.js`, `dice.js`, `script.js`, `index.html`, and `style.css`; existing tests in `test/server.test.js`.
- **Description**:
  - Verify the Leave Game/Leave Room flows remove the explicit leaver from the room. In an active match, the server forfeits the leaver and updates the remaining players; the player can then create or join a different room.
  - Preserve temporary disconnect/reconnect behavior for an unexpectedly closed connection. Do not rely on browser unload events for permanent leave.
  - Fix `restartGame` so it does not set disconnected players' `connected` property to `true`. Preserve their actual connection state and existing reconnect/turn-timeout behavior.
  - Keep `dice.js` as the shared local/server dice implementation. Preserve its bounded weighted fairness: repeat values may occur, but a live position must not be starved indefinitely; eliminated positions must not be selected.
  - Regression-check that the turn and exit controls remain reachable without scrolling on phones, including 360×740, and do not overlap.

### Step 2: [Cross-cutting] Add staged point-based drawing

- **Requirements**: REQ-005, REQ-008
- **Design inputs**: Existing `player.drawings`, `room.pendingDraw`, and `room.drawTimer` scaffolding in `server.js`; current board and Canvas rendering in `script.js`.
- **Description**:
  - On a roll that develops a live position, open a larger drawing surface for that position and current development step.
  - Provide three drawing steps in order: head and face, body, then arms and legs. Once those drawing steps are complete, the position proceeds to weapon selection.
  - Save strokes as normalized point arrays (coordinates in the 0–1 range), grouped by character part. Redraw the points on screen; do not save canvas/image data.
  - Provide Undo, Clear, and Auto Draw controls. If a player does not complete a drawing within 45 seconds, automatically fill the current step with its built-in drawing and continue.
  - Support both local pass-and-play and online rooms. For online rooms, the server validates the current player, room phase, position, expected drawing step, point ranges, and payload size before accepting strokes. The server owns the 45-second timeout and broadcasts the accepted drawing state.
  - Do not allow the online turn to advance while a drawing is pending. On timeout, leave, or room cleanup, clear the pending drawing and its timer.

### Step 3: [Cross-cutting] Add weapon selection

- **Requirements**: REQ-006, REQ-008
- **Design inputs**: Existing weapon state and `set_weapon` handler in `server.js`; position progression and attack controls in `script.js`.
- **Description**:
  - At the weapon step, let the active player choose exactly one of gun, knife, driller, or saw; weapons are selected, not freehand-drawn.
  - Keep local play functional without a server. In online play, reuse the server's weapon validation and room-state broadcast; reject invalid weapon values, positions, eliminated positions, and out-of-turn selections.
  - Render the chosen weapon for that position and preserve the rule that attacks may target only live enemy positions that have a weapon.

### Step 4: [Cross-cutting] Animate elimination from player drawings

- **Requirements**: REQ-007, REQ-008
- **Design inputs**: `kill-fx.js`, the existing kill-effect route in `server.js`, and attacker/target drawing snapshots already included in online attack events.
- **Description**:
  - Show the saved attacker and target strokes together in an original face-off scene.
  - Show weapon-specific effects: gun scatters the target's drawn parts; knife quickly cuts the target's arms/hands and legs; driller attacks the head; saw cuts the body and arms/hands.
  - Use cartoon ink splats only; no gore. Keep the Skip button, reduced-motion behavior, and a reliable completion callback so gameplay continues after either natural completion or skip.
  - Keep online attack snapshots immutable for the animation and preserve server-authoritative elimination results.

### Step 5: [Cross-cutting] Verify, document, and preserve direct-file play

- **Requirements**: REQ-001 through REQ-008
- **Design inputs**: `README.md`, `package.json`, and the full behavior implemented in Steps 1–4.
- **Description**:
  - Run `npm test` after each implementation task.
  - Exercise the full flow in local pass-and-play and a two-client online room; verify mobile controls at 360×740.
  - Verify `index.html` still opens directly for local play and update `README.md` to describe the new drawing stages, timeout/Auto Draw, weapons, and attack animation.
  - For each task, present the English implementation prompt and wait for approval; implement only that task, run `npm test`, check the 360×740 screen, report the changes and test results, then stop before starting the next task.

## Project Structure

```text
index.html          Drawing surface and weapon-picker controls
style.css           Responsive drawing editor, weapon picker, and animation presentation
script.js           Local drawing flow, point rendering, weapon selection, and UI state
server.js           Drawing event validation, pending-draw timer, weapon state, room broadcasts
dice.js             Existing shared fair-dice implementation; change only if regression tests fail
kill-fx.js          Weapon-specific animation using saved stroke data and separated target parts
test/server.test.js Server tests for leave/rematch, dice, drawing validation, and weapon rules
README.md           Updated rules and player instructions
```

No new files are planned. If implementation requires one, add its Express route and verify direct-file local play remains unaffected.

## Testing Strategy

- **appType**: Mixed browser UI and Socket.IO server; local pass-and-play works without the server.
- **Critical user journeys**:
  1. Leave an online lobby or active game, verify the room updates, then create or join another room.
  2. Rematch with a disconnected participant; verify the server never reports that participant as connected without a successful reconnect.
  3. Roll 1–5 repeatedly in local and online games; verify live positions receive development opportunities, eliminated positions are excluded, and no position is starved indefinitely.
  4. At 360×740, play a turn and verify Next Player/End Turn and Leave Game stay visible and do not overlap the board or one another.
  5. Draw each character step locally and online; verify Undo, Clear, Auto Draw, the 45-second timeout, point persistence, and rejection of invalid online drawing submissions.
  6. Select each weapon, attack a valid enemy weapon position, and verify the matching animation uses saved strokes, separates target parts, and can be skipped.
- **primaryValidationStack**: `npm test` for server/unit behavior plus browser-driven flows against `npm start` and `/health`; verify direct `index.html` for pass-and-play. Use the existing browser automation capability; do not add a build step or app framework.
- **Infrastructure tier**: No database or Docker-managed service is used; room state is in memory.
- **Browser tier**: Browser automation against the running local app. Node.js is available (v24.18.0); browser UI is required because layout and Canvas behavior cannot be verified by server tests alone.
- **Environment requirements**: Node.js `>=20`, npm dependencies from the existing manifest, and a browser. Use two browser clients for online flows.
- **Known gaps**: Room state is in-memory and is lost when the server restarts. Existing `npm test` does not exercise rendered UI; browser-driven checks are required for layout, drawing, and animation.
- **Test data strategy**: Create unique room codes through the server for each test; disconnect clients and close the in-memory test server during cleanup.
- **Acceptance criteria**:
  - `npm test` exits 0 with all tests passing.
  - Server rejects drawing and weapon events from the wrong player, wrong turn, invalid position/stage, malformed points, and oversized payloads without changing room state.
  - Local and online games follow the same drawing stages and weapon rules.
  - A timed-out drawing step completes automatically and leaves no stale timer or pending draw.
  - The target's recorded parts separate in the animation; Skip and reduced-motion paths return control to the game exactly once.
  - At 360×740, turn and leave controls are visible, usable, and non-overlapping.
- **Validation review expectations**: Report command exit codes and pass/fail counts; identify local and online flows exercised; include the 360×740 browser result; do not claim untested behaviors as working.

## Task Breakdown

### Phase 1: Room exit, rematch state, dice, and mobile controls

- [ ] T001 [US1] [Plan:1.1] Extend `test/server.test.js` to cover explicit online leave, active-game forfeit, reconnect rejection after permanent leave, and the remaining players' room state.
- [ ] T002 [US1] [Plan:1.1] Verify the `leaveOnlineRoom` flow in `script.js` and the Leave Game/Leave Room controls in `index.html`; change only gaps that prevent a player from leaving and creating or joining a new room.
- [ ] T003 [US2] [Plan:1.2] Add a regression test in `test/server.test.js` proving `restart_game` does not mark a disconnected player connected; fix `restartGame` in `server.js` while preserving actual socket and reconnect state.
- [ ] T004 [US3] [Plan:1.3] Add or refine focused tests in `test/server.test.js` for `rollDie` fairness and eliminated-position exclusion; change `dice.js` or its call sites only if local/server behavior diverges.
- [ ] T005 [US4] [Plan:1.4] Browser-check `style.css` turn-box behavior at 360×740 and the mobile breakpoints; correct only any confirmed visibility, scrolling, or overlap regression.

### Phase 2: Drawing editor and authoritative online drawing

- [ ] T006 [US5] [Plan:2.1] Add server tests in `test/server.test.js` for valid point-stroke submissions, wrong-player/wrong-turn rejection, invalid positions or parts, coordinate bounds, payload limits, timeout fallback, and pending-draw cleanup.
- [ ] T007 [US5] [Plan:2.1] Implement the drawing submission event and validation in `server.js`, using the existing `pendingDraw` and `drawTimer` room state; block turn advancement while a draw is pending.
- [ ] T008 [US5] [Plan:2.2] Implement the local point-based drawing editor in `script.js` and its controls in `index.html`/`style.css`: head+face, body, arms+legs, Undo, Clear, Auto Draw, and the 45-second fallback.
- [ ] T009 [US5] [Plan:2.3] Connect the editor to the validated Socket.IO drawing event in `script.js`; render server-accepted drawings for all clients and test timeout/leave cleanup.
- [x] T017 [US5, US8] [Approved follow-up] Constrain manual strokes to the highlighted head/face, body, or limb regions; validate the same point/path bounds online and keep Auto Draw/timeout strokes inside their part regions.
- [x] T019 [US5, US8] [Approved follow-up] Keep saved character parts visible and show faint guides for remaining parts while accepting strokes only in the active highlighted drawing region.
- [x] T020 [US5, US8] [Approved follow-up] Add a dice-area Auto Draw toggle that completes current and future drawing steps when enabled, preserves manual editing when disabled, and remains client-local online.
- [x] T021 [US3, US5] [Approved follow-up] Move Auto Draw and Leave Game into an accessible, non-reflowing top-right options popover and compact the dice/turn panel to expose more board area.

### Phase 3: Weapon choice

- [x] T010 [US6] [Plan:3.1] Add local and online weapon-picker controls for gun, knife, driller, and saw in `index.html`, `style.css`, and `script.js`; submit online choices through the existing `set_weapon` event.
- [x] T011 [US6] [Plan:3.1] Extend `test/server.test.js` to cover valid weapon selection and rejection for wrong turns, eliminated positions, invalid stages, and unsupported weapon values.
- [x] T012 [US6] [Plan:3.1] Render the selected weapon and verify that only live enemy positions with a weapon are attackable in local and online modes.
- [x] T018 [US6, US8] [Approved follow-up] Render the selected weapon in the character canvas beside one hand for saved and fallback drawings, without changing weapon or attack rules.

### Phase 4: Drawing-based kill animation

- [x] T013 [US7] [Plan:4.1] Render attacker/target point strokes and the approved weapon-specific attack and part-separation effects with cartoon ink, Skip, and reduced-motion completion in `kill-fx.js`.
- [x] T014 [US7] [Plan:4.1] Wire pre-elimination local drawing snapshots and existing online snapshots into the animation; preserve server-authoritative elimination and existing victory/transfer continuation.

### Phase 5: Integration and documentation

- [ ] T015 [US8] [Plan:5.1] Run `npm test` and browser-drive local and two-client online flows, including drawing timeout and each weapon; record 360×740 layout results.
- [ ] T016 [US8] [Plan:5.1] Update `README.md` with drawing stages, point-stroke storage, timer/Auto Draw, weapon options, and the non-gory animation behavior.

## Requirement Mapping

| REQ ID | Description | Plan Items | Implementation Evidence |
|--------|-------------|------------|--------------------------|
| REQ-001 | Each player can explicitly leave an online room/game and then start or join another game; explicit leave forfeits as defined by current server rules. | 1.1 | `server.js`, `script.js`, `index.html`, `test/server.test.js` |
| REQ-002 | A disconnected player remains disconnected through rematch until they reconnect. | 1.2 | `server.js`, `test/server.test.js` |
| REQ-003 | Turn/end-turn and leave controls remain visible and usable on phone layouts. | 1.4 | `style.css`, `index.html`, browser verification |
| REQ-004 | Existing local and online die behavior remains 1–5, excludes eliminated positions, and prevents indefinite starvation without forbidding ordinary repeated rolls. | 1.3 | `dice.js`, `server.js`, `test/server.test.js` |
| REQ-005 | Players draw head+face, body, then arms+legs using point strokes, with Undo, Clear, Auto Draw, and a 45-second automatic fallback. | 2.1, 2.2, 2.3, T017 | `script.js`, `server.js`, `index.html`, `style.css`, `test/server.test.js` |
| REQ-006 | At the weapon step, players choose gun, knife, driller, or saw; online selection is validated by the server. | 3.1 | `script.js`, `server.js`, `index.html`, `style.css`, `test/server.test.js` |
| REQ-007 | Eliminations use the selected weapon and players' own drawings; target parts separate with cartoon ink effects and a Skip option. | 4.1 | `kill-fx.js`, `script.js`, `server.js` |
| REQ-008 | All gameplay changes work in local pass-and-play and online rooms while online state remains server-authoritative. | 2.1–5.1 | `script.js`, `server.js`, `test/server.test.js`, browser verification |
