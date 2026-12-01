// JARVIS: talk to LifeOS. POST /api/jarvis/chat with what you said; it looks
// things up / logs them and answers. Changes can be undone with
// POST /api/jarvis/undo/:id.
import { Router } from "express";
import mongoose from "mongoose";
import JarvisAction from "../models/JarvisAction.js";
import User from "../models/User.js";
import { askJarvis } from "../utils/jarvis/agent.js";
import { MODELS } from "../utils/jarvis/tools.js";
import { aiAllowance, countAiUse } from "../utils/aiAllowance.js";
import { agendaFromIcs, fetchIcs } from "./paper.js";

const router = Router();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const pad = (n) => String(n).padStart(2, "0");

/** The user's local date/time: from the app if sent, else India time. */
function localNow(now, offsetMin) {
  const d = new Date(Date.now() + offsetMin * 60_000);
  const fallback = { today: d.toISOString().slice(0, 10), time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` };
  return {
    today: DATE.test(now?.date) ? now.date : fallback.today,
    time: TIME.test(now?.time) ? now.time : fallback.time,
  };
}

/** Google Calendar events (owner only), shaped per local day. */
function calendarFor(offsetMin) {
  const url = process.env.CALENDAR_ICS_URL;
  if (!url) return null;
  return async (from, to) => {
    const off = `${offsetMin < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`;
    const start = new Date(`${from}T00:00:00${off}`);
    const end = new Date(`${to}T23:59:59${off}`);
    const days = [];
    for (let d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
    const events = agendaFromIcs(await fetchIcs(url), start, end, days);
    return events.map((e) => {
      if (e.allDay) return e;
      const local = new Date(new Date(e.start).getTime() + offsetMin * 60_000);
      return { title: e.title, location: e.location, day: local.toISOString().slice(0, 10), time: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}` };
    });
  };
}

router.post("/chat", async (req, res, next) => {
  try {
    const text = String(req.body?.text || "").trim().slice(0, 1500);
    if (!text) return res.status(400).json({ error: "Say something first." });
    const allowance = await aiAllowance(req.userId, "jarvis");
    if (!allowance.ok) return res.status(429).json({ error: `You've used today's ${allowance.limit} JARVIS requests. It works again tomorrow.` });

    const offset = Number.isFinite(+req.body?.now?.offset) && Math.abs(+req.body.now.offset) <= 14 * 60 ? Math.round(+req.body.now.offset) : 330;
    const user = await User.findById(req.userId).select("name").lean();
    const ctx = {
      userId: new mongoose.Types.ObjectId(String(req.userId)),
      role: req.role,
      name: (user?.name || "").split(" ")[0],
      ...localNow(req.body?.now, offset),
      calendar: req.role === "admin" ? calendarFor(offset) : null,
      journal: [],
      changes: [],
    };
    const history = Array.isArray(req.body?.history) ? req.body.history : [];

    let answer;
    try {
      answer = await askJarvis(ctx, text, history, { fetchImpl: req.app.get("fetchImpl") || fetch, wait: !req.app.get("noWait") });
    } catch (err) {
      // Keep whatever was already changed undoable, then report the error.
      if (!ctx.journal.length) return res.status(502).json({ error: err.message || "JARVIS couldn't answer." });
      answer = { reply: `I made some changes, then hit a problem: ${err.message}` };
    }
    await countAiUse(req.userId, "jarvis");

    let action = null;
    if (ctx.journal.length) {
      action = await JarvisAction.create({ userId: ctx.userId, text, changes: ctx.changes, ops: ctx.journal });
      JarvisAction.deleteMany({ userId: ctx.userId, createdAt: { $lt: Date.now() - 30 * 86400_000 } }).catch(() => {});
    }
    const areas = [...new Set(ctx.journal.map((o) => AREA[o.model]).filter(Boolean))];
    res.json({ reply: answer.reply, changes: ctx.changes, actionId: action ? String(action._id) : null, areas });
  } catch (err) {
    next(err);
  }
});

const AREA = {
  Reminder: "reminders",
  FoodLog: "fitness",
  BodyLog: "fitness",
  Medicine: "health",
  MedLog: "health",
  FinanceTransaction: "finances",
  LearnSettings: "learning",
  LearnProgress: "learning",
  LearnSession: "learning",
  LearnWeak: "learning",
  LearnQuiz: "learning",
};

// Put back everything one JARVIS request changed, newest change first.
router.post("/undo/:id", async (req, res, next) => {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ error: "Not found" });
    const action = await JarvisAction.findOne({ _id: req.params.id, userId: req.userId });
    if (!action) return res.status(404).json({ error: "Not found" });
    if (action.undone) return res.json({ ok: true, already: true });
    if (Date.now() - action.createdAt > 7 * 86400_000) return res.status(400).json({ error: "That's too old to undo here — change it on its page." });
    for (const op of [...action.ops].reverse()) {
      const Model = MODELS[op.model];
      if (!Model) continue;
      const filter = { _id: op.id, userId: req.userId };
      if (!op.before) await Model.deleteOne(filter);
      else {
        const { _id, __v, ...rest } = op.before;
        await Model.replaceOne(filter, { ...rest, userId: req.userId }, { upsert: true });
      }
    }
    action.undone = true;
    await action.save();
    res.json({ ok: true, areas: [...new Set(action.ops.map((o) => AREA[o.model]).filter(Boolean))] });
  } catch (err) {
    next(err);
  }
});

export default router;
