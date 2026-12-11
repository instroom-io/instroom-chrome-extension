// content.js

function waitForElement(selector, fallbackSelector, timeoutMs = 3000) {
  return new Promise(resolve => {
    const mainElement = document.querySelector(selector);
    if (mainElement) return resolve(mainElement);
    if (fallbackSelector) {
      const fallbackElement = document.querySelector(fallbackSelector);
      if (fallbackElement) return resolve(fallbackElement);
    }

    const observer = new MutationObserver(() => {
      const el = document.querySelector(selector);
      if (el) { clearTimeout(timer); observer.disconnect(); resolve(el); return; }
      if (fallbackSelector) {
        const fb = document.querySelector(fallbackSelector);
        if (fb) { clearTimeout(timer); observer.disconnect(); resolve(fb); }
      }
    });

    const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, timeoutMs);
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

const SIDEBAR_ID = "instroom-sidebar-frame";
// Origin of the extension's own pages, e.g. "chrome-extension://<id>"
const EXTENSION_ORIGIN = new URL(chrome.runtime.getURL("")).origin;

// Send a message only to the extension's sidebar iframe, never to whatever
// page the frame might have been navigated to.
function postToSidebar(msg) {
  const iframe = document.getElementById(SIDEBAR_ID);
  if (iframe && iframe.contentWindow) {
    iframe.contentWindow.postMessage(msg, EXTENSION_ORIGIN);
  }
}

// Keep this listener for communication with the sidebar iframe
chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.message === "toggle_sidebar") {
      if (document.getElementById(SIDEBAR_ID)) closeSidebar();
      else showSidebar();
      return;
    }
    if (request.message === "get_profile_url") {
      (async () => {
        const isTikTok = window.location.hostname.includes("tiktok.com");
        const profilePicUrl = isTikTok ? null : await getInstagramProfilePicUrl();
        const msg = {
          message: "profile_url",
          url: window.location.href,
          profilePicUrl: profilePicUrl,
          username: getUsernameFromUrl(),
        };
        
        chrome.runtime.sendMessage(msg);

        // Also forward to iframe immediately so it can show the username/pic while loading
        postToSidebar(msg);
        sendResponse({ success: true });
      })();
      return true; // Indicates that the response is sent asynchronously
    }
    if (request.message === "url_changed") {
      if (lastUrl !== request.url) {
        lastUrl = request.url;
        handlePageChange();
      }
    }

    // Forward data messages from background to the iframe
    const forwardMessages = [
        "instagram_data", "instagram_data_error",
        "tiktok_data", "tiktok_data_error",
        "usage_limit_reached", "remaining_credits"
    ];

    if (forwardMessages.includes(request.message)) {
        // Drop results for a profile the user has already navigated away from.
        if (request.requestedUsername) {
          const current = (getUsernameFromUrl() || "").toLowerCase();
          if (current !== request.requestedUsername.toLowerCase()) return;
        }
        postToSidebar(request);
    }
  });

  window.addEventListener("message", (event) => {
    const iframe = document.getElementById(SIDEBAR_ID);
    // Only accept resize requests from our own sidebar iframe.
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== EXTENSION_ORIGIN) return;
    if (event.data && event.data.type === "resize_sidebar") {
      const height = Number(event.data.height);
      if (Number.isFinite(height) && height > 0) iframe.style.height = height + "px";
      const width = Number(event.data.width);
      if (Number.isFinite(width) && width > 0) {
        // Cap to real page viewport (window here is the page, not the iframe)
        const maxW = window.innerWidth - 30;
        iframe.style.width = Math.min(width, maxW) + "px";
      }
    }
  });

  function closeSidebar() {
    const existingIframe = document.getElementById(SIDEBAR_ID);
    if (existingIframe) {
      existingIframe.remove();
    }
  }

  function showSidebar() {
    let iframe = document.getElementById(SIDEBAR_ID);

    if (iframe) {
        // If it exists, refresh it via message
        postToSidebar({ type: "refresh_sidebar" });
    } else {
        // If it doesn't exist, create it
        iframe = document.createElement("iframe");
        iframe.id = SIDEBAR_ID;
        iframe.src = chrome.runtime.getURL("instroom.html");
        iframe.setAttribute("allowtransparency", "true");
        iframe.style.cssText = `
        position: fixed;
        top: 15px;
        right: 15px;
        width: min(340px, calc(100vw - 30px));
        max-width: calc(100vw - 30px);
        height: auto;
        max-height: calc(100vh - 30px);
        border: none;
        z-index: 2147483647;
        border-radius: 16px;
        background: transparent;
        overflow: hidden;
      `;
        document.body.appendChild(iframe);
        injectTikTokStyles();
    }
  }

  function injectTikTokStyles() {
    const isTikTok = window.location.hostname.includes("tiktok.com");
    if (!isTikTok) return;
    if (document.getElementById("instroom-tiktok-styles")) return;
    const style = document.createElement("style");
    style.id = "instroom-tiktok-styles";
    style.textContent = `
      /* Hide TikTok right-side floating action panel and download-app sidebar */
      [data-e2e="channel-item"],
      [data-e2e="download-channel-bar"],
      [data-e2e="sidebar-video-action"],
      [class*="DivSideNavContainer"],
      [class*="DivMiniPlayerBar"],
      [class*="FloatDownloadBar"],
      [class*="DivActionBarContainer"],
      [class*="DivSideBar"] { display: none !important; }
    `;
    document.head.appendChild(style);
  }

  // This is the part that will automatically show/hide the sidebar
  function handlePageChange() {
    if (isProfilePage()) {
      showSidebar();
    } else {
      closeSidebar();
    }
  }

  // Run on initial load
  handlePageChange();

  // And run on URL changes
  let lastUrl = location.href;
  new MutationObserver(() => {
    const url = location.href;
    if (url !== lastUrl) {
      lastUrl = url;
      handlePageChange();
    }
  }).observe(document, { subtree: true, childList: true });


  function getInstagramUsernameFromUrl() {
    const path = window.location.pathname;
    const segments = path.split('/').filter(segment => segment.length > 0);
    if (segments.length === 1) {
        const reservedWords = ['home', 'explore', 'reels', 'stories', 'p', 'tv', 'direct', 'accounts', 'developer', 'about', 'legal', 'create', 'saved', 'api', 'search'];
        if (!reservedWords.includes(segments[0].toLowerCase())) {
            return segments[0];
        }
    }
    return null;
  }

  function getTikTokUsernameFromUrl() {
    const path = window.location.pathname;
    const segments = path.split('/').filter(segment => segment.length > 0);
    if (segments.length > 0 && segments[0].startsWith('@')) {
      return segments[0].substring(1); // Remove the '@'
    }
    return null;
  }

  function getUsernameFromUrl() {
    const hostname = window.location.hostname;
    if (hostname.includes("instagram.com")) {
      return getInstagramUsernameFromUrl();
    } else if (hostname.includes("tiktok.com")) {
      return getTikTokUsernameFromUrl();
    }
    return null;
  }


  function isInstagramProfilePage() {
    const path = window.location.pathname;
    const segments = path.split('/').filter(segment => segment.length > 0);
    if (segments.length !== 1) return false;
    
    const reservedWords = ['home', 'explore', 'reels', 'stories', 'p', 'tv', 'direct', 'accounts', 'developer', 'about', 'legal', 'create', 'saved', 'api', 'search'];
    if (reservedWords.includes(segments[0].toLowerCase())) return false;
    
    return true;
  }

  function isTikTokProfilePage() {
    const path = window.location.pathname;
    const segments = path.split('/').filter(segment => segment.length > 0);
    // TikTok profiles are typically /@username (exactly 1 segment starting with @)
    return segments.length === 1 && segments[0].startsWith('@');
  }

  function isProfilePage() {
    const hostname = window.location.hostname;
    if (hostname.includes("instagram.com")) {
      return isInstagramProfilePage();
    } else if (hostname.includes("tiktok.com")) {
      return isTikTokProfilePage();
    }
    return false;
  }

  async function getInstagramProfilePicUrl() {
    try {
      const imgElement = await waitForElement('img[data-testid="user-avatar"]', 'main header img');
      if (imgElement) {
        // Sometimes the src is a 1x1 pixel or placeholder, wait a moment for the real src
        await new Promise(resolve => setTimeout(resolve, 100));
        return imgElement.src;
      }
    } catch (e) {
      console.error("Error extracting Instagram profile picture URL:", e);
    }
    return null;
  }

