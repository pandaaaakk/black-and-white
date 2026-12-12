"use strict";
// 黑与白：单局规则。这里只有纯规则，不涉及计时与网络，方便测试。

const { randomInt } = require("node:crypto");

const ROUNDS = 9;
const colorOf = value => (value % 2 ? "w" : "b");

function shuffle(values, rand) {
    const out = values.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = rand(i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

class GameError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

/**
 * 阶段：
 *   lead    先手选牌
 *   follow  后手选牌（能看到先手牌的颜色）
 *   reveal  双方的牌都已锁定，只亮出颜色（比较中）
 *   result  公布大小关系与本轮胜负
 *   finished 九轮结束，公开全部点数
 */
class Match {
    constructor({ rand = randomInt, leader } = {}) {
        this.rand = rand;
        const deck = [1, 2, 3, 4, 5, 6, 7, 8, 9];
        this.hands = [shuffle(deck, rand), shuffle(deck, rand)];
        this.leader = leader ?? rand(2);
        this.table = [null, null];
        this.auto = [false, false];
        this.history = [];
        this.phase = "lead";
    }

    get round() {
        return Math.min(ROUNDS, this.history.length + (this.phase === "lead" || this.phase === "follow" ? 1 : 0));
    }

    get active() {
        if (this.phase === "lead") return this.leader;
        if (this.phase === "follow") return 1 - this.leader;
        return null;
    }

    score(includePending = true) {
        const score = [0, 0];
        const entries = includePending || this.phase !== "reveal" ? this.history : this.history.slice(0, -1);
        for (const entry of entries) if (entry.winner !== null) score[entry.winner]++;
        return score;
    }

    play(seat, card, auto = false) {
        if (this.active !== seat) throw new GameError("not_your_turn");
        if (!Number.isInteger(card) || !this.hands[seat].includes(card)) throw new GameError("bad_card");
        this.hands[seat].splice(this.hands[seat].indexOf(card), 1);
        this.table[seat] = card;
        this.auto[seat] = auto;
        if (this.phase === "lead") {
            this.phase = "follow";
            return;
        }
        const [a, b] = this.table;
        const winner = a === b ? null : b > a ? 1 : 0;
        this.history.push({ cards: [a, b], winner, leader: this.leader, auto: this.auto.slice() });
        this.phase = "reveal";
    }

    randomCard(seat) {
        const hand = this.hands[seat];
        return hand[this.rand(hand.length)];
    }

    /** reveal → result → 下一轮 lead（或 finished）。返回新的阶段。 */
    advance() {
        if (this.phase === "reveal") {
            this.phase = "result";
        } else if (this.phase === "result") {
            const last = this.history.at(-1);
            if (last.winner !== null) this.leader = last.winner;
            this.table = [null, null];
            this.auto = [false, false];
            this.phase = this.history.length >= ROUNDS ? "finished" : "lead";
        } else {
            throw new GameError("bad_phase");
        }
        return this.phase;
    }

    /**
     * viewer: 0 / 1 表示座位；"spectator" 表示观众。
     * full: 观众是否可以看到点数（由房主设置）。
     */
    view(viewer, { full = false } = {}) {
        const done = this.phase === "finished";
        const sees = owner => done || viewer === owner || (viewer === "spectator" && full);
        const card = (owner, value) => (sees(owner) ? { c: colorOf(value), v: value } : { c: colorOf(value) });
        const pending = this.phase === "reveal";
        const history = this.history.map((entry, index) => {
            const hidden = pending && index === this.history.length - 1;
            return {
                leader: entry.leader,
                winner: hidden ? undefined : entry.winner,
                cards: entry.cards.map((value, owner) => card(owner, value)),
                auto: entry.auto,
            };
        });
        let table = [null, null];
        if (this.phase === "lead" || this.phase === "follow") {
            table = this.table.map((value, owner) => (value === null ? null : card(owner, value)));
        } else if (this.history.length && this.phase !== "finished") {
            table = this.history.at(-1).cards.map((value, owner) => card(owner, value));
        }
        return {
            phase: this.phase,
            round: this.round,
            leader: this.leader,
            active: this.active,
            hands: this.hands.map((hand, owner) => hand.map(value => card(owner, value))),
            table,
            auto: this.auto.slice(),
            score: this.score(!pending),
            history,
        };
    }
}

module.exports = { Match, GameError, ROUNDS, colorOf };
