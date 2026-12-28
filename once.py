"""One Telegram poll cycle, for the GitHub Actions cron.

The workflow runs this every few minutes: fetch whatever updates are pending,
answer them with the same handlers bot.py uses, and save the offset plus the
rate-limit window so the next run carries on where this one stopped.

Standard library only, same as the rest of the bot.
"""
import json
import os
import sys

import bot

HERE = os.path.dirname(os.path.abspath(__file__))
STATE_DIR = os.path.join(HERE, "state")
OFFSET_FILE = os.path.join(STATE_DIR, "offset.json")
RATE_FILE = os.path.join(STATE_DIR, "rate.json")


def _read_json(path, default):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(data, fh, indent=2)
    os.replace(tmp, path)


def load_offset():
    return int(_read_json(OFFSET_FILE, {}).get("offset", 0))


def save_offset(offset):
    _write_json(OFFSET_FILE, {"offset": offset})


def load_rate():
    data = _read_json(RATE_FILE, {})
    bot._issued["global"] = [float(t) for t in data.get("global", [])]
    bot._issued["by_chat"] = {
        int(k): [float(t) for t in v] for k, v in data.get("by_chat", {}).items()
    }


def save_rate():
    _write_json(
        RATE_FILE,
        {
            "global": bot._issued["global"],
            "by_chat": {str(k): v for k, v in bot._issued["by_chat"].items()},
        },
    )


def main():
    if not os.environ.get("TELEGRAM_BOT_TOKEN"):
        print("TELEGRAM_BOT_TOKEN is not set", file=sys.stderr)
        return 2

    offset = load_offset()
    load_rate()
    resp = bot.call(
        "getUpdates",
        offset=offset,
        timeout=0,
        allowed_updates=["message", "callback_query"],
    )
    updates = resp.get("result", [])
    print("fetched %d update(s) at offset %d" % (len(updates), offset), flush=True)

    for update in updates:
        offset = update["update_id"] + 1
        if "message" in update:
            bot.handle_message(update["message"])
        elif "callback_query" in update:
            bot.handle_callback(update["callback_query"])
        save_offset(offset)
        save_rate()

    save_offset(offset)
    save_rate()
    print("done at offset %d" % offset, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
