// instroom.js
// The sidebar is only embedded by the content script on these sites.
const ALLOWED_PARENT_ORIGINS = ["https://www.instagram.com", "https://www.tiktok.com"];

document.addEventListener("DOMContentLoaded", () => {
  const loadingDiv = document.getElementById("loading");
  const errorDiv = document.getElementById("error");
  const limitMessageDiv = document.getElementById("limit-message");
  const profileDataDiv = document.getElementById("profile-data");
  const initialStateDiv = document.getElementById("initial-state");
  const usernameSpan = document.getElementById("username");
  const emailSpan = document.getElementById("email");
  const followersSpan = document.getElementById("followers");
  const locationSpan = document.getElementById("country");
  const engagementRateSpan = document.getElementById("engagement-rate");
  const averageLikesSpan = document.getElementById("average-likes");
  const averageCommentsSpan = document.getElementById("average-comments");
  const averageReelPlaysSpan = document.getElementById("average-reel-plays");
  const remainingCreditsSpan = document.getElementById("remaining-credits");
  const totalCreditsSpan = document.getElementById("total-credits");
  const creditsSeparator = document.getElementById("credits-separator");
  const creditsAction = document.getElementById("credits-action");
  const limitText = document.getElementById("limit-text");
  let creditsActionPath = null;
  const profilePicImg = document.getElementById("profile-pic");
  const fetchDataBtn = document.getElementById("fetch-data-btn");

  profilePicImg.onerror = () => { profilePicImg.src = "images/instroomLogo.png"; };

  function formatNumber(num) {
    if (typeof num !== 'number' || isNaN(num)) return "N/A";
    if (num < 1000) return num.toString();
    if (num < 1000000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    if (num < 1000000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    return (num / 1000000000).toFixed(1).replace(/\.0$/, '') + 'B';
  }

  // Keep real zeros; only fall back when the value is missing.
  function orNA(value) {
    return value === undefined || value === null || value === "" ? "N/A" : String(value);
  }

  // The server counts credits; this only shows its answer.
  function renderCredits(credits) {
    const unlimited = !!credits && credits.limit === null;
    remainingCreditsSpan.textContent = !credits ? "–" : unlimited ? "Unlimited" : credits.remaining;
    totalCreditsSpan.textContent = credits && !unlimited ? credits.limit : "";
    creditsSeparator.style.display = credits && !unlimited ? "" : "none";
    const action = credits && credits.action;
    creditsActionPath = action ? action.path : null;
    creditsAction.textContent = action ? action.label : "";
    creditsAction.style.display = action ? "block" : "none";
  }

  function loadCredits() {
    chrome.runtime.sendMessage({ message: "instroom_get_credits" }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      renderCredits(res.ok && res.data ? res.data.credits : null);
    });
  }

  creditsAction.addEventListener("click", () => {
    if (!creditsActionPath) return;
    chrome.runtime.sendMessage({ message: "instroom_open_app", path: creditsActionPath }, () => { chrome.runtime.lastError; });
  });

  // Show exactly one of the main panels.
  function showState(state) {
    initialStateDiv.style.display = state === "initial" || state === "error" ? "block" : "none";
    loadingDiv.style.display = state === "loading" ? "block" : "none";
    profileDataDiv.style.display = state === "data" ? "block" : "none";
    limitMessageDiv.style.display = state === "limit" ? "block" : "none";
    if (state !== "error" && state !== "limit") errorDiv.style.display = "none";
    if (typeof onProfileStateChange === "function") onProfileStateChange(state === "data");
  }

  // Minimize / restore popup
  const minimizeBtn = document.getElementById("minimize-btn");
  const popupContainer = document.querySelector(".popup-container");

  function sendResize() {
    const isMinimized = popupContainer && popupContainer.classList.contains("minimized");
    // Measure the exact rendered popup width; keep 340 when expanded to avoid feedback loops
    // NOTE: window.innerWidth inside an iframe = iframe width, so always use 340 for expanded
    const w = isMinimized
      ? Math.ceil(popupContainer.getBoundingClientRect().width)
      : 340;
    window.parent.postMessage({
      type: "resize_sidebar",
      height: document.body.scrollHeight,
      width: w
    }, "*");
  }

  function applyMinimizedState(minimized) {
    if (!popupContainer || !minimizeBtn) return;
    popupContainer.classList.toggle("minimized", minimized);
    minimizeBtn.title = minimized ? "Restore" : "Minimize";
    // rAF ensures CSS has been applied before we measure the popup width
    requestAnimationFrame(() => sendResize());
    try { localStorage.setItem("instroom_minimized", minimized ? "1" : "0"); } catch (e) {}
  }

  if (minimizeBtn && popupContainer) {
    let initialMin = false;
    try { initialMin = localStorage.getItem("instroom_minimized") === "1"; } catch (e) {}
    applyMinimizedState(initialMin);
    minimizeBtn.addEventListener("click", () => {
      applyMinimizedState(!popupContainer.classList.contains("minimized"));
    });
  }

  // Instagram and TikTok data arrive in the same shape.
  function displayProfileData(data) {
    usernameSpan.textContent = data.username || "N/A";
    emailSpan.textContent = data.email || "N/A";
    locationSpan.textContent = data.location || "N/A";
    profilePicImg.src = data.profilePicUrl || "images/instroomLogo.png";
    followersSpan.textContent = formatNumber(data.followers_count);
    engagementRateSpan.textContent = orNA(data.engagement_rate);
    averageLikesSpan.textContent = orNA(data.avg_likes);
    averageCommentsSpan.textContent = orNA(data.avg_comments);
    averageReelPlaysSpan.textContent = orNA(data.avg_video_views);
  }

  function displayError(message) {
    errorDiv.textContent = message;
    errorDiv.style.display = "block";
  }

  window.addEventListener("message", (event) => {
    // Only accept messages relayed by our content script in the parent page.
    if (event.source !== window.parent || !ALLOWED_PARENT_ORIGINS.includes(event.origin)) return;
    const request = event.data;
    if (!request || typeof request !== "object") return;

    if (request.type === "refresh_sidebar") {
      showState("initial");
      loadCredits();
      recheckWorkspaces();

    } else if (request.message === "instagram_data" || request.message === "tiktok_data") {
      if (!request.data) return;
      currentHandle = String(request.data.username || "").replace(/^@/, "").toLowerCase();
      showState("data");
      displayProfileData(request.data);

    } else if (request.message === "profile_url") {
      if (request.profilePicUrl) profilePicImg.src = request.profilePicUrl;
      if (request.username) usernameSpan.textContent = request.username;

    } else if (request.message === "instagram_data_error" || request.message === "tiktok_data_error") {
      // Show the error with the Analyze button below it so the user can retry.
      showState("error");
      displayError(request.error || "Something went wrong.");

    } else if (request.message === "usage_limit_reached") {
      showState("limit");
      limitText.textContent = request.error || "You're out of credits.";

    } else if (request.message === "credits") {
      if (request.credits) renderCredits(request.credits);
    }
  });

  fetchDataBtn.addEventListener("click", () => {
    showState("loading");

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs.length > 0 && tabs[0].id) {
        chrome.tabs.sendMessage(tabs[0].id, { message: "get_profile_url" }, () => {
          if (chrome.runtime.lastError) {
            showState("error");
            displayError("Could not reach this page. Try reloading it.");
          }
        });
      } else {
        showState("error");
        displayError("Could not find an active tab to analyze.");
      }
    });
  });

  // ── Instroom app connection ──────────────────────────────────────────────
  const accountDisconnected = document.getElementById("account-disconnected");
  const accountConnected = document.getElementById("account-connected");
  const accountEmail = document.getElementById("account-email");
  const connectBtn = document.getElementById("connect-btn");
  const disconnectBtn = document.getElementById("disconnect-btn");

  function renderConnection(state) {
    const connected = !!(state && state.connected);
    accountDisconnected.style.display = connected ? "none" : "flex";
    accountConnected.style.display = connected ? "flex" : "none";
    const user = state && state.user;
    accountEmail.textContent = (user && (user.email || user.name)) || "your account";
    accountEmail.title = accountEmail.textContent;
    onConnectionChange(state);
  }

  function loadConnection() {
    chrome.runtime.sendMessage({ message: "instroom_get_connection" }, (state) => {
      if (chrome.runtime.lastError) return;
      renderConnection(state);
    });
  }

  connectBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ message: "instroom_connect" }, () => { chrome.runtime.lastError; });
  });

  disconnectBtn.addEventListener("click", () => {
    disconnectBtn.disabled = true;
    chrome.runtime.sendMessage({ message: "instroom_disconnect" }, () => {
      chrome.runtime.lastError;
      disconnectBtn.disabled = false;
      loadConnection();
    });
  });

  // Connecting happens in another tab; update as soon as the token lands.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.instroomAuth) {
      loadConnection();
      loadCredits();
      // Signing in can bring new credits: offer Analyze again.
      if (limitMessageDiv.style.display !== "none") showState("initial");
    }
  });

  loadConnection();

  // ── Add to Instroom list ────────────────────────────────────────────────
  const addSection = document.getElementById("add-section");
  const workspaceSelect = document.getElementById("workspace-select");
  const addBtn = document.getElementById("add-to-list-btn");
  const addStatus = document.getElementById("add-status");
  const WORKSPACE_KEY = "instroomWorkspaceId";
  const BLOCKED_LABELS = {
    upgrade_required: "no active plan",
    no_permission: "view only",
    workspace_inactive: "unavailable",
  };

  let currentHandle = "";
  let profileShown = false;
  let connection = null;
  let workspaces = [];

  function onProfileStateChange(shown) {
    profileShown = shown;
    renderAddSection();
    if (shown) checkStatus();
  }

  function onConnectionChange(state) {
    const wasConnected = !!(connection && connection.connected);
    connection = state;
    if (state && state.connected) {
      if (!wasConnected || workspaces.length === 0) loadWorkspaces();
    } else {
      workspaces = [];
    }
    renderAddSection();
  }

  function renderAddSection() {
    const show = profileShown && connection && connection.connected;
    addSection.style.display = show ? "block" : "none";
  }

  function selectedWorkspace() {
    return workspaces.find((w) => w.id === workspaceSelect.value) || null;
  }

  // Message under the button; `link` is { text, path } on the app.
  function setStatus(kind, text, link) {
    addStatus.className = "add-status" + (kind ? " " + kind : "");
    addStatus.textContent = text || "";
    if (link && connection && connection.app_origin && typeof link.path === "string" && link.path.startsWith("/")) {
      const a = document.createElement("a");
      a.href = connection.app_origin + link.path;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = link.text;
      addStatus.appendChild(a);
    }
    addStatus.style.display = text ? "block" : "none";
  }

  function resetButton(enabled, label) {
    addBtn.disabled = !enabled;
    addBtn.textContent = label || "Add to list";
  }

  function loadWorkspaces() {
    chrome.runtime.sendMessage({ message: "instroom_get_workspaces" }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      if (!res.ok) {
        workspaces = [];
        workspaceSelect.innerHTML = "";
        setStatus("error", (res.data && res.data.error) || "Couldn't load your workspaces.");
        return;
      }
      workspaces = (res.data && res.data.workspaces) || [];
      workspaceSelect.innerHTML = "";
      if (workspaces.length === 0) {
        const opt = document.createElement("option");
        opt.textContent = "No workspaces";
        opt.value = "";
        workspaceSelect.appendChild(opt);
        resetButton(false);
        setStatus("warn", "You need a workspace to save creators.", { text: "Create one free", path: "/onboarding" });
        return;
      }
      for (const w of workspaces) {
        const opt = document.createElement("option");
        opt.value = w.id;
        const blocked = w.blocked_reason && BLOCKED_LABELS[w.blocked_reason];
        opt.textContent = blocked ? `${w.name} (${blocked})` : w.name;
        workspaceSelect.appendChild(opt);
      }
      chrome.storage.local.get(WORKSPACE_KEY, (r) => {
        const saved = r && r[WORKSPACE_KEY];
        const firstUsable = workspaces.find((w) => w.can_add_from_extension) || workspaces[0];
        workspaceSelect.value = workspaces.some((w) => w.id === saved) ? saved : firstUsable.id;
        checkStatus();
      });
    });
  }

  // A workspace created in another tab shows up without reloading the page.
  function recheckWorkspaces() {
    if (connection && connection.connected && workspaces.length === 0) loadWorkspaces();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) recheckWorkspaces();
  });

  function explain(res) {
    const data = (res && res.data) || {};
    if (res && res.status === 401) return ["error", "Your Instroom connection ended. Click Connect to sign in again."];
    if (res && res.status === 503) return ["warn", "Instroom is busy right now. Try again in a moment."];
    if (data.code === "not_analyzed") return ["warn", "Analyze this profile first."];
    if (data.code === "upgrade_required" || data.code === "limit_reached") return ["warn", data.error];
    return ["error", data.error || "Something went wrong. Please try again."];
  }

  function upgradeLink(code) {
    const w = selectedWorkspace();
    const canUpgrade = code === "upgrade_required" || (code === "limit_reached" && w && !w.is_paid);
    return canUpgrade && w && w.is_owner
      ? { text: "Upgrade", path: "/dashboard/settings/billing" }
      : null;
  }

  function checkStatus() {
    const w = selectedWorkspace();
    if (!profileShown || !w || !currentHandle) return;
    resetButton(false, "Checking…");
    setStatus("", "");
    chrome.runtime.sendMessage(
      { message: "instroom_check_status", brandId: w.id, handle: currentHandle },
      (res) => {
        if (chrome.runtime.lastError || !res) return resetButton(true);
        if (!res.ok) {
          const [kind, text] = explain(res);
          resetButton(false);
          return setStatus(kind, text);
        }
        const d = res.data;
        if (d.in_list) {
          resetButton(false, "Added");
          const by = d.entry && d.entry.added_by ? `, added by ${d.entry.added_by}` : "";
          return setStatus("success", `✓ Already in ${w.name}${by}.`, { text: "Open list", path: d.list_path });
        }
        if (!d.can_add) {
          resetButton(false);
          const code = d.blocked && d.blocked.code;
          return setStatus(code === "upgrade_required" ? "warn" : "error", d.blocked && d.blocked.error, upgradeLink(code));
        }
        resetButton(true);
      }
    );
  }

  workspaceSelect.addEventListener("change", () => {
    chrome.storage.local.set({ [WORKSPACE_KEY]: workspaceSelect.value });
    checkStatus();
  });

  addBtn.addEventListener("click", () => {
    const w = selectedWorkspace();
    if (!w || !currentHandle) return;
    resetButton(false, "Adding…");
    setStatus("", "");
    chrome.runtime.sendMessage(
      { message: "instroom_add_to_list", brandId: w.id, handle: currentHandle },
      (res) => {
        if (chrome.runtime.lastError || !res) {
          resetButton(true);
          return setStatus("error", "Couldn't reach the extension. Reload the page and try again.");
        }
        if (!res.ok) {
          const [kind, text] = explain(res);
          resetButton(res.status === 503 || res.status === 0);
          return setStatus(kind, text, upgradeLink(res.data && res.data.code));
        }
        const d = res.data;
        resetButton(false, "Added");
        if (d.status === "added") {
          setStatus("success", `✓ Added to ${w.name}.`, { text: "Open list", path: d.list_path });
        } else {
          const by = d.entry && d.entry.added_by ? `, added by ${d.entry.added_by}` : "";
          setStatus("success", `✓ Already in ${w.name}${by}.`, { text: "Open list", path: d.list_path });
        }
      }
    );
  });

  renderCredits(null);
  loadCredits();

  const resizeObserver = new ResizeObserver(() => { sendResize(); });
  resizeObserver.observe(document.body);

  // Copy to clipboard
  const copyBtn = document.getElementById("copy-email-btn");
  let copyTimeout;

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  }

  if (copyBtn) {
    copyBtn.addEventListener("click", () => {
      const emailText = emailSpan.textContent.trim();
      if (!emailText || emailText === "N/A" || emailText === "email not available") return;

      const showCopied = () => {
        const copyIcon = copyBtn.querySelector(".copy-icon");
        const checkIcon = copyBtn.querySelector(".check-icon");
        copyIcon.style.display = "none";
        checkIcon.style.display = "block";
        clearTimeout(copyTimeout);
        copyTimeout = setTimeout(() => {
          copyIcon.style.display = "block";
          checkIcon.style.display = "none";
        }, 1500);
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(emailText).then(showCopied).catch(() => {
          if (fallbackCopy(emailText)) showCopied();
        });
      } else if (fallbackCopy(emailText)) {
        showCopied();
      }
    });
  }
});
