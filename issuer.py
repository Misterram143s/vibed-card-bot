"""Stub card issuer.

Stands in for Vibed's white-label card API until their sandbox keys arrive.
Issues clearly-fake test cards and keeps them in a small JSON file so a bot
restart does not lose the demo state. No real card network, no money, no KYC.
"""
import json
import os
import random
import time

STORE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cards.json")


def _luhn_complete(prefix: str) -> str:
    """Append a check digit so the number passes the Luhn test."""
    digits = [int(d) for d in prefix]
    for check in range(10):
        candidate = digits + [check]
        total = 0
        for i, d in enumerate(reversed(candidate)):
            if i % 2 == 1:
                d *= 2
                if d > 9:
                    d -= 9
            total += d
        if total % 10 == 0:
            return prefix + str(check)
    raise ValueError("no check digit")


def _new_number() -> str:
    # 4242 42 is a test BIN; the rest is random so every card is distinct.
    body = "424242" + "".join(str(random.randint(0, 9)) for _ in range(9))
    return _luhn_complete(body)


class StubIssuer:
    def __init__(self, store: str = STORE):
        self.store = store

    # -- storage ---------------------------------------------------------
    def _load(self) -> dict:
        if not os.path.exists(self.store):
            return {}
        try:
            with open(self.store) as fh:
                return json.load(fh)
        except (OSError, ValueError):
            return {}

    def _save(self, data: dict) -> None:
        tmp = self.store + ".tmp"
        with open(tmp, "w") as fh:
            json.dump(data, fh, indent=2)
        os.replace(tmp, self.store)

    # -- API -------------------------------------------------------------
    def issue(self, chat_id: int, amount_usdc: float) -> dict:
        data = self._load()
        number = _new_number()
        card = {
            "id": "stub_" + str(int(time.time() * 1000)),
            "number": number,
            "exp_m": "%02d" % random.randint(1, 12),
            "exp_y": str(time.gmtime().tm_year + 3)[-2:],
            "cvv": "%03d" % random.randint(100, 999),
            "amount_usdc": round(float(amount_usdc), 2),
            "issued_at": int(time.time()),
            "state": "active",
            "issuer": "stub",
        }
        data.setdefault(str(chat_id), []).append(card)
        self._save(data)
        return card

    def list_for(self, chat_id: int) -> list:
        return self._load().get(str(chat_id), [])

    def total_usdc(self, chat_id: int) -> float:
        return round(sum(c["amount_usdc"] for c in self.list_for(chat_id)), 2)


def pretty(card: dict) -> str:
    """Card details as the bot shows them: grouped number, expiry, CVV."""
    n = card["number"]
    grouped = " ".join(n[i:i + 4] for i in range(0, len(n), 4))
    return (
        "💳 *Virtual card issued* (test)\n\n"
        "`%s`\n"
        "Expiry `%s/%s`   CVV `%s`\n"
        "Loaded with `%.2f USDC`\n\n"
        "This is a stub card from the demo issuer: no real card network, "
        "no money moved. When Vibed's sandbox is wired in, the same flow "
        "returns a live test card."
        % (grouped, card["exp_m"], card["exp_y"], card["cvv"], card["amount_usdc"])
    )
