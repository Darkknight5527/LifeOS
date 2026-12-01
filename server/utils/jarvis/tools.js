// JARVIS's tools: what the assistant can look up and change in your LifeOS
// data. Every query is limited to the signed-in account (ctx.userId), and every
// change is written to ctx.journal so "Undo" can put things back exactly.
import Reminder from "../../models/Reminder.js";
import FoodLog from "../../models/FoodLog.js";
import BodyLog from "../../models/BodyLog.js";
import Medicine from "../../models/Medicine.js";
import MedLog from "../../models/MedLog.js";
import FitSettings from "../../models/FitSettings.js";
import FinanceTransaction from "../../models/FinanceTransaction.js";
import FinanceCategory from "../../models/FinanceCategory.js";
import FinanceMonth from "../../models/FinanceMonth.js";
import LearnSettings from "../../models/LearnSettings.js";
import LearnProgress from "../../models/LearnProgress.js";
import LearnSession from "../../models/LearnSession.js";
import LearnWeak from "../../models/LearnWeak.js";
import LearnQuiz from "../../models/LearnQuiz.js";
import { learning } from "./learning.js";

export const MODELS = { Reminder, FoodLog, BodyLog, Medicine, MedLog, FinanceTransaction, LearnSettings, LearnProgress, LearnSession, LearnWeak, LearnQuiz };

// ---------------------------------------------------------------- helpers
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const pad = (n) => String(n).padStart(2, "0");
const parse = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (s, n) => {
  const d = parse(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const weekday = (s) => parse(s).getUTCDay();
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const round = (n, k = 0) => Math.round((Number(n) || 0) * 10 ** k) / 10 ** k;
const str = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const money = (n) => `₹${round(n, 2).toLocaleString("en-IN")}`;

class ToolError extends Error {}
const fail = (msg) => {
  throw new ToolError(msg);
};
const date = (ctx, v) => {
  if (v == null || v === "") return ctx.today;
  const s = String(v).trim().toLowerCase();
  if (s === "today") return ctx.today;
  if (s === "yesterday") return addDays(ctx.today, -1);
  if (s === "tomorrow") return addDays(ctx.today, 1);
  if (!DATE.test(s)) fail(`Bad date "${v}" — use YYYY-MM-DD.`);
  return s;
};
const mine = (ctx, extra = {}) => ({ ...extra, userId: ctx.userId });
/** "7:5" / "7:05" / "07:05" → "07:05"; "" stays "". */
const hhmm = (v) => {
  const m = String(v ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : String(v ?? "").trim();
};

/** Snapshot a document before changing it, so Undo can restore it. */
async function before(ctx, Model, filter) {
  const doc = await Model.findOne(mine(ctx, filter)).lean();
  return doc;
}
function journal(ctx, Model, id, prev, summary) {
  ctx.journal.push({ model: Model.modelName, id: String(id), before: prev || null });
  if (summary) ctx.changes.push(summary);
}
async function create(ctx, Model, body, summary) {
  const now = Date.now();
  const doc = await Model.create({ ...body, userId: ctx.userId, createdAt: now, ...("updatedAt" in Model.schema.paths ? { updatedAt: now } : {}) });
  journal(ctx, Model, doc._id, null, summary);
  return doc;
}
async function patch(ctx, Model, prev, set, summary) {
  const doc = await Model.findOneAndUpdate(mine(ctx, { _id: prev._id }), { ...set, ...("updatedAt" in Model.schema.paths ? { updatedAt: Date.now() } : {}) }, { new: true, runValidators: true });
  journal(ctx, Model, prev._id, prev, summary);
  return doc;
}
async function drop(ctx, Model, prev, summary) {
  await Model.deleteOne(mine(ctx, { _id: prev._id }));
  journal(ctx, Model, prev._id, prev, summary);
}

// ---------------------------------------------------------------- reminders
function occursOn(r, d) {
  if (r.date > d) return false;
  if (r.until && d > r.until) return false;
  if (r.repeat === "daily") return true;
  if (r.repeat === "weekly") return weekday(r.date) === weekday(d);
  if (r.repeat === "monthly") return r.date.slice(8) === d.slice(8);
  return r.date === d;
}
const remOut = (r, d) => ({ id: String(r._id), title: r.title, time: r.time || "all day", ...(r.repeat !== "none" ? { repeat: r.repeat } : {}), ...(d ? { done: r.doneDates?.includes(d) } : { date: r.date }), ...(r.notes ? { notes: r.notes } : {}), area: r.domain });

// ---------------------------------------------------------------- food / health
async function targets(ctx) {
  const s = await FitSettings.findOne(mine(ctx)).lean();
  return { ...(s?.targets || {}), schedule: s?.schedule || null };
}
const totals = (entries = []) => entries.reduce((a, e) => ({ cal: a.cal + (e.cal || 0), p: a.p + (e.p || 0), c: a.c + (e.c || 0), f: a.f + (e.f || 0) }), { cal: 0, p: 0, c: 0, f: 0 });
function medsDue(meds, d) {
  const wd = weekday(d);
  return meds.filter((m) => m.active && m.times?.length && (!m.days?.length || m.days.includes(wd)) && (!m.start || m.start <= d) && (!m.end || m.end >= d));
}

// ---------------------------------------------------------------- money
async function monthMoney(ctx, month) {
  const [rec, tx, cats] = await Promise.all([
    FinanceMonth.findOne(mine(ctx, { month })).lean(),
    FinanceTransaction.find(mine(ctx, { date: { $gte: `${month}-01`, $lte: `${month}-31` } })).sort({ date: -1, createdAt: -1 }).lean(),
    FinanceCategory.find(mine(ctx)).lean(),
  ]);
  const bucketOf = Object.fromEntries(cats.map((c) => [c.name.toLowerCase(), c.bucket]));
  const spent = { needs: 0, wants: 0, savings: 0 };
  let received = 0;
  let card = 0;
  for (const t of tx) {
    if (t.type === "income") received += t.amount;
    else if (t.card) card += t.amount;
    else spent[t.bucket || bucketOf[t.category.toLowerCase()] || "needs"] += t.amount;
  }
  const salary = rec?.salary || 0;
  const alloc = { needs: rec?.needs || 0, wants: rec?.wants || 0, savings: rec?.savings || 0 };
  const total = spent.needs + spent.wants + spent.savings;
  return {
    month,
    salary,
    received: round(received, 2),
    spent: { ...Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, round(v, 2)])), total: round(total, 2) },
    budget: salary ? alloc : null,
    left_in_bucket: salary ? Object.fromEntries(Object.keys(spent).map((k) => [k, round(alloc[k] - spent[k], 2)])) : null,
    in_bank_after_spending: round(salary + received - total, 2),
    on_credit_card_this_month: round(card, 2),
    tx,
  };
}

// ================================================================ the tools
// Each tool: description, parameters (Gemini schema), run(ctx, args) → result.
const S = (description, extra = {}) => ({ type: "STRING", description, ...extra });
const N = (description) => ({ type: "NUMBER", description });
const obj = (properties, required = []) => ({ type: "OBJECT", properties, required });

export const TOOLS = {
  // -------------------------------------------------------------- reading
  get_agenda: {
    description: "What's on for one or more days: reminders/tasks (with done state), the learning lesson, medicines due (taken or not), workout, and calendar events. Use for 'what are my tasks today', 'what's tomorrow', 'this week'.",
    parameters: obj({ from: S("First day, YYYY-MM-DD (default today)"), to: S("Last day, YYYY-MM-DD (default = from; at most 14 days)") }),
    async run(ctx, a) {
      const from = date(ctx, a.from);
      let to = a.to ? date(ctx, a.to) : from;
      if (to < from) to = from;
      if (to > addDays(from, 13)) to = addDays(from, 13);
      const [rems, meds, logs, t, learn, events] = await Promise.all([
        Reminder.find(mine(ctx)).lean(),
        Medicine.find(mine(ctx, { active: true })).lean(),
        MedLog.find(mine(ctx, { date: { $gte: from, $lte: to } })).lean(),
        targets(ctx),
        learning.state(ctx),
        ctx.calendar ? ctx.calendar(from, to).catch(() => null) : null,
      ]);
      const days = [];
      for (let d = from; d <= to; d = addDays(d, 1)) {
        const log = logs.find((l) => l.date === d);
        const lesson = learn?.byDate?.[d];
        days.push({
          date: d,
          day: DAYS[weekday(d)],
          reminders: rems.filter((r) => occursOn(r, d)).sort((x, y) => (x.time || "99").localeCompare(y.time || "99")).map((r) => remOut(r, d)),
          learning: lesson ? { lesson: lesson.id, topic: lesson.topic, done: lesson.done || false } : weekday(d) === 0 ? "Sunday — rest day" : null,
          medicines: medsDue(meds, d).flatMap((m) => m.times.map((time) => ({ medicine: m.name, dose: m.dose, time, status: log?.doses?.[`${m._id}@${time}`]?.status || "not yet" }))),
          workout: t.schedule ? t.schedule[weekday(d)] : null,
          ...(events ? { calendar: events.filter((e) => (e.allDay ? e.date === d : e.day === d)).map((e) => ({ title: e.title, ...(e.allDay ? { allDay: true } : { time: e.time }), ...(e.location ? { where: e.location } : {}) })) } : {}),
        });
      }
      return { days, ...(ctx.calendar ? {} : { note: "Google Calendar isn't connected for this account." }) };
    },
  },

  list_reminders: {
    description: "Find reminders by words in the title, or all upcoming ones. Use to get an id before editing, completing or deleting a reminder.",
    parameters: obj({ query: S("Words to look for in the title (optional)"), include_past: { type: "BOOLEAN", description: "Also one-off reminders whose date has passed" } }),
    async run(ctx, a) {
      const q = str(a.query, 80).toLowerCase();
      const all = await Reminder.find(mine(ctx)).sort({ date: 1 }).lean();
      const list = all.filter((r) => (!q || r.title.toLowerCase().includes(q) || q.split(/\s+/).every((w) => r.title.toLowerCase().includes(w))) && (a.include_past || r.repeat !== "none" || r.date >= ctx.today));
      return { reminders: list.slice(0, 25).map((r) => remOut(r)) };
    },
  },

  get_learning: {
    description: "The L4 Mastery study plan: the current lesson, today's lesson, progress (done at L4 / partial), finish date, open weak topics and recent quiz scores. Also use to look up a lesson by ID (e.g. A2-D4) or topic words.",
    parameters: obj({ lookup: S("Optional lesson ID or topic words to find lessons") }),
    async run(ctx, a) {
      const s = await learning.state(ctx);
      if (!s) fail("The study plan isn't available on this server.");
      const out = s.summary;
      if (a.lookup) out.matches = learning.find(str(a.lookup, 80)).map((l) => ({ id: l.id, topic: l.topic, l4: l.l4, status: s.status(l.id) }));
      return out;
    },
  },

  get_money: {
    description: "Money for a month: salary, spent per bucket (needs/wants/savings), what's left in each, money in the bank after spending, credit-card purchases, today's and this week's spending and recent expenses.",
    parameters: obj({ month: S("YYYY-MM (default this month)") }),
    async run(ctx, a) {
      const month = a.month && /^\d{4}-\d{2}$/.test(a.month) ? a.month : ctx.today.slice(0, 7);
      const m = await monthMoney(ctx, month);
      const exp = m.tx.filter((t) => t.type === "expense");
      const wd = weekday(ctx.today);
      const weekStart = addDays(ctx.today, wd === 0 ? -6 : 1 - wd);
      const out = { ...m, tx: undefined };
      if (month === ctx.today.slice(0, 7)) {
        out.spent_today = round(exp.filter((t) => t.date === ctx.today && !t.card).reduce((s, t) => s + t.amount, 0), 2);
        out.spent_this_week = round(exp.filter((t) => t.date >= weekStart && !t.card).reduce((s, t) => s + t.amount, 0), 2);
      }
      out.recent = m.tx.slice(0, 8).map((t) => ({ id: String(t._id), date: t.date, type: t.type, amount: t.amount, category: t.category, ...(t.note ? { note: t.note } : {}), ...(t.card ? { card: true } : {}) }));
      return out;
    },
  },

  get_health: {
    description: "Food eaten on a day (with calories/protein vs targets and water), recent weights, and medicines with today's dose status.",
    parameters: obj({ date: S("YYYY-MM-DD (default today)") }),
    async run(ctx, a) {
      const d = date(ctx, a.date);
      const [log, weights, meds, medLog, t] = await Promise.all([
        FoodLog.findOne(mine(ctx, { date: d })).lean(),
        BodyLog.find(mine(ctx, { weight: { $ne: null } })).sort({ date: -1 }).limit(7).lean(),
        Medicine.find(mine(ctx, { active: true })).lean(),
        MedLog.findOne(mine(ctx, { date: d })).lean(),
        targets(ctx),
      ]);
      const sum = totals(log?.entries);
      return {
        date: d,
        food: (log?.entries || []).map((e) => ({ id: e.id, meal: e.meal, name: e.name, qty: e.qty, unit: e.unit, cal: round(e.cal), protein: round(e.p) })),
        totals: { cal: round(sum.cal), protein: round(sum.p), carbs: round(sum.c), fat: round(sum.f) },
        targets: { cal: t.calories || null, protein: t.protein || null, water_ml: t.water || null },
        water_ml: log?.water || 0,
        weights: weights.map((w) => ({ date: w.date, kg: w.weight })),
        medicines: meds.map((m) => ({
          id: String(m._id),
          name: m.name,
          dose: m.dose,
          times: m.times?.length ? m.times : "as needed",
          ...(m.stock != null ? { stock: m.stock } : {}),
          today: (m.times || []).map((time) => ({ time, status: medLog?.doses?.[`${m._id}@${time}`]?.status || "not yet" })),
          ...(m.times?.length ? {} : { taken_today: (medLog?.extra || []).filter((x) => x.medId === String(m._id)).length }),
        })),
      };
    },
  },

  // -------------------------------------------------------------- reminders
  add_reminder: {
    description: "Create a reminder / task. Use for 'remind me to…', 'add a task…', 'keep this as a reminder'.",
    parameters: obj(
      {
        title: S("Short title, e.g. 'Pay electricity bill'"),
        date: S("YYYY-MM-DD (default today)"),
        time: S("HH:MM 24-hour, or empty for all day"),
        repeat: S("none | daily | weekly | monthly", { enum: ["none", "daily", "weekly", "monthly"] }),
        until: S("Last date for a repeating reminder, YYYY-MM-DD (optional)"),
        notes: S("Extra detail (optional)"),
        area: S("general | finances | fitness | grooming | mental | learning | health", { enum: ["general", "finances", "fitness", "grooming", "mental", "learning", "health"] }),
      },
      ["title"]
    ),
    async run(ctx, a) {
      const title = str(a.title, 140);
      if (!title) fail("A reminder needs a title.");
      const time = hhmm(a.time);
      if (time && !TIME.test(time)) fail(`Bad time "${a.time}" — use HH:MM.`);
      const body = { title, date: date(ctx, a.date), time, repeat: ["daily", "weekly", "monthly"].includes(a.repeat) ? a.repeat : "none", until: a.until ? date(ctx, a.until) : "", notes: str(a.notes, 500), domain: str(a.area, 20) || "general", doneDates: [] };
      const doc = await create(ctx, Reminder, body, `Reminder: ${title} · ${body.date}${time ? ` ${time}` : ""}${body.repeat !== "none" ? ` · ${body.repeat}` : ""}`);
      return { ok: true, reminder: remOut(doc.toObject()) };
    },
  },

  update_reminder: {
    description: "Change a reminder, or tick it off / untick it for a day. Get the id from get_agenda or list_reminders first.",
    parameters: obj(
      {
        id: S("Reminder id"),
        done: { type: "BOOLEAN", description: "true = mark done for `for_date`, false = mark not done" },
        for_date: S("Which occurrence to tick, YYYY-MM-DD (default today)"),
        title: S("New title"),
        date: S("New date YYYY-MM-DD"),
        time: S("New time HH:MM, or 'none' for all day"),
        repeat: S("none | daily | weekly | monthly", { enum: ["none", "daily", "weekly", "monthly"] }),
        notes: S("New notes"),
      },
      ["id"]
    ),
    async run(ctx, a) {
      const prev = await before(ctx, Reminder, { _id: a.id }).catch(() => null);
      if (!prev) fail("No reminder with that id — look it up with list_reminders.");
      const set = {};
      let what = [];
      if (a.title) (set.title = str(a.title, 140)), what.push("renamed");
      if (a.date) (set.date = date(ctx, a.date)), what.push(`moved to ${set.date}`);
      if (a.time != null && a.time !== "") {
        const t = a.time === "none" ? "" : hhmm(a.time);
        if (t && !TIME.test(t)) fail(`Bad time "${a.time}".`);
        set.time = t;
        what.push(t ? `at ${t}` : "all day");
      }
      if (a.repeat) (set.repeat = a.repeat), what.push(a.repeat);
      if (a.notes != null && a.notes !== "") set.notes = str(a.notes, 500);
      if (typeof a.done === "boolean") {
        const d = date(ctx, a.for_date);
        const dates = new Set(prev.doneDates || []);
        a.done ? dates.add(d) : dates.delete(d);
        set.doneDates = [...dates];
        what.push(a.done ? "done ✓" : "not done");
      }
      if (!Object.keys(set).length) fail("Nothing to change.");
      const doc = await patch(ctx, Reminder, prev, set, `${prev.title}: ${what.join(", ") || "updated"}`);
      return { ok: true, reminder: remOut(doc.toObject(), typeof a.done === "boolean" ? date(ctx, a.for_date) : null) };
    },
  },

  // -------------------------------------------------------------- learning
  update_lesson: {
    description: "Record progress on a study-plan lesson: done (with the level reached L1–L4), in progress, or reset. 'Finished A1-D3 at L4' → status done, level 4. If the user just says they finished today's lesson, use the current lesson from the context.",
    parameters: obj(
      {
        lesson_id: S("Lesson ID like A1-D3 or D12-D4"),
        status: S("done | in_progress | reset", { enum: ["done", "in_progress", "reset"] }),
        level: N("Level reached 1–4 (L4 = senior level). Ask if they didn't say when marking done."),
        note: S("One-line note (optional)"),
        date: S("Day it was done, YYYY-MM-DD (default today)"),
        minutes: N("Minutes studied, if they said (optional)"),
      },
      ["lesson_id", "status"]
    ),
    async run(ctx, a) {
      const l = learning.lesson(a.lesson_id);
      if (!l) fail(`No lesson "${a.lesson_id}". IDs look like A1-D3.`);
      const prev = await before(ctx, LearnProgress, { lessonId: l.id });
      if (a.status === "reset") {
        if (!prev) return { ok: true, note: "It wasn't started." };
        await drop(ctx, LearnProgress, prev, `${l.id} reset`);
        return { ok: true };
      }
      const d = date(ctx, a.date);
      const level = Math.min(4, Math.max(0, Math.round(Number(a.level) || prev?.level || 0)));
      if (a.status === "done" && !level) fail("Which level did they reach (L1–L4)? Ask before marking it done.");
      const body = { lessonId: l.id, status: a.status, level, note: a.note != null ? str(a.note, 300) : prev?.note || "", startedOn: prev?.startedOn || d, doneOn: a.status === "done" ? d : "" };
      const summary = a.status === "done" ? `${l.id} done at L${level}${level < 4 ? " (partial — full at L4)" : " ✓"}` : `${l.id} in progress`;
      if (prev) await patch(ctx, LearnProgress, prev, body, summary);
      else await create(ctx, LearnProgress, body, summary);
      if (Number(a.minutes) > 0) await TOOLS.log_study.run(ctx, { minutes: a.minutes, lesson_id: l.id, date: d });
      const s = await learning.state(ctx);
      return { ok: true, lesson: { id: l.id, topic: l.topic }, next: s?.summary?.current_lesson || null, plan_finish: s?.summary?.finish || null };
    },
  },

  log_study: {
    description: "Log study time for the plan (adds to what's logged for that lesson that day).",
    parameters: obj({ minutes: N("Minutes studied"), lesson_id: S("Lesson ID (default: the current lesson)"), date: S("YYYY-MM-DD (default today)") }, ["minutes"]),
    async run(ctx, a) {
      const minutes = Math.round(Number(a.minutes));
      if (!(minutes > 0 && minutes <= 600)) fail("Minutes must be 1–600.");
      const s = await learning.state(ctx);
      const l = a.lesson_id ? learning.lesson(a.lesson_id) : s?.current;
      if (!l) fail(`No lesson "${a.lesson_id}".`);
      const d = date(ctx, a.date);
      const prev = await before(ctx, LearnSession, { date: d, lessonId: l.id });
      if (prev) await patch(ctx, LearnSession, prev, { minutes: Math.min(600, prev.minutes + minutes) }, `${minutes} min study logged (${l.id})`);
      else await create(ctx, LearnSession, { date: d, lessonId: l.id, minutes }, `${minutes} min study logged (${l.id})`);
      return { ok: true };
    },
  },

  weak_topic: {
    description: "Add a weak topic (something that didn't stick) linked to a lesson, or change one's status (re-taught / resolved / open). Get ids from get_learning.",
    parameters: obj({ topic: S("To add: the topic"), lesson_id: S("Lesson it belongs to (default: current lesson)"), note: S("Optional note"), id: S("To update: the weak topic's id"), status: S("open | retaught | resolved", { enum: ["open", "retaught", "resolved"] }) }),
    async run(ctx, a) {
      if (a.id) {
        const prev = await before(ctx, LearnWeak, { _id: a.id }).catch(() => null);
        if (!prev) fail("No weak topic with that id.");
        const status = ["open", "retaught", "resolved"].includes(a.status) ? a.status : "resolved";
        await patch(ctx, LearnWeak, prev, { status, closedOn: status === "open" ? "" : ctx.today }, `Weak topic “${prev.topic}”: ${status}`);
        return { ok: true };
      }
      const topic = str(a.topic, 160);
      if (!topic) fail("What's the weak topic?");
      const s = await learning.state(ctx);
      const l = a.lesson_id ? learning.lesson(a.lesson_id) : s?.current;
      if (a.lesson_id && !l) fail(`No lesson "${a.lesson_id}".`);
      await create(ctx, LearnWeak, { topic, lessonId: l?.id || "", note: str(a.note, 300), status: "open" }, `Weak topic: ${topic}${l ? ` (${l.id})` : ""}`);
      return { ok: true };
    },
  },

  quiz_score: {
    description: "Save the Saturday quiz score (out of 10) for a plan week like A1 or D7.",
    parameters: obj({ week: S("Week ID, e.g. A1 (default: this week's)"), score: N("Score 0–10"), note: S("What went wrong (optional)") }, ["score"]),
    async run(ctx, a) {
      const s = await learning.state(ctx);
      const week = str(a.week, 4).toUpperCase() || s?.current?.week;
      if (!learning.week(week)) fail(`No week "${a.week}".`);
      const score = Math.round(Number(a.score));
      if (!(score >= 0 && score <= 10)) fail("Score must be 0–10.");
      const prev = await before(ctx, LearnQuiz, { week });
      const body = { week, score, note: str(a.note, 300), date: prev?.date || ctx.today };
      if (prev) await patch(ctx, LearnQuiz, prev, body, `Week ${week} quiz: ${score}/10`);
      else await create(ctx, LearnQuiz, body, `Week ${week} quiz: ${score}/10`);
      return { ok: true };
    },
  },

  pause_plan: {
    description: "Pause the study plan for a date range (travel, illness…): no lessons are scheduled then and everything after moves forward.",
    parameters: obj({ from: S("First paused day YYYY-MM-DD"), to: S("Last paused day YYYY-MM-DD"), reason: S("Optional reason") }, ["from", "to"]),
    async run(ctx, a) {
      const from = date(ctx, a.from);
      const to = date(ctx, a.to);
      if (to < from) fail("The pause ends before it starts.");
      const prev = await before(ctx, LearnSettings, {});
      const pauses = [...(prev?.pauses || []), { id: `p${Date.now().toString(36)}`, from, to, note: str(a.reason, 80) }];
      if (prev) await patch(ctx, LearnSettings, prev, { pauses }, `Plan paused ${from} – ${to}`);
      else await create(ctx, LearnSettings, { startDate: learning.DEFAULT_START, pauses }, `Plan paused ${from} – ${to}`);
      const s = await learning.state(ctx);
      return { ok: true, new_finish: s?.summary?.finish };
    },
  },

  // -------------------------------------------------------------- food & body
  log_food: {
    description: "Log food eaten. Estimate calories and macros yourself for typical Indian portions (e.g. 1 dosa ≈ 170 kcal, 1 cup tea with milk & sugar ≈ 80 kcal). One item per food.",
    parameters: obj(
      {
        meal: S("breakfast | lunch | snacks | dinner (guess from the time if not said)", { enum: ["breakfast", "lunch", "snacks", "dinner"] }),
        date: S("YYYY-MM-DD (default today)"),
        items: {
          type: "ARRAY",
          items: obj({ name: S("Food name"), qty: N("Number of servings"), unit: S("One serving, e.g. '1 dosa', '1 cup'"), cal: N("Total kcal for qty"), protein: N("Total protein g"), carbs: N("Total carbs g"), fat: N("Total fat g") }, ["name", "qty", "cal"]),
        },
      },
      ["meal", "items"]
    ),
    async run(ctx, a) {
      const items = (Array.isArray(a.items) ? a.items : []).slice(0, 15).map((i) => ({ id: newId(), meal: ["breakfast", "lunch", "snacks", "dinner"].includes(a.meal) ? a.meal : "snacks", name: str(i.name, 80), qty: round(Math.max(0, Number(i.qty) || 1), 2), unit: str(i.unit, 40), cal: round(Math.max(0, Number(i.cal) || 0)), p: round(Math.max(0, Number(i.protein) || 0), 1), c: round(Math.max(0, Number(i.carbs) || 0), 1), f: round(Math.max(0, Number(i.fat) || 0), 1) })).filter((i) => i.name);
      if (!items.length) fail("Nothing to log.");
      const d = date(ctx, a.date);
      const prev = await before(ctx, FoodLog, { date: d });
      const kcal = items.reduce((s, i) => s + i.cal, 0);
      const summary = `${a.meal}: ${items.map((i) => (i.qty !== 1 ? `${i.qty} × ${i.name}` : i.name)).join(", ")} · ${kcal} kcal`;
      const doc = prev ? await patch(ctx, FoodLog, prev, { entries: [...(prev.entries || []), ...items] }, summary) : await create(ctx, FoodLog, { date: d, entries: items, water: 0 }, summary);
      const t = await targets(ctx);
      const sum = totals(doc.entries);
      return { ok: true, logged_kcal: kcal, day_total: { cal: round(sum.cal), protein: round(sum.p) }, targets: { cal: t.calories || null, protein: t.protein || null } };
    },
  },

  remove_food: {
    description: "Remove a logged food item (get its id from get_health).",
    parameters: obj({ id: S("Food entry id"), date: S("YYYY-MM-DD (default today)") }, ["id"]),
    async run(ctx, a) {
      const d = date(ctx, a.date);
      const prev = await before(ctx, FoodLog, { date: d });
      const e = prev?.entries?.find((x) => x.id === a.id);
      if (!e) fail("No such food entry on that day.");
      await patch(ctx, FoodLog, prev, { entries: prev.entries.filter((x) => x.id !== a.id) }, `Removed ${e.name}`);
      return { ok: true };
    },
  },

  log_water: {
    description: "Add water drunk (ml). A glass ≈ 250 ml, a bottle ≈ 1000 ml.",
    parameters: obj({ ml: N("Millilitres to add (negative to correct)"), date: S("YYYY-MM-DD (default today)") }, ["ml"]),
    async run(ctx, a) {
      const ml = Math.round(Number(a.ml));
      if (!ml || Math.abs(ml) > 5000) fail("Give the water in ml (up to 5000).");
      const d = date(ctx, a.date);
      const prev = await before(ctx, FoodLog, { date: d });
      const water = Math.max(0, (prev?.water || 0) + ml);
      if (prev) await patch(ctx, FoodLog, prev, { water }, `Water +${ml} ml (${water} ml today)`);
      else await create(ctx, FoodLog, { date: d, entries: [], water }, `Water +${ml} ml`);
      return { ok: true, water_today_ml: water };
    },
  },

  log_body: {
    description: "Log weight (kg) and optionally waist (cm) or body fat (%).",
    parameters: obj({ weight: N("Weight in kg"), waist: N("Waist in cm"), body_fat: N("Body fat %"), date: S("YYYY-MM-DD (default today)") }),
    async run(ctx, a) {
      const set = {};
      if (Number(a.weight) > 0) set.weight = round(a.weight, 2);
      if (Number(a.waist) > 0) set.waist = round(a.waist, 1);
      if (Number(a.body_fat) > 0) set.bodyFat = round(a.body_fat, 1);
      if (!Object.keys(set).length) fail("Nothing to log.");
      if (set.weight && (set.weight < 25 || set.weight > 300)) fail("That weight looks wrong.");
      const d = date(ctx, a.date);
      const prev = await before(ctx, BodyLog, { date: d });
      const summary = [set.weight && `${set.weight} kg`, set.waist && `waist ${set.waist} cm`, set.bodyFat && `${set.bodyFat}% fat`].filter(Boolean).join(" · ");
      if (prev) await patch(ctx, BodyLog, prev, set, `Body: ${summary}`);
      else await create(ctx, BodyLog, { date: d, ...set }, `Body: ${summary}`);
      const last = await BodyLog.find(mine(ctx, { weight: { $ne: null }, date: { $lt: d } })).sort({ date: -1 }).limit(1).lean();
      return { ok: true, previous_weight: last[0] ? { date: last[0].date, kg: last[0].weight } : null };
    },
  },

  log_medicine: {
    description: "Mark a medicine dose taken or skipped. Scheduled medicines: give the time slot (e.g. 08:00); as-needed ones: leave time empty. Get ids from the context or get_health.",
    parameters: obj({ medicine_id: S("Medicine id"), status: S("taken | skipped", { enum: ["taken", "skipped"] }), time: S("Scheduled slot HH:MM (default: the slot closest to now)"), date: S("YYYY-MM-DD (default today)") }, ["medicine_id"]),
    async run(ctx, a) {
      const med = await before(ctx, Medicine, { _id: a.medicine_id }).catch(() => null);
      if (!med) fail("No medicine with that id.");
      const d = date(ctx, a.date);
      const status = a.status === "skipped" ? "skipped" : "taken";
      const prev = await before(ctx, MedLog, { date: d });
      if (!med.times?.length) {
        if (status === "skipped") return { ok: true, note: "Nothing to skip for an as-needed medicine." };
        const extra = [...(prev?.extra || []), { medId: String(med._id), at: Date.now() }];
        if (prev) await patch(ctx, MedLog, prev, { extra }, `${med.name} taken`);
        else await create(ctx, MedLog, { date: d, doses: {}, extra }, `${med.name} taken`);
        if (med.stock != null) await patch(ctx, Medicine, med, { stock: Math.max(0, med.stock - 1) });
        return { ok: true, taken_today: extra.filter((x) => x.medId === String(med._id)).length };
      }
      let time = hhmm(a.time);
      if (!time || !med.times.includes(time)) {
        const now = ctx.time || "12:00";
        const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
        time = [...med.times].sort((x, y) => Math.abs(mins(x) - mins(now)) - Math.abs(mins(y) - mins(now)))[0];
      }
      const key = `${med._id}@${time}`;
      const was = prev?.doses?.[key]?.status || "";
      const doses = { ...(prev?.doses || {}), [key]: { status, at: Date.now() } };
      if (prev) await patch(ctx, MedLog, prev, { doses }, `${med.name} ${time}: ${status}`);
      else await create(ctx, MedLog, { date: d, doses, extra: [] }, `${med.name} ${time}: ${status}`);
      if (med.stock != null && (was === "taken") !== (status === "taken")) await patch(ctx, Medicine, med, { stock: Math.max(0, med.stock + (status === "taken" ? -1 : 1)) });
      return { ok: true, slot: time };
    },
  },

  // -------------------------------------------------------------- money
  add_money: {
    description: "Log an expense or money received. Category must be one from the context list (pick the closest). Card = bought on the credit card.",
    parameters: obj(
      {
        type: S("expense | income", { enum: ["expense", "income"] }),
        amount: N("Amount in rupees"),
        category: S("Category name from the list"),
        note: S("Short note, e.g. 'Swiggy biryani'"),
        date: S("YYYY-MM-DD (default today)"),
        card: { type: "BOOLEAN", description: "Paid with the credit card" },
      },
      ["type", "amount", "category"]
    ),
    async run(ctx, a) {
      const amount = round(a.amount, 2);
      if (!(amount > 0 && amount < 1e8)) fail("Give an amount in rupees.");
      const type = a.type === "income" ? "income" : "expense";
      const cats = await FinanceCategory.find(mine(ctx)).lean();
      const want = str(a.category, 60).toLowerCase();
      const cat = cats.find((c) => c.name.toLowerCase() === want) || cats.find((c) => c.name.toLowerCase().includes(want) || want.includes(c.name.toLowerCase()));
      if (type === "expense" && !cat) fail(`Unknown category "${a.category}". Choose one of: ${cats.map((c) => c.name).join(", ")}.`);
      const category = cat?.name || str(a.category, 60) || "Other";
      const d = date(ctx, a.date);
      const body = { type, amount, category, bucket: type === "expense" ? cat?.bucket || "needs" : "", note: str(a.note, 120), date: d, card: type === "expense" && Boolean(a.card) };
      await create(ctx, FinanceTransaction, body, `${type === "income" ? "Received" : "Spent"} ${money(amount)} · ${category}${body.note ? ` · ${body.note}` : ""}${body.card ? " · card" : ""}`);
      const m = await monthMoney(ctx, d.slice(0, 7));
      return { ok: true, bucket: body.bucket || null, month: { left_in_bucket: m.left_in_bucket, in_bank_after_spending: m.in_bank_after_spending } };
    },
  },

  edit_money: {
    description: "Change or delete a logged expense / income (get its id from get_money 'recent').",
    parameters: obj({ id: S("Transaction id"), delete: { type: "BOOLEAN", description: "Delete it" }, amount: N("New amount"), category: S("New category"), note: S("New note"), date: S("New date") }, ["id"]),
    async run(ctx, a) {
      const prev = await before(ctx, FinanceTransaction, { _id: a.id }).catch(() => null);
      if (!prev) fail("No transaction with that id.");
      if (prev.cardBill) fail("That's a credit-card bill payment — change it in the Finances page.");
      if (a.delete) {
        await drop(ctx, FinanceTransaction, prev, `Deleted ${money(prev.amount)} · ${prev.category}`);
        return { ok: true };
      }
      const set = {};
      if (Number(a.amount) > 0) set.amount = round(a.amount, 2);
      if (a.note != null && a.note !== "") set.note = str(a.note, 120);
      if (a.date) set.date = date(ctx, a.date);
      if (a.category) {
        const cats = await FinanceCategory.find(mine(ctx)).lean();
        const cat = cats.find((c) => c.name.toLowerCase() === str(a.category, 60).toLowerCase());
        if (!cat) fail(`Unknown category. Choose one of: ${cats.map((c) => c.name).join(", ")}.`);
        set.category = cat.name;
        if (prev.type === "expense") set.bucket = cat.bucket || prev.bucket;
      }
      if (!Object.keys(set).length) fail("Nothing to change.");
      await patch(ctx, FinanceTransaction, prev, set, `Changed ${prev.category} ${money(prev.amount)}${set.amount ? ` → ${money(set.amount)}` : ""}`);
      return { ok: true };
    },
  },
};

export const declarations = () => Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, parameters: t.parameters }));

/** Run one tool call; errors come back as { error } so the AI can fix its call. */
export async function runTool(ctx, name, args) {
  const t = TOOLS[name];
  if (!t) return { error: `Unknown tool ${name}` };
  try {
    return await t.run(ctx, args || {});
  } catch (e) {
    if (e instanceof ToolError) return { error: e.message };
    if (e?.name === "ValidationError" || e?.name === "CastError") return { error: e.message.slice(0, 200) };
    throw e;
  }
}

/** Short context for the AI: categories, medicines, today's lesson. */
export async function contextFor(ctx) {
  const [cats, meds, learn] = await Promise.all([FinanceCategory.find(mine(ctx)).sort({ order: 1 }).lean(), Medicine.find(mine(ctx, { active: true })).lean(), learning.state(ctx)]);
  const lines = [];
  if (cats.length) lines.push(`Expense categories (name → bucket): ${cats.map((c) => `${c.name}→${c.bucket || "?"}`).join(", ")}.`);
  else lines.push("No expense categories set up yet.");
  if (meds.length) lines.push(`Active medicines: ${meds.map((m) => `${m.name}${m.dose ? ` ${m.dose}` : ""} [id ${m._id}; ${m.times?.length ? `at ${m.times.join(", ")}` : "as needed"}]`).join("; ")}.`);
  if (learn) {
    const c = learn.summary;
    lines.push(
      `Study plan (L4 Mastery Plan, lessons Mon–Sat, IDs like A1-D3; levels L1 basic, L2 applied, L3 design, L4 senior): ${c.status_line}` +
        (c.current_lesson ? ` Current lesson: ${c.current_lesson.id} — ${c.current_lesson.topic} (scheduled ${c.current_lesson.date}).` : "")
    );
  }
  return lines.join("\n");
}

export const DAY_NAMES = DAYS;
