// Talking to JARVIS: speech → text, and text → speech.
// In a browser (Chrome, Edge, Android Chrome) the browser does both. In the
// Android app (1.11+) the phone's own speech recognition and voice do it,
// because the app's built-in browser can't.
import { APP_VERSION, IN_APP, appVersionBelow, onAppMessage, sendToApp } from "./inApp.js";

const SR = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
const NATIVE_LISTEN = IN_APP && Boolean(APP_VERSION) && !appVersionBelow("1.11.0");
const NATIVE_SPEAK = IN_APP && Boolean(APP_VERSION) && !appVersionBelow("1.7.0");
const BROWSER_SPEAK = !IN_APP && typeof window !== "undefined" && "speechSynthesis" in window;

export const CAN_LISTEN = NATIVE_LISTEN || (!IN_APP && Boolean(SR));
export const CAN_SPEAK = NATIVE_SPEAK || BROWSER_SPEAK;
/** In the phone app but too old for voice input. */
export const LISTEN_NEEDS_UPDATE = IN_APP && !NATIVE_LISTEN;
const LANG = "en-IN";

const ERRORS = {
  "not-allowed": "Microphone access is blocked. Allow it for this site and try again.",
  "service-not-allowed": "Microphone access is blocked. Allow it for this site and try again.",
  permission: "LifeOS needs microphone permission — allow it and try again.",
  "audio-capture": "No microphone found.",
  network: "Voice needs an internet connection.",
  unavailable: "Speech recognition isn't available on this phone (install or update the Google app).",
};

/**
 * Start listening. Callbacks: onPartial(text), onFinal(text), onLevel(0–1),
 * onError(message), onEnd(). Returns stop() (stops listening; what was heard
 * so far still comes back through onFinal).
 */
export function listen({ onPartial, onFinal, onLevel, onError, onEnd } = {}) {
  let done = false;
  let last = "";
  const finish = () => {
    if (done) return;
    done = true;
    onEnd?.();
  };

  if (NATIVE_LISTEN) {
    const off = onAppMessage((m) => {
      if (m.type !== "voice" || done) return;
      if (m.kind === "partial") onPartial?.((last = m.text || ""));
      else if (m.kind === "level") onLevel?.(m.level || 0);
      else if (m.kind === "final") {
        onFinal?.(m.text || last);
        off();
        finish();
      } else if (m.kind === "error") {
        if (m.code === "no-match" || m.code === "speech-timeout") onFinal?.(last);
        else onError?.(ERRORS[m.code] || "Couldn't hear that. Try again.");
        off();
        finish();
      }
    });
    sendToApp("listen-start", { lang: LANG });
    return () => sendToApp("listen-stop");
  }

  if (!SR) {
    onError?.("Voice input isn't supported in this browser — try Chrome or Edge, or type instead.");
    finish();
    return () => {};
  }
  const rec = new SR();
  rec.lang = LANG;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = "";
  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    last = (finalText + interim).trim();
    onPartial?.(last);
  };
  rec.onerror = (e) => {
    if (e.error === "no-speech" || e.error === "aborted") return;
    done = true;
    onError?.(ERRORS[e.error] || "Couldn't hear that. Try again.");
    onEnd?.();
  };
  rec.onend = () => {
    if (done) return;
    onFinal?.((finalText || last).trim());
    finish();
  };
  try {
    rec.start();
  } catch {
    onError?.("Couldn't start the microphone.");
    finish();
  }
  return () => {
    try {
      rec.stop();
    } catch {
      /* already stopped */
    }
  };
}

// ---------- speaking ----------
function pickVoice() {
  const voices = window.speechSynthesis.getVoices() || [];
  const en = voices.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  // A British male voice suits JARVIS; fall back to any English voice.
  return (
    en.find((v) => /en[-_]gb/i.test(v.lang) && /male|daniel|george|arthur|ryan|google uk english male/i.test(v.name) && !/female/i.test(v.name)) ||
    en.find((v) => /en[-_]gb/i.test(v.lang)) ||
    en.find((v) => /en[-_]in/i.test(v.lang)) ||
    en[0] ||
    null
  );
}
if (BROWSER_SPEAK) window.speechSynthesis.getVoices();

/** Say `text`. Resolves when it has finished speaking (or was stopped). */
export function speak(text) {
  if (!text) return Promise.resolve();
  const clean = text.replace(/[*_#`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 600);
  // Never wait forever: about how long it takes to say it, plus a margin.
  const guess = 2500 + clean.split(" ").length * 420;
  if (NATIVE_SPEAK) {
    return new Promise((resolve) => {
      const id = `s${Date.now()}`;
      let off = () => {};
      const t = setTimeout(() => (off(), resolve()), appVersionBelow("1.12.0") ? Math.min(guess, 9000) : guess + 4000);
      off = onAppMessage((m) => {
        if (m.type === "speak-done" && m.id === id) {
          clearTimeout(t);
          off();
          resolve();
        }
      });
      sendToApp("speak", { text: clean, lang: "en-GB", rate: 1, id });
    });
  }
  if (!BROWSER_SPEAK) return Promise.resolve();
  return new Promise((resolve) => {
  const t = setTimeout(resolve, guess + 4000);
  const end = () => (clearTimeout(t), resolve());
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.onend = end;
  u.onerror = end;
  const v = pickVoice();
  if (v) {
    u.voice = v;
    u.lang = v.lang;
  } else u.lang = "en-GB";
  u.rate = 1.02;
  u.pitch = 0.95;
  window.speechSynthesis.speak(u);
  });
}

/** Phone app 1.12+: LifeOS can be the phone's assistant (hold the power button). */
export const CAN_BE_ASSISTANT = IN_APP && Boolean(APP_VERSION) && !appVersionBelow("1.12.0");

export function stopSpeaking() {
  if (NATIVE_SPEAK) sendToApp("speak-stop");
  else if (BROWSER_SPEAK) window.speechSynthesis.cancel();
}
