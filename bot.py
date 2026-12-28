"""Vibed Card Bot - a Telegram bot that issues a virtual card in the chat.

One flow: /start, tap "Request a card", send an amount, get the card details
back in the same conversation. Cards come from issuer.StubIssuer until Vibed's
white-label sandbox keys are wired in.

Standard library only, so it runs anywhere with python3 and a bot token:

    export TELEGRAM_BOT_TOKEN=...        # @VibedCardMisterramBot
    python3 bot.py

The token is never logged. Everything the bot says is in English; the card is
a stub test card and the bot says so.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request

from issuer import StubIssuer, pretty

API = "https://api.telegram.org/bot%s/%%s" % os.environ.get("TELEGRAM_BOT_TOKEN", "")
POLL_TIMEOUT = 30

HELP = (
    "*Vibed Card Bot* (demo)\n\n"
    "/newcard - issue a virtual card\n"
    "/cards - your cards in this chat\n"
    "/help - this message\n\n"
    "Cards are issued by a stub issuer for the Vibed Cards hackathon demo. "
    "Nothing here touches real money."
)

issuer = StubIssuer()

# The bot is public: anyone who finds the username can talk to it. These caps
# keep one person (or a script) from emptying the demo: one card every 20
# seconds per chat, three per chat per hour, and a global ceiling per hour.
CHAT_COOLDOWN = 20
CHAT_PER_HOUR = 3
GLOBAL_PER_HOUR = 100
_issued = {"by_chat": {}, "global": []}


def _recent(stamps, cutoff):
    return [t for t in stamps if t > cutoff]


def allow_card(chat_id: int):
    """Return (ok, reason). Records the card when it is allowed."""
    now = time.time()
    hour_ago = now - 3600
    chat = _issued["by_chat"].get(chat_id, [])
    chat = _recent(chat, hour_ago)
    _issued["by_chat"][chat_id] = chat
    _issued["global"] = _recent(_issued["global"], hour_ago)

    if chat and now - chat[-1] < CHAT_COOLDOWN:
        return False, "One card every %d seconds in this demo. Try again shortly." % CHAT_COOLDOWN
    if len(chat) >= CHAT_PER_HOUR:
        return False, "This demo issues %d cards per chat per hour. Try again later." % CHAT_PER_HOUR
    if len(_issued["global"]) >= GLOBAL_PER_HOUR:
        return False, "The demo has hit its hourly card limit. Try again later."

    chat.append(now)
    _issued["global"].append(now)
    return True, None


def call(method: str, **params):
    url = API % method
    data = json.dumps(params).encode()
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=POLL_TIMEOUT + 10) as resp:
        return json.loads(resp.read().decode())


def send(chat_id: int, text: str, keyboard=None):
    params = {
        "chat_id": chat_id,
        "text": text,
        "parse_mode": "Markdown",
        "disable_web_page_preview": True,
    }
    if keyboard:
        params["reply_markup"] = {"inline_keyboard": keyboard}
    try:
        call("sendMessage", **params)
    except Exception as exc:  # a demo bot should not die on one bad send
        print("send failed: %s" % exc, flush=True)


def request_keyboard():
    return [[{"text": "Request a card", "callback_data": "new"}]]


def parse_amount(text: str):
    cleaned = text.strip().lower().replace("usdc", "").replace("$", "").strip()
    try:
        value = float(cleaned)
    except ValueError:
        return None
    if value <= 0 or value > 5000:
        return None
    return round(value, 2)


def handle_message(msg: dict):
    chat_id = msg["chat"]["id"]
    text = (msg.get("text") or "").strip()
    low = text.lower()

    if low in ("/start", "/help", "help"):
        send(chat_id, HELP, request_keyboard())
        return

    if low in ("/newcard", "new card", "card"):
        send(chat_id, "How much USDC should the card hold? Send a number, e.g. `25`.", None)
        return

    if low == "/cards":
        cards = issuer.list_for(chat_id)
        if not cards:
            send(chat_id, "No cards yet. Tap below to make one.", request_keyboard())
            return
        lines = ["*Your cards in this chat* (%d, total %.2f USDC)\n" % (len(cards), issuer.total_usdc(chat_id))]
        for c in cards[-5:]:
            lines.append("`…%s`  %.2f USDC  %s/%s" % (c["number"][-4:], c["amount_usdc"], c["exp_m"], c["exp_y"]))
        send(chat_id, "\n".join(lines), request_keyboard())
        return

    amount = parse_amount(text)
    if amount is not None:
        ok, why = allow_card(chat_id)
        if not ok:
            send(chat_id, why, request_keyboard())
            return
        card = issuer.issue(chat_id, amount)
        send(chat_id, pretty(card), request_keyboard())
        return

    send(
        chat_id,
        "Send an amount in USDC to issue a card, or tap below.\nExample: `25`",
        request_keyboard(),
    )


def handle_callback(cb: dict):
    chat_id = cb["message"]["chat"]["id"]
    try:
        call("answerCallbackQuery", callback_query_id=cb["id"])
    except Exception:
        pass
    if cb.get("data") == "new":
        send(chat_id, "How much USDC should the card hold? Send a number, e.g. `25`.", None)


def main():
    if not os.environ.get("TELEGRAM_BOT_TOKEN"):
        print("TELEGRAM_BOT_TOKEN is not set", file=sys.stderr)
        return 2
    me = call("getMe")
    print("running as @%s" % me["result"]["username"], flush=True)
    offset = 0
    while True:
        try:
            resp = call(
                "getUpdates",
                offset=offset,
                timeout=POLL_TIMEOUT,
                allowed_updates=["message", "callback_query"],
            )
        except Exception as exc:
            print("poll failed: %s" % exc, flush=True)
            time.sleep(3)
            continue
        for update in resp.get("result", []):
            offset = update["update_id"] + 1
            if "message" in update:
                handle_message(update["message"])
            elif "callback_query" in update:
                handle_callback(update["callback_query"])


if __name__ == "__main__":
    sys.exit(main())
