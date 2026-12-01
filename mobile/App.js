// LifeOS for Android: the full LifeOS website (every domain) in an app.
// The site loads from Render, so every website update appears here without
// installing a new APK. Sign-in, data and the phone layout are the website's own.
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, AppState, BackHandler, Image, Linking, PermissionsAndroid, Pressable, StyleSheet, Text, Vibration, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import Constants from "expo-constants";
import * as Speech from "expo-speech";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { saveIncomingFile } from "./src/saveFile";
import { commitSync, healthStatus, openHealthSettings, readWeighIns } from "./src/health";
import { applyNotifications, onNotificationTap, permissionState, refreshNotifications } from "./src/notify";
import { FocusOverlay, focusSetup, focusStatus, startFocus } from "./src/FocusScreen";
import VoiceListen from "./modules/voice-listen";
import { readPrefs, writePrefs } from "./src/prefs";

const SITE = Constants.expoConfig?.extra?.webUrl || "https://lifeos-web-qjrj.onrender.com";
const hostOf = (url) => (String(url).match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i) || [])[1] || "";
const HOST = hostOf(SITE);
const API = Constants.expoConfig?.extra?.apiUrl || "https://lifeos-jvep.onrender.com";
const DARK = "#0b0b0d";

// The free server sleeps when idle; start waking it the moment the app opens.
const wakeServer = () => fetch(`${API}/health`, { cache: "no-store" }).catch(() => {});

// Runs inside the page: reports the colour at the top and bottom edges so the
// phone's status bar and navigation bar can match whatever page is showing.
const PROBE = `
(function () {
  if (window.__lifeosProbe) return; window.__lifeosProbe = true;
  document.documentElement.classList.add('in-app');
  function bgAt(y) {
    var el = document.elementFromPoint(window.innerWidth / 2, y);
    while (el) {
      var c = getComputedStyle(el).backgroundColor;
      if (c && c !== 'transparent' && !/rgba\\(.*,\\s*0\\)$/.test(c)) return c;
      el = el.parentElement;
    }
    return getComputedStyle(document.body).backgroundColor || 'rgb(255,255,255)';
  }
  var last = '';
  function report() {
    var msg = JSON.stringify({ top: bgAt(2), bottom: bgAt(window.innerHeight - 2) });
    if (msg !== last) { last = msg; window.ReactNativeWebView.postMessage(msg); }
  }
  setInterval(report, 400);
  report();
})();
true;
`;

function luminance(rgb) {
  const m = String(rgb).match(/\d+(\.\d+)?/g);
  if (!m) return 0;
  const [r, g, b] = m.map(Number);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Shell />
    </SafeAreaProvider>
  );
}

function Shell() {
  const insets = useSafeAreaInsets();
  const web = useRef(null);
  const canGoBack = useRef(false);
  const [bars, setBars] = useState({ top: DARK, bottom: DARK });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState(0);

  // Coming back to the app (e.g. after allowing accessibility) refreshes the website's Focus setup view.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (st) => st === "active" && pageReady.current && toWeb("focus-state", focusStatus()));
    return () => sub.remove();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(DARK).catch(() => {});
    wakeServer();
    const sub = AppState.addEventListener("change", (st) => st === "active" && wakeServer());
    return () => sub.remove();
  }, []);

  // The loading screen fades out as soon as the page has drawn ("ready"),
  // instead of waiting for every image and font to finish.
  const fade = useRef(new Animated.Value(1)).current;

  const hideLoading = useCallback(() => {
    Animated.timing(fade, { toValue: 0, duration: 180, useNativeDriver: true }).start(() => setLoading(false));
  }, [fade]);

  // ---- Talking to the website ----
  // Events go in as window "lifeos:native" CustomEvents.
  const toWeb = useCallback((type, detail = {}) => {
    const js = `window.dispatchEvent(new CustomEvent("lifeos:native",{detail:${JSON.stringify({ type, ...detail })}}));true;`;
    web.current?.injectJavaScript(js);
  }, []);

  // JARVIS voice input: the phone's speech recogniser, results passed to the page.
  useEffect(() => {
    const sub = VoiceListen?.addListener?.("onVoice", (e) => toWeb("voice", e));
    return () => sub?.remove?.();
  }, [toWeb]);
  const startListening = useCallback(
    async (lang) => {
      if (!VoiceListen) return toWeb("voice", { kind: "error", code: "unavailable" });
      try {
        const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
        if (res !== PermissionsAndroid.RESULTS.GRANTED) return toWeb("voice", { kind: "error", code: "permission" });
        Speech.stop();
        VoiceListen.start(typeof lang === "string" ? lang : "en-IN");
      } catch {
        toWeb("voice", { kind: "error", code: "unavailable" });
      }
    },
    [toWeb]
  );

  // JARVIS opened from outside (holding the power button when LifeOS is the
  // phone's assistant): lifeos://jarvis?listen=1 → open the chat, listening.
  const pendingJarvis = useRef(false);
  const openJarvis = useCallback(() => {
    if (pageReady.current) toWeb("jarvis", { listen: true });
    else pendingJarvis.current = true;
  }, [toWeb]);
  useEffect(() => {
    const isJarvis = (url) => typeof url === "string" && url.startsWith("lifeos://jarvis");
    Linking.getInitialURL()
      .then((url) => isJarvis(url) && openJarvis())
      .catch(() => {});
    const sub = Linking.addEventListener("url", ({ url }) => isJarvis(url) && openJarvis());
    return () => sub.remove();
  }, [openJarvis]);
  // Ask for the microphone once, so JARVIS can listen straight away later.
  const askMicOnce = useCallback(async () => {
    try {
      if (readPrefs().micAsked) return;
      writePrefs({ micAsked: true });
      if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO))) await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    } catch {
      /* not critical */
    }
  }, []);
  const assistantState = useCallback(() => {
    let isAssistant = false;
    try {
      isAssistant = Boolean(VoiceListen?.isAssistant?.());
    } catch {
      /* older build */
    }
    toWeb("assistant-state", { supported: Boolean(VoiceListen?.openAssistantSettings), isAssistant });
  }, [toWeb]);

  // Tapping a notification opens that page (once the site has loaded).
  const pageReady = useRef(false);
  const pendingPath = useRef(null);
  const openPath = useCallback((path) => {
    if (!path || typeof path !== "string" || !path.startsWith("/")) return;
    if (!pageReady.current) return void (pendingPath.current = path);
    toWeb("open", { path });
  }, [toWeb]);
  useEffect(() => onNotificationTap(openPath), [openPath]);
  // Keep the next two weeks of reminders scheduled whenever the app comes back.
  useEffect(() => {
    refreshNotifications().catch(() => {});
    const sub = AppState.addEventListener("change", (st) => st === "active" && refreshNotifications().catch(() => {}));
    return () => sub.remove();
  }, []);
  const pendingSync = useRef(null);
  const lastAuto = useRef(0);
  const syncHealth = useCallback(
    async (interactive) => {
      try {
        const res = await readWeighIns({ interactive });
        pendingSync.current = res.pending || null;
        const { pending, ...rest } = res;
        toWeb("health", rest);
      } catch (e) {
        toWeb("health", { status: "error", error: String(e?.message || e) });
      }
    },
    [toWeb]
  );
  // Quietly pick up new weigh-ins when the app opens or comes back (at most every 10 min).
  const autoSync = useCallback(async () => {
    if (Date.now() - lastAuto.current < 10 * 60 * 1000) return;
    lastAuto.current = Date.now();
    const st = await healthStatus();
    if (st.status === "connected") syncHealth(false);
  }, [syncHealth]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => s === "active" && autoSync());
    return () => sub.remove();
  }, [autoSync]);

  // Android back button goes back inside LifeOS before leaving the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack.current && web.current) {
        web.current.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, []);

  // Links to other sites (YouTube tutorials, Google Calendar, news) open in
  // the phone's browser / apps instead of replacing LifeOS.
  const openOutside = useCallback((url) => {
    if (!url || url.startsWith("blob:") || url.startsWith("about:")) return;
    Linking.openURL(url).catch(() => {});
  }, []);
  const shouldLoad = useCallback(
    (req) => {
      const url = req.url || "";
      if (url.startsWith("about:") || url.startsWith("blob:")) return true;
      // data: pages could pretend to be LifeOS — only allow them inside frames.
      if (url.startsWith("data:")) return req.isTopFrame === false;
      if (!/^https?:/i.test(url)) {
        openOutside(url); // tel:, mailto:, intent: …
        return false;
      }
      if (hostOf(url) === HOST) return true;
      if (req.isTopFrame === false) return true; // embedded frames (e.g. videos) stay in the page
      openOutside(url);
      return false;
    },
    [openOutside]
  );

  const retry = () => {
    fade.setValue(1);
    pageReady.current = false;
    setFailed(false);
    setLoading(true);
    setKey((k) => k + 1);
  };

  const topLight = luminance(bars.top) > 0.6;

  return (
    <View style={[s.root, { backgroundColor: bars.top }]}>
      <StatusBar style={topLight ? "dark" : "light"} />
      <View style={{ height: insets.top, backgroundColor: bars.top }} />
      <View style={{ flex: 1 }}>
        {!failed && (
          <WebView
            key={key}
            ref={web}
            source={{ uri: SITE }}
            style={{ flex: 1, backgroundColor: DARK }}
            containerStyle={{ backgroundColor: DARK }}
            originWhitelist={["https://*", "http://*", "about:*", "blob:*", "data:*"]}
            javaScriptEnabled
            domStorageEnabled // keeps you signed in (the site stores its login in localStorage)
            cacheEnabled
            allowsBackForwardNavigationGestures
            mediaPlaybackRequiresUserAction={false}
            allowsInlineMediaPlayback
            mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
            textZoom={100}
            overScrollMode="never"
            setSupportMultipleWindows
            applicationNameForUserAgent={`LifeOSApp/${Constants.expoConfig?.version || "1.0"}`}
            injectedJavaScript={PROBE}
            onShouldStartLoadWithRequest={shouldLoad}
            onOpenWindow={(e) => {
              const url = e.nativeEvent.targetUrl;
              if (hostOf(url) === HOST) return web.current?.injectJavaScript(`location.href=${JSON.stringify(url)};true;`);
              openOutside(url);
            }}
            onNavigationStateChange={(nav) => {
              canGoBack.current = nav.canGoBack;
            }}
            onLoadEnd={() => {
              hideLoading();
              setTimeout(autoSync, 1500);
            }}
            onError={() => setFailed(true)}
            onRenderProcessGone={() => retry()}
            onMessage={(e) => {
              // Only listen to the LifeOS site itself (not other pages or embedded videos).
              if (hostOf(e.nativeEvent.url) !== HOST) return;
              try {
                const m = JSON.parse(e.nativeEvent.data);
                if (!m || typeof m !== "object") return;
                if (m.type === "ready") {
                  hideLoading();
                  pageReady.current = true;
                  if (pendingPath.current) {
                    toWeb("open", { path: pendingPath.current });
                    pendingPath.current = null;
                  }
                  if (pendingJarvis.current) {
                    pendingJarvis.current = false;
                    setTimeout(() => toWeb("jarvis", { listen: true }), 400);
                  } else setTimeout(askMicOnce, 2500);
                }
                else if (m.type === "notify-config" || m.type === "notify-status") {
                  applyNotifications(m.type === "notify-config" ? { config: m.config || null, askPermission: Boolean(m.ask) } : { status: m.status || null })
                    .then((r) => toWeb("notify-state", r))
                    .catch((e) => toWeb("notify-state", { error: String(e?.message || e) }));
                }
                else if (m.type === "notify-permission") permissionState().then((permission) => toWeb("notify-state", { permission })).catch(() => {});
                else if (m.type === "app-settings") Linking.openSettings().catch(() => {});
                else if (m.type === "speak" && typeof m.text === "string") {
                  // Mind: spoken guidance (the WebView itself can't speak).
                  const done = () => m.id && toWeb("speak-done", { id: m.id });
                  Speech.stop();
                  Speech.speak(m.text.slice(0, 600), { language: typeof m.lang === "string" ? m.lang : "en-IN", rate: Math.min(1.2, Math.max(0.5, Number(m.rate) || 0.9)), pitch: 0.95, onDone: done, onStopped: done, onError: done });
                }
                else if (m.type === "speak-stop") Speech.stop();
                else if (m.type === "listen-start") startListening(m.lang);
                else if (m.type === "listen-stop") VoiceListen?.stop();
                else if (m.type === "assistant-status") assistantState();
                else if (m.type === "assistant-settings") {
                  try {
                    VoiceListen?.openAssistantSettings?.();
                  } catch {
                    Linking.openSettings().catch(() => {});
                  }
                }
                else if (m.type === "keep-awake") {
                  if (m.on) activateKeepAwakeAsync("mind").catch(() => {});
                  else deactivateKeepAwake("mind").catch?.(() => {});
                }
                else if (m.type === "haptic") Vibration.vibrate(m.style === "heavy" ? 18 : 8);
                else if (m.type === "save-file") saveIncomingFile(m);
                else if (m.type === "health-status") healthStatus().then((st) => toWeb("health-status", st));
                else if (m.type === "health-connect") syncHealth(true);
                else if (m.type === "health-sync") syncHealth(false);
                else if (m.type === "health-settings") openHealthSettings();
                else if (m.type === "health-saved") {
                  commitSync(pendingSync.current);
                  pendingSync.current = null;
                }
                // Focus mode: setup, status and starting a session the website created.
                else if (m.type === "focus-status") toWeb("focus-state", focusStatus());
                else if (m.type === "focus-setup" && typeof m.what === "string") focusSetup(m.what);
                else if (m.type === "focus-start" && m.id && m.ticket && Number(m.endsAt) > Date.now()) toWeb("focus-state", startFocus(m, API));
                else if (m.top && m.bottom) setBars({ top: m.top, bottom: m.bottom });
              } catch {
                /* ignore */
              }
            }}
          />
        )}
        {loading && !failed && (
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.center, { backgroundColor: DARK, opacity: fade }]}>
            <Logo />
            <ActivityIndicator color="#ff7a1a" style={{ marginTop: 22 }} />
          </Animated.View>
        )}
        <FocusOverlay onChange={(st, how) => toWeb("focus-state", { ...st, ended: how })} />
        {failed && (
          <View style={[StyleSheet.absoluteFill, s.center, { backgroundColor: DARK, padding: 28 }]}>
            <Logo />
            <Text style={s.title}>Can't reach LifeOS</Text>
            <Text style={s.body}>Check your internet connection and try again.</Text>
            <Pressable onPress={retry} style={({ pressed }) => [s.btn, pressed && { opacity: 0.8 }]}>
              <Text style={s.btnText}>Try again</Text>
            </Pressable>
          </View>
        )}
      </View>
      <View style={{ height: insets.bottom, backgroundColor: bars.bottom }} />
    </View>
  );
}

// Same mark as the app icon and the website's favicon.
function Logo() {
  return <Image source={require("./assets/splash-icon.png")} style={s.logo} />;
}

const s = StyleSheet.create({
  root: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  logo: { width: 76, height: 76 },
  title: { color: "#f4f4f5", fontSize: 20, fontWeight: "800", marginTop: 22 },
  body: { color: "#9b9ba5", fontSize: 14, marginTop: 6, textAlign: "center" },
  btn: { marginTop: 22, backgroundColor: "#ff7a1a", borderRadius: 16, paddingVertical: 13, paddingHorizontal: 28 },
  btnText: { color: "#fff", fontWeight: "800", fontSize: 15 },
});
