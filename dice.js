(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else root.DoodleDice = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
    function rollDie(miss, live, randomInt) {
        if (!Array.isArray(live) || live.length === 0) {
            throw new Error("rollDie requires at least one live position.");
        }
        const due = live.filter(position => (miss[position] || 0) >= 8);
        let roll;
        if (due.length) {
            roll = due.reduce((a, b) => (miss[b] > miss[a] ? b : a));
        } else {
            const total = live.reduce((sum, position) => sum + 1 + (miss[position] || 0), 0);
            let remaining = randomInt(0, total);
            roll = live.find(position => {
                remaining -= 1 + (miss[position] || 0);
                return remaining < 0;
            });
        }
        for (const position of live) {
            miss[position] = position === roll ? 0 : (miss[position] || 0) + 1;
        }
        return roll;
    }
    return { rollDie };
}));
