/**
 * Local runner: the same bot, the same handlers, without Cloudflare.
 *
 *   export TELEGRAM_BOT_TOKEN=...     # @BotFather
 *   export VIBED_API_KEY=vbd_test_... # vibed.cards/developers
 *   export CARDHOLDER_PHONE=+91...    # international format
 *   node local.mjs
 *
 * State lives in memory, so a restart starts clean. The deployed Worker is
 * the real product; this is for development and for demoing on a laptop.
 */
import { poll } from "./worker.js";
import { memoryKV } from "./dev-kv.mjs";

const env = {
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
  VIBED_API_KEY: process.env.VIBED_API_KEY,
  CARDHOLDER_PHONE: process.env.CARDHOLDER_PHONE,
  CARDS: memoryKV(),
};

if (!env.TELEGRAM_BOT_TOKEN || !env.VIBED_API_KEY || !env.CARDHOLDER_PHONE) {
  console.error("TELEGRAM_BOT_TOKEN, VIBED_API_KEY and CARDHOLDER_PHONE must be set");
  process.exit(2);
}
if (!env.VIBED_API_KEY.startsWith("vbd_test_")) {
  console.error("This runner is for the sandbox only: VIBED_API_KEY must be a vbd_test_ key");
  process.exit(2);
}

console.log("polling as the Vibed Card Bot (sandbox)");
for (;;) {
  try {
    const handled = await poll(env);
    if (handled) console.log(`handled ${handled} update(s)`);
  } catch (err) {
    console.error(`poll failed: ${err}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
