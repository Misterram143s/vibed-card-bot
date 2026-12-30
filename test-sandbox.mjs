/**
 * Sandbox test: drive the bot's own handlers against the real Vibed sandbox.
 *
 *   export VIBED_API_KEY=vbd_test_...
 *   export CARDHOLDER_PHONE=+91...
 *   node test-sandbox.mjs
 *
 * Telegram is stubbed: api.telegram.org calls are recorded instead of sent, so
 * nothing is posted to a real chat. Every Vibed call is real, against the
 * sandbox key, so this proves the card is actually issued by Vibed.
 */
import { handleMessage } from "./worker.js";
import { memoryKV } from "./dev-kv.mjs";

const VIBED_API_KEY = process.env.VIBED_API_KEY;
const CARDHOLDER_PHONE = process.env.CARDHOLDER_PHONE;
if (!VIBED_API_KEY || !CARDHOLDER_PHONE) {
  console.error("VIBED_API_KEY and CARDHOLDER_PHONE must be set");
  process.exit(2);
}
if (!VIBED_API_KEY.startsWith("vbd_test_")) {
  console.error("refusing to run with a non-sandbox key");
  process.exit(2);
}

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const href = typeof url === "string" ? url : url.url;
  if (href.startsWith("https://api.telegram.org/")) {
    const body = JSON.parse(init.body);
    sent.push({ method: href.split("/").pop(), text: body.text || "", reply_markup: body.reply_markup });
    return new Response(JSON.stringify({ ok: true, result: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return realFetch(url, init);
};

const env = {
  TELEGRAM_BOT_TOKEN: "test-token",
  VIBED_API_KEY,
  CARDHOLDER_PHONE,
  CARDS: memoryKV(),
};

const chatId = 424242;
const say = (text) => handleMessage(env, { chat: { id: chatId }, text });
const last = () => sent[sent.length - 1] || { text: "" };

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failures += 1;
}

await say("/start");
check("/start sends the help text", /Vibed Card Bot/.test(last().text) && /newcard/.test(last().text));

await say("/newcard");
check("/newcard asks for an amount", /How much/.test(last().text));

await say("hello there");
check("an unknown message explains what to send", /Send an amount/.test(last().text));

await say("25");
const card = last().text;
check("25 issues a card", /Virtual card issued/.test(card), card);
const number = (card.match(/`(\d{12,19})`/) || [])[1];
check("the card shows a card number", Boolean(number), card);
check("the card shows an expiry and CVV", /Expiry/.test(card) && /CVV/.test(card), card);
check("the card shows its USD limit", /Loaded with/.test(card), card);
check("the reply says it is a sandbox test card", /sandbox/i.test(card) && /cannot pay/.test(card), card);

await say("5");
check("a second card inside the cooldown is refused", /every 20 seconds/.test(last().text), last().text);

await say("/cards");
check("/cards lists the card with its balance", /Your cards in this chat/.test(last().text), last().text);
check("/cards shows the last 4 digits", /…\d{4}/.test(last().text), last().text);

await say("abc");
check("a non-number is not treated as an amount", /Send an amount/.test(last().text));

// Fresh chat: check the minimum and the upper bound of the amount parser.
const chat2 = 999001;
const say2 = (text) => handleMessage(env, { chat: { id: chat2 }, text });
await say2("99999");
check("an absurd amount is not treated as an amount", /Send an amount/.test(last().text), last().text);
await say2("10");
check("the first top-up is at least the 10 USD minimum", /Virtual card issued|switching on/.test(last().text), last().text);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
