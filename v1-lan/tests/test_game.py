import unittest
from concurrent.futures import ThreadPoolExecutor

from server import GameError, color, route


class GameRulesTest(unittest.TestCase):
    def setUp(self):
        host = route("create", {})
        self.code = host["state"]["code"]
        guest = route("join", {"code": self.code})
        self.players = [{"code": self.code, "token": who["token"]} for who in (host, guest)]

    def state(self, seat):
        return route("state", self.players[seat])["state"]

    def act(self, seat, action, **extra):
        state = self.state(seat)
        body = dict(self.players[seat], game=state["game"], round=state["round"], **extra)
        return route(action, body)["state"]

    def play_round(self, cards):
        leader = self.state(0)["leader"]
        follower = 1 - leader
        lead_view = self.act(leader, "play", card=cards[leader])
        view = self.state(follower)
        for pending in (lead_view, view):
            self.assertTrue(all(set(r) == {"leader", "winner"} for r in pending["history"]))
        self.assertEqual(view["table"][leader], {"color": color(cards[leader])})
        self.assertEqual(view["active"], follower)
        return self.act(follower, "play", card=cards[follower])

    def test_nine_rounds_and_rematch(self):
        deck_a = [1, 7, 3, 8, 2, 9, 4, 6, 5]
        deck_b = [1, 6, 8, 3, 9, 2, 4, 5, 7]
        outcomes = []
        recap = []
        for number, (a, b) in enumerate(zip(deck_a, deck_b), 1):
            leader = self.state(0)["leader"]
            result = self.play_round([a, b])
            winner = None if a == b else int(b > a)
            outcomes.append({"winner":winner, "leader":leader})
            recap.append({"cards":[a, b], "winner":winner, "leader":leader})
            self.assertEqual(result["round"], number)
            self.assertEqual(len(result["opponent"]), 9 - number)
            if number < 9:
                for view in (result, self.state(0), self.state(1), self.act(0, "next")):
                    self.assertEqual(view["phase"], "round_result")
                    self.assertEqual(view["table"], [None, None])
                    self.assertEqual(view["history"], outcomes)
                nxt = self.act(1, "next")
                self.assertEqual(nxt["history"], outcomes)
                self.assertEqual(nxt["leader"], leader if winner is None else winner)
                self.assertEqual(nxt["active"], nxt["leader"])
        self.assertEqual(result["phase"], "finished")
        self.assertEqual(result["score"], [4, 3])
        for view in (result, self.state(0), self.state(1), self.act(0, "again")):
            self.assertEqual(view["phase"], "finished")
            self.assertEqual(view["history"], recap)
        fresh = self.act(1, "again")
        self.assertEqual((fresh["game"], fresh["round"], fresh["history"], fresh["score"]), (2, 1, [], [0, 0]))
        self.assertEqual(sorted(fresh["hand"]), list(range(1, 10)))

    def test_early_exit_does_not_publish_partial_recap(self):
        self.play_round([8, 5])
        left = self.act(1, "leave")
        for state in (left, self.state(0)):
            self.assertEqual(state["phase"], "closed")
            self.assertNotIn("table", state)
            self.assertNotIn("history", state)

    def test_all_ties_and_original_leader(self):
        first = self.state(0)["leader"]
        for card in range(1, 10):
            self.assertEqual(self.state(1)["leader"], first)
            self.play_round([card, card])
            if card < 9:
                self.act(0, "next")
                self.act(1, "next")
        self.assertEqual(self.state(0)["score"], [0, 0])

    def test_illegal_plays_and_private_state(self):
        lead = self.state(0)["leader"]
        with self.assertRaises(GameError):
            self.act(1 - lead, "play", card=9)
        with self.assertRaises(GameError):
            self.act(lead, "play", card=10)
        self.act(lead, "play", card=8)
        with self.assertRaises(GameError):
            self.act(lead, "play", card=7)
        opponent = self.state(1 - lead)
        self.assertTrue(all(c in {"black", "white"} for c in opponent["opponent"]))
        self.assertEqual(opponent["history"], [])
        self.assertNotIn("tokens", opponent)
        self.assertEqual(opponent["table"][lead], {"color":"black"})
        self.act(1 - lead, "play", card=1)
        self.act(0, "next")
        self.act(1, "next")
        with self.assertRaises(GameError):
            self.act(lead, "play", card=8)
        with self.assertRaises(GameError):
            route("play", dict(self.players[lead], game=1, round=1, card=7))
        with self.assertRaises(GameError):
            route("state", {"code":self.code, "token":"invalid"})

    def test_last_seat_and_close(self):
        code = route("create", {})["state"]["code"]
        def try_join(_):
            try:
                route("join", {"code":code})
                return True
            except GameError:
                return False
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(try_join, range(2))), [False, True])
        self.act(0, "leave")
        self.assertEqual(self.state(1)["phase"], "closed")
        with self.assertRaises(GameError):
            route("join", {"code":self.code})
