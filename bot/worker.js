// build 2026-12-02-c (оновлення для перезапуску Durable Object)
// Telegram-адмінка + трекер кліків для лендінгу. Cloudflare Worker + Durable Object (безкоштовно).
// Змінні: BOT_TOKEN, GITHUB_TOKEN, GH_REPO, GH_BRANCH, ADMIN_IDS, WEBHOOK_SECRET, TZ (необов'язково, напр. Europe/Kyiv)
// Binding: STATS (Durable Object, клас Stats) — задається у wrangler.toml

const FIELDS = {
  l1: { label: "Кнопка 1 — посилання", path: ["button1", "url"], link: true, ph: "https://t.me/..." },
  l2: { label: "Кнопка 2 — посилання", path: ["button2", "url"], link: true, ph: "https://t.me/..." },
  t1: { label: "Кнопка 1 — текст", path: ["button1", "text"], ph: "Новий напис" },
  t2: { label: "Кнопка 2 — текст", path: ["button2", "text"], ph: "Новий напис" },
  ti: { label: "Заголовок", path: ["title"], ph: "Новий заголовок" },
  le: { label: "Опис", path: ["lead"], ph: "Новий опис" },
  fo: { label: "Текст внизу", path: ["footer"], ph: "Новий текст" },
  bg: { label: "Фон — картинка", path: ["bg"], img: true, ph: "https://... або bg.jpg (- щоб прибрати)" },
};
const IMG = /^[\w\-./]+\.(jpe?g|png|webp|avif|gif)$/i;

const MENU = { inline_keyboard: [
  [{ text: "🔗 Посилання 1", callback_data: "l1" }, { text: "🔗 Посилання 2", callback_data: "l2" }],
  [{ text: "✏️ Текст кнопки 1", callback_data: "t1" }, { text: "✏️ Текст кнопки 2", callback_data: "t2" }],
  [{ text: "🔁 Поміняти кнопки місцями", callback_data: "sw" }],
  [{ text: "📝 Заголовок", callback_data: "ti" }, { text: "📝 Опис", callback_data: "le" }],
  [{ text: "📝 Текст внизу", callback_data: "fo" }, { text: "🖼 Фон", callback_data: "bg" }],
  [{ text: "📊 Статистика кліків", callback_data: "st" }],
  [{ text: "🔄 Оновити", callback_data: "rf" }],
] };
const STATS_MENU = { inline_keyboard: [
  [{ text: "🔄 Оновити статистику", callback_data: "st" }],
  [{ text: "🗑 Скинути статистику", callback_data: "rs" }],
  [{ text: "⬅️ Меню", callback_data: "rf" }],
] };

const RESET_MENU = { inline_keyboard: [
  [{ text: "✅ Так, скинути все", callback_data: "rsy" }],
  [{ text: "↩️ Скасувати", callback_data: "st" }],
] };

const OKURL = /^https:\/\/\S+$/;
let CFG = { t: 0, cfg: null }; // короткий кеш config.json у пам'яті Worker

export default {
  async fetch(req, env, ctx) {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith("/go/")) return go(Number(pathname.slice(4)), req, env);
    if (pathname === "/view") { // відвідування сторінки (sendBeacon із лендінгу)
      if (req.method === "POST" && env.STATS) ctx.waitUntil(dop(env, "/view").catch(() => {}));
      return new Response(null, { status: 204 });
    }
    if (req.method !== "POST") { // діагностика: показує, що задано (без значень)
      const names = ["BOT_TOKEN", "GITHUB_TOKEN", "GH_REPO", "ADMIN_IDS", "WEBHOOK_SECRET", "STATS"];
      return new Response("ok\n" + names.map((n) => n + ": " + (env[n] ? "set" : "MISSING")).join("\n"));
    }
    if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET)
      return new Response("forbidden", { status: 403 });
    const upd = await req.json();
    const src = upd.callback_query || upd.message;
    if (!src || !src.from) return new Response("ok");
    const admins = (env.ADMIN_IDS || "").split(",").map((s) => s.trim());
    if (!admins.includes(String(src.from.id))) return new Response("ok");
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

/* ---------- Редірект із підрахунком кліків ---------- */
async function go(slot, req, env) {
  if (req.method !== "GET" || (slot !== 1 && slot !== 2)) return new Response("Not found", { status: 404 });
  let url = null;
  try { url = (await currentCfg(env))["button" + slot].url; } catch (e) {}
  if (url && !OKURL.test(url)) url = null;
  let target = url;
  if (env.STATS) {
    try { const r = await dop(env, "/click", url ? { slot, url } : { slot }); target = r.url || url; } catch (e) {}
  }
  if (!target) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: target, "Cache-Control": "no-store" } });
}

async function currentCfg(env) {
  if (CFG.cfg && Date.now() - CFG.t < 20000) return CFG.cfg;
  try { const { cfg } = await load(env); CFG = { t: Date.now(), cfg }; return cfg; }
  catch (e) { if (CFG.cfg) return CFG.cfg; throw e; }
}

function dop(env, path, params = {}) {
  const stub = env.STATS.get(env.STATS.idFromName("main"));
  return stub.fetch("https://do" + path + "?" + new URLSearchParams(params)).then(async (r) => {
    if (!r.ok) throw new Error("DO " + r.status + ": " + (await r.text()).slice(0, 200));
    return r.json();
  });
}

/* ---------- Бот ---------- */
async function onCallback(cb, chat, env) {
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const d = cb.data;
  const { cfg, sha } = await load(env);
  const edit = (text, markup) => tg(env, "editMessageText", { chat_id: chat, message_id: cb.message.message_id,
    text, reply_markup: markup, disable_web_page_preview: true });
  if (d === "st") { await edit(await statsText(env, cfg), STATS_MENU); return; }
  if (d === "rs") {
    await edit("⚠️ Скинути всю статистику?\n\nБудуть обнулені кліки, відвідування сторінки й архів посилань. Лічильники поточних посилань почнуться з нуля. Це не можна скасувати.", RESET_MENU);
    return;
  }
  if (d === "rsy") {
    if (env.STATS) await dop(env, "/reset");
    await edit("✅ Статистику скинуто.\n\n" + (await statsText(env, cfg)), STATS_MENU);
    return;
  }
  if (d === "sw" || d === "rf") {
    let note = "";
    if (d === "sw") {
      const a = cfg.button1.url; cfg.button1.url = cfg.button2.url; cfg.button2.url = a;
      if (env.STATS) await dop(env, "/swap").catch(() => {}); // статистика «їде» разом із посиланням
      await save(env, cfg, sha);
      await sync(env, cfg); CFG.t = 0;
      note = "✅ Кнопки поміняно. Сайт оновиться за 1–2 хвилини.\n\n";
    }
    await edit(note + fmt(cfg), MENU);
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
  if (!f) {
    await tg(env, "sendMessage", { chat_id: chat, text: fmt(cfg), reply_markup: MENU, disable_web_page_preview: true });
    return;
  }
  let val = m.text.trim();
  if (f.img) {
    if (val === "-") val = "";
    else if (!OKURL.test(val) && !IMG.test(val)) {
      await tg(env, "sendMessage", { chat_id: chat, text: "Потрібне посилання https://... на картинку або назва файлу з репозиторію (наприклад bg.jpg). Щоб прибрати фон, надішліть -", reply_markup: MENU });
      return;
    }
  } else if (f.link && !OKURL.test(val)) {
    await tg(env, "sendMessage", { chat_id: chat, text: "Посилання має починатись з https:// і не містити пробілів. Натисніть кнопку ще раз і спробуйте знову.", reply_markup: MENU });
    return;
  }
  if ((!val && !f.img) || val.length > 300) {
    await tg(env, "sendMessage", { chat_id: chat, text: "Текст має бути від 1 до 300 символів.", reply_markup: MENU });
    return;
  }
  set(cfg, f.path, val);
  await save(env, cfg, sha);
  await sync(env, cfg); CFG.t = 0; // нове посилання → новий лічильник із нуля
  await tg(env, "sendMessage", { chat_id: chat, disable_web_page_preview: true,
    text: "✅ Збережено. Сайт оновиться за 1–2 хвилини.\n\n" + fmt(cfg), reply_markup: MENU });
}

async function sync(env, cfg) {
  if (!env.STATS) return [];
  const errs = [];
  for (const slot of [1, 2]) {
    const url = (cfg["button" + slot] || {}).url || "";
    if (!OKURL.test(url)) { errs.push(`Кнопка ${slot}: посилання не задано або не починається з https://`); continue; }
    try { await dop(env, "/set", { slot, url }); } catch (e) { errs.push(`Кнопка ${slot}: ${e.message}`); }
  }
  return errs;
}

async function statsText(env, cfg) {
  if (!env.STATS) return "Трекер не підключено: у wrangler.toml немає Durable Object STATS.";
  const errs = await sync(env, cfg);
  const s = await dop(env, "/stats");
  const tz = env.TZ || "Europe/Kyiv";
  const d = (ms) => new Date(ms).toLocaleString("uk-UA", { timeZone: tz, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  let t = `📊 Статистика кліків\nВідвідувань сторінки: сьогодні ${s.viewsToday} · 7 днів ${s.viewsWeek}\n`;
  s.slots.forEach((x) => {
    t += `\n▶ Кнопка ${x.slot}\n`;
    if (!x.url) { t += "ще немає даних\n"; return; }
    t += `${x.url}\nКліків: усього ${x.clicks} · сьогодні ${x.today} · 7 днів ${x.week}\nЛічильник з ${d(x.since)}\n`;
  });
  if (s.archive.length) {
    t += "\n🗂 Попередні посилання:\n";
    s.archive.forEach((a) => { t += `• ${a.url} — ${a.clicks} кл. (${d(a.since)} – ${d(a.until)})\n`; });
  }
  if (errs.length) t += "\n⚠️ " + errs.join("\n⚠️ ") + "\n";
  return t;
}

function get(o, path) { return path.reduce((a, k) => (a ? a[k] : ""), o) || "—"; }
function set(o, path, v) {
  for (let i = 0; i < path.length - 1; i++) o = o[path[i]] = o[path[i]] || {};
  o[path[path.length - 1]] = v;
}
function fmt(c) {
  return `Заголовок: ${c.title}\nОпис: ${c.lead}\n\nКнопка 1: ${c.button1.text}\n${c.button1.url}\n\nКнопка 2: ${c.button2.text}\n${c.button2.url}\n\nВнизу: ${c.footer}\nФон: ${c.bg || "—"}`;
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

/* ---------- Durable Object: лічильники (атомарні, SQLite) ---------- */
export class Stats {
  constructor(ctx, env) {
    this.sql = ctx.storage.sql;
    this.tz = env.TZ || "Europe/Kyiv";
    this.sql.exec("CREATE TABLE IF NOT EXISTS campaigns(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, since INTEGER NOT NULL, until INTEGER, clicks INTEGER NOT NULL DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS slots(slot INTEGER PRIMARY KEY, cid INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS days(cid INTEGER NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(cid, day))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS views(day TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)");
  }
  day(back = 0) { return new Date(Date.now() - back * 864e5).toLocaleDateString("en-CA", { timeZone: this.tz }); }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  current(slot) {
    return this.one("SELECT c.id AS id, c.url AS url, c.since AS since, c.clicks AS clicks FROM slots s JOIN campaigns c ON c.id = s.cid WHERE s.slot = ?", slot);
  }
  setLink(slot, url) { // нове посилання → новий лічильник, старий іде в архів
    const cur = this.current(slot);
    if (cur && cur.url === url) return;
    const now = Date.now();
    if (cur) this.sql.exec("UPDATE campaigns SET until = ? WHERE id = ?", now, cur.id);
    this.sql.exec("INSERT INTO campaigns(url, since) VALUES(?, ?)", url, now);
    const id = this.one("SELECT last_insert_rowid() AS id").id;
    this.sql.exec("INSERT OR REPLACE INTO slots(slot, cid) VALUES(?, ?)", slot, id);
  }
  click(slot, url) {
    if (url) this.setLink(slot, url);
    const cur = this.current(slot);
    if (!cur) return { url: null };
    this.sql.exec("UPDATE campaigns SET clicks = clicks + 1 WHERE id = ?", cur.id);
    this.sql.exec("INSERT INTO days(cid, day, n) VALUES(?, ?, 1) ON CONFLICT(cid, day) DO UPDATE SET n = n + 1", cur.id, this.day());
    return { url: cur.url };
  }
  swap() {
    const a = this.one("SELECT cid FROM slots WHERE slot = 1"), b = this.one("SELECT cid FROM slots WHERE slot = 2");
    if (a && b) {
      this.sql.exec("UPDATE slots SET cid = ? WHERE slot = 1", b.cid);
      this.sql.exec("UPDATE slots SET cid = ? WHERE slot = 2", a.cid);
    }
    return { ok: 1 };
  }
  view() {
    this.sql.exec("INSERT INTO views(day, n) VALUES(?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1", this.day());
    return { ok: 1 };
  }
  reset() { // примусове скидання: усе обнулюється, поточні посилання починають рахунок з нуля
    this.sql.exec("DELETE FROM days");
    this.sql.exec("DELETE FROM views");
    this.sql.exec("DELETE FROM campaigns WHERE id NOT IN (SELECT cid FROM slots)");
    this.sql.exec("UPDATE campaigns SET clicks = 0, since = ?, until = NULL", Date.now());
    return { ok: 1 };
  }
  stats() {
    const today = this.day(), from = this.day(6);
    const slots = [1, 2].map((slot) => {
      const c = this.current(slot);
      if (!c) return { slot };
      const t = this.one("SELECT n FROM days WHERE cid = ? AND day = ?", c.id, today);
      const w = this.one("SELECT COALESCE(SUM(n), 0) AS n FROM days WHERE cid = ? AND day >= ?", c.id, from);
      return { slot, url: c.url, since: c.since, clicks: c.clicks, today: t ? t.n : 0, week: w.n };
    });
    const archive = this.sql.exec("SELECT url, since, until, clicks FROM campaigns WHERE id NOT IN (SELECT cid FROM slots) ORDER BY id DESC LIMIT 5").toArray();
    const vt = this.one("SELECT n FROM views WHERE day = ?", today);
    const vw = this.one("SELECT COALESCE(SUM(n), 0) AS n FROM views WHERE day >= ?", from);
    return { slots, archive, viewsToday: vt ? vt.n : 0, viewsWeek: vw.n };
  }
  async fetch(req) {
    const u = new URL(req.url), slot = Number(u.searchParams.get("slot")), url = u.searchParams.get("url");
    switch (u.pathname) {
      case "/click": return Response.json(this.click(slot, url));
      case "/set": this.setLink(slot, url); return Response.json({ ok: 1 });
      case "/swap": return Response.json(this.swap());
      case "/view": return Response.json(this.view());
      case "/reset": return Response.json(this.reset());
      case "/stats": return Response.json(this.stats());
    }
    return new Response("not found", { status: 404 });
  }
}
