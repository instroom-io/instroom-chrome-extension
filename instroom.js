// instroom.js
// The sidebar is only embedded by the content script on these sites.
const ALLOWED_PARENT_ORIGINS = ["https://www.instagram.com", "https://www.tiktok.com"];

// Pages on the Instroom app. background.js opens only the ones it lists too.
const SIGNUP_PATH = "/signup?next=/extension/connect";
const LOGIN_PATH = "/extension/connect"; // asks for a login first when signed out
const PRO_PATH = "/extension/pro";
const PLANS_PATH = "/pricing";
const BILLING_PATH = "/dashboard/settings/billing";
const ONBOARDING_PATH = "/onboarding";

const WORKSPACE_KEY = "instroomWorkspaceId";
const BLOCKED_LABELS = {
  upgrade_required: "no active plan",
  no_permission: "view only",
  workspace_inactive: "unavailable",
};

document.addEventListener("DOMContentLoaded", () => {
  const $ = (id) => document.getElementById(id);
  const popupContainer = document.querySelector(".popup-container");
  const profilePicImg = $("profile-pic");
  const workspaceSelect = $("workspace-select");
  const addBtn = $("add-to-list-btn");

  // Everything on screen follows from these; change them, then call render().
  let view = "initial"; // initial | loading | error | data | limit
  let credits = null; // the server's answer, or null while unknown
  let connection = null; // null until background.js answers
  let workspaces = null; // null until loaded
  let workspacesError = "";
  let currentHandle = "";
  let promptOpen = false; // "Create a free account to save this creator"
  let limitCode = "";
  // What came of saving: { kind, title, text, link: {text, path}, button: {text, path}, canAdd }
  let notice = null;
  let adding = false;
  // Goes up when the profile or workspace changes, so late answers are dropped.
  let saveTurn = 0;

  const send = (message, callback) =>
    chrome.runtime.sendMessage(message, (res) => {
      const failed = chrome.runtime.lastError;
      if (callback) callback(failed ? null : res);
    });
  const openApp = (path) => send({ message: "instroom_open_app", path });
  const isConnected = () => !!(connection && connection.connected);
  const selectedWorkspace = () => (workspaces || []).find((w) => w.id === workspaceSelect.value) || null;

  // ── Formatting ──────────────────────────────────────────────────────────

  function formatNumber(num) {
    if (typeof num !== "number" || isNaN(num)) return "N/A";
    if (num < 1000) return num.toString();
    if (num < 1000000) return (num / 1000).toFixed(1).replace(/\.0$/, "") + "K";
    if (num < 1000000000) return (num / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
    return (num / 1000000000).toFixed(1).replace(/\.0$/, "") + "B";
  }

  // Keep real zeros; only fall back when the value is missing.
  const orNA = (value) => (value === undefined || value === null || value === "" ? "N/A" : String(value));

  // The free account's allowance, read from the server's own sign-up text so a
  // price change doesn't need a new extension release.
  function freeChecks() {
    const m = /(\d[\d,]*) credits/.exec((credits && credits.action && credits.action.label) || "");
    return m ? m[1] : "250";
  }

  // ── Rendering ───────────────────────────────────────────────────────────

  function render() {
    const connected = isConnected();
    const guest = !!connection && !connected;
    const showsData = view === "data";
    const card = currentCard();

    $("initial-state").hidden = view !== "initial" && view !== "error";
    $("error").hidden = view !== "error";
    $("loading").hidden = view !== "loading";
    $("profile-header").hidden = !showsData && view !== "limit";
    $("profile-data").hidden = !showsData;
    $("email-container").hidden = !showsData || !$("email").textContent;

    $("save-guest").hidden = !(showsData && guest && !card);
    renderSaving(showsData && connected);
    renderCard(card);
    $("login-row").hidden = !guest || !!card || view === "loading";

    $("credits").textContent = !credits
      ? "–"
      : credits.limit === null
        ? "Unlimited"
        : `${credits.remaining}/${credits.limit}`;
    // One main button at a time: the card already says what to do next.
    const action = credits && credits.action;
    $("credits-action").hidden = !action || !!card;
    $("credits-action").textContent = action ? action.label : "";

    $("account-row").hidden = !connected;
    const user = connection && connection.user;
    $("account-email").textContent = $("account-email").title = (user && (user.email || user.name)) || "Connected";
  }

  function currentCard() {
    if (view === "limit") return limitCard();
    if (view === "data" && promptOpen && connection && !isConnected()) {
      return {
        title: "Create a free account to save this creator",
        text: `Save up to 500 creators and get ${freeChecks()} profile checks. No credit card required.`,
        button: { text: "Sign up free", path: SIGNUP_PATH },
        links: [{ text: "Log in", path: LOGIN_PATH }, { text: "Not now", close: true }],
      };
    }
    return null;
  }

  function limitCard() {
    const tier = credits ? credits.tier : "anonymous";
    const limit = credits ? credits.limit : null;

    if (limitCode === "signin_required") {
      return {
        title: "Log in to keep checking",
        text: "This browser's free checks were moved to your Instroom account.",
        button: { text: "Log in", path: LOGIN_PATH },
      };
    }
    if (tier === "anonymous") {
      return {
        // signup_required: this network has started too many trials today.
        title: limitCode === "signup_required" ? "Sign up free to check creators" : `You've used your ${limit || 25} free checks`,
        text: `Create a free Instroom account to get ${freeChecks()} checks and save creators to your list. No credit card required.`,
        button: { text: "Sign up free", path: SIGNUP_PATH },
        links: [{ text: "Log in", path: LOGIN_PATH }],
      };
    }
    const plans = { text: "See Instroom plans", path: PLANS_PATH };
    if (tier === "pro") {
      return {
        title: `You've used this month's ${limit} checks`,
        text: "They reset on the 1st. Instroom Solo and Team plans have no limit.",
        button: plans,
      };
    }
    // The server offers Extension Pro only once it is on sale.
    if (credits.action && credits.action.path === PRO_PATH) {
      return {
        title: `You've checked ${limit} creators`,
        text: "Pick a plan to keep going. Extension Pro is $9 a month, or $7 a month billed yearly.",
        button: { text: "Get Extension Pro", path: PRO_PATH },
        links: [plans],
      };
    }
    return {
      title: `You've checked ${limit} creators`,
      text: "Move to a paid Instroom plan to keep checking. The extension is included.",
      button: plans,
      proSoon: true,
    };
  }

  function renderCard(card) {
    $("card").hidden = !card;
    if (!card) return;
    $("card-title").textContent = card.title;
    $("card-text").textContent = card.text;
    $("card-btn").textContent = card.button.text;
    $("card-btn").onclick = () => openApp(card.button.path);
    $("card-soon").hidden = !card.proSoon;
    $("card-links").replaceChildren(
      ...(card.links || []).flatMap((link, i) => {
        const btn = document.createElement("button");
        btn.className = "link";
        btn.textContent = link.text;
        btn.onclick = () => {
          if (!link.close) return openApp(link.path);
          promptOpen = false;
          render();
        };
        return i ? ["·", btn] : [btn];
      })
    );
  }

  function renderSaving(show) {
    const none = workspaces && workspaces.length === 0;
    const w = selectedWorkspace();
    let shown = notice;
    if (workspacesError) shown = { kind: "error", title: workspacesError, button: { text: "Try again", retry: true } };
    else if (none) {
      shown = {
        kind: "",
        title: "One step left to save creators",
        text: "Create your free workspace, then come back to this profile.",
        button: { text: "Create workspace", path: ONBOARDING_PATH },
      };
    }

    const canAdd = !shown || !!shown.canAdd;
    // Once saved, the picker stays only if there is another workspace to pick.
    $("save-picker").hidden = !show || !w || (!canAdd && workspaces.length < 2);
    addBtn.hidden = !canAdd;
    addBtn.textContent = adding ? "Adding…" : "Add to list";

    $("save-notice").hidden = !show || !shown;
    $("notice-btn").hidden = !show || !shown || !shown.button;
    if (!shown) return;
    $("save-notice").className = `notice ${shown.kind}`;
    $("notice-title").textContent = shown.title;
    $("notice-text").textContent = shown.text || "";
    $("notice-text").hidden = !shown.text;
    const link = shown.link;
    const linkOk = link && connection && connection.app_origin && /^\/(?!\/)/.test(link.path || "");
    $("notice-link").hidden = !linkOk;
    if (linkOk) {
      $("notice-link").href = connection.app_origin + link.path;
      $("notice-link").textContent = link.text;
    }
    if (shown.button) {
      $("notice-btn").textContent = shown.button.text;
      $("notice-btn").onclick = () => (shown.button.retry ? loadWorkspaces() : openApp(shown.button.path));
    }
  }

  // ── Credits and profile ─────────────────────────────────────────────────

  function loadCredits() {
    send({ message: "instroom_get_credits" }, (res) => {
      if (!res) return;
      credits = (res.ok && res.data && res.data.credits) || null;
      render();
    });
  }

  function resetProfile() {
    view = "initial";
    currentHandle = "";
    resetSaving();
  }

  function resetSaving() {
    saveTurn += 1;
    promptOpen = false;
    notice = null;
    adding = false;
  }

  function showError(message) {
    view = "error";
    $("error").textContent = message;
    render();
  }

  // Instagram and TikTok data arrive in the same shape.
  function showProfile(data) {
    resetSaving();
    view = "data";
    currentHandle = String(data.username || "").replace(/^@/, "").toLowerCase();
    $("username").textContent = data.username || "N/A";
    $("email").textContent = data.email && data.email !== "email not available" ? data.email : "";
    $("country").textContent = data.location || "N/A";
    profilePicImg.src = data.profilePicUrl || "images/instroomLogo.png";
    $("followers").textContent = formatNumber(data.followers_count);
    $("engagement-rate").textContent = orNA(data.engagement_rate);
    $("average-likes").textContent = orNA(data.avg_likes);
    $("average-comments").textContent = orNA(data.avg_comments);
    $("average-reel-plays").textContent = orNA(data.avg_video_views);
    render();
    checkStatus();
  }

  profilePicImg.onerror = () => {
    if (!profilePicImg.src.endsWith("images/instroomLogo.png")) profilePicImg.src = "images/instroomLogo.png";
  };

  window.addEventListener("message", (event) => {
    // Only accept messages relayed by our content script in the parent page.
    if (event.source !== window.parent || !ALLOWED_PARENT_ORIGINS.includes(event.origin)) return;
    const request = event.data;
    if (!request || typeof request !== "object") return;

    if (request.type === "refresh_sidebar") {
      resetProfile();
      render();
      loadCredits();
      recheckWorkspaces();
    } else if (request.message === "instagram_data" || request.message === "tiktok_data") {
      if (request.data) showProfile(request.data);
    } else if (request.message === "profile_url") {
      profilePicImg.src = request.profilePicUrl || "images/instroomLogo.png";
      $("username").textContent = request.username || "";
    } else if (request.message === "instagram_data_error" || request.message === "tiktok_data_error") {
      // The Analyze button stays below the error so the user can retry.
      showError(request.error || "Something went wrong.");
    } else if (request.message === "usage_limit_reached") {
      view = "limit";
      limitCode = request.code || "";
      render();
    } else if (request.message === "credits" && request.credits) {
      credits = request.credits;
      render();
    }
  });

  $("fetch-data-btn").addEventListener("click", () => {
    view = "loading";
    render();
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs.length || !tabs[0].id) return showError("Could not find an active tab to analyze.");
      chrome.tabs.sendMessage(tabs[0].id, { message: "get_profile_url" }, () => {
        if (chrome.runtime.lastError) showError("Could not reach this page. Try reloading it.");
      });
    });
  });

  // ── Account ─────────────────────────────────────────────────────────────

  function loadConnection() {
    send({ message: "instroom_get_connection" }, (state) => {
      if (!state) return;
      connection = state;
      workspaces = null;
      workspacesError = "";
      resetSaving();
      render();
      if (state.connected) loadWorkspaces();
    });
  }

  $("guest-add-btn").addEventListener("click", () => {
    promptOpen = true;
    render();
  });
  $("login-link").addEventListener("click", () => openApp(LOGIN_PATH));
  $("credits-action").addEventListener("click", () => {
    if (credits && credits.action) openApp(credits.action.path);
  });
  $("account-btn").addEventListener("click", () => openApp("/extension/account"));
  $("disconnect-btn").addEventListener("click", () => send({ message: "instroom_disconnect" }));

  // Signing in happens in another tab; update as soon as the token lands (or goes).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.instroomAuth) return;
    // A new account can bring new credits: offer Analyze again.
    if (view === "limit") view = "initial";
    loadConnection();
    loadCredits();
  });

  // ── Saving ──────────────────────────────────────────────────────────────

  function loadWorkspaces() {
    workspacesError = "";
    render();
    send({ message: "instroom_get_workspaces" }, (res) => {
      if (!isConnected()) return;
      if (!res || !res.ok) {
        workspaces = null;
        workspacesError = (res && res.data && res.data.error) || "Couldn't load your workspaces.";
        return render();
      }
      const list = (res.data && res.data.workspaces) || [];
      chrome.storage.local.get(WORKSPACE_KEY, (stored) => {
        workspaces = list;
        workspaceSelect.replaceChildren(
          ...list.map((w) => {
            const opt = document.createElement("option");
            opt.value = w.id;
            const blocked = w.blocked_reason && BLOCKED_LABELS[w.blocked_reason];
            opt.textContent = blocked ? `${w.name} (${blocked})` : w.name;
            return opt;
          })
        );
        if (list.length) {
          const saved = stored && stored[WORKSPACE_KEY];
          const preferred = list.find((w) => w.id === saved) || list.find((w) => w.can_add_from_extension) || list[0];
          workspaceSelect.value = preferred.id;
        }
        render();
        checkStatus();
      });
    });
  }

  // A workspace created in another tab shows up without reloading the page.
  function recheckWorkspaces() {
    if (isConnected() && (workspacesError || (workspaces && workspaces.length === 0))) loadWorkspaces();
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) recheckWorkspaces();
  });

  function savedNotice(d, w, justAdded) {
    const by = !justAdded && d.entry && d.entry.added_by ? `Added by ${d.entry.added_by}.` : "";
    return {
      kind: "success",
      title: justAdded ? `✓ Added to ${w.name}` : `✓ Already in ${w.name}`,
      text: by,
      link: { text: "Open list", path: d.list_path },
    };
  }

  // Why it couldn't be saved, and what to do next.
  function failedNotice(data, status, w) {
    const upgrade = w.is_owner ? { text: "See plans", path: BILLING_PATH } : null;
    if (data.code === "limit_reached") {
      if (w.is_owner && !w.is_paid && data.max) {
        return {
          kind: "warn",
          title: `Your free list is full (${data.current} of ${data.max}).`,
          text: "Upgrade to keep adding creators.",
          button: upgrade,
        };
      }
      return { kind: "warn", title: data.error, button: upgrade };
    }
    if (data.code === "upgrade_required") return { kind: "warn", title: data.error, button: upgrade };
    if (data.code === "no_permission" || data.code === "workspace_inactive" || data.code === "no_access") {
      return { kind: "warn", title: data.error };
    }
    if (status === 503) return { kind: "warn", title: "Instroom is busy right now. Try again in a moment.", canAdd: true };
    return { kind: "error", title: data.error || "Something went wrong. Please try again.", canAdd: true };
  }

  // Is this creator already saved? The button works meanwhile: adding twice is harmless.
  function checkStatus() {
    const w = selectedWorkspace();
    if (view !== "data" || !w || !currentHandle) return;
    const turn = saveTurn;
    send({ message: "instroom_check_status", brandId: w.id, handle: currentHandle }, (res) => {
      if (turn !== saveTurn || adding || notice || !res || !res.data) return;
      if (res.ok && res.data.in_list) notice = savedNotice(res.data, w, false);
      else if (res.ok && !res.data.can_add) notice = failedNotice(res.data.blocked || {}, res.status, w);
      else return; // nothing to say; a real problem shows when they press Add
      render();
    });
  }

  workspaceSelect.addEventListener("change", () => {
    chrome.storage.local.set({ [WORKSPACE_KEY]: workspaceSelect.value });
    resetSaving();
    render();
    checkStatus();
  });

  addBtn.addEventListener("click", () => {
    const w = selectedWorkspace();
    if (!w || !currentHandle || adding) return;
    adding = true;
    notice = null;
    render();
    const turn = saveTurn;
    send({ message: "instroom_add_to_list", brandId: w.id, handle: currentHandle }, (res) => {
      if (turn !== saveTurn) return;
      adding = false;
      if (!res) {
        notice = { kind: "error", title: "Couldn't reach the extension. Reload the page and try again.", canAdd: true };
      } else {
        const data = res.data || {};
        notice = res.ok ? savedNotice(data, w, data.status === "added") : failedNotice(data, res.status, w);
      }
      render();
    });
  });

  // ── Size and minimize ───────────────────────────────────────────────────

  const minimizeBtn = $("minimize-btn");

  function sendResize() {
    // window.innerWidth here is the iframe's own width, so expanded is always 340.
    const minimized = popupContainer.classList.contains("minimized");
    window.parent.postMessage({
      type: "resize_sidebar",
      height: document.body.scrollHeight,
      width: minimized ? Math.ceil(popupContainer.getBoundingClientRect().width) : 340,
    }, "*");
  }

  function setMinimized(minimized) {
    popupContainer.classList.toggle("minimized", minimized);
    minimizeBtn.title = minimized ? "Restore" : "Minimize";
    // Wait for the CSS to apply before measuring.
    requestAnimationFrame(sendResize);
    try { localStorage.setItem("instroom_minimized", minimized ? "1" : "0"); } catch (e) {}
  }

  let startMinimized = false;
  try { startMinimized = localStorage.getItem("instroom_minimized") === "1"; } catch (e) {}
  setMinimized(startMinimized);
  minimizeBtn.addEventListener("click", () => setMinimized(!popupContainer.classList.contains("minimized")));
  new ResizeObserver(sendResize).observe(document.body);

  // ── Copy email ──────────────────────────────────────────────────────────

  const copyBtn = $("copy-email-btn");
  let copyTimeout;

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }

  copyBtn.addEventListener("click", async () => {
    const text = $("email").textContent.trim();
    if (!text) return;
    const copied = await navigator.clipboard.writeText(text).then(() => true, () => fallbackCopy(text));
    if (!copied) return;
    const [copyIcon, checkIcon] = [copyBtn.querySelector(".copy-icon"), copyBtn.querySelector(".check-icon")];
    copyIcon.style.display = "none";
    checkIcon.style.display = "block";
    clearTimeout(copyTimeout);
    copyTimeout = setTimeout(() => {
      copyIcon.style.display = "block";
      checkIcon.style.display = "none";
    }, 1500);
  });

  render();
  loadConnection();
  loadCredits();
});
