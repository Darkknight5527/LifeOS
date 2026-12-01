// The L4 Mastery study plan for JARVIS: the same lesson list and scheduling
// rules the website uses (shared/learning). Loaded lazily so a server deployed
// without the shared folder still runs; learning answers are then unavailable.
import LearnSettings from "../../models/LearnSettings.js";
import LearnProgress from "../../models/LearnProgress.js";
import LearnSession from "../../models/LearnSession.js";
import LearnWeak from "../../models/LearnWeak.js";
import LearnQuiz from "../../models/LearnQuiz.js";

let lib = null;
try {
  const [plan, sched] = await Promise.all([import("../../../shared/learning/plan.js"), import("../../../shared/learning/schedule.js")]);
  lib = { ...plan, ...sched };
} catch (e) {
  console.warn("JARVIS: study plan not available:", e.message);
}

const norm = (id) => String(id || "").trim().toUpperCase().replace(/\s+/g, "").replace(/^([A-D]\d{1,2})D(\d)$/, "$1-D$2");

export const learning = {
  DEFAULT_START: lib?.DEFAULT_START || "2026-11-09",
  available: Boolean(lib),
  lesson: (id) => (lib ? lib.LESSON[norm(id)] || null : null),
  week: (id) => (lib ? lib.WEEK[String(id || "").toUpperCase()] || null : null),
  find(q) {
    if (!lib) return [];
    const one = lib.LESSON[norm(q)];
    if (one) return [one];
    const wk = lib.WEEK[String(q).toUpperCase()];
    if (wk) return wk.lessons;
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    return lib.LESSONS.filter((l) => words.every((w) => `${l.topic} ${l.l4}`.toLowerCase().includes(w))).slice(0, 8);
  },

  /** Everything about the plan right now, for this user. */
  async state(ctx) {
    if (!lib) return null;
    if (ctx._learn) return ctx._learn; // once per request (reset after changes)
    const q = { userId: ctx.userId };
    const [settings, prog, sessions, weak, quizzes] = await Promise.all([
      LearnSettings.findOne(q).lean(),
      LearnProgress.find(q).lean(),
      LearnSession.find(q).lean(),
      LearnWeak.find({ ...q, status: "open" }).lean(),
      LearnQuiz.find(q).lean(),
    ]);
    const startDate = settings?.startDate || lib.DEFAULT_START;
    const pauses = settings?.pauses || [];
    const today = ctx.today;
    const progress = Object.fromEntries(prog.map((p) => [p.lessonId, p]));
    const s = lib.buildSchedule({ progress, startDate, pauses, today });
    const done = lib.LESSONS.filter((l) => lib.isDone(progress[l.id]));
    const full = done.filter((l) => (progress[l.id].level || 0) >= 4).length;
    const planned = lib.plannedBy({ startDate, pauses, today: lib.addDays(today, -1) });
    const activeDays = new Set([...sessions.filter((x) => x.minutes > 0).map((x) => x.date), ...prog.filter((p) => p.doneOn).map((p) => p.doneOn)]);
    const streak = lib.streak({ activeDays, pauses, today, startDate });
    const pace = lib.paceFinish({ progress, startDate, pauses, today, planFinish: s.finish });
    const byDate = {};
    for (const l of lib.LESSONS) {
      const d = s.dates[l.id];
      if (d && !byDate[d]) byDate[d] = { id: l.id, topic: l.topic, done: lib.isDone(progress[l.id]) };
    }
    const status = (id) => {
      const p = progress[id];
      if (!p) return "not started";
      if (p.status === "done") return `done at L${p.level || "?"}${(p.level || 0) >= 4 ? "" : " (partial)"} on ${p.doneOn}`;
      return "in progress";
    };
    const ahead = done.length - planned;
    const cur = s.current;
    const out = {
      current: cur,
      byDate,
      status,
      summary: {
        status_line:
          today < startDate
            ? `Starts ${startDate}.`
            : `${done.length}/174 lessons done (${full} at L4, ${done.length - full} partial); ${planned ? (ahead >= 0 ? (ahead ? `${ahead} ahead of plan` : "on plan") : `${-ahead} behind plan (the plan shifts, nothing doubles up)`) : "plan just started"}; streak ${streak} study days.`,
        current_lesson: cur ? { id: cur.id, topic: cur.topic, l4_target: cur.l4, date: s.dates[cur.id], is_today: s.isToday } : null,
        done_today: s.doneToday ? { id: s.doneToday.id, topic: s.doneToday.topic, level: progress[s.doneToday.id]?.level } : null,
        lessons_done: done.length,
        done_at_L4: full,
        planned_by_today: planned,
        streak_days: streak,
        finish: s.finish,
        finish_at_actual_pace: pace.date,
        start_date: startDate,
        pauses: pauses.filter((p) => p.to >= today),
        open_weak_topics: weak.map((w) => ({ id: String(w._id), topic: w.topic, lesson: w.lessonId })),
        quiz_scores: quizzes.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 6).map((x) => ({ week: x.week, score: x.score })),
      },
    };
    return out;
  },
};
