// background.js
const PRIMARY_HOST = "https://api.instroom.io";
const FALLBACK_HOST = "https://apiinstroom-production.up.railway.app";
const API_HOSTS = [PRIMARY_HOST, FALLBACK_HOST];
const MAX_USAGE = 1000;

// --- IMAGE HEADER RULE ---
// Instagram/TikTok CDNs send Cross-Origin-Resource-Policy, which blocks the
// profile picture from loading inside the extension's sidebar iframe. Strip
// that header ONLY for image requests made by this extension's own pages, so
// the protection stays in place for every other site the user visits.
const CORP_RULE_ID = 1;
chrome.declarativeNetRequest.updateDynamicRules({
  removeRuleIds: [1, 2, 3],
  addRules: [
    {
      id: CORP_RULE_ID,
      priority: 1,
      action: {
        type: "modifyHeaders",
        responseHeaders: [{ header: "Cross-Origin-Resource-Policy", operation: "remove" }],
      },
      condition: {
        initiatorDomains: [chrome.runtime.id],
        requestDomains: [
          "fbcdn.net",
          "cdninstagram.com",
          "tiktokcdn.com",
          "tiktokcdn-eu.com",
          "tiktokcdn-us.com",
          "tiktokv.com",
        ],
        resourceTypes: ["image"],
      },
    },
  ],
}).catch((err) => console.error("Failed to register image header rule:", err));

// Listen for URL updates to handle navigation
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    chrome.tabs.sendMessage(tabId, { message: "url_changed", url: changeInfo.url }, () => {
      chrome.runtime.lastError;
    });
  }
});

// Handle extension icon click to toggle the sidebar
chrome.action.onClicked.addListener((tab) => {
  if (tab.id) {
    chrome.tabs.sendMessage(tab.id, { message: "toggle_sidebar" }, () => {
      chrome.runtime.lastError;
    });
  }
});

// --- CREDITS ---
// NOTE: this counter lives in chrome.storage.local and can be reset by the
// user. If the limit matters, the API must enforce it server-side too.

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

async function getUsage() {
  const result = await chrome.storage.local.get(["usageCount", "lastReset"]);
  const month = currentMonth();
  if (result.lastReset !== month) {
    await chrome.storage.local.set({ usageCount: 0, lastReset: month });
    return 0;
  }
  return result.usageCount || 0;
}

async function setUsage(usageCount) {
  await chrome.storage.local.set({ usageCount, lastReset: currentMonth() });
}

function sendToTab(tabId, msg) {
  chrome.tabs.sendMessage(tabId, msg, () => {
    chrome.runtime.lastError;
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.message !== "profile_url") return;
  const tabId = sender.tab && sender.tab.id;
  if (!tabId) return;

  handleProfileRequest(request, tabId)
    .then(sendResponse)
    .catch((err) => {
      console.error("Profile request failed:", err);
      sendResponse({ error: "Internal error" });
    });
  return true;
});

async function handleProfileRequest(request, tabId) {
  const isTikTok = String(request.url || "").includes("tiktok.com");
  const username = request.username || extractUsernameFromUrl(request.url || "");
  const errorMessage = isTikTok ? "tiktok_data_error" : "instagram_data_error";

  // Validate before spending a credit.
  if (!username) {
    sendToTab(tabId, { message: errorMessage, error: "Invalid profile URL." });
    return { error: "Invalid profile URL" };
  }

  const usageCount = await getUsage();
  if (usageCount >= MAX_USAGE) {
    sendToTab(tabId, {
      message: "usage_limit_reached",
      error: "You have reached your monthly usage limit.",
      remaining: 0,
    });
    return { error: "Usage limit reached" };
  }

  // Reserve the credit up front so parallel requests can't overspend.
  await setUsage(usageCount + 1);
  sendToTab(tabId, { message: "remaining_credits", remaining: MAX_USAGE - usageCount - 1 });

  const ok = isTikTok
    ? await fetchTikTokData(username, tabId)
    : await fetchInstagramData(username, request.profilePicUrl, tabId);

  if (!ok) {
    // Refund the credit when the lookup failed.
    const latest = await getUsage();
    const refunded = Math.max(0, latest - 1);
    await setUsage(refunded);
    sendToTab(tabId, { message: "remaining_credits", remaining: MAX_USAGE - refunded });
  }
  return { success: ok };
}

function extractUsernameFromUrl(profileUrl) {
  const parts = profileUrl.split("/");
  if (profileUrl.includes("tiktok.com") && parts.length >= 4) {
    const segment = parts[3].trim();
    return segment.startsWith("@") ? segment.substring(1) || null : null;
  }
  if (parts.length >= 4) {
    return parts[3].trim() || null;
  }
  return null;
}

// Turn API values like 12345, "12,345", "15.2K", "1.2M" into a number.
function parseCount(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const match = value.replace(/[,\s]/g, "").match(/^(\d+(?:\.\d+)?)([KMB])?$/i);
  if (!match) return null;
  const multipliers = { K: 1e3, M: 1e6, B: 1e9 };
  const n = parseFloat(match[1]) * (match[2] ? multipliers[match[2].toUpperCase()] : 1);
  return Math.round(n);
}

// Keep real zeros; only fall back when the value is missing.
function orNA(value) {
  return value === undefined || value === null || value === "" ? "N/A" : value;
}

async function fetchWithTimeout(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Try the primary API host first; on network/connection failure or 5xx, fall
// back to the Railway host so the extension keeps working when the custom
// domain is down.
async function fetchApiWithFallback(path, timeoutMs = 10000) {
  let lastError;
  for (let i = 0; i < API_HOSTS.length; i++) {
    const host = API_HOSTS[i];
    const url = `${host}${path}`;
    try {
      const response = await fetchWithTimeout(url, timeoutMs);
      if (response.ok) return response;
      if (response.status >= 500 && i < API_HOSTS.length - 1) {
        lastError = new Error(`Status ${response.status} from ${host}`);
        console.warn(`Primary host ${host} returned ${response.status}, trying fallback.`);
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      console.warn(`Request to ${host} failed (${err && err.message}); trying next host.`);
    }
  }
  throw lastError || new Error("All API hosts failed");
}

// --- INSTAGRAM ---

async function fetchInstagramData(username, directProfilePicUrl, tabId) {
  try {
    const response = await fetchApiWithFallback(`/v2/${encodeURIComponent(username)}/instagram`);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const result = await response.json();

    sendToTab(tabId, {
      message: "instagram_data",
      requestedUsername: username,
      data: {
        username: result.username || username,
        email: result.email || "email not available",
        followers_count: parseCount(result.followers),
        location: result.location || "N/A",
        profilePicUrl: directProfilePicUrl || result.photo || null,
        engagement_rate: orNA(result.engagement_rate),
        avg_likes: orNA(result.avg_likes),
        avg_comments: orNA(result.avg_comments),
        avg_video_views: orNA(result.avg_video_views),
      },
    });
    await rememberProfile(tabId, {
      platform: "instagram",
      handle: result.username || username,
      email: result.email,
      location: result.location,
      profile_image_url: directProfilePicUrl || result.photo,
      follower_count: parseCount(result.followers),
      engagement_rate: parseRate(result.engagement_rate),
      avg_likes: parseCount(result.avg_likes),
      avg_comments: parseCount(result.avg_comments),
      avg_views: parseCount(result.avg_video_views),
    });
    return true;
  } catch (error) {
    console.error("Error fetching Instagram data:", error);
    sendToTab(tabId, {
      message: "instagram_data_error",
      requestedUsername: username,
      error: "Failed to fetch Instagram data. Your credit was not used.",
    });
    return false;
  }
}

// --- TIKTOK ---

async function fetchTikTokData(username, tabId) {
  try {
    const response = await fetchApiWithFallback(`/${encodeURIComponent(username)}/tiktok`);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const result = await response.json();

    sendToTab(tabId, {
      message: "tiktok_data",
      requestedUsername: username,
      data: {
        username: (result.username || username).replace(/^@/, ""),
        email: result.email || "email not available",
        followers_count: parseCount(result.followers),
        location: result.country || "N/A",
        profilePicUrl: result.avatar || null,
        engagement_rate: orNA(result.engagement_rate),
        avg_likes: orNA(result.avg_hearts),
        avg_comments: orNA(result.avg_comments),
        avg_video_views: orNA(result.avg_views),
      },
    });
    await rememberProfile(tabId, {
      platform: "tiktok",
      handle: (result.username || username).replace(/^@/, ""),
      email: result.email,
      location: result.country,
      profile_image_url: result.avatar,
      follower_count: parseCount(result.followers),
      engagement_rate: parseRate(result.engagement_rate),
      avg_likes: parseCount(result.avg_hearts),
      avg_comments: parseCount(result.avg_comments),
      avg_views: parseCount(result.avg_views),
    });
    return true;
  } catch (error) {
    console.error("Error fetching TikTok data:", error);
    sendToTab(tabId, {
      message: "tiktok_data_error",
      requestedUsername: username,
      error: "Failed to fetch TikTok data. Your credit was not used.",
    });
    return false;
  }
}

// --- LAST ANALYZED PROFILE (per tab) ---
// "Add to list" sends the profile Analyze already fetched, so adding never
// spends a second credit. Kept in session storage (cleared when Chrome
// closes) because the service worker can be stopped between the two clicks.

// "2.57%", "2.57" or 2.57 → 2.57 (stored as a percentage, like the app).
function parseRate(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const m = value.replace(/[\s,]/g, "").match(/^(\d+(?:\.\d+)?)%?$/);
  return m ? parseFloat(m[1]) : null;
}

function cleanText(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v && v !== "N/A" ? v : null;
}

function cleanEmail(value) {
  const v = cleanText(value);
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

async function rememberProfile(tabId, p) {
  await chrome.storage.session.set({
    [`profile_${tabId}`]: {
      platform: p.platform,
      handle: String(p.handle || "").replace(/^@/, "").toLowerCase(),
      email: cleanEmail(p.email),
      location: cleanText(p.location),
      profile_image_url: cleanText(p.profile_image_url),
      follower_count: p.follower_count,
      engagement_rate: p.engagement_rate,
      avg_likes: p.avg_likes,
      avg_comments: p.avg_comments,
      avg_views: p.avg_views,
      saved_at: Date.now(),
    },
  });
}

// The cached profile for this tab, only if it is the one the sidebar shows.
async function getRememberedProfile(tabId, expectedHandle) {
  const key = `profile_${tabId}`;
  const { [key]: profile } = await chrome.storage.session.get(key);
  if (!profile) return null;
  const want = String(expectedHandle || "").replace(/^@/, "").toLowerCase();
  return want && profile.handle === want ? profile : null;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`profile_${tabId}`).catch(() => {});
});

// --- INSTROOM APP CONNECTION ---
// The extension signs in to the Instroom app with its own bearer token, minted
// on <app>/extension/connect while the user is signed in there and handed over
// through externally_connectable (see manifest.json). The token identifies the
// PERSON; which workspace they may add to is checked by the app on every call.

// Origins allowed to hand us a token. Must match manifest
// externally_connectable.matches and host_permissions.
const APP_ORIGINS = ["https://instroom.io", "https://staging-instroom.vercel.app", "http://localhost:3000"];
// Where "Connect" sends the user. Staging while the feature is being tested;
// switch to "https://instroom.io" (and drop staging/localhost above and in
// manifest.json) before publishing to the Chrome Web Store.
const DEFAULT_APP_ORIGIN = "https://staging-instroom.vercel.app";
const AUTH_KEY = "instroomAuth";

async function getAuth() {
  const { [AUTH_KEY]: auth } = await chrome.storage.local.get(AUTH_KEY);
  if (!auth || !auth.token) return null;
  if (auth.expires_at && new Date(auth.expires_at).getTime() <= Date.now()) {
    await chrome.storage.local.remove(AUTH_KEY);
    return null;
  }
  return auth;
}

function appOrigin(auth) {
  return auth && APP_ORIGINS.includes(auth.app_origin) ? auth.app_origin : DEFAULT_APP_ORIGIN;
}

// Call the Instroom app as the connected user. A 401 means the token was
// revoked or expired: forget it so the sidebar shows "Connect" again.
async function appFetch(path, options = {}) {
  const auth = await getAuth();
  if (!auth) return { ok: false, status: 401, data: { code: "extension_unauthorized" } };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${appOrigin(auth)}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${auth.token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) await chrome.storage.local.remove(AUTH_KEY);
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: { error: "Couldn't reach Instroom. Check your connection." } };
  } finally {
    clearTimeout(timer);
  }
}

// Token hand-off from <app>/extension/connect.
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  // sender.origin is set by Chrome and can't be forged by the page.
  if (!APP_ORIGINS.includes(sender.origin)) return;
  if (!request || request.type !== "instroom_connect") return;
  if (typeof request.token !== "string" || !request.token.startsWith("inst_ext_")) {
    sendResponse({ ok: false });
    return;
  }

  chrome.storage.local
    .set({
      [AUTH_KEY]: {
        token: request.token,
        expires_at: request.expires_at || null,
        user: request.user || null,
        app_origin: sender.origin,
        connected_at: new Date().toISOString(),
      },
    })
    .then(() => sendResponse({ ok: true }))
    .catch(() => sendResponse({ ok: false }));
  return true;
});

// Sidebar → background requests about the app connection.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request.message !== "string") return;

  switch (request.message) {
    case "instroom_check_status":
    case "instroom_add_to_list": {
      const tabId = sender.tab && sender.tab.id;
      handleListRequest(request, tabId).then(sendResponse);
      return true;
    }

    case "instroom_get_connection":
      getAuth().then((auth) =>
        sendResponse({
          connected: !!auth,
          user: auth ? auth.user : null,
          app_origin: auth ? appOrigin(auth) : DEFAULT_APP_ORIGIN,
        })
      );
      return true;

    case "instroom_connect":
      // Dev builds can point at localhost by passing app_origin explicitly.
      chrome.tabs.create({
        url: `${APP_ORIGINS.includes(request.app_origin) ? request.app_origin : DEFAULT_APP_ORIGIN}/extension/connect`,
      });
      sendResponse({ ok: true });
      return;

    case "instroom_disconnect":
      // Revoke server-side first (best effort), then forget locally either way.
      appFetch("/api/extension/me", { method: "DELETE" })
        .catch(() => {})
        .finally(() => chrome.storage.local.remove(AUTH_KEY).then(() => sendResponse({ ok: true })));
      return true;

    case "instroom_get_workspaces":
      appFetch("/api/extension/me").then(sendResponse);
      return true;
  }
});

// Status check / add for the profile shown in this tab's sidebar.
async function handleListRequest(request, tabId) {
  if (!tabId) return { ok: false, status: 0, data: { error: "Open the sidebar on a profile first." } };
  if (typeof request.brandId !== "string" || !request.brandId) {
    return { ok: false, status: 0, data: { error: "Choose a workspace first." } };
  }
  const profile = await getRememberedProfile(tabId, request.handle);
  if (!profile) {
    return { ok: false, status: 0, data: { code: "not_analyzed", error: "Analyze this profile first." } };
  }

  if (request.message === "instroom_check_status") {
    const q = new URLSearchParams({ brandId: request.brandId, handle: profile.handle, platform: profile.platform });
    return appFetch(`/api/extension/influencers/status?${q}`);
  }

  const { saved_at, ...fields } = profile;
  return appFetch("/api/extension/influencers", {
    method: "POST",
    body: JSON.stringify({ brandId: request.brandId, ...fields }),
  });
}
