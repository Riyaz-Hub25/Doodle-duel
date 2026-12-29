# Doodle Duel — The Ultimate Pencil Showdown

A digital adaptation of the classic **paper-and-pencil character battle game**, with local pass-and-play and room-code multiplayer.

---

## 🎲 Game Concept & Rules

1. **Columns & Positions:** Each player has a dedicated column with positions **1, 2, 3, 4, 5**.
2. **Dice Roll:** Players take turns rolling a die with five possible results: **1, 2, 3, 4, 5**.
   - Each result develops the position with the same number (for example, rolling 2 develops position 2).
   - Rolling a position that was eliminated has no effect.
   - Rolling an already armed position adds one bullet.
3. **Character Evolution Stages:**
   - **Stage 0:** Empty
   - **Stage 1:** Head and face
   - **Stage 2:** Body
   - **Stage 3:** Arms and legs
   - **Stage 4:** Weapon selected
   - **Stage 5:** Armed with one bullet
   - Drawing steps can be completed manually in the editor or with Auto Draw. The dice-area Auto Draw toggle is OFF by default; when enabled, it automatically completes the current and future drawing steps. Local games share the toggle, while online players keep their own preference.
4. **Attacking & Target Elimination:**
   - An **`ATTACK`** button unlocks when a player has an armed position.
   - The player can fire only at an opponent position with a gun (Stage 4 or 5); positions do not have to match.
   - Firing consumes 1 ammo and triggers a **POW!** cartoon battle effect.
   - The opponent's target position is **eliminated** and struck through permanently. Bullets from a blaster position can be rescued to another live blaster.
5. **Victory Condition:** A player is out when all 5 of their positions are eliminated. Win by knocking out every opponent.

---

## 🌐 Online Multiplayer

The room server is authoritative: it validates turns, dice rolls, attacks, and bullet transfers. Room codes support 2–5 players. A reconnect token lets a player return to the same room after a temporary connection loss.

1. Run `npm install`, then `npm start` in the project folder.
2. Open `http://localhost:3000` to create a room or join with a code.
3. For same-network play, other devices open one of the LAN addresses printed by the server. Share the room code with them.
4. For play over the internet, deploy the Node server behind HTTPS and share its URL.

Rooms are kept in server memory, so a server restart ends active rooms. Keep the browser and server on the same origin where possible; if hosting the frontend separately, set `ALLOWED_ORIGINS` to an explicit comma-separated list of frontend origins. Run `npm test` for the server tests. Opening `index.html` directly still supports local pass-and-play; online rooms require the Node server.

---

## 📁 Project Structure

```text
Project root/
│
├── index.html          # Home screen, Player Lobby, Game Arena, & Battle Effect Overlay
├── style.css           # Neon arcade theme, responsive arena, player accents, and battle effects
├── script.js           # Multi-screen navigation, turn engine, Canvas drawing, & attack combat
├── server.js           # Socket.IO room server and authoritative multiplayer rules
├── package.json        # Server commands and dependencies
├── package-lock.json   # Locked npm dependency versions
├── test/
│   └── server.test.js  # Multiplayer room, turn, attack, transfer, and reconnect tests
│
├── assets/
│   ├── images/         # Sprites and visual assets
│   └── sounds/         # Audio and sound effects
│
└── README.md           # Game rules and project roadmap
```

---

## 🗺️ Development Milestones

- [x] **Milestone 1 — Home Screen:**
  - Doodle Duel arcade title and animated hero stage
  - 2 to 5 player selection
  - Interactive Start Game button
- [x] **Milestone 2 — Player Lobby:**
  - Screen transitions (Home Screen ⇄ Player Lobby)
  - Dynamic generation of 2–5 player cards
  - Editable player names with fallback defaults
  - Individual canvas hero previews with player color accents
  - Navigation controls (`BACK` and `CONTINUE`)
- [x] **Milestone 3 — Game Board:**
  - Positions 1, 2, 3, 4, 5 per player column
  - Turn indicator & animated 1–5 die mapped directly to matching positions
  - Player color accents, stage progress, mobile snap-scrolling, and next-player cycling
  - Compact dice/turn panel; Auto Draw and Leave Game are grouped in the top-right options menu
- [x] **Milestone 4 — Character Drawing (Canvas):**
  - Dynamic HTML5 Canvas rendering for every position slot
  - Three-step drawing: head and face, body, then arms and legs; editor includes Undo, Clear, Auto Draw, and a 45-second fallback
  - Dice-area Auto Draw toggle for automatic current/future drawing steps; default OFF, shared in local games and per-client online
- [x] **Milestone 5 — Animated Character Battle:**
  - Ammo system: one bullet when armed, with additional bullets earned by rolling that position
  - Target selection against an opponent's live gun position (Stage 4 or 5)
  - Attack control appears only while the player has ammunition
  - Original hand-drawn face-off animation: gun scatters target parts, knife cuts arms/hands and legs, driller attacks the head, and saw cuts the body and arms/hands; all effects use playful ink, not gore
  - Skip and reduced-motion support, with winner confetti after the final elimination
  - Position elimination lockouts
- [x] **Milestone 6 — Full Game Rules & Victory System:**
  - Players are out after all 5 positions are eliminated
  - Automatic winner detection & victory celebration screen
  - Play Again / Restart flow
- [x] **Milestone 7 — Online Multiplayer Foundation:**
  - Create and join 2–5 player rooms by shareable code
  - Server-authoritative turns, dice rolls, attacks, and bullet transfers
  - Reconnection sessions, disconnect handling, and room rematches
- [ ] **Phase 2 — Android App Conversion:** Wrap with Capacitor / WebView for Android release.
