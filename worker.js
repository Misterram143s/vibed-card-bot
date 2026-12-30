/**
 * Vibed Card Bot - a Telegram bot that issues a Vibed virtual card in the chat.
 *
 * One flow: /start, tap "Request a card", send an amount, get the card details
 * back in the same conversation. The card is a real Vibed card from the Vibed
 * Cards API, issued in sandbox mode: a vbd_test_ key, so the card is a fake
 * test card that cannot pay anywhere and no money moves.
 *
 * Runs as a Cloudflare Worker with a cron trigger every minute (see
 * wrangler.toml), so it answers within about a minute and keeps its state in
 * Workers KV. Also runs locally with `node local.mjs` for development.
 *
 * Secrets (wrangler secret put, or .dev.vars locally):
 *   TELEGRAM_BOT_TOKEN  token for @VibedCardMisterramBot from @BotFather
 *   VIBED_API_KEY       vbd_test_... key from vibed.cards/developers
 *   CARDHOLDER_PHONE    mobile number in international format, for the demo
 *
 * The keys are never logged and never sent to the browser or to Telegram.
 */

const API_BASE = "https://vibed.cards/api/v1";

const COOLDOWN_SECONDS = 20;
const CARDS_PER_CHAT_HOUR = 3;
const CARDS_GLOBAL_HOUR = 100;
const MIN_TOPUP = 10; // a new card's first top-up, in USD
const MIN_BALANCE = 35; // card price + first top-up, with room to spare
const MAX_AMOUNT = 5000;

const HELP = [
  "*Vibed Card Bot*",
  "",
  "/newcard - get a virtual card",
  "/cards - your cards in this chat",
  "/help - this message",
  "",
  "Cards are issued through the Vibed Cards API in sandbox mode: a real card "
    + "object from Vibed, with test card details that cannot pay anywhere. No "
    + "money moves and nothing is charged.",
].join("\n");

// ---------------------------------------------------------------- utilities

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isSandbox(env) {
  return String(env.VIBED_API_KEY || "").startsWith("vbd_test_");
}

async function kvGet(env, key, fallback) {
  if (!env.CARDS) return fallback;
  const raw = await env.CARDS.get(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function kvPut(env, key, value, ttlSeconds) {
  if (!env.CARDS) return;
  const opts = ttlSeconds ? { expirationTtl: Math.max(60, ttlSeconds) } : undefined;
  await env.CARDS.put(key, JSON.stringify(value), opts);
}

// ------------------------------------------------------------------ Telegram

async function tg(env, method, params) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(params || {}),
      });
    } catch (err) {
      console.log(`telegram ${method} failed: ${err}`);
      return null;
    }
    if (res.status === 429) {
      // Telegram asks us to wait; one short retry is enough for a chat bot.
      let wait = 1;
      try {
        const body = await res.json();
        wait = Number(body?.parameters?.retry_after) || 1;
      } catch {
        /* no body */
      }
      await sleep(Math.min(wait, 3) * 1000);
      continue;
    }
    try {
      return await res.json();
    } catch {
      return null;
    }
  }
  return null;
}

async function send(env, chatId, text, keyboard) {
  const params = {
    chat_id: chatId,
    text,
    parse_mode: "Markdown",
    disable_web_page_preview: true,
  };
  if (keyboard) params.reply_markup = { inline_keyboard: keyboard };
  const res = await tg(env, "sendMessage", params);
  // A malformed Markdown reply is the one thing that silently loses a card
  // number, so fall back to plain text once rather than drop the message.
  if (res && res.ok === false && /parse/i.test(String(res.description || ""))) {
    delete params.parse_mode;
    await tg(env, "sendMessage", params);
  }
  return res;
}

function keyboard() {
  return [[{ text: "Request a card", callback_data: "new" }]];
}

// ---------------------------------------------------------------- Vibed API

async function vibed(env, method, path, { body, idempotency } = {}) {
  const headers = { Authorization: `Bearer ${env.VIBED_API_KEY}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method === "POST") {
    headers["Idempotency-Key"] = idempotency || crypto.randomUUID();
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      return { ok: false, status: 0, code: "NETWORK", message: String(err) };
    }
    if (res.status === 503 && attempt === 0) {
      // The card system is briefly busy: wait what it asks and try once more.
      const wait = Number(res.headers.get("Retry-After")) || 1;
      await sleep(Math.min(Math.max(wait, 1), 5) * 1000);
      continue;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* no body */
    }
    if (res.ok) return { ok: true, status: res.status, data };
    const error = (data && data.error) || {};
    return {
      ok: false,
      status: res.status,
      code: error.code || `HTTP_${res.status}`,
      message: error.message || "",
    };
  }
  return { ok: false, status: 503, code: "PROVIDER_BUSY", message: "" };
}

/** A failed Vibed call, said in words a person in a chat can act on. */
function explain(failure) {
  switch (failure.code) {
    case "INSUFFICIENT_BALANCE":
      return "The demo's sandbox credit is used up, so it can't make a new card right now. Nothing was charged.";
    case "CARD_NOT_ACTIVE":
      return "Vibed is still switching the card on. Give it a minute and send /cards.";
    case "PHONE_REQUIRED":
    case "BAD_PHONE":
    case "CARDHOLDER_REJECTED":
    case "BAD_CARDHOLDER":
      return "Vibed refused the cardholder details for this demo, so no card was made. Nothing was charged.";
    case "PROVIDER_BUSY":
      return "Vibed's card system is busy for a moment. Try again in a minute; nothing was charged.";
    case "UNAUTHORIZED":
      return "The demo's Vibed key was refused, so no card was made. Nothing was charged.";
    case "NETWORK":
      return "Could not reach Vibed just now. Try again in a minute; nothing was charged.";
    default:
      return `Vibed could not make the card (${failure.code}). Nothing was charged.`;
  }
}

function usd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(2);
}

async function balanceUsd(env) {
  const res = await vibed(env, "GET", "/balance");
  return res.ok && typeof res.data?.balance_usd === "number" ? res.data.balance_usd : null;
}

function cardText(card) {
  const lines = [
    "💳 *Virtual card issued*",
    "",
    `\`${card.number}\``,
    `Expiry \`${card.expiry}\` CVV \`${card.cvv}\``,
    `Loaded with \`${usd(card.balance_usd)} USD\` - that is the card's limit`,
    "",
  ];
  if (card.billing_address) {
    lines.push(`Billing address: \`${card.billing_address}\``, "");
  }
  lines.push(
    "Issued by Vibed in sandbox mode: test card details that cannot pay "
      + "anywhere. No real money, no card network, nothing charged.",
  );
  return lines.join("\n");
}

/**
 * Issue one card for a chat and load it: POST /cards, POST /cards/{id}/topup,
 * then read the details back with ?reveal=true.
 */
async function issueCard(env, chatId, amount) {
  const clientRef = `tg_${chatId}`;

  const balance = await balanceUsd(env);
  if (balance !== null && balance < MIN_BALANCE) {
    return { error: explain({ code: "INSUFFICIENT_BALANCE" }) };
  }

  const created = await vibed(env, "POST", "/cards", {
    body: {
      client_ref: clientRef,
      phone: env.CARDHOLDER_PHONE,
      name: `Telegram chat ${chatId}`.slice(0, 50),
    },
  });
  if (!created.ok) return { error: explain(created) };

  const card = created.data?.card;
  if (!card?.id) return { error: "Vibed did not return a card. Nothing was charged." };

  const load = Math.max(amount, Number(card.first_topup_min_usd) || MIN_TOPUP);
  const topup = await vibed(env, "POST", `/cards/${card.id}/topup`, {
    body: { amount: load },
  });
  if (!topup.ok) {
    return { error: `${explain(topup)} The card exists but has no balance on it yet.` };
  }

  // In the sandbox a card switches on about 30 seconds after its first
  // top-up. Ask Vibed to switch it on now instead of leaving the demo waiting.
  if (isSandbox(env)) {
    await vibed(env, "POST", `/sandbox/cards/${card.id}/activate`, { body: {} });
  }

  const detail = await vibed(env, "GET", `/cards/${card.id}?reveal=true`);
  if (!detail.ok) {
    if (detail.code === "CARD_NOT_ACTIVE") {
      return {
        error:
          "The card is made and loaded, and Vibed is switching it on now. Send /cards in a minute to see the details.",
      };
    }
    return { error: explain(detail) };
  }

  const d = detail.data || {};
  if (!d.number) {
    // Vibed can hand out a single-use link instead of raw details.
    if (d.details_url) {
      return {
        text: [
          "💳 *Virtual card issued*",
          "",
          `Loaded with \`${usd(d.balance_usd)}\` USD.`,
          "",
          "Open the card details here (single use, do not share):",
          d.details_url,
          "",
          "Test card from the Vibed sandbox: it cannot pay anywhere.",
        ].join("\n"),
      };
    }
    return { error: "Vibed returned a card without details. Nothing was charged twice." };
  }

  return {
    text: cardText({
      number: d.number,
      expiry: d.expiry,
      cvv: d.cvv,
      balance_usd: d.balance_usd,
      billing_address: d.billing_address,
    }),
  };
}

async function listCards(env, chatId) {
  const res = await vibed(env, "GET", `/cards?client_ref=tg_${chatId}`);
  if (!res.ok) return { error: explain(res) };
  const cards = Array.isArray(res.data?.data) ? res.data.data : [];
  if (!cards.length) return { empty: true };

  const recent = cards.slice(0, 5);
  const lines = [`*Your cards in this chat* (${cards.length})`, ""];
  for (const card of recent) {
    const detail = await vibed(env, "GET", `/cards/${card.id}`);
    const d = detail.ok ? detail.data : {};
    const last4 = d.last4 || "----";
    const state = d.activation_pending
      ? "switching on"
      : d.frozen
        ? "frozen"
        : card.status;
    lines.push(`\`…${last4}\` ${usd(d.balance_usd)} USD · ${state}`);
  }
  lines.push("", "Test cards from the Vibed sandbox: they cannot pay anywhere.");
  return { text: lines.join("\n") };
}

// ------------------------------------------------------------ rate limiting

async function allowCard(env, chatId) {
  const now = Math.floor(Date.now() / 1000);
  const hourAgo = now - 3600;

  const chat = (await kvGet(env, `rl:chat:${chatId}`, [])).filter((t) => t > hourAgo);
  const global = (await kvGet(env, "rl:global", [])).filter((t) => t > hourAgo);

  if (chat.length && now - chat[chat.length - 1] < COOLDOWN_SECONDS) {
    return { ok: false, why: `One card every ${COOLDOWN_SECONDS} seconds in this demo. Try again shortly.` };
  }
  if (chat.length >= CARDS_PER_CHAT_HOUR) {
    return { ok: false, why: `This demo issues ${CARDS_PER_CHAT_HOUR} cards per chat per hour. Try again later.` };
  }
  if (global.length >= CARDS_GLOBAL_HOUR) {
    return { ok: false, why: "The demo has hit its hourly card limit. Try again later." };
  }

  chat.push(now);
  global.push(now);
  await kvPut(env, `rl:chat:${chatId}`, chat, 3600);
  await kvPut(env, "rl:global", global, 3600);
  return { ok: true };
}

// ------------------------------------------------------------- bot handlers

function parseAmount(text) {
  const cleaned = String(text).toLowerCase().replace(/usdc|\$|usd/g, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) return null;
  return Math.round(value * 100) / 100;
}

export async function handleMessage(env, msg) {
  const chatId = msg?.chat?.id;
  if (!chatId) return;
  const text = String(msg.text || "").trim();
  const low = text.toLowerCase();

  if (low === "/start" || low === "/help" || low === "help") {
    await send(env, chatId, HELP, keyboard());
    return;
  }

  if (low === "/newcard" || low === "new card" || low === "card") {
    await send(env, chatId, "How much should the card hold, in USD? Send a number, e.g. `25`.", null);
    return;
  }

  if (low === "/cards") {
    const result = await listCards(env, chatId);
    if (result.empty) {
      await send(env, chatId, "No cards in this chat yet. Tap below to make one.", keyboard());
    } else if (result.error) {
      await send(env, chatId, result.error, keyboard());
    } else {
      await send(env, chatId, result.text, keyboard());
    }
    return;
  }

  const amount = parseAmount(text);
  if (amount !== null) {
    const allowed = await allowCard(env, chatId);
    if (!allowed.ok) {
      await send(env, chatId, allowed.why, keyboard());
      return;
    }
    const result = await issueCard(env, chatId, amount);
    await send(env, chatId, result.error || result.text, keyboard());
    return;
  }

  await send(
    env,
    chatId,
    "Send an amount in USD to get a card, or tap below.\nExample: `25`",
    keyboard(),
  );
}

export async function handleCallback(env, cb) {
  const chatId = cb?.message?.chat?.id;
  if (!chatId) return;
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  if (cb.data === "new") {
    await send(env, chatId, "How much should the card hold, in USD? Send a number, e.g. `25`.", null);
  }
}

/** One poll cycle: answer whatever arrived since the last run. */
export async function poll(env) {
  const offset = await kvGet(env, "tg:offset", 0);
  const res = await tg(env, "getUpdates", {
    offset,
    timeout: 0,
    allowed_updates: ["message", "callback_query"],
  });
  if (!res || res.ok === false) {
    console.log(`getUpdates failed: ${JSON.stringify(res && res.description)}`);
    return 0;
  }
  let next = offset;
  for (const update of res.result || []) {
    next = Math.max(next, update.update_id + 1);
    if (update.message) await handleMessage(env, update.message);
    else if (update.callback_query) await handleCallback(env, update.callback_query);
  }
  if (next !== offset) await kvPut(env, "tg:offset", next);
  return (res.result || []).length;
}

export default {
  async scheduled(_event, env, _ctx) {
    await poll(env);
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const balance = await balanceUsd(env);
      return Response.json({
        ok: true,
        bot: "Vibed Card Bot",
        mode: isSandbox(env) ? "sandbox" : "live",
        sandbox_balance_usd: balance,
      });
    }
    return Response.json(
      { ok: true, bot: "Vibed Card Bot", talk_to_it: "https://t.me/VibedCardMisterramBot" },
      { status: 200 },
    );
  },
};
