// JARVIS: understands what you say, looks things up and makes changes with
// the tools in tools.js (Gemini function calling), then answers briefly.
import { geminiRequest } from "../gemini.js";
import { contextFor, declarations, runTool, DAY_NAMES } from "./tools.js";

const MAX_STEPS = 8;

function system(ctx, extra) {
  const [h] = (ctx.time || "12:00").split(":").map(Number);
  return [
    `You are JARVIS, the personal assistant inside LifeOS, ${ctx.name ? `${ctx.name}'s` : "the user's"} life-tracking app (India, ₹, Indian food).`,
    `Now: ${DAY_NAMES[new Date(`${ctx.today}T12:00:00Z`).getUTCDay()]} ${ctx.today}, ${ctx.time || "time unknown"} (${h < 12 ? "morning" : h < 17 ? "afternoon" : "evening"}).`,
    extra,
    "",
    "How to work:",
    "- Use the tools for every fact about their data; never guess or invent records, ids, amounts or dates. Look things up before answering questions.",
    "- When they tell you something happened (ate, spent, finished, took a medicine, weighed), log it straight away with the right tool. Several things in one message → several tool calls.",
    "- Resolve relative dates yourself ('tomorrow', 'next Monday', 'on the 5th') into YYYY-MM-DD from today's date.",
    "- Reminders: 'remind me at 6' with no am/pm → the next sensible time; no time → all day. 'Every day/week/month' → repeat.",
    "- If something essential is missing or ambiguous (e.g. the level reached for a lesson, which of two reminders), ask one short question instead of guessing.",
    "- If a tool returns an error, fix the call (e.g. choose a listed category) or tell them plainly.",
    "",
    "How to answer:",
    "- Your reply may be read aloud: short, natural sentences; no markdown, tables, emoji or ids. Usually 1–3 sentences; a list of tasks can be a short spoken list.",
    "- After changes, confirm what you did in a few words (amounts in ₹, times like '6 pm'). The app shows an Undo button, so don't ask 'shall I?' for normal logging.",
    `- Calm, efficient, a touch of dry wit, like JARVIS from Iron Man. ${ctx.name ? `Address them as "${ctx.name}" now and then (not every reply)` : "Don't use a name"}; never call them "sir".`,
  ].join("\n");
}

/**
 * ctx: { userId, role, name, today, time, journal: [], changes: [], calendar? }
 * history: [{ role: "user" | "model", text }] (earlier turns of this chat)
 * Returns { reply, steps }.
 */
export async function askJarvis(ctx, text, history = [], { fetchImpl = fetch, wait = true } = {}) {
  const contents = [];
  for (const h of history.slice(-12)) {
    const t = String(h?.text || "").slice(0, 2000);
    if (t) contents.push({ role: h.role === "model" ? "model" : "user", parts: [{ text: t }] });
  }
  // Gemini wants turns to start with the user.
  while (contents.length && contents[0].role !== "user") contents.shift();
  contents.push({ role: "user", parts: [{ text }] });

  const body = {
    systemInstruction: { parts: [{ text: system(ctx, await contextFor(ctx)) }] },
    contents,
    tools: [{ functionDeclarations: declarations() }],
    toolConfig: { functionCallingConfig: { mode: "AUTO" } },
    generationConfig: { temperature: 0.3 },
  };

  for (let step = 0; step < MAX_STEPS; step++) {
    const { out: content } = await geminiRequest(
      body,
      (data) => {
        const c = data?.candidates?.[0]?.content;
        if (!c?.parts?.length) {
          const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason;
          throw new Error(`JARVIS didn't answer${reason ? ` (${reason})` : ""}. Try again.`);
        }
        return { role: "model", parts: c.parts };
      },
      { fetchImpl, wait, timeout: 45_000 }
    );
    contents.push(content); // kept as-is (thought signatures must go back unchanged)
    const calls = content.parts.filter((p) => p.functionCall);
    if (!calls.length) {
      const reply = content.parts.map((p) => (p.thought ? "" : p.text || "")).join("").trim();
      return { reply: reply || (ctx.changes.length ? "Done." : "Sorry, I didn't catch that."), steps: step + 1 };
    }
    const responses = [];
    for (const p of calls) {
      const { name, args } = p.functionCall;
      const result = await runTool(ctx, name, args);
      responses.push({ functionResponse: { name, response: { result } } });
    }
    contents.push({ role: "user", parts: responses });
  }
  return { reply: ctx.changes.length ? "Done — that took more steps than I'd like, so check the list below." : "That one's beyond me right now. Could you put it more simply?", steps: MAX_STEPS };
}
