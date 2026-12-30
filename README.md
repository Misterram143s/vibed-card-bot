# Vibed Card Bot

A Telegram bot that issues a **virtual card** in the chat: `/start`, tap **Request a card**, send an amount, and the card details come back in the same conversation.

The card is a real card from the [Vibed Cards API](https://vibed.cards/developers/docs), issued in **sandbox mode**: the bot runs on a `vbd_test_` key, so every card is a fake test card that cannot pay anywhere, no card network is touched and no money moves. Swapping in a live key is the only change needed to make it a live product.

Entry for the [Vibed Cards hackathon](https://vibed.cards/hackathon), built on the white-label Telegram card bot track. Live product: [@VibedCardMisterramBot](https://t.me/VibedCardMisterramBot).

Demo: [vibed-bot-demo.mp4](vibed-bot-demo.mp4) - 24 seconds, recorded from the live bot on 30 December 2026: a real card issued by the Vibed API in sandbox mode, which cannot pay anywhere.

## What it does

- `/start`, `/help` - greeting and an inline "Request a card" button
- `/newcard`, or tapping the button - asks for an amount
- Sending a number, e.g. `25` - issues a Vibed card and loads it
- `/cards` - the cards in this chat, each with its balance and state
- Card details shown: number, expiry, CVV and the card's USD balance, which is the card's spending limit
- Rate limited, because the bot is public: one card per 20 seconds per chat, three per chat per hour, 100 per hour in total

## How the card is made

One card is four Vibed calls, all server-side:

1. `POST /cards` with `client_ref` (the Telegram chat id), the cardholder phone and a label
2. `POST /cards/{id}/topup` for the amount, at least the card's `first_topup_min_usd` (10 USD)
3. `POST /sandbox/cards/{id}/activate` in the sandbox, so the demo does not wait the few minutes a live card takes to switch on
4. `GET /cards/{id}?reveal=true` for the number, expiry, CVV and balance

`/cards` uses `GET /cards?client_ref=...` and `GET /cards/{id}` per card.

Every POST carries an `Idempotency-Key`, so a retry never charges twice. The API key is read from the Worker secret and never leaves the server.

## Errors it handles

- `402 INSUFFICIENT_BALANCE` - the sandbox credit is used up; said plainly, nothing charged
- `409 CARD_NOT_ACTIVE` - the card is still switching on; shown as "send /cards in a minute", not as an error
- `503 PROVIDER_BUSY` - retried once after the `Retry-After` the API asks for
- `400 PHONE_REQUIRED` / `BAD_PHONE` / `CARDHOLDER_REJECTED` - the cardholder details were refused, nothing charged
- `401` - the key was refused; network failures and Telegram 429s are handled too

A low sandbox balance is checked before a card is attempted, so a visitor gets a clear message instead of a half-made card.

## Files

```
worker.js         the bot: Telegram handlers, the Vibed issuer, the cron poll
wrangler.toml     Worker config: name, KV binding, cron trigger every minute
local.mjs         run the same bot on a laptop, state in memory
dev-kv.mjs        in-memory stand-in for the Workers KV binding
test-sandbox.mjs  drives the real handlers against the Vibed sandbox
test-errors.mjs   every error path, with Vibed's answers stubbed
```

Node 18 or newer. No dependencies to install.

## Deploy

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN   # from @BotFather
npx wrangler secret put VIBED_API_KEY        # vbd_test_... from vibed.cards/developers
npx wrangler secret put CARDHOLDER_PHONE     # international format, for the demo cards
npx wrangler deploy
```

The cron trigger runs every minute: each run answers whatever arrived since the last one, so a reply lands within about a minute. Card state and the Telegram offset live in Workers KV.

`GET /health` reports the mode and the sandbox balance.

## Run locally

```bash
export TELEGRAM_BOT_TOKEN=...
export VIBED_API_KEY=vbd_test_...
export CARDHOLDER_PHONE=+91...
node local.mjs
```

The local runner refuses anything that is not a `vbd_test_` key.

## Tests

```bash
node test-errors.mjs                            # no network
VIBED_API_KEY=vbd_test_... CARDHOLDER_PHONE=+91... node test-sandbox.mjs
```

`test-sandbox.mjs` stubs Telegram and calls the real Vibed sandbox, so it proves the card is actually issued by Vibed. It spends sandbox credit (about 20 USD of the fake balance per card) and never touches a real card.

## Honest limits

- Sandbox only: test cards that cannot pay, no real money, no card network, no KYC
- The cardholder number is one number set in the Worker secret, not the visitor's own; a real launch would ask each visitor for theirs
- No webhooks yet: the bot does not push 3-D Secure codes or purchase alerts into the chat
- One chat-scoped flow, no auth beyond the Telegram chat itself

---

Built by Parsika Jampanna. The code is written by an AI agent under my direction.
