// Telegram-адмінка з кнопками для лендінгу. Cloudflare Worker (безкоштовно).
// Змінні (Settings → Variables and Secrets):
//   BOT_TOKEN, GITHUB_TOKEN, GH_REPO (логін/репозиторій), GH_BRANCH (main),
//   ADMIN_IDS (ваш Telegram ID, кілька — через кому), WEBHOOK_SECRET

const FIELDS = {
  l1: { label: "Кнопка 1 — посилання", path: ["button1", "url"], link: true, ph: "https://t.me/..." },
  l2: { label: "Кнопка 2 — посилання", path: ["button2", "url"], link: true, ph: "https://t.me/..." },
  t1: { label: "Кнопка 1 — текст", path: ["button1", "text"], ph: "Новий напис" },
  t2: { label: "Кнопка 2 — текст", path: ["button2", "text"], ph: "Новий напис" },
  ti: { label: "Заголовок", path: ["title"], ph: "Новий заголовок" },
  le: { label: "Опис", path: ["lead"], ph: "Новий опис" },
  fo: { label: "Текст внизу", path: ["footer"], ph: "Новий текст" },
};

const MENU = { inline_keyboard: [
  [{ text: "🔗 Посилання 1", callback_data: "l1" }, { text: "🔗 Посилання 2", callback_data: "l2" }],
  [{ text: "✏️ Текст кнопки 1", callback_data: "t1" }, { text: "✏️ Текст кнопки 2", callback_data: "t2" }],
  [{ text: "🔁 Поміняти кнопки місцями", callback_data: "sw" }],
  [{ text: "📝 Заголовок", callback_data: "ti" }, { text: "📝 Опис", callback_data: "le" }],
  [{ text: "📝 Текст внизу", callback_data: "fo" }],
  [{ text: "🔄 Оновити", callback_data: "rf" }],
] };

export default {
  async fetch(req, env) {
    if (req.method !== "POST") { // діагностика: показує, які змінні задані (без значень)
      const names = ["BOT_TOKEN", "GITHUB_TOKEN", "GH_REPO", "ADMIN_IDS", "WEBHOOK_SECRET"];
      return new Response("ok\n" + names.map((n) => n + ": " + (env[n] ? "set" : "MISSING")).join("\n"));
    }
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET)
      return new Response("forbidden", { status: 403 });
    const upd = await req.json();
    const src = upd.callback_query || upd.message;
    if (!src || !src.from) return new Response("ok");
    const admins = (env.ADMIN_IDS || "").split(",").map((s) => s.trim());
    if (!admins.includes(String(src.from.id))) return new Response("ok"); // чужих ігноруємо
    const chat = (upd.callback_query ? upd.callback_query.message : upd.message).chat.id;
    try {
      if (upd.callback_query) await onCallback(upd.callback_query, chat, env);
      else if (upd.message.text) await onMessage(upd.message, chat, env);
    } catch (e) {
      await tg(env, "sendMessage", { chat_id: chat, text: "Помилка: " + e.message });
    }
    return new Response("ok");
  },
};

async function onCallback(cb, chat, env) {
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const d = cb.data;
  const { cfg, sha } = await load(env);
  if (d === "sw" || d === "rf") {
    let note = "";
    if (d === "sw") {
      const a = cfg.button1.url; cfg.button1.url = cfg.button2.url; cfg.button2.url = a;
      await save(env, cfg, sha);
      note = "✅ Кнопки поміняно. Сайт оновиться за 1–2 хвилини.\n\n";
    }
    await tg(env, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
      text: note + fmt(cfg), reply_markup: MENU, disable_web_page_preview: true });
    return;
  }
  const f = FIELDS[d];
  if (!f) return;
  await tg(env, "sendMessage", { chat_id: chat, disable_web_page_preview: true,
    text: `${f.label}\nЗараз: ${get(cfg, f.path)}\n\nНадішліть нове значення у відповідь на це повідомлення.`,
    reply_markup: { force_reply: true, input_field_placeholder: f.ph } });
}

async function onMessage(m, chat, env) {
  const prompt = m.reply_to_message && m.reply_to_message.text;
  const f = prompt && Object.values(FIELDS).find((x) => prompt.startsWith(x.label + "\n"));
  const { cfg, sha } = await load(env);
  if (!f) { // будь-яке інше повідомлення — просто показуємо меню
    await tg(env, "sendMessage", { chat_id: chat, text: fmt(cfg), reply_markup: MENU, disable_web_page_preview: true });
    return;
  }
  const val = m.text.trim();
  if (f.link && !/^https:\/\/\S+$/.test(val)) {
    await tg(env, "sendMessage", { chat_id: chat, text: "Посилання має починатись з https:// і не містити пробілів. Натисніть кнопку ще раз і спробуйте знову.", reply_markup: MENU });
    return;
  }
  if (!val || val.length > 300) {
    await tg(env, "sendMessage", { chat_id: chat, text: "Текст має бути від 1 до 300 символів.", reply_markup: MENU });
    return;
  }
  set(cfg, f.path, val);
  await save(env, cfg, sha);
  await tg(env, "sendMessage", { chat_id: chat, disable_web_page_preview: true,
    text: "✅ Збережено. Сайт оновиться за 1–2 хвилини.\n\n" + fmt(cfg), reply_markup: MENU });
}

function get(o, path) { return path.reduce((a, k) => (a ? a[k] : ""), o) || "—"; }
function set(o, path, v) {
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]] = o[path[i]] || {};
  o[path[path.length - 1]] = v;
}
function fmt(c) {
  return `Заголовок: ${c.title}\nОпис: ${c.lead}\n\nКнопка 1: ${c.button1.text}\n${c.button1.url}\n\nКнопка 2: ${c.button2.text}\n${c.button2.url}\n\nВнизу: ${c.footer}`;
}

function tg(env, method, body) {
  return fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => r.json()).catch(() => ({}));
}

function gh(env, method, body) {
  const url = `https://api.github.com/repos/${env.GH_REPO}/contents/config.json` +
    (method === "GET" ? `?ref=${env.GH_BRANCH || "main"}&t=${Date.now()}` : "");
  return fetch(url, {
    method, body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json",
      "User-Agent": "tg-admin", "Content-Type": "application/json" },
  });
}

async function load(env) {
  const r = await gh(env, "GET");
  const j = await r.json();
  if (!r.ok) throw new Error("GitHub: " + (j.message || r.status));
  const bytes = Uint8Array.from(atob(j.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  return { cfg: JSON.parse(new TextDecoder().decode(bytes)), sha: j.sha };
}

async function save(env, cfg, sha) {
  const bytes = new TextEncoder().encode(JSON.stringify(cfg, null, 2) + "\n");
  let bin = ""; bytes.forEach((b) => (bin += String.fromCharCode(b)));
  const r = await gh(env, "PUT", { message: "Update config via Telegram", content: btoa(bin), sha, branch: env.GH_BRANCH || "main" });
  if (!r.ok) throw new Error("GitHub: " + ((await r.json()).message || r.status));
}
