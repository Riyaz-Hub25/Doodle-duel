(function (root) {
    function play(canvasHost, payload, done) {
        if (!canvasHost) return done && done();
        const reduced = root.matchMedia && root.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const overlay = document.createElement("div");
        overlay.className = "kill-fx";
        overlay.innerHTML = '<canvas width="720" height="420"></canvas><button type="button" class="kill-fx-skip">SKIP</button><div class="kill-fx-label"></div>';
        canvasHost.appendChild(overlay);
        const canvas = overlay.querySelector("canvas");
        const ctx = canvas.getContext("2d");
        const label = overlay.querySelector(".kill-fx-label");
        label.textContent = payload?.message || "POW!";
        let finished = false;
        function finish() {
            if (finished) return;
            finished = true;
            overlay.remove();
            if (done) done();
        }
        overlay.querySelector("button").addEventListener("click", finish);
        if (reduced) {
            ctx.fillStyle = "rgba(20,24,40,.92)";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            setTimeout(finish, 350);
            return;
        }
        const started = performance.now();
        function frame(now) {
            if (finished) return;
            const t = Math.min(1, (now - started) / 3000);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#171a2e";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.textAlign = "center";
            ctx.font = "bold 72px Arial";
            ctx.fillStyle = "#f5f7ff";
            ctx.fillText(payload?.weapon === "knife" ? "SLASH!" : payload?.weapon === "driller" ? "RRRR!" : payload?.weapon === "saw" ? "SWISH!" : "POW!", 360, 210);
            if (t < 0.6) {
                ctx.fillStyle = "#ffd45a";
                ctx.beginPath();
                ctx.arc(240 + t * 700, 210, 18 + t * 12, 0, Math.PI * 2);
                ctx.fill();
            }
            if (t >= 0.55) {
                const parts = ["#20243a", "#5269e8", "#ffd3a1"];
                parts.forEach((color, i) => {
                    const x = 560 + (i - 1) * 90 + (t - 0.55) * (i - 1) * 320;
                    const y = 220 + (t - 0.55) * (i + 1) * 180;
                    ctx.fillStyle = color;
                    ctx.beginPath();
                    ctx.arc(x, y, 30, 0, Math.PI * 2);
                    ctx.fill();
                });
            }
            if (t < 1) requestAnimationFrame(frame);
            else finish();
        }
        requestAnimationFrame(frame);
    }
    root.DoodleKillFx = { play };
}(typeof window !== "undefined" ? window : globalThis));
