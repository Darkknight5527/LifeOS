// End-to-end test: two accounts can never see or change each other's data.
// Needs a MongoDB (or FerretDB) on 127.0.0.1:27017 — a throwaway database is
// created for the run. Run from the server folder:
//   node test/isolation.test.mjs
// It seeds an old single-user database, starts the real server (which
// migrates it), then checks every data route as the owner and as a friend.
import { spawn } from "node:child_process";
import os from "node:os";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const SERVER = path.resolve(import.meta.dirname, "..");
const MAIL_FILE = path.join(os.tmpdir(), `lifeos-mail-${Date.now()}.jsonl`);
const DB = process.env.TEST_MONGO_URI || `mongodb://127.0.0.1:27017/lifeos_test_${Date.now()}`;
const PORT = 4287;
const API = `http://127.0.0.1:${PORT}/api`;

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) pass++;
  else {
    fail++;
    console.log("  ✗ FAIL:", msg);
  }
};

// ---------- 1. a legacy single-user database ----------
await mongoose.connect(DB);
const db = mongoose.connection.db;
const legacyUser = await db.collection("users").insertOne({ email: "akhil@x.com", passwordHash: await bcrypt.hash("owner-password-1", 4), tokenVersion: 0, createdAt: 1 });
await db.collection("finance_transactions").insertMany([
  { amount: 500, date: "2026-10-01", bucket: "needs", note: "rent share", createdAt: 1 },
  { amount: 120, date: "2026-10-02", bucket: "wants", note: "coffee", createdAt: 2 },
]);
await db.collection("reminders").insertOne({ title: "Owner reminder", date: "2026-10-01", repeat: "none", doneDates: [], createdAt: 1 });
await db.collection("skin_logs").insertOne({ date: "2026-10-01", condition: "4", createdAt: 1 });
const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: "books" });
await new Promise((r, j) => bucket.openUploadStream("owner-book.pdf", { metadata: { key: "owner-book" }, contentType: "application/pdf" }).on("finish", r).on("error", j).end(Buffer.from("%PDF-1.4 owner")));
await mongoose.disconnect();

// ---------- fake Gemini ----------
const good = { photoQuality: { usable: true, issues: "" }, scores: { acne: 2, marks: 2, redness: 2, oiliness: 2, dryness: 2, darkCircles: 2, texture: 2, unevenTone: 2 }, overall: 77, headline: "ok", summary: "ok", changes: "", areas: [], tips: [], seeDermatologist: false };
const meal = { isFood: true, photoQuality: "", items: [{ name: "Chapati", portion: "2 medium", grams: 80, match: "", servings: 0, cal: 240, p: 6, c: 40, f: 6 }, { name: "Dal", portion: "1 katori", grams: 150, match: "", servings: 0, cal: 180, p: 9, c: 22, f: 6 }], questions: [], confidence: "medium", notes: "" };
const mealMatched = { ...meal, items: [{ name: "Chapati", portion: "3 medium", grams: 120, match: "Chapati / roti", servings: 3, cal: 300, p: 9, c: 50, f: 8 }, { name: "Mystery curry", portion: "1 katori", grams: 150, match: "Chapati / roti", servings: 10, cal: 200, p: 8, c: 10, f: 12 }], questions: [{ question: "How much oil?", options: ["Little", "Normal", "A lot"] }] };
const gem = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.url.startsWith("/users/")) {
      // fake GitHub public events
      const page = Number(new URL(req.url, "http://x").searchParams.get("page")) || 1;
      const ev = page > 1 ? [] : [
        { type: "PushEvent", created_at: "2026-10-10T06:00:00Z", repo: { name: "owner/lifeos" }, payload: { size: 3, distinct_size: 3 } },
        { type: "PushEvent", created_at: "2026-10-10T08:00:00Z", repo: { name: "owner/lifeos" }, payload: {} },
        { type: "PushEvent", created_at: "2026-10-09T20:00:00Z", repo: { name: "owner/parser" }, payload: { size: 2 } },
        { type: "WatchEvent", created_at: "2026-10-08T10:00:00Z", repo: { name: "someone/else" }, payload: {} },
      ];
      res.writeHead(req.url.includes("nobody-here") ? 404 : 200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(ev));
    }
    if (body.includes("functionDeclarations")) {
      // fake JARVIS: scripted tool calls, then a reply that echoes the tool results
      const j = JSON.parse(body);
      const last = j.contents[j.contents.length - 1];
      const fr = last.parts.filter((p) => p.functionResponse);
      const said = last.parts.map((p) => p.text || "").join("");
      let parts;
      if (fr.length) parts = [{ text: `Done, sir. ${JSON.stringify(fr.map((p) => p.functionResponse.response.result))}` }];
      else if (said.startsWith("JT1")) parts = [
        { functionCall: { name: "add_reminder", args: { title: "Call mom", date: "tomorrow", time: "18:00" } }, thoughtSignature: "sig1" },
        { functionCall: { name: "log_body", args: { weight: 92.4 } } },
        { functionCall: { name: "update_lesson", args: { lesson_id: "a1-d1", status: "done", level: 4, minutes: 120 } } },
        { functionCall: { name: "log_food", args: { meal: "breakfast", items: [{ name: "Dosa", qty: 2, unit: "1 dosa", cal: 340, protein: 8 }] } } },
      ];
      else if (said.startsWith("JT2")) parts = [{ functionCall: { name: "update_lesson", args: { lesson_id: "A1-D2", status: "done" } } }];
      else if (said.startsWith("JT3")) parts = [{ functionCall: { name: "update_reminder", args: { id: said.slice(4), title: "hacked", done: true } } }, { functionCall: { name: "edit_money", args: { id: said.slice(4), delete: true } } }];
      else if (said.startsWith("JT4")) parts = [{ functionCall: { name: "get_agenda", args: {} } }];
      else parts = [{ text: "Hello, sir." }];
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts } }] }));
    }
    const answer = body.includes("Reference food list") ? mealMatched : body.includes("calories and macros of a meal") ? meal : good;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  });
}).listen(4288);

// ---------- 2. start the real server ----------
const logs = [];
const srv = spawn("node", ["index.js"], {
  cwd: SERVER,
  env: { ...process.env, MONGO_URI: DB, JWT_SECRET: "test-secret-0123456789", PORT: String(PORT), CLIENT_ORIGIN: "http://localhost", GEMINI_API_KEY: "fake", GEMINI_API_URL: "http://127.0.0.1:4288/models", GITHUB_API_URL: "http://127.0.0.1:4288", CALENDAR_ICS_URL: "", MAIL_FILE },
});
srv.stdout.on("data", (d) => logs.push(String(d)));
srv.stderr.on("data", (d) => logs.push(String(d)));
for (let i = 0; i < 60 && !logs.join("").includes("listening"); i++) await new Promise((r) => setTimeout(r, 250));
console.log(logs.join("").trim().split("\n").map((l) => "  server: " + l).join("\n"));
ok(logs.join("").includes("is now the owner"), "oldest account became owner");
ok(logs.join("").includes("gave existing data"), "legacy data handed to owner");

const call = async (method, p, token, body) => {
  const r = await fetch(API + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await r.json();
  } catch {
    /* empty */
  }
  return { status: r.status, data };
};

try {
  // ---------- 3. owner ----------
  const login = await call("POST", "/auth/login", null, { email: "akhil@x.com", password: "owner-password-1" });
  ok(login.status === 200 && login.data.user.role === "admin", "owner logs in as admin");
  const OWNER = login.data.token;
  const me = await call("GET", "/auth/me", OWNER);
  ok(me.data.role === "admin", "/me says admin");
  const ownerTx = await call("GET", "/finance-transactions", OWNER);
  ok(ownerTx.data.length === 2, `owner sees legacy transactions (${ownerTx.data.length})`);

  // ---------- 3b. owner's one-time Tech & Learning starter ----------
  const op = await call("GET", "/tech-projects", OWNER);
  ok(["ATE log parser", "VX-01", "LifeOS", "DDC drone design 2025", "Mini-ATE: tester-on-a-board"].every((n) => op.data.some((p) => p.name === n)), `owner gets starter projects (${op.data.map((p) => p.name).join(", ")})`);
  const osk = await call("GET", "/tech-skills", OWNER);
  ok(osk.data.length === 11 && op.data.find((p) => p.name === "VX-01").skills.length === 4, "starter skills added and linked");
  ok(logs.join("").includes("[starter]"), "starter ran once at start-up");
  ok(!op.data.find((p) => p.name === "LifeOS").stages.some((x) => /goals/i.test(x.title)), "LifeOS project has no Goals stage");
  const oc = await call("GET", "/tech-courses", OWNER);
  ok(oc.data.length === 12 && oc.data.find((c) => c.title.startsWith("207.")).progress === 81 && oc.data.find((c) => c.title.startsWith("207.")).status === "active", "Anora courses added with progress");
  const ate = op.data.find((p) => p.name === "Mini-ATE: tester-on-a-board");
  ok(ate && ate.plan.includes("## Phases") && ate.stages.length === 12 && ate.skills.length === 7 && !op.data.some((p) => p.name === "Embedded project"), "embedded placeholder became the Mini-ATE with its plan");

  // ---------- 4. sign-up needs an invite ----------
  let r = await call("POST", "/auth/register", null, { email: "rahul@x.com", password: "friend-password-1", name: "Rahul" });
  ok(r.status === 403, "sign-up without a code is refused");
  r = await call("POST", "/auth/register", null, { email: "rahul@x.com", password: "friend-password-1", name: "Rahul", code: "AAAA-BBBB" });
  ok(r.status === 403, "made-up code is refused");
  const inv = await call("POST", "/admin/invites", OWNER, { note: "Rahul" });
  ok(inv.status === 201 && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(inv.data.code), `owner makes an invite (${inv.data?.code})`);
  r = await call("POST", "/auth/register", null, { email: "rahul@x.com", password: "friend-password-1", name: "Rahul", code: inv.data.code.toLowerCase() });
  ok(r.status === 201 && r.data.user.role === "user", "friend signs up with the code (any case)");
  let FRIEND = r.data.token;
  const friendId = r.data.user.id;
  r = await call("POST", "/auth/register", null, { email: "other@x.com", password: "friend-password-1", code: inv.data.code });
  ok(r.status === 403, "a used code can't be used again");

  ok((await call("GET", "/tech-projects", FRIEND)).data.length === 0, "friend gets no starter projects");

  // ---------- 5. every collection is private ----------
  const idx = fs.readFileSync(path.join(SERVER, "routes/index.js"), "utf8");
  const crud = [...idx.matchAll(/router\.use\("\/([\w-]+)", createCrudRouter\((\w+)/g)].map((m) => ({ ep: m[1], model: m[2] }));
  await mongoose.connect(DB);
  await import(path.join(SERVER, "routes/index.js")); // registers every model
  const sample = (modelName) => {
    const M = mongoose.model(modelName);
    const doc = {};
    M.schema.eachPath((p, t) => {
      if (p.includes(".") || ["_id", "__v", "userId"].includes(p) || !t.isRequired) return;
      const ev = t.enumValues?.length ? t.enumValues[0] : null;
      doc[p] = ev ?? (t.instance === "Number" ? (p === "year" ? 2026 : 1) : t.instance === "Boolean" ? true : t.instance === "Array" ? [] : p === "date" ? "2026-10-05" : p === "month" ? "2026-10" : "x");
    });
    return doc;
  };
  const ownerIds = {};
  for (const { ep, model } of crud) {
    const body = sample(model);
    const a = await call("POST", `/${ep}`, OWNER, body);
    const b = await call("POST", `/${ep}`, FRIEND, { ...body, userId: login.data.user.id }); // tries to write into the owner's account
    if (a.status !== 201 || b.status !== 201) {
      ok(false, `${ep}: create failed (${a.status}/${b.status}) ${JSON.stringify(a.data || b.data)}`);
      continue;
    }
    ownerIds[ep] = a.data._id;
    const fl = await call("GET", `/${ep}`, FRIEND);
    const ol = await call("GET", `/${ep}`, OWNER);
    ok(fl.data.every((d) => String(d.userId) === friendId) && fl.data.some((d) => d._id === b.data._id) && !fl.data.some((d) => d._id === a.data._id), `${ep}: friend sees only their own`);
    ok(!ol.data.some((d) => d._id === b.data._id), `${ep}: owner doesn't see friend's (even with spoofed userId)`);
    ok((await call("GET", `/${ep}/${a.data._id}`, FRIEND)).status === 404, `${ep}: friend can't read owner's by id`);
    ok((await call("PATCH", `/${ep}/${a.data._id}`, FRIEND, { note: "hacked" })).status === 404, `${ep}: friend can't edit owner's`);
    ok((await call("DELETE", `/${ep}/${a.data._id}`, FRIEND)).status === 404, `${ep}: friend can't delete owner's`);
    ok((await call("GET", `/${ep}/${a.data._id}`, OWNER)).status === 200, `${ep}: owner's doc still there`);
    const bulk = await call("POST", `/${ep}/bulk`, FRIEND, { items: [{ ...body, userId: login.data.user.id }] });
    ok(bulk.status === 201 && String(bulk.data[0].userId) === friendId, `${ep}: bulk import lands in friend's account`);
  }
  console.log(`  checked ${crud.length} collections`);

  // ---------- 5b. focus mode: start, emailed exit code, ticket can't be misused ----------
  {
    let r = await call("POST", "/focus", OWNER, { minutes: 60 });
    ok(r.status === 201 && r.data.ticket && r.data.endsAt > Date.now(), "focus session starts");
    const { id, ticket } = r.data;
    ok((await call("POST", "/focus", OWNER, { minutes: 2 })).status === 400, "too-short focus refused");
    ok((await call("GET", "/auth/me", ticket)).status === 401, "focus ticket can't be used as a login");
    ok((await call("POST", `/focus-exit/${id}/code`, null, { ticket: "junk" })).status === 401, "bad ticket refused");
    r = await call("POST", `/focus-exit/${id}/code`, null, { ticket });
    ok(r.status === 200 && /@/.test(r.data.sentTo), `exit code emailed (${r.data.sentTo})`);
    const mail = fs.readFileSync(MAIL_FILE, "utf8").trim().split("\n").map((l) => JSON.parse(l)).pop();
    const code = mail.subject.match(/(\d{6})/)[1];
    ok(mail.to === "akhil@x.com" || /@/.test(mail.to), "code sent to the account email");
    ok((await call("POST", `/focus-exit/${id}/code`, null, { ticket })).status === 429, "second code within a minute refused");
    const wrong = code === "000000" ? "111111" : "000000";
    ok((await call("POST", `/focus-exit/${id}/verify`, null, { ticket, code: wrong })).status === 400, "wrong code refused");
    const fr = await call("POST", "/focus", FRIEND, { minutes: 30 });
    ok((await call("POST", `/focus-exit/${id}/verify`, null, { ticket: fr.data.ticket, code })).status === 401, "friend's ticket can't end owner's session");
    r = await call("POST", `/focus-exit/${id}/verify`, null, { ticket, code });
    ok(r.status === 200 && r.data.ok, "right code ends the session");
    const list = await call("GET", "/focus", OWNER);
    ok(list.data.sessions.some((x) => String(x._id) === String(id) && x.endedBy === "code") && !list.data.sessions.some((x) => String(x._id) === String(fr.data.id)), "history shows it, only own sessions");
  }

  // ---------- 6. finances: backup / reset / restore points ----------
  const fb = await call("GET", "/finance/backup", FRIEND);
  ok(!fb.data.data.transactions.some((t) => t.note === "rent share"), "friend's finance backup has none of owner's data");
  const reset = await call("POST", "/finance/reset", FRIEND, { password: "friend-password-1" });
  ok(reset.status === 200, "friend resets their finances");
  ok((await call("GET", "/finance-transactions", OWNER)).data.length >= 2, "owner's finances untouched by friend's reset");
  await call("POST", "/finance/reset", OWNER, { password: "owner-password-1" }); // owner gets a restore point
  const osnaps = await call("GET", "/finance/snapshots", OWNER);
  const fsnaps = await call("GET", "/finance/snapshots", FRIEND);
  ok(osnaps.data.length >= 1 && !fsnaps.data.some((s) => osnaps.data.some((o) => o._id === s._id)), "restore points are separate");
  ok((await call("POST", `/finance/snapshots/${osnaps.data[0]._id}/restore`, FRIEND, { password: "friend-password-1" })).status === 404, "friend can't restore owner's restore point");
  const rr = await call("POST", `/finance/snapshots/${osnaps.data[0]._id}/restore`, OWNER, { password: "owner-password-1" });
  ok(rr.status === 200, "owner restores own restore point");
  ok((await call("GET", "/finance-transactions", OWNER)).data.some((t) => t.note === "rent share"), "owner's data back after restore");
  const restoreOther = await call("POST", "/finance/restore", FRIEND, { password: "friend-password-1", backup: { app: "LifeOS", section: "finances", data: { categories: [{ name: "Imported", bucket: "needs", userId: login.data.user.id }] } } });
  ok(restoreOther.status === 200 || restoreOther.status === 400, `friend restore runs (${restoreOther.status} ${JSON.stringify(restoreOther.data).slice(0, 80)})`);

  // ---------- 7. books ----------
  ok((await call("GET", "/books", OWNER)).data.some((b) => b.key === "owner-book"), "owner still has their uploaded book");
  ok((await call("GET", "/books", FRIEND)).data.length === 0, "friend sees no books");
  ok((await fetch(`${API}/books/owner-book`, { headers: { Authorization: `Bearer ${FRIEND}` } })).status === 404, "friend can't download owner's book");

  // ---------- 7b. book download links ----------
  const lk = await call("POST", "/books/owner-book/link", OWNER);
  ok(lk.status === 200 && lk.data.path.startsWith("/book-file/"), "owner gets a download link");
  const dl = await fetch(API + lk.data.path);
  ok(dl.status === 200 && dl.headers.get("content-disposition")?.startsWith("attachment") && (await dl.text()).startsWith("%PDF"), "link downloads the PDF without logging in");
  ok((await call("POST", "/books/owner-book/link", FRIEND)).status === 404, "friend can't get a link to owner's book");
  ok((await fetch(API + "/book-file/not-a-token")).status === 403, "made-up link refused");
  ok((await call("GET", "/auth/me", lk.data.path.split("/").pop())).status === 401, "a download link can't be used as a login");

  // ---------- 8. calendar + admin are owner-only ----------
  const cal = await call("GET", `/paper/calendar?from=2026-10-01T00:00:00Z&to=2026-10-03T00:00:00Z&days=2026-10-01`, FRIEND);
  ok(cal.data.ownerOnly === true && cal.data.events.length === 0, "friend gets no calendar");
  ok((await call("GET", "/admin/users", FRIEND)).status === 403, "friend can't open admin");
  ok((await call("POST", "/admin/invites", FRIEND, {})).status === 403, "friend can't make invites");
  const users = await call("GET", "/admin/users", OWNER);
  ok(users.data.length === 2 && !JSON.stringify(users.data).includes("passwordHash"), "owner lists users (no password hashes)");

  // ---------- 9. AI skin check: 1/day for friends ----------
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
  const s1 = await call("POST", "/skin-scans", FRIEND, { date: "2026-10-10", photos: [{ angle: "front", data: jpeg }] });
  ok(s1.status === 201 && s1.data.status === "done", `friend's first check of the day works (${s1.status} ${s1.data?.status} ${s1.data?.error || ""})`);
  const s2 = await call("POST", "/skin-scans", FRIEND, { date: "2026-10-10", photos: [{ angle: "front", data: jpeg }] });
  ok(s2.status === 429, "friend's second check the same day is refused");
  ok((await call("GET", "/skin-scans/allowance", FRIEND)).data.ok === false, "allowance says none left");
  ok((await call("POST", `/skin-scans/${s1.data._id}/analyze`, FRIEND)).status === 400, "friend can't re-run a finished check");
  const o1 = await call("POST", "/skin-scans", OWNER, { date: "2026-10-10", photos: [{ angle: "front", data: jpeg }] });
  const o2 = await call("POST", "/skin-scans", OWNER, { date: "2026-10-10", photos: [{ angle: "front", data: jpeg }] });
  ok(o1.status === 201 && o2.status === 201, "owner isn't limited");
  ok(!(await call("GET", "/skin-scans", FRIEND)).data.some((s) => s._id === o2.data._id), "friend can't see owner's checks");
  ok((await fetch(`${API}/skin-scans/${o2.data._id}/photo/front`, { headers: { Authorization: `Bearer ${FRIEND}` } })).status === 404, "friend can't load owner's face photo");
  ok((await fetch(`${API}/skin-scans/${o2.data._id}/photo/front`, { headers: { Authorization: `Bearer ${OWNER}` } })).status === 200, "owner loads own photo");

  // ---------- 9b. AI meal photos: a few a day for friends, nothing stored ----------
  const m1 = await call("POST", "/meal-scans", FRIEND, { photo: jpeg, hint: "2 chapatis" });
  ok(m1.status === 200 && m1.data.items.length === 2 && m1.data.total.cal === 420, `meal estimate works (${m1.status} ${JSON.stringify(m1.data).slice(0, 80)})`);
  ok((await call("POST", "/meal-scans", FRIEND, { photo: Buffer.from("not an image").toString("base64") })).status === 400, "meal estimate refuses a non-image");
  await call("POST", "/meal-scans", FRIEND, { photo: jpeg });
  await call("POST", "/meal-scans", FRIEND, { photo: jpeg });
  ok((await call("POST", "/meal-scans", FRIEND, { photo: jpeg })).status === 429, "friend's 4th meal estimate of the day is refused");
  ok((await call("GET", "/meal-scans/allowance", FRIEND)).data.ok === false, "meal allowance says none left");
  ok((await call("GET", "/skin-scans/allowance", FRIEND)).data.used === 1, "meal estimates don't use up the skin check");
  for (let i = 0; i < 4; i++) ok((await call("POST", "/meal-scans", OWNER, { photo: jpeg })).status === 200, `owner's meal estimate ${i + 1} isn't limited`);

  const ref = [{ name: "Chapati / roti", serving: "1 medium (40 g)", cal: 110, p: 3, c: 18, f: 3 }];
  const mm = await call("POST", "/meal-scans", OWNER, { photos: [jpeg, jpeg], reference: ref, plateCm: 26 });
  ok(mm.status === 200 && mm.data.items[0].source === "list" && mm.data.items[0].cal === 330 && mm.data.items[0].p === 9, `matched item takes the food-list numbers ×3 (${JSON.stringify(mm.data.items?.[0]).slice(0, 90)})`);
  ok(mm.data.items[1].source === "estimate" && mm.data.items[1].cal === 200, "a wildly-off match falls back to the AI's own numbers");
  ok(mm.data.questions.length === 1 && mm.data.questions[0].options.length === 3, "follow-up questions come back");
  ok((await call("POST", "/meal-scans", OWNER, { photos: [jpeg, jpeg, jpeg, jpeg] })).status === 400, "more than 3 photos refused");

  // ---------- 9b2. JARVIS: logs with tools, only your own data, undo ----------
  const now = { date: "2026-12-01", time: "09:30", offset: 330 };
  const j1 = await call("POST", "/jarvis/chat", OWNER, { text: "JT1 remind me to call mom tomorrow 6pm, I'm 92.4, finished A1-D1 at L4, had 2 dosas", now });
  ok(j1.status === 200 && j1.data.changes.length === 5 && j1.data.actionId, `JARVIS makes the changes (${j1.status} ${JSON.stringify(j1.data).slice(0, 160)})`);
  ok(/Done, sir/.test(j1.data.reply) && !/error/.test(j1.data.reply), `tool calls succeed (${j1.data.reply?.slice(0, 200)})`);
  const jr = (await call("GET", "/reminders", OWNER)).data.find((r) => r.title === "Call mom");
  ok(jr && jr.date === "2026-12-02" && jr.time === "18:00", "reminder for tomorrow 6 pm");
  ok((await call("GET", "/body-logs", OWNER)).data.some((b) => b.date === "2026-12-01" && b.weight === 92.4), "weight logged");
  const lp = (await call("GET", "/learn-progress", OWNER)).data.find((p) => p.lessonId === "A1-D1");
  ok(lp && lp.status === "done" && lp.level === 4 && lp.doneOn === "2026-12-01", "lesson done at L4 (id normalised)");
  ok((await call("GET", "/learn-sessions", OWNER)).data.some((x) => x.lessonId === "A1-D1" && x.minutes === 120), "study minutes logged");
  ok((await call("GET", "/food-logs", OWNER)).data.some((f) => f.date === "2026-12-01" && f.entries.some((e) => e.name === "Dosa" && e.cal === 340)), "food logged");
  ok(!(await call("GET", "/reminders", FRIEND)).data.some((r) => r.title === "Call mom"), "friend doesn't see owner's JARVIS reminder");
  ok(!(await call("GET", "/learn-progress", FRIEND)).data.some((p) => p._id === lp._id), "friend doesn't see owner's lesson progress");
  const j4 = await call("POST", "/jarvis/chat", OWNER, { text: "JT4 what's on today", now });
  ok(j4.status === 200 && !j4.data.actionId && /"lesson":"A1-D1"[^}]*"done":true/.test(j4.data.reply) && /Tuesday/.test(j4.data.reply), `agenda shows today's lesson as done (${j4.data.reply?.slice(0, 160)})`);
  const j2 = await call("POST", "/jarvis/chat", OWNER, { text: "JT2 done A1-D2", now });
  ok(j2.status === 200 && !j2.data.actionId && /level/.test(j2.data.reply), "done without a level → the AI is told to ask");
  const j3 = await call("POST", "/jarvis/chat", FRIEND, { text: `JT3 ${jr._id}`, now });
  ok(j3.status === 200 && !j3.data.actionId && (await call("GET", "/reminders", OWNER)).data.some((r) => r._id === jr._id && r.title === "Call mom" && !r.doneDates.length), "friend's JARVIS can't touch owner's reminder by id");
  ok((await call("POST", `/jarvis/undo/${j1.data.actionId}`, FRIEND)).status === 404, "friend can't undo owner's JARVIS changes");
  const un = await call("POST", `/jarvis/undo/${j1.data.actionId}`, OWNER);
  ok(un.status === 200 && un.data.ok, "owner undoes");
  ok(!(await call("GET", "/reminders", OWNER)).data.some((r) => r.title === "Call mom"), "undo removes the reminder");
  ok(!(await call("GET", "/body-logs", OWNER)).data.some((b) => b.date === "2026-12-01"), "undo removes the weight");
  ok(!(await call("GET", "/learn-progress", OWNER)).data.some((p) => p.lessonId === "A1-D1"), "undo removes the lesson progress");
  ok(!(await call("GET", "/food-logs", OWNER)).data.some((f) => f.date === "2026-12-01"), "undo removes the food log");
  ok((await call("POST", "/jarvis/chat", OWNER, { text: "  " })).status === 400, "empty message refused");
  ok((await call("POST", "/jarvis/chat", undefined, { text: "hi" })).status === 401, "JARVIS needs a login");

  // ---------- 9c. progress photos are private ----------
  const pp = await call("POST", "/progress-photos", OWNER, { date: "2026-10-12", pose: "front", data: jpeg });
  ok(pp.status === 201 && !pp.data.data, "owner saves a progress photo (no image bytes echoed back)");
  ok((await call("POST", "/progress-photos", OWNER, { date: "2026-10-12", pose: "upside-down", data: jpeg })).status === 400, "unknown pose refused");
  ok((await call("POST", "/progress-photos", OWNER, { date: "2026-10-12", pose: "front", data: Buffer.from("nope").toString("base64") })).status === 400, "non-image refused");
  const pp2 = await call("POST", "/progress-photos", OWNER, { date: "2026-10-12", pose: "front", data: jpeg });
  const opl = await call("GET", "/progress-photos", OWNER);
  ok(opl.data.length === 1 && opl.data[0]._id === pp2.data._id && !("data" in opl.data[0]), "a retake replaces that day's pose; list has no image bytes");
  const fpp = await call("POST", "/progress-photos", FRIEND, { date: "2026-10-12", pose: "front", data: jpeg, userId: login.data.user.id });
  ok(fpp.status === 201 && String(fpp.data.userId) === friendId, "friend's photo lands in friend's account");
  ok((await call("GET", "/progress-photos", OWNER)).data.length === 1, "owner's retake didn't touch friend's photo, and owner can't see it");
  ok(!(await call("GET", "/progress-photos", FRIEND)).data.some((p) => p._id === pp2.data._id), "friend can't list owner's photos");
  ok((await fetch(`${API}/progress-photos/${pp2.data._id}/image`, { headers: { Authorization: `Bearer ${FRIEND}` } })).status === 404, "friend can't load owner's progress photo");
  const img = await fetch(`${API}/progress-photos/${pp2.data._id}/image`, { headers: { Authorization: `Bearer ${OWNER}` } });
  ok(img.status === 200 && img.headers.get("content-type") === "image/jpeg", "owner loads own progress photo");
  ok((await call("DELETE", `/progress-photos/${pp2.data._id}`, FRIEND)).status === 404, "friend can't delete owner's progress photo");
  ok((await call("GET", "/progress-photos", OWNER)).data.length === 1, "owner's photo still there");

  // ---------- 9d. GitHub activity uses your own username ----------
  ok((await call("GET", "/tech/github", FRIEND)).data.commits === 0, "no GitHub username → empty activity");
  const os = await call("POST", "/tech-settings", OWNER, { githubUser: "owner" });
  const gh = await call("GET", "/tech/github", OWNER);
  ok(gh.status === 200 && gh.data.commits === 6 && gh.data.days["2026-10-10"] === 6 && gh.data.repos[0].name === "owner/lifeos", `GitHub activity counted (${JSON.stringify(gh.data).slice(0, 120)})`);
  ok((await call("GET", "/tech/github", FRIEND)).data.commits === 0, "friend doesn't get owner's GitHub activity");
  await call("POST", "/tech-settings", FRIEND, { githubUser: "nobody-here" });
  ok((await call("GET", "/tech/github", FRIEND)).status === 404, "unknown GitHub user → clear error");
  await call("PATCH", `/tech-settings/${os.data._id}`, OWNER, { githubUser: "bad user!" });
  ok((await call("GET", "/tech/github", OWNER)).status === 400, "invalid username refused");

  // ---------- 10. passwords ----------
  const rp = await call("POST", `/admin/users/${friendId}/reset-password`, OWNER);
  ok(rp.status === 200 && rp.data.password.length >= 12, "owner makes a temporary password");
  await new Promise((r) => setTimeout(r, 50));
  ok((await call("GET", "/auth/me", FRIEND)).status === 401, "friend's old sessions are signed out");
  const relog = await call("POST", "/auth/login", null, { email: "rahul@x.com", password: rp.data.password });
  ok(relog.status === 200, "friend logs in with the temporary password");
  FRIEND = relog.data.token;
  const cp = await call("POST", "/auth/password", FRIEND, { current: rp.data.password, password: "my-new-password-9" });
  ok(cp.status === 200, "friend changes their password");
  FRIEND = cp.data.token;
  ok((await call("PATCH", "/auth/me", FRIEND, { name: "Rahul K" })).data.name === "Rahul K", "friend renames themselves");

  // ---------- 11. removing an account ----------
  ok((await call("DELETE", `/admin/users/${friendId}`, OWNER, { confirm: "wrong@x.com" })).status === 400, "remove needs their email typed");
  const del = await call("DELETE", `/admin/users/${friendId}`, OWNER, { confirm: "rahul@x.com" });
  ok(del.status === 200 && Object.keys(del.data.removed).length > 5, `friend removed with their data (${Object.keys(del.data.removed || {}).length} kinds)`);
  ok((await call("GET", "/auth/me", FRIEND)).status === 401, "removed friend is logged out");
  const left = {};
  for (const M of mongoose.modelNames().map((n) => mongoose.model(n)).filter((M) => M.schema.path("userId") && M.modelName !== "Invite")) {
    left[M.modelName] = await M.countDocuments({ userId: new mongoose.Types.ObjectId(friendId) });
  }
  ok(Object.values(left).every((n) => n === 0), `no friend data left ${JSON.stringify(left)}`);
  for (const ep of Object.keys(ownerIds)) ok((await call("GET", `/${ep}/${ownerIds[ep]}`, OWNER)).status === 200, `${ep}: owner's data survives removal`);

  // ---------- 12. the safety net ----------
  let threw = false;
  try {
    await mongoose.model("Reminder").find({});
  } catch (e) {
    threw = e.name === "OwnerMissingError";
  }
  ok(threw, "a query without an owner is refused");
} finally {
  await mongoose.disconnect().catch(() => {});
  srv.kill();
  gem.close();
}
const errs = logs.join("").split("\n").filter((l) => /error|refused/i.test(l));
if (errs.length) console.log("  server errors:\n   " + errs.slice(0, 10).join("\n   "));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
