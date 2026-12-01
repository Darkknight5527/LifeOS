// JARVIS: talk to LifeOS. A glowing button on every page (and the J key)
// opens a chat: speak or type ("I finished A1-D3 at L4", "spent 250 on lunch",
// "remind me to call mom at 6", "what are my tasks today?"). It logs things
// straight away and shows what changed, with Undo. Replies are spoken when you
// used your voice.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { haptic, onAppMessage, sendToApp } from "../lib/inApp.js";
import { CAN_BE_ASSISTANT, CAN_LISTEN, CAN_SPEAK, LISTEN_NEEDS_UPDATE, listen, speak, stopSpeaking } from "../lib/voice.js";

const KEY = "lifeos_jarvis_chat";
const SUGGEST = ["What are my tasks today?", "I finished today's lesson at L4", "Spent ₹250 on lunch", "Remind me to call mom at 6 pm", "How much money is left this month?", "Had 2 dosas and tea for breakfast"];

const load = () => {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const store = (msgs) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30)));
  } catch {
    /* not critical */
  }
};
const pad = (n) => String(n).padStart(2, "0");
const localNow = () => {
  const d = new Date();
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, offset: -d.getTimezoneOffset() };
};
// Saying one of these ends a spoken conversation (JARVIS answers, then stops listening).
const BYE = /\b(stop|that's all|that is all|bye|goodbye|good night|thanks|thank you|nothing else|no thanks|that's it)\b/i;
const ASSIST_KEY = "lifeos_jarvis_assist_dismissed";
const typing = (el) => el?.closest?.('input, textarea, select, [contenteditable]');

export default function Jarvis() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState(load);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [hint, setHint] = useState("");
  const [talking, setTalking] = useState(false); // spoken conversation: listens again after each reply
  const [speaking, setSpeaking] = useState(false);
  const [assist, setAssist] = useState(null); // phone app: { supported, isAssistant }
  const convo = useRef(false);
  const openRef = useRef(false);
  const stopRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  openRef.current = open;
  const setConvo = (on) => {
    convo.current = on;
    setTalking(on);
  };

  // Phone app: opened from the assistant (hold power button) → listen straight away;
  // and whether LifeOS is the phone's assistant yet.
  useEffect(() => {
    const off = onAppMessage((m) => {
      if (m.type === "jarvis") {
        stopSpeaking();
        setOpen(true);
        if (m.listen) setTimeout(() => startListening.current?.({ convo: true }), 350);
      } else if (m.type === "assistant-state") setAssist(m);
    });
    return off;
  }, []);
  useEffect(() => {
    if (!open || !CAN_BE_ASSISTANT) return;
    sendToApp("assistant-status");
    const onVis = () => document.visibilityState === "visible" && sendToApp("assistant-status");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [open]);
  const [assistDismissed, setAssistDismissed] = useState(() => {
    try {
      return localStorage.getItem(ASSIST_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => store(msgs), [msgs]);
  useEffect(() => {
    if (open) setTimeout(() => listRef.current?.scrollTo({ top: 1e6, behavior: "smooth" }), 30);
  }, [msgs, open, busy]);

  // J opens; Escape closes. Other pages (or the phone app) can open it with a
  // "lifeos:jarvis-open" event ({ listen: true } starts listening straight away).
  const startListening = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && open) {
        e.preventDefault();
        close();
      }
      if ((e.key === "j" || e.key === "J") && !open && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        setOpen(true);
        setTimeout(() => inputRef.current?.focus(), 60);
      }
    };
    const onOpen = (e) => {
      setOpen(true);
      if (e.detail?.listen) setTimeout(() => startListening.current?.(), 250);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("lifeos:jarvis-open", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("lifeos:jarvis-open", onOpen);
    };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setConvo(false);
    stopRef.current?.();
    stopSpeaking();
    setSpeaking(false);
    setListening(false);
    setOpen(false);
  };

  const send = useCallback(async (raw, { voice = false } = {}) => {
    const said = String(raw || "").trim();
    if (!said) return;
    setText("");
    setHint("");
    const history = msgsRef.current.filter((m) => !m.error).slice(-12).map((m) => ({ role: m.from === "me" ? "user" : "model", text: m.text }));
    setMsgs((m) => [...m, { id: Date.now(), from: "me", text: said, voice }]);
    setBusy(true);
    try {
      const r = await api.jarvis({ text: said, history, now: localNow(), voice });
      setMsgs((m) => [...m, { id: Date.now() + 1, from: "jarvis", text: r.reply, changes: r.changes || [], actionId: r.actionId || null }]);
      if (r.areas?.length) {
        window.dispatchEvent(new CustomEvent("lifeos:jarvis", { detail: { areas: r.areas } }));
        window.dispatchEvent(new Event("lifeos:data-changed"));
      }
      if (r.changes?.length) haptic("light");
      setBusy(false);
      if (voice && CAN_SPEAK) {
        setSpeaking(true);
        await speak(r.reply);
        setSpeaking(false);
      }
      // Like a phone assistant: keep the conversation going until you say bye or go quiet.
      if (voice && convo.current && openRef.current && !BYE.test(said)) setTimeout(() => convo.current && openRef.current && startListening.current?.({ convo: true }), 250);
      else if (voice) setConvo(false);
    } catch (err) {
      setMsgs((m) => [...m, { id: Date.now() + 1, from: "jarvis", text: err.message || "I couldn't reach the server.", error: true, retry: said }]);
      setConvo(false);
    } finally {
      setBusy(false);
    }
  }, []);

  const mic = useCallback((opts = {}) => {
    if (listening && !opts.convo) {
      setConvo(false);
      stopRef.current?.();
      return;
    }
    setConvo(true);
    if (!CAN_LISTEN) {
      setHint(LISTEN_NEEDS_UPDATE ? "Update the LifeOS app to talk to JARVIS — typing works now." : "Voice input isn't supported in this browser — try Chrome or Edge, or type.");
      return;
    }
    stopSpeaking();
    setSpeaking(false);
    setHint("");
    setText("");
    setListening(true);
    haptic("light");
    stopRef.current = listen({
      onPartial: (t) => setText(t),
      onLevel: setLevel,
      onFinal: (t) => {
        setListening(false);
        setLevel(0);
        if (t?.trim()) send(t, { voice: true });
        else {
          // Silence ends the conversation.
          if (!convo.current || msgsRef.current.length === 0) setHint("I didn't catch anything. Tap the mic and speak.");
          setConvo(false);
        }
      },
      onError: (msg) => {
        setConvo(false);
        setListening(false);
        setLevel(0);
        setHint(msg);
      },
      onEnd: () => setListening(false),
    });
  }, [listening, send]);
  startListening.current = mic;

  const undo = async (m) => {
    try {
      const r = await api.jarvisUndo(m.actionId);
      setMsgs((list) => list.map((x) => (x.id === m.id ? { ...x, undone: true } : x)));
      window.dispatchEvent(new CustomEvent("lifeos:jarvis", { detail: { areas: r.areas || null } }));
      window.dispatchEvent(new Event("lifeos:data-changed"));
      haptic("light");
    } catch (err) {
      setHint(err.message || "Couldn't undo.");
    }
  };

  return (
    <>
      {/* The button */}
      {!open && (
        <button
          onClick={() => {
            setOpen(true);
            haptic("light");
          }}
          aria-label="Talk to JARVIS (J)"
          title="JARVIS (J)"
          className="jarvis-orb fixed bottom-[calc(96px+env(safe-area-inset-bottom))] left-4 z-40 grid h-14 w-14 place-items-center rounded-full transition hover:scale-105 active:scale-95 md:bottom-[104px] md:left-6 lg:bottom-6"
        >
          <Orb size={56} />
        </button>
      )}

      {/* The chat */}
      {open && (
        <div className="fixed inset-0 z-[65] flex items-end font-fin text-white lg:items-end lg:justify-start lg:p-6" role="dialog" aria-modal="true" aria-label="JARVIS">
          <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px] lg:bg-black/30" onClick={close} />
          <div className="relative flex h-[min(88dvh,720px)] w-full animate-fade-up flex-col overflow-hidden rounded-t-[28px] bg-[#0b1016] shadow-[0_-12px_60px_rgba(0,0,0,0.6)] ring-1 ring-cyan-300/15 lg:h-[min(80vh,680px)] lg:w-[440px] lg:rounded-[28px]">
            <div className="pointer-events-none absolute -left-24 -top-24 h-64 w-64 rounded-full bg-cyan-400/10 blur-3xl" />
            {/* header */}
            <div className="relative flex items-center gap-3 border-b border-white/[0.06] px-4 py-3">
              <Orb size={38} state={listening ? "listen" : busy || speaking ? "think" : "idle"} level={level} />
              <div className="min-w-0 flex-1">
                <div className="text-[17px] font-extrabold tracking-[0.14em] text-cyan-100">JARVIS</div>
                <div className="truncate text-[12px] text-cyan-100/50">{listening ? "Listening…" : busy ? "Working on it…" : speaking ? "Speaking — tap the mic to interrupt" : talking ? "Conversation on — say “thanks” to finish" : "Speak or type — I'll log it"}</div>
              </div>
              {msgs.length > 0 && (
                <button onClick={() => setMsgs([])} className="rounded-xl px-2.5 py-1.5 text-[12.5px] font-semibold text-white/50 hover:bg-white/5 hover:text-white">
                  New chat
                </button>
              )}
              <button onClick={close} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-white/60 hover:bg-white/5 hover:text-white">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>

            {/* messages */}
            <div ref={listRef} className="fin-scroll relative flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {CAN_BE_ASSISTANT && assist?.supported && !assist.isAssistant && !assistDismissed && (
                <div className="rounded-2xl bg-cyan-300/[0.07] p-3.5 ring-1 ring-cyan-300/20">
                  <div className="text-[14px] font-semibold text-cyan-50">Hold the power button for JARVIS</div>
                  <div className="mt-1 text-[13px] leading-snug text-white/65">Make LifeOS your phone's assistant: in the screen that opens, tap <b className="text-white/85">Default digital assistant app</b> (or <b className="text-white/85">Assist app</b>) and pick <b className="text-white/85">LifeOS</b>. Then hold the power button — or swipe up from a bottom corner — and just talk.</div>
                  <div className="mt-2.5 flex gap-2">
                    <button onClick={() => sendToApp("assistant-settings")} className="rounded-xl bg-cyan-300 px-3.5 py-1.5 text-[13px] font-bold text-[#062029]">Set up</button>
                    <button
                      onClick={() => {
                        setAssistDismissed(true);
                        try {
                          localStorage.setItem(ASSIST_KEY, "1");
                        } catch {
                          /* ignore */
                        }
                      }}
                      className="rounded-xl px-3 py-1.5 text-[13px] font-semibold text-white/55 hover:text-white"
                    >
                      Not now
                    </button>
                  </div>
                </div>
              )}
              {CAN_BE_ASSISTANT && assist?.isAssistant && !msgs.length && <div className="text-[12.5px] text-cyan-100/50">✓ LifeOS is your phone's assistant — hold the power button to talk.</div>}
              {!msgs.length && (
                <div className="pt-2">
                  <div className="text-[15px] leading-relaxed text-white/80">Good {greet()}. Tell me what you've done, what to remember, or ask what's next.</div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {SUGGEST.map((s) => (
                      <button key={s} onClick={() => send(s)} className="rounded-full bg-cyan-300/[0.08] px-3 py-1.5 text-left text-[13px] text-cyan-50/85 ring-1 ring-cyan-300/15 transition hover:bg-cyan-300/15">
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {msgs.map((m) =>
                m.from === "me" ? (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-white/[0.09] px-3.5 py-2.5 text-[14.5px] leading-snug">
                      {m.voice && <MicIcon className="mr-1.5 inline -translate-y-px text-cyan-200/60" size={12} />}
                      {m.text}
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="max-w-[92%]">
                    <div className={`text-[14.5px] leading-relaxed ${m.error ? "text-red-300" : "text-white/90"}`}>{m.text}</div>
                    {m.error && m.retry && (
                      <button onClick={() => send(m.retry)} className="mt-1.5 text-[13px] font-semibold text-cyan-200 underline">
                        Try again
                      </button>
                    )}
                    {m.changes?.length > 0 && (
                      <div className={`mt-2 rounded-2xl bg-cyan-300/[0.06] p-2.5 ring-1 ring-cyan-300/15 ${m.undone ? "opacity-50" : ""}`}>
                        {m.changes.map((c, i) => (
                          <div key={i} className={`flex items-start gap-2 py-0.5 text-[13px] ${m.undone ? "line-through" : ""}`}>
                            <svg className="mt-[3px] shrink-0 text-cyan-300" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
                            <span className="text-white/80">{c}</span>
                          </div>
                        ))}
                        {m.actionId && (
                          <div className="mt-1.5 flex justify-end">
                            {m.undone ? (
                              <span className="text-[12px] font-semibold text-white/50">Undone</span>
                            ) : (
                              <button onClick={() => undo(m)} className="rounded-lg bg-white/[0.07] px-2.5 py-1 text-[12.5px] font-semibold text-white/80 hover:bg-white/15">
                                Undo
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              )}
              {busy && (
                <div className="flex items-center gap-1.5 py-1" aria-label="Thinking">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="h-2 w-2 animate-bounce rounded-full bg-cyan-300/70" style={{ animationDelay: `${i * 0.12}s` }} />
                  ))}
                </div>
              )}
            </div>

            {/* input */}
            <div className="relative border-t border-white/[0.06] p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
              {hint && <div className="mb-2 px-1 text-[12.5px] text-amber-200/90">{hint}</div>}
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    if (convo.current && !listening) setConvo(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      if (!busy) send(text);
                    }
                  }}
                  rows={1}
                  maxLength={1500}
                  placeholder={listening ? "Listening…" : "Message JARVIS"}
                  aria-label="Message JARVIS"
                  className="max-h-32 min-h-[46px] flex-1 resize-none rounded-2xl bg-white/[0.06] px-3.5 py-3 text-[15px] leading-snug outline-none placeholder:text-white/35 focus:ring-2 focus:ring-cyan-300/40"
                  style={{ fieldSizing: "content" }}
                />
                {text.trim() && !listening ? (
                  <button onClick={() => send(text)} disabled={busy} aria-label="Send" className="grid h-[46px] w-[46px] shrink-0 place-items-center rounded-2xl bg-cyan-300 text-[#062029] transition hover:brightness-110 disabled:opacity-40">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                  </button>
                ) : (
                  <button
                    onClick={() => (speaking ? (stopSpeaking(), setSpeaking(false), mic({ convo: true })) : mic())}
                    disabled={busy}
                    aria-label={listening ? "Stop listening" : "Speak"}
                    className={`relative grid h-[46px] w-[46px] shrink-0 place-items-center rounded-2xl transition disabled:opacity-40 ${listening ? "bg-cyan-300 text-[#062029]" : "bg-white/[0.08] text-cyan-100 hover:bg-white/15"} ${!CAN_LISTEN ? "opacity-60" : ""}`}
                  >
                    {listening && <span className="absolute inset-0 rounded-2xl bg-cyan-300/50" style={{ transform: `scale(${1 + level * 0.35})`, transition: "transform 90ms" }} />}
                    <MicIcon className="relative" size={20} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function greet() {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

function MicIcon({ size = 18, className = "" }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}

/** The JARVIS orb: a glowing ring that spins while thinking and pulses with your voice. */
function Orb({ size = 48, state = "idle", level = 0 }) {
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <span className="absolute inset-0 rounded-full bg-cyan-400/25 blur-md" style={{ transform: `scale(${1 + (state === "listen" ? level * 0.4 : 0)})`, transition: "transform 90ms" }} />
      <span className={`absolute inset-0 rounded-full ${state === "think" ? "animate-spin" : "jarvis-spin"}`} style={{ background: "conic-gradient(from 0deg, rgba(103,232,249,0.95), rgba(14,116,144,0.15), rgba(103,232,249,0.95), rgba(14,116,144,0.15), rgba(103,232,249,0.95))", animationDuration: state === "think" ? "1s" : undefined }} />
      <span className="absolute inset-[3px] rounded-full bg-[#071219]" />
      <span className="absolute inset-[22%] rounded-full bg-[radial-gradient(circle_at_40%_35%,#e0fbff,#22d3ee_45%,#0e7490_80%)] shadow-[0_0_18px_rgba(34,211,238,0.8)]" style={{ transform: `scale(${state === "listen" ? 0.9 + level * 0.3 : 1})`, transition: "transform 90ms" }} />
    </span>
  );
}
