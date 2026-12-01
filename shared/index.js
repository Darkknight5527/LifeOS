// Shared constants and helpers used by both the web app and (later) the mobile app.

export const PHYSICAL_CONCERN_TAGS = [
  "Acne",
  "Dryness",
  "Oiliness",
  "Redness",
  "Dark circles",
  "Sensitivity",
];

export const GOAL_CATEGORIES = ["all", "career", "personal", "health", "financial"];

export const PROJECT_CATEGORIES = ["work", "side", "personal"];

export const LEARNING_CATEGORIES = ["course", "self-directed", "reading"];

export const GROOMING_TASKS = [
  "Facial hair trimming",
  "Underarm hair",
  "Pubic hair",
  "Nails trimming",
];

/**
 * Creates a small fetch-based API client bound to a base URL and a
 * token getter. Used identically from the web app and (later) the
 * React Native app.
 *
 * @param {string} baseUrl e.g. "https://lifeos-api.onrender.com/api"
 * @param {() => string | null} getToken
 */
export function createApiClient(baseUrl, getToken, { onUnauthorized } = {}) {
  async function request(path, options = {}) {
    const token = getToken();
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    if (!res.ok) {
      // A rejected token (expired, or "sign out everywhere") logs this device out.
      if (res.status === 401 && token && !path.startsWith("/auth/login") && !path.startsWith("/auth/register")) onUnauthorized?.();
      let message = `Request failed: ${res.status}`;
      let data = null;
      try {
        data = await res.json();
        message = data.error || message;
      } catch {
        // ignore parse errors
      }
      const err = new Error(message);
      err.status = res.status; // e.g. 423 = journal locked
      err.data = data;
      throw err;
    }

    if (res.status === 204) return null;
    return res.json();
  }

  return {
    login: (email, password) => request("/auth/login", { method: "POST", body: { email, password } }),
    // Sign up with an invite code from the owner.
    register: ({ email, password, name, code }) => request("/auth/register", { method: "POST", body: { email, password, name, code } }),
    me: () => request("/auth/me"),
    updateMe: (data) => request("/auth/me", { method: "PATCH", body: data }),
    changePassword: (current, password) => request("/auth/password", { method: "POST", body: { current, password } }),

    // Owner only: friends and invites
    adminUsers: () => request("/admin/users"),
    adminInvites: () => request("/admin/invites"),
    adminCreateInvite: (note) => request("/admin/invites", { method: "POST", body: { note } }),
    adminDeleteInvite: (id) => request(`/admin/invites/${id}`, { method: "DELETE" }),
    adminResetPassword: (id) => request(`/admin/users/${id}/reset-password`, { method: "POST" }),
    adminRemoveUser: (id, confirm) => request(`/admin/users/${id}`, { method: "DELETE", body: { confirm } }),

    list: (collection) => request(`/${collection}`),
    get: (collection, id) => request(`/${collection}/${id}`),
    create: (collection, data) => request(`/${collection}`, { method: "POST", body: data }),
    bulkCreate: (collection, items) => request(`/${collection}/bulk`, { method: "POST", body: { items } }),
    update: (collection, id, data) => request(`/${collection}/${id}`, { method: "PATCH", body: data }),
    remove: (collection, id) => request(`/${collection}/${id}`, { method: "DELETE" }),

    // Finances: whole-section backup / restore / reset
    financeBackup: () => request("/finance/backup"),
    financeRestore: (backup, password) => request("/finance/restore", { method: "POST", body: { backup, password } }),
    financeReset: (password) => request("/finance/reset", { method: "POST", body: { password } }),
    financeSnapshots: () => request("/finance/snapshots"),
    financeRestoreSnapshot: (id, password) => request(`/finance/snapshots/${id}/restore`, { method: "POST", body: { password } }),

    // Session
    refreshToken: () => request("/auth/refresh", { method: "POST" }),
    logoutAll: () => request("/auth/logout-all", { method: "POST" }),

    // Morning Paper
    paperCalendar: ({ from, to, days }) =>
      request(`/paper/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&days=${days.join(",")}`),
    paperNews: () => request("/paper/news"),

    // JARVIS
    jarvis: (body) => request("/jarvis/chat", { method: "POST", body }),
    jarvisUndo: (id) => request(`/jarvis/undo/${id}`, { method: "POST" }),

    // Journal (PIN-locked): the key comes from journalUnlock / journalSetPin
    journalLock: () => request("/journal/lock"),
    journalSetPin: (pin) => request("/journal/pin", { method: "POST", body: { pin } }),
    journalUnlock: (pin) => request("/journal/unlock", { method: "POST", body: { pin } }),
    journalChangePin: (body) => request("/journal/pin/change", { method: "POST", body }),
    journal: {
      list: (key) => request("/journal-entries", { headers: { "X-Journal-Key": key } }),
      create: (key, data) => request("/journal-entries", { method: "POST", body: data, headers: { "X-Journal-Key": key } }),
      update: (key, id, data) => request(`/journal-entries/${id}`, { method: "PATCH", body: data, headers: { "X-Journal-Key": key } }),
      remove: (key, id) => request(`/journal-entries/${id}`, { method: "DELETE", headers: { "X-Journal-Key": key } }),
    },

    // AI skin checks (three face photos per day)
    skinScans: () => request("/skin-scans"),
    skinScanAllowance: () => request("/skin-scans/allowance"),
    createSkinScan: (date, photos) => request("/skin-scans", { method: "POST", body: { date, photos } }),
    reanalyzeSkinScan: (id) => request(`/skin-scans/${id}/analyze`, { method: "POST" }),
    deleteSkinScan: (id) => request(`/skin-scans/${id}`, { method: "DELETE" }),
    // Raw photo download (returns the fetch Response; turn it into a blob URL).
    skinPhoto: (id, angle) => {
      const token = getToken();
      return fetch(`${baseUrl}/skin-scans/${id}/photo/${angle}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    },

    // AI meal photo estimates (the photo isn't stored)
    mealScanAllowance: () => request("/meal-scans/allowance"),
    // body: { photos: [base64 ×1–3], hint, reference, plateCm, katoriMl, answers }
    mealScan: (body) => request("/meal-scans", { method: "POST", body }),

    // Focus mode (phone lock): history, and start a session the phone then enforces
    focusSessions: () => request("/focus"),
    focusStart: (minutes) => request("/focus", { method: "POST", body: { minutes } }),

    // Tech & Learning: public GitHub activity for your saved username
    techGithub: (fresh = false) => request(`/tech/github${fresh ? "?fresh=1" : ""}`),

    // Body progress photos (private; never sent to AI)
    progressPhotos: () => request("/progress-photos"),
    saveProgressPhoto: (date, pose, data) => request("/progress-photos", { method: "POST", body: { date, pose, data } }),
    deleteProgressPhoto: (id) => request(`/progress-photos/${id}`, { method: "DELETE" }),
    progressPhotoImage: (id) => {
      const token = getToken();
      return fetch(`${baseUrl}/progress-photos/${id}/image`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    },

    // Reference books (private PDFs)
    books: () => request("/books"),
    deleteBook: (key) => request(`/books/${encodeURIComponent(key)}`, { method: "DELETE" }),
    // Raw download — returns the fetch Response so the caller can stream/cache it.
    // A 10-minute private link the phone's browser can download from directly.
    bookDownloadUrl: async (key) => baseUrl + (await request(`/books/${encodeURIComponent(key)}/link`, { method: "POST" })).path,
    bookFile: (key) => {
      const token = getToken();
      return fetch(`${baseUrl}/books/${encodeURIComponent(key)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    },
    // Upload with progress (XHR, since fetch has no upload progress).
    uploadBook: (key, file, onProgress) =>
      new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", `${baseUrl}/books/${encodeURIComponent(key)}`);
        const token = getToken();
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.setRequestHeader("Content-Type", "application/pdf");
        xhr.setRequestHeader("X-File-Name", file.name.replace(/[^\x20-\x7e]/g, "_"));
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
        xhr.onload = () => {
          let data = null;
          try {
            data = JSON.parse(xhr.responseText);
          } catch {
            /* ignore */
          }
          xhr.status < 300 ? resolve(data) : reject(new Error(data?.error || `Upload failed: ${xhr.status}`));
        };
        xhr.onerror = () => reject(new Error("Upload failed — check your connection"));
        xhr.send(file);
      }),
  };
}
