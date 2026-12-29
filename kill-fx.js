(function (root) {
    const WIDTH = 720;
    const HEIGHT = 420;
    const DRAW_WIDTH = 600;
    const DRAW_HEIGHT = 450;
    const CHARACTER_SCALE = 0.34;
    const PARTS = ["head", "face", "body", "arms", "legs"];
    const PART_COLORS = {
        head: "#f6d89b",
        face: "#f3f6ff",
        body: "#8eeaff",
        arms: "#a8f078",
        legs: "#a8f078"
    };
    const FALLBACK_DRAWING = {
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
    const PART_PIVOTS = {
        head: [0.5, 0.23],
        face: [0.5, 0.27],
        body: [0.5, 0.55],
        arms: [0.5, 0.55],
        legs: [0.5, 0.84]
    };
    const PART_MOTION = {
        head: [-0.8, -1.05, -0.5],
        face: [0.9, -0.7, 0.55],
        body: [0.15, 0.9, 0.35],
        arms: [-1.15, 0.25, -0.9],
        legs: [1.05, 0.9, 0.8]
    };
    const WEAPON_LABELS = {
        gun: "SHOT!",
        knife: "SLASH!",
        driller: "DRILL!",
        saw: "SAW SWEEP!"
    };

    function drawingFor(payload, role) {
        const direct = payload?.[`${role}Drawing`];
        if (direct && typeof direct === "object") return direct;
        const drawings = payload?.[`${role}Drawings`];
        const position = role === "attacker" ? payload?.fromPos : payload?.targetPos;
        return drawings && typeof drawings === "object" ? drawings[position] : null;
    }

    function hasStrokes(drawing) {
        return PARTS.some(part => Array.isArray(drawing?.[part])
            && drawing[part].some(stroke => Array.isArray(stroke) && stroke.length > 0));
    }

    function drawStrokes(ctx, drawing, parts) {
        for (const part of parts) {
            const strokes = drawing?.[part];
            if (!Array.isArray(strokes)) continue;
            ctx.strokeStyle = PART_COLORS[part];
            for (const stroke of strokes) {
                if (!Array.isArray(stroke) || !stroke.length) continue;
                ctx.beginPath();
                stroke.forEach((point, index) => {
                    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
                    const x = Math.max(0, Math.min(1, point.x)) * DRAW_WIDTH;
                    const y = Math.max(0, Math.min(1, point.y)) * DRAW_HEIGHT;
                    if (index === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                });
                if (stroke.length === 1 && Number.isFinite(stroke[0]?.x)
                    && Number.isFinite(stroke[0]?.y)) {
                    const x = Math.max(0, Math.min(1, stroke[0].x)) * DRAW_WIDTH;
                    const y = Math.max(0, Math.min(1, stroke[0].y)) * DRAW_HEIGHT;
                    ctx.moveTo(x, y);
                    ctx.lineTo(x + 3, y + 2);
                }
                ctx.stroke();
            }
        }
    }

    function drawAvailableParts(ctx, drawing, parts) {
        for (const part of parts) {
            const strokes = drawing?.[part];
            const hasPartStrokes = Array.isArray(strokes)
                && strokes.some(stroke => Array.isArray(stroke) && stroke.length > 0);
            drawStrokes(ctx, hasPartStrokes ? drawing : FALLBACK_DRAWING, [part]);
        }
    }

    function withCharacterTransform(ctx, x, y, scale, facingLeft, draw) {
        ctx.save();
        ctx.translate(x + (facingLeft ? DRAW_WIDTH * scale : 0), y);
        ctx.scale(facingLeft ? -scale : scale, scale);
        ctx.lineWidth = 6;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        draw();
        ctx.restore();
    }

    function drawCharacter(ctx, drawing, x, y, facingLeft, opacity = 1) {
        withCharacterTransform(ctx, x, y, CHARACTER_SCALE, facingLeft, () => {
            ctx.globalAlpha *= opacity;
            if (!hasStrokes(drawing)) {
                drawStrokes(ctx, FALLBACK_DRAWING, PARTS);
                return;
            }
            drawAvailableParts(ctx, drawing, PARTS);
        });
    }

    function drawTarget(ctx, drawing, x, y, weapon, progress) {
        if (progress <= 0) {
            drawCharacter(ctx, drawing, x, y, true);
            return;
        }
        const split = weapon === "knife"
            ? ["arms", "legs"]
            : weapon === "driller"
                ? ["head", "face"]
                : weapon === "saw"
                    ? ["body", "arms"]
                    : PARTS;
        const remainingOpacity = Math.max(0, 1 - progress * 0.9);
        const pxScale = CHARACTER_SCALE;

        withCharacterTransform(ctx, x, y, pxScale, true, () => {
            ctx.globalAlpha *= remainingOpacity;
            drawAvailableParts(ctx, hasStrokes(drawing) ? drawing : FALLBACK_DRAWING,
                PARTS.filter(part => !split.includes(part)));

            for (const part of split) {
                const [pivotX, pivotY] = PART_PIVOTS[part];
                const [directionX, directionY, rotation] = PART_MOTION[part];
                const distance = progress * 205;
                ctx.save();
                ctx.translate(pivotX * DRAW_WIDTH + directionX * distance,
                    pivotY * DRAW_HEIGHT + directionY * distance);
                ctx.rotate(rotation * progress);
                ctx.translate(-pivotX * DRAW_WIDTH, -pivotY * DRAW_HEIGHT);
                ctx.globalAlpha *= Math.max(0, 1 - progress * 0.9);
                drawAvailableParts(ctx, drawing, [part]);
                ctx.restore();
            }
        });
    }

    function drawWeapon(ctx, weapon, x, y, rotation = 0, scale = 1) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        ctx.scale(scale, scale);
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#20243a";
        ctx.fillStyle = "#566176";

        if (weapon === "knife") {
            ctx.fillStyle = "#f0b938";
            ctx.fillRect(0, 8, 24, 11);
            ctx.strokeRect(0, 8, 24, 11);
            ctx.beginPath();
            ctx.moveTo(23, 7);
            ctx.lineTo(51, 13.5);
            ctx.lineTo(23, 20);
            ctx.closePath();
            ctx.fillStyle = "#dce8f4";
            ctx.fill();
            ctx.stroke();
        } else if (weapon === "driller") {
            ctx.fillStyle = "#f0b938";
            ctx.fillRect(0, 7, 14, 14);
            ctx.strokeRect(0, 7, 14, 14);
            ctx.fillStyle = "#566176";
            ctx.fillRect(14, 4, 33, 20);
            ctx.strokeRect(14, 4, 33, 20);
            ctx.beginPath();
            ctx.moveTo(47, 5);
            ctx.lineTo(61, 14);
            ctx.lineTo(47, 23);
            ctx.closePath();
            ctx.fillStyle = "#dce8f4";
            ctx.fill();
            ctx.stroke();
        } else if (weapon === "saw") {
            ctx.fillStyle = "#f0b938";
            ctx.fillRect(0, 8, 20, 12);
            ctx.strokeRect(0, 8, 20, 12);
            ctx.beginPath();
            for (let index = 0; index < 24; index++) {
                const angle = index * Math.PI / 12;
                const radius = index % 2 ? 18 : 24;
                const px = 47 + Math.cos(angle) * radius;
                const py = 14 + Math.sin(angle) * radius;
                if (index === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fillStyle = "#dce8f4";
            ctx.fill();
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(47, 14, 6, 0, Math.PI * 2);
            ctx.fillStyle = "#566176";
            ctx.fill();
        } else {
            ctx.fillRect(4, 7, 34, 16);
            ctx.strokeRect(4, 7, 34, 16);
            ctx.fillRect(35, 11, 14, 8);
            ctx.strokeRect(35, 11, 14, 8);
            ctx.beginPath();
            ctx.moveTo(12, 23);
            ctx.lineTo(25, 23);
            ctx.lineTo(22, 34);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawBackground(ctx) {
        const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
        gradient.addColorStop(0, "#111b3b");
        gradient.addColorStop(0.52, "#20243a");
        gradient.addColorStop(1, "#10142a");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        ctx.fillStyle = "rgba(53, 221, 242, 0.08)";
        ctx.fillRect(0, 0, WIDTH, 105);
        ctx.strokeStyle = "rgba(157, 184, 255, 0.16)";
        ctx.lineWidth = 2;
        for (let index = 0; index < 7; index++) {
            const y = 328 + index * 18;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(WIDTH, y);
            ctx.stroke();
        }
        ctx.fillStyle = "rgba(168, 240, 120, 0.08)";
        ctx.fillRect(0, 322, WIDTH, 98);
    }

    function drawImpact(ctx, x, y, progress) {
        const radius = 26 + Math.sin(progress * Math.PI) * 22;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - progress * 0.55);
        ctx.strokeStyle = "#ffd45a";
        ctx.fillStyle = "rgba(255, 61, 154, 0.82)";
        ctx.lineWidth = 6;
        ctx.beginPath();
        for (let point = 0; point < 16; point++) {
            const angle = point * Math.PI / 8;
            const distance = point % 2 ? radius * 0.55 : radius;
            const px = x + Math.cos(angle) * distance;
            const py = y + Math.sin(angle) * distance;
            if (point === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
    }

    function drawScene(ctx, payload, time) {
        drawBackground(ctx);
        const weapon = ["gun", "knife", "driller", "saw"].includes(payload?.weapon)
            ? payload.weapon
            : "gun";
        const attackerDrawing = drawingFor(payload, "attacker");
        const targetDrawing = drawingFor(payload, "target");
        const attackerX = 36 + Math.min(1, Math.max(0, (time - 0.12) / 0.38))
            * (weapon === "knife" ? 138 : 38);
        const attackerY = 150;
        const targetX = 474;
        const targetY = 150;
        const strikeProgress = Math.max(0, Math.min(1, (time - 0.16) / 0.38));
        const hitProgress = Math.max(0, Math.min(1, (time - 0.52) / 0.42));

        ctx.textAlign = "center";
        ctx.font = "800 20px system-ui, sans-serif";
        ctx.fillStyle = "#f3f6ff";
        ctx.fillText(payload?.attackerName || "ATTACKER", attackerX + 102, 112);
        ctx.fillText(payload?.targetPlayerName || payload?.targetName || "TARGET", targetX + 102, 112);

        drawCharacter(ctx, attackerDrawing, attackerX, attackerY, false);
        drawTarget(ctx, targetDrawing, targetX, targetY, weapon, hitProgress);
        drawWeapon(ctx, weapon, attackerX + 150, attackerY + 92, 0, 0.72);

        if (weapon === "gun" && strikeProgress > 0 && strikeProgress < 1) {
            const bulletX = attackerX + 190 + (targetX - attackerX - 90) * strikeProgress;
            ctx.fillStyle = "#ffd45a";
            ctx.shadowColor = "#ffd45a";
            ctx.shadowBlur = 18;
            ctx.beginPath();
            ctx.ellipse(bulletX, targetY + 90, 12, 6, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.shadowBlur = 0;
        } else if (weapon === "knife" && strikeProgress > 0.35) {
            ctx.strokeStyle = "#fff1a8";
            ctx.shadowColor = "#ff3d9a";
            ctx.shadowBlur = 16;
            ctx.lineWidth = 9;
            ctx.beginPath();
            ctx.moveTo(targetX + 20, targetY + 52);
            ctx.lineTo(targetX + 175, targetY + 128);
            ctx.stroke();
            ctx.shadowBlur = 0;
        } else if (weapon === "driller" && strikeProgress > 0.35) {
            drawWeapon(ctx, "driller", targetX + 80, targetY + 18,
                time * Math.PI * 14, 0.78);
        } else if (weapon === "saw" && strikeProgress > 0.35) {
            drawWeapon(ctx, "saw", targetX + 78, targetY + 83,
                time * Math.PI * 12, 0.78);
        }

        if (hitProgress > 0) {
            const impactY = weapon === "driller" ? targetY + 48 : targetY + 92;
            drawImpact(ctx, targetX + 103, impactY, hitProgress);
            ctx.textAlign = "center";
            ctx.font = "900 38px system-ui, sans-serif";
            ctx.lineWidth = 5;
            ctx.strokeStyle = "#20243a";
            ctx.fillStyle = "#ffd45a";
            const actionLabel = WEAPON_LABELS[weapon];
            ctx.strokeText(actionLabel, WIDTH / 2, 72);
            ctx.fillText(actionLabel, WIDTH / 2, 72);
        }
    }

    function play(canvasHost, payload, done) {
        if (!canvasHost) {
            if (done) done();
            return;
        }
        const reduced = root.matchMedia
            && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const overlay = document.createElement("div");
        overlay.className = "kill-fx";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-label", "Character elimination animation");
        overlay.innerHTML = '<canvas width="720" height="420" aria-hidden="true"></canvas><button type="button" class="kill-fx-skip">SKIP</button><div class="kill-fx-label"></div>';
        const background = Array.from(canvasHost.children)
            .filter(child => child !== overlay)
            .map(child => ({
                element: child,
                inert: child.inert,
                ariaHidden: child.getAttribute("aria-hidden")
            }));
        canvasHost.appendChild(overlay);
        background.forEach(({ element }) => {
            element.inert = true;
            element.setAttribute("aria-hidden", "true");
        });
        const canvas = overlay.querySelector("canvas");
        const ctx = canvas.getContext("2d");
        const label = overlay.querySelector(".kill-fx-label");
        label.textContent = payload?.message || "POSITION ELIMINATED!";
        const skipButton = overlay.querySelector(".kill-fx-skip");
        let finished = false;
        let frameId = 0;
        let reducedTimer = 0;

        function finish() {
            if (finished) return;
            finished = true;
            if (frameId) cancelAnimationFrame(frameId);
            if (reducedTimer) clearTimeout(reducedTimer);
            overlay.remove();
            background.forEach(({ element, inert, ariaHidden }) => {
                element.inert = inert;
                if (ariaHidden === null) element.removeAttribute("aria-hidden");
                else element.setAttribute("aria-hidden", ariaHidden);
            });
            if (done) done();
        }

        skipButton.addEventListener("click", finish);
        overlay.addEventListener("keydown", event => {
            if (event.key === "Escape") {
                event.preventDefault();
                finish();
            } else if (event.key === "Tab") {
                event.preventDefault();
                skipButton.focus();
            }
        });
        skipButton.focus();
        if (!ctx) {
            finish();
            return;
        }

        if (reduced) {
            drawScene(ctx, payload, 0.72);
            reducedTimer = setTimeout(finish, 450);
            return;
        }

        const started = performance.now();
        function frame(now) {
            if (finished) return;
            const time = Math.min(1, (now - started) / 3200);
            ctx.clearRect(0, 0, WIDTH, HEIGHT);
            drawScene(ctx, payload, time);
            if (time < 1) frameId = requestAnimationFrame(frame);
            else finish();
        }
        frameId = requestAnimationFrame(frame);
    }

    root.DoodleKillFx = { play };
}(typeof window !== "undefined" ? window : globalThis));
