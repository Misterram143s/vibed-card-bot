# Vibed Card Bot

**Hackathon demo.** The card issuer is a stub: the cards are fake test numbers, no real card network is involved, and no money moves. Nothing here is a product.

A Telegram bot that issues a virtual card in the chat: `/start`, tap **Request a card**, send an amount in USDC, get the card details back in the same conversation.

Entry for the [Vibed Cards hackathon](https://vibed.cards/hackathon), built on the "White-label Telegram card bot" track. The card issuer is a **stub** for now: Vibed's white-label sandbox keys arrive after they accept the application, so `issuer.py` stands in with clearly-fake test cards and the bot says so in every reply.

## What works today

- `/start` and `/help` - greeting, inline "Request a card" button
- `Request a card` or `/newcard` - asks for an amount, then issues a card
- Sending a number, e.g. `25` - issues a card loaded with that much USDC
- `/cards` - the cards made in this chat, with the running total
- Cards persist across restarts in `cards.json`; numbers are Luhn-valid test numbers on the `4242 42` test BIN, so nothing can be mistaken for a real card

## Layout

```
bot.py      long-poll loop against the Bot API, message and callback handling
issuer.py   StubIssuer: issue / list / total, JSON store, card formatting
```

Standard library only. No dependencies to install.

## Run it

```bash
export TELEGRAM_BOT_TOKEN=...     # token for @VibedCardMisterramBot, from @BotFather
python3 bot.py
```

The bot prints `running as @VibedCardMisterramBot` when it is polling. The token is read from the environment and never written to a log.

## Wiring in Vibed's sandbox

`issuer.StubIssuer.issue(chat_id, amount)` is the only call the bot makes to create a card. Replacing its body with a call to Vibed's card-creation endpoint, and its `list_for` / `total_usdc` with their lookup, is the whole integration. The bot's messages, keyboard and amount parsing stay as they are.

## Rate limits

The bot is public, so anyone who finds the username can talk to it. Each chat gets one card every 20 seconds and three cards an hour, and the whole bot stops issuing at 100 cards an hour. That is enough for a demo and useless for farming.

## Honest limits

- Stub cards only: no real card network, no funds, no KYC
- One chat-scoped flow, no auth beyond the Telegram chat itself
- The demo runs while the process runs; nothing is deployed to a server yet

---

Built by Parsika Jampanna. The code is written by an AI agent under my direction.
