/**
 * Error handling test: no network at all. Every Vibed response is stubbed so
 * each failure path can be checked for the exact words a user sees.
 *
 *   node test-errors.mjs
 */
import { handleMessage } from "./worker.js";
import { memoryKV } from "./dev-kv.mjs";

const realFetch = globalThis.fetch;
const sent = [];
let plan = []; // queued responses for vibed.cards
let requests = [];

globalThis.fetch = async (url, init) => {
  const href = typeof url === "string" ? url : url.url;
  if (href.startsWith("https://api.telegram.org/")) {
    sent.push(JSON.parse(init.body).text || "");
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  }
  if (href.startsWith("https://vibed.cards/")) {
    requests.push({ url: href, method: init.method, headers: init.headers, body: init.body });
    const next = plan.shift();
    if (!next) throw new Error(`unexpected Vibed call: ${init.method} ${href}`);
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: next.headers || { "Content-Type": "application/json" },
    });
  }
  return realFetch(url, init);
};

const env = {
  TELEGRAM_BOT_TOKEN: "test-token",
  VIBED_API_KEY: "vbd_test_stub",
  CARDHOLDER_PHONE: "+918897466363",
  CARDS: memoryKV(),
};

const ok = (body) => ({ status: 200, body });
const fail = (status, code) => ({ status, body: { error: { code, message: code } } });
const say = (chat, text) => handleMessage(env, { chat: { id: chat }, text });
const last = () => sent[sent.length - 1] || "";

let failures = 0;
function check(name, pass, detail) {
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${pass || !detail ? "" : `\n      ${detail}`}`);
  if (!pass) failures += 1;
}

async function card(chat, amount, responses) {
  plan = responses;
  await say(chat, String(amount));
  return last();
}

// 1. Empty sandbox balance: refused before a card is even attempted.
let text = await card(101, 25, [ok({ balance_usd: 12 })]);
check("low balance is refused before making a card", /sandbox credit is used up/.test(text), text);
check("low balance makes no card call", requests.filter((r) => r.method === "POST").length === 0);

// 2. Cardholder refused by the issuer.
requests = [];
text = await card(102, 25, [ok({ balance_usd: 500 }), fail(400, "CARDHOLDER_REJECTED")]);
check("a refused cardholder is explained", /refused the cardholder details/.test(text), text);

// 3. Not enough balance mid-flow (402).
requests = [];
text = await card(103, 25, [ok({ balance_usd: 500 }), fail(402, "INSUFFICIENT_BALANCE")]);
check("a 402 is explained as sandbox credit", /sandbox credit is used up/.test(text), text);
check("a 402 says nothing was charged", /Nothing was charged/.test(text), text);

// 4. Card not switched on yet (409) - the honest "wait" answer, not an error.
requests = [];
text = await card(104, 25, [
  ok({ balance_usd: 500 }),
  ok({ card: { id: "pp_test_x", first_topup_min_usd: 10 } }),
  { status: 202, body: { status: "processing" } },
  ok({}),
  fail(409, "CARD_NOT_ACTIVE"),
]);
check("a card still switching on is not shown as an error", /switching it on now/.test(text), text);

// 5. Busy card system (503) is retried once, then succeeds.
requests = [];
text = await card(105, 25, [
  ok({ balance_usd: 500 }),
  { status: 503, body: { error: { code: "PROVIDER_BUSY", message: "busy" } }, headers: { "Retry-After": "1" } },
  ok({ card: { id: "pp_test_y", first_topup_min_usd: 10 } }),
  { status: 202, body: { status: "processing" } },
  ok({}),
  ok({ number: "0000000000001234", expiry: "12/29", cvv: "000", balance_usd: 25 }),
]);
check("a 503 is retried and the card still comes back", /Virtual card issued/.test(text), text);
check("the retry happens on the same request", requests.filter((r) => r.url.endsWith("/cards")).length === 2);

// 6. A bad key.
requests = [];
text = await card(106, 25, [fail(401, "UNAUTHORIZED"), fail(401, "UNAUTHORIZED")]);
check("a refused key is explained", /Vibed key was refused/.test(text), text);

// 7. Every POST carries an idempotency key and the bearer token.
requests = [];
await card(107, 25, [
  ok({ balance_usd: 500 }),
  ok({ card: { id: "pp_test_z", first_topup_min_usd: 10 } }),
  { status: 202, body: { status: "processing" } },
  ok({}),
  ok({ number: "0000000000009999", expiry: "12/29", cvv: "000", balance_usd: 25 }),
]);
const posts = requests.filter((r) => r.method === "POST");
check("every POST sends an Idempotency-Key", posts.every((r) => r.headers["Idempotency-Key"]), JSON.stringify(posts.map((p) => p.headers)));
check("every call sends the bearer key", requests.every((r) => r.headers.Authorization === "Bearer vbd_test_stub"));

// 8. A network failure does not crash the bot.
requests = [];
plan = [];
text = await card(108, 25, []);
check("a network failure is explained", /Could not reach Vibed/.test(text), text);

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
