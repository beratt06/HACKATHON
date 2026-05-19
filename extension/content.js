console.log("Trendyol AI Shopping Assistant v2 loaded.");

const AI_TIMEOUT_MS = 120000;
const VISION_MAX_USER_IMAGES = 3;
const FRAUD_SCORE_THRESHOLD = 80;

let globalProductData = null;
let chatHistory = [];
let speechState = { isSpeaking: false, lastText: "" };
let fraudShieldState = { checked: false, inFlight: false, attempts: 0 };

// ---- Helper: safe query selector ----
const safeQuery = (selector, el = document) => {
  const node = el.querySelector(selector);
  return node ? node.innerText.trim() : "";
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function sendMessageToBackground(message, timeoutMs = AI_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      const error = new Error("Timeout");
      error.code = "TIMEOUT";
      reject(error);
    }, timeoutMs);

    chrome.runtime.sendMessage(message, (response) => {
      clearTimeout(timeoutId);

      if (chrome.runtime.lastError) {
        const error = new Error(chrome.runtime.lastError.message || "Extension error");
        error.code = "EXTENSION";
        reject(error);
        return;
      }

      if (!response) {
        const error = new Error("No response from background");
        error.code = "NO_RESPONSE";
        reject(error);
        return;
      }

      if (!response.ok) {
        const error = new Error(response.error || "AI request failed");
        error.code = response.code || "UNKNOWN";
        reject(error);
        return;
      }

      resolve(response.data);
    });
  });
}

function sendAiRequest(task, payload) {
  return sendMessageToBackground({
    type: "AI_REQUEST",
    task,
    payload
  });
}

function formatAiError(error, fallbackMessage) {
  switch (error?.code) {
    case "MISSING_API_KEY":
      return "OpenAI API anahtari ayarlanmamis. Ayarlar sayfasindan anahtari ekleyin.";
    case "UNAUTHORIZED":
      return "OpenAI API anahtari gecersiz veya yetkisiz.";
    case "RATE_LIMIT":
      return "Cok fazla istek gonderildi. Biraz bekleyip tekrar deneyin.";
    case "TIMEOUT":
      return "Istek zaman asimina ugradi. Lutfen tekrar deneyin.";
    case "NETWORK":
      return "Ag hatasi. Internet baglantisini kontrol edin.";
    case "MODEL_NOT_FOUND":
      return "OpenAI modeli bulunamadi. Model adini kontrol edin.";
    case "BLOCKED":
      return "Guvenlik filtreleri nedeniyle yanit uretilemedi.";
    case "NO_IMAGES":
      return "Gorseller bulunamadi. Urun ve yorum gorsellerinin yuklendiginden emin olun.";
    case "IMAGE_LOAD_FAILED":
      return "Gorseller yuklenemedi. Sayfayi yenileyip tekrar deneyin.";
    default:
      return fallbackMessage || "Bir hata olustu.";
  }
}

function isSpeechSupported() {
  return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

function updateSpeechButton(isSpeaking) {
  const btn = document.getElementById("ai-voice-btn");
  if (!btn) return;
  const icon = btn.querySelector(".ai-voice-icon");
  const label = btn.querySelector(".ai-voice-label");
  btn.dataset.state = isSpeaking ? "speaking" : "idle";
  btn.setAttribute("aria-pressed", isSpeaking ? "true" : "false");
  if (icon) icon.textContent = isSpeaking ? "⏹" : "🔊";
  if (label) label.textContent = isSpeaking ? "Durdur" : "Sesli Ozet";
}

function syncSpeechButtonState() {
  const btn = document.getElementById("ai-voice-btn");
  if (!btn) return;
  const hasText = Boolean(speechState.lastText);
  const supported = isSpeechSupported();
  const shouldDisable = !supported || !hasText;
  btn.disabled = shouldDisable;
  btn.classList.toggle("ai-disabled", shouldDisable);
  updateSpeechButton(speechState.isSpeaking && !shouldDisable);
}

function setSpeechSummary(text) {
  speechState.lastText = (text || "").trim();
  speechState.isSpeaking = false;
  updateSpeechButton(false);
  syncSpeechButtonState();
}

function stopSpeech() {
  if (!isSpeechSupported()) return;
  window.speechSynthesis.cancel();
  speechState.isSpeaking = false;
  updateSpeechButton(false);
}

function pickTurkishVoice() {
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;
  return voices.find((voice) => (voice.lang || "").toLowerCase().startsWith("tr")) || null;
}

function startSpeech(text) {
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "tr-TR";
  utterance.rate = 1;
  utterance.pitch = 1;

  const preferredVoice = pickTurkishVoice();
  if (preferredVoice) {
    utterance.voice = preferredVoice;
  } else {
    window.speechSynthesis.addEventListener(
      "voiceschanged",
      () => {
        const voice = pickTurkishVoice();
        if (voice) utterance.voice = voice;
      },
      { once: true }
    );
    window.speechSynthesis.getVoices();
  }

  utterance.onend = () => {
    speechState.isSpeaking = false;
    updateSpeechButton(false);
  };
  utterance.onerror = () => {
    speechState.isSpeaking = false;
    updateSpeechButton(false);
    showInlineError("ai-voice-btn", "Sesli okuma basarisiz oldu.");
  };

  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

function toggleSpeechSummary() {
  if (!isSpeechSupported()) {
    showInlineError("ai-voice-btn", "Tarayiciniz sesli okuma desteklemiyor.");
    return;
  }

  if (speechState.isSpeaking) {
    stopSpeech();
    return;
  }

  if (!speechState.lastText) {
    showInlineError("ai-voice-btn", "Sesli ozet icin once analiz yapin.");
    return;
  }

  speechState.isSpeaking = true;
  updateSpeechButton(true);
  startSpeech(speechState.lastText);
}

function resetFraudShieldState() {
  fraudShieldState = { checked: false, inFlight: false, attempts: 0 };
  removeFraudToast();
}

function scheduleFraudShieldCheck() {
  if (fraudShieldState.checked || fraudShieldState.inFlight || fraudShieldState.attempts >= 3) return;
  fraudShieldState.inFlight = true;
  setTimeout(runFraudShieldCheck, 1500);
}

async function runFraudShieldCheck() {
  fraudShieldState.attempts += 1;
  const data = ensureDataScraped();
  const reviews = data?.reviews || [];

  if (reviews.length < 5) {
    fraudShieldState.inFlight = false;
    if (fraudShieldState.attempts < 3) {
      setTimeout(scheduleFraudShieldCheck, 3000);
    }
    return;
  }

  try {
    const result = await sendAiRequest("fraud_guard", { reviews });
    const score = parseFraudScore(result?.fraud_score);
    if (score >= FRAUD_SCORE_THRESHOLD) {
      showFraudToast({
        score,
        summary: result?.summary || "Supheli yorum paterni tespit edildi.",
        reasons: Array.isArray(result?.reasons) ? result.reasons : []
      });
    }
  } catch (error) {
    console.warn("Fraud guard failed:", error);
  } finally {
    fraudShieldState.inFlight = false;
    fraudShieldState.checked = true;
  }
}

function parseFraudScore(value) {
  if (typeof value === "number") return Math.round(value);
  if (typeof value === "string") {
    const match = value.match(/(\d+)/);
    if (match) return Math.round(Number(match[1]));
  }
  return 0;
}

function removeFraudToast() {
  const host = document.getElementById("ai-fraud-toast-host");
  if (host) host.remove();
}

function showFraudToast({ score, summary, reasons }) {
  if (document.getElementById("ai-fraud-toast-host")) return;

  const host = document.createElement("div");
  host.id = "ai-fraud-toast-host";
  host.style.position = "fixed";
  host.style.right = "24px";
  host.style.bottom = "24px";
  host.style.zIndex = "999999";
  host.style.pointerEvents = "none";

  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    .toast {
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      background: rgba(15, 17, 23, 0.85);
      color: #f8fafc;
      border: 1px solid rgba(248, 113, 113, 0.35);
      border-radius: 14px;
      padding: 14px 16px;
      min-width: 280px;
      max-width: 360px;
      backdrop-filter: blur(18px) saturate(160%);
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
      pointer-events: auto;
      display: grid;
      gap: 8px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
    }
    .title {
      font-weight: 700;
      font-size: 13px;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: #fca5a5;
    }
    .score {
      background: rgba(248, 113, 113, 0.18);
      color: #fecaca;
      border: 1px solid rgba(248, 113, 113, 0.35);
      padding: 4px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
    }
    .summary {
      font-size: 13px;
      line-height: 1.5;
      color: #e2e8f0;
    }
    .reasons {
      margin: 0;
      padding-left: 16px;
      font-size: 12px;
      color: #cbd5f5;
      line-height: 1.4;
    }
    .close {
      border: none;
      background: rgba(255,255,255,0.08);
      color: #f8fafc;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      cursor: pointer;
      font-size: 14px;
    }
    .close:hover { background: rgba(255,255,255,0.18); }
  `;

  const container = document.createElement("div");
  container.className = "toast";

  const row = document.createElement("div");
  row.className = "row";

  const title = document.createElement("div");
  title.className = "title";
  title.textContent = "Guvenlik Kalkani";

  const scoreBadge = document.createElement("div");
  scoreBadge.className = "score";
  scoreBadge.textContent = `%${Math.min(100, Math.max(0, score))}`;

  const closeBtn = document.createElement("button");
  closeBtn.className = "close";
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => host.remove());

  row.appendChild(title);
  row.appendChild(scoreBadge);
  row.appendChild(closeBtn);

  const summaryEl = document.createElement("div");
  summaryEl.className = "summary";
  summaryEl.textContent = summary;

  container.appendChild(row);
  container.appendChild(summaryEl);

  if (reasons.length > 0) {
    const list = document.createElement("ul");
    list.className = "reasons";
    reasons.slice(0, 3).forEach((reason) => {
      const li = document.createElement("li");
      li.textContent = reason;
      list.appendChild(li);
    });
    container.appendChild(list);
  }

  shadow.appendChild(style);
  shadow.appendChild(container);
  document.documentElement.appendChild(host);

  setTimeout(() => {
    if (host.isConnected) host.remove();
  }, 12000);
}

function normalizeImageUrl(url) {
  if (!url || typeof url !== "string") return "";
  try {
    return new URL(url, location.href).href;
  } catch (_) {
    return "";
  }
}

function pickBestFromSrcset(srcset) {
  if (!srcset) return "";
  const parts = srcset.split(",").map((item) => item.trim());
  if (parts.length === 0) return "";
  const last = parts[parts.length - 1];
  return last.split(" ")[0] || "";
}

function getImageUrlFromElement(img) {
  if (!img) return "";
  const srcset = img.getAttribute("srcset");
  const srcsetUrl = pickBestFromSrcset(srcset);
  const rawUrl =
    srcsetUrl ||
    img.getAttribute("src") ||
    img.getAttribute("data-src") ||
    img.getAttribute("data-original") ||
    img.getAttribute("data-lazy");
  return normalizeImageUrl(rawUrl);
}

function getOfficialProductImageUrl() {
  const metaImg = document.querySelector("meta[property='og:image'], meta[name='twitter:image']");
  if (metaImg && metaImg.content) {
    const url = normalizeImageUrl(metaImg.content);
    if (url) return url;
  }

  const selectorList = [
    "img[data-testid='product-image']",
    ".product-detail img",
    ".gallery img",
    ".product-gallery img",
    ".p-carousel img"
  ];

  for (const selector of selectorList) {
    const img = document.querySelector(selector);
    const url = getImageUrlFromElement(img);
    if (url) return url;
  }

  const candidates = Array.from(document.querySelectorAll("img"));
  for (const img of candidates) {
    if (img.closest("[class*='review'], [id*='review'], [class*='comment']")) continue;
    if ((img.naturalWidth || 0) < 200) continue;
    const url = getImageUrlFromElement(img);
    if (url) return url;
  }

  return "";
}

function getUserReviewImageUrls(limit = VISION_MAX_USER_IMAGES) {
  const urlSet = new Set();
  const reviewSelectors = [
    "[data-testid*='review']",
    ".review",
    ".comment",
    ".r-cm-cnt",
    ".pr-rvw",
    "#reviews"
  ];

  reviewSelectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((container) => {
      container.querySelectorAll("img").forEach((img) => {
        const url = getImageUrlFromElement(img);
        if (url) urlSet.add(url);
      });
    });
  });

  if (urlSet.size < limit) {
    document.querySelectorAll("img").forEach((img) => {
      if (urlSet.size >= limit) return;
      if (!img.closest("[class*='review'], [id*='review'], [class*='comment']")) return;
      const url = getImageUrlFromElement(img);
      if (url) urlSet.add(url);
    });
  }

  return Array.from(urlSet).slice(0, limit);
}

async function requestVisionMismatchAnalysis() {
  const officialImageUrl = getOfficialProductImageUrl();
  const userImageUrls = getUserReviewImageUrls();

  if (!officialImageUrl) {
    throw new Error("No official product image found");
  }

  if (userImageUrls.length === 0) {
    throw new Error("No user review images found");
  }

  return sendAiRequest("vision_compare", {
    officialImageUrl,
    userImageUrls
  });
}

// ---- PRICE PARSER ----
function parseTurkishPrice(priceStr) {
    if (!priceStr) return 0;
    let clean = priceStr.toLowerCase().replace(/[^0-9.,]/g, '');
    if (!clean) return 0;
    if (clean.includes(',')) {
        clean = clean.replace(/\./g, '').replace(',', '.');
    } else {
        clean = clean.replace(/\./g, '');
    }
    return parseFloat(clean) || 0;
}

// ---- SPA NAVIGATION TRACKING ----
let lastUrl = location.href;
new MutationObserver(() => {
  const url = location.href;
  if (url !== lastUrl) {
    lastUrl = url;
    handleUrlChange();
  }
}).observe(document, { subtree: true, childList: true });

function handleUrlChange() {
  console.log("URL changed, resetting AI assistant for new product.");
  
  const panel = document.getElementById("ai-assistant-panel");
  if (panel && panel.classList.contains("ai-visible")) {
    panel.classList.remove("ai-visible");
  }

  globalProductData = null;
  chatHistory = [];
  
  const chatWindow = document.getElementById("ai-chat-window");
  if (chatWindow) chatWindow.innerHTML = '<div class="ai-chat-msg ai-bot-msg">Merhaba! 👋 Bu ürünle ilgili ne öğrenmek istersin?</div>';
  
  const selectorsToHide = ["ai-general-results", "ai-fake-card", "ai-buy-card", "ai-size-result", "ai-seller-results"];
  selectorsToHide.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add("ai-hidden");
  });

  const analyzeBtn = document.getElementById("ai-analyze-btn");
  if (analyzeBtn) analyzeBtn.innerText = "🔍 Ürünü Analiz Et";
  
  const sellerBtn = document.getElementById("ai-seller-btn");
  if (sellerBtn) sellerBtn.innerText = "💰 Satıcıları Karşılaştır";
  
  const buyBtn = document.getElementById("ai-buy-btn");
  if (buyBtn) buyBtn.dataset.recommendation = "";

  stopSpeech();
  setSpeechSummary("");
  resetFraudShieldState();

  // Auto delay to allow DOM render
  setTimeout(() => {
    if (isProductPage()) {
      ensureDataScraped();
      scheduleFraudShieldCheck();
    }
  }, 2000);
}

function isProductPage() {
  return location.pathname.includes("-p-") || document.querySelector(".pr-new-br") !== null;
}

// ---- 1. SCRAPE PRODUCT DATA ----
function scrapeProductData() {
  console.log("Scraping product data aggressively...");
  
  // 1. TITLE
  let title = "Bilinmeyen Ürün";
  const metaTitle = document.querySelector("meta[property='og:title'], meta[name='twitter:title']");
  if (metaTitle) {
      title = metaTitle.getAttribute("content");
  } else {
      title = safeQuery("h1, .pr-new-br") || title;
  }

  // 2. DESCRIPTION
  let description = "";
  const metaDesc = document.querySelector("meta[property='og:description'], meta[name='twitter:description']");
  if (metaDesc) {
      description = metaDesc.getAttribute("content");
  } else {
      description = safeQuery(".pr-in-dt-cn, .product-desc, .item-details") || "";
  }

  // 3. PRICE
  let price = "";
  const metaPrice = document.querySelector("meta[itemprop='price'], meta[property='product:price:amount']");
  if (metaPrice) {
      price = metaPrice.getAttribute("content") + " TL";
  } else {
      price = safeQuery(".prc-dsc, .prc-slg, [class*='Price'], [class*='price']");
  }
  if (!price) price = "0 TL";

  // 4. REVIEWS (Heuristic / Aggressive)
  let rawReviews = [];
  
  const knownReviewNodes = document.querySelectorAll(".r-cm-cnt, .review-item, [data-drdoot='review-item'], .pr-rnr-cm, .pr-rvw-item, [class*='review-card'], [class*='comment']");
  if (knownReviewNodes.length > 0) {
      knownReviewNodes.forEach(node => {
          const txt = node.innerText.trim();
          if (txt.length > 5) rawReviews.push(txt);
      });
  }

  if (rawReviews.length < 2) {
      const allDivs = document.querySelectorAll("div, article, li");
      const candidates = [];
      allDivs.forEach(el => {
          const txt = el.innerText || "";
          if (txt.includes("satıcısından alındı") && txt.length < 800) {
              candidates.push(el);
          }
      });
      const leaves = candidates.filter(c => !candidates.some(other => other !== c && c.contains(other)));
      leaves.forEach(leaf => {
          const txt = leaf.innerText.trim();
          if (txt && !rawReviews.includes(txt)) rawReviews.push(txt);
      });
  }

  if (rawReviews.length === 0) {
      document.querySelectorAll("p").forEach(p => {
          const txt = (p.innerText || "").trim();
          if (txt.length > 15 && txt.length < 500 && !txt.includes("Kargo") && !txt.includes("İade")) {
              rawReviews.push(txt);
          }
      });
  }

  const reviews = rawReviews.slice(0, 50).map(text => ({
      text: text,
      rating: "5",
      date: ""
  }));

  // 5. SELLERS
  let sellersMap = new Map();

  // A. MAIN SELLER (from top of the page)
  const primarySellerName = safeQuery(".merchant-text, .seller-name-text, a.merchant-text, a[href*='magaza']");
  let mainPriceVal = parseTurkishPrice(price);
  if (primarySellerName && mainPriceVal > 0) {
      let sName = primarySellerName.replace("Satıcı:", "").trim();
      let ratingEl = document.querySelector(".seller-score, .sl-scr");
      let rating = 0;
      if (ratingEl) rating = parseFloat(ratingEl.innerText.replace(',', '.')) || 0;
      sellersMap.set(sName, { name: sName, price: mainPriceVal, rating: rating });
  }

  // B. OTHER SELLERS (Heuristic via Buttons)
  const buttons = document.querySelectorAll("button, a, .add-to-basket, .pr-mc-bf-txt");
  buttons.forEach(btn => {
      const btnText = (btn.innerText || "").trim().toUpperCase();
      if (btnText === "ÜRÜNE GİT" || btnText === "SEPETE EKLE" || btn.classList.contains("pr-mc-bf-txt")) {
          let card = btn.parentElement;
          // Traverse up to find card container
          for(let i=0; i<3; i++) {
              if (card && card.parentElement && card.innerText.length < 400) {
                  card = card.parentElement;
              }
          }
          if (card && card.innerText) {
              const lines = card.innerText.split('\n').map(l => l.trim()).filter(l => l);
              if (lines.length >= 2 && lines.length < 20) {
                  let sName = lines[0]; // Genelde CSS Grid başlığı ilk texttir.
                  let priceLine = lines.find(l => l.includes("TL") || /\d+[\.,]\d+/.test(l));
                  if (!priceLine) return; // Fiyat yoksa es geç

                  let sPrice = parseTurkishPrice(priceLine);
                  let rating = 0;
                  let ratingLine = lines.find(l => /^(\d{1,2}[\.,]\d)$/.test(l));
                  if (ratingLine) rating = parseFloat(ratingLine.replace(',', '.'));

                  if (sPrice > 0 && sName.length > 2 && !sName.toUpperCase().includes("TL")) {
                      let cleanedName = sName.replace(/[\d\.]+$/, '').trim(); // rating bitişikse temizle
                      if (!sellersMap.has(cleanedName) && cleanedName !== "Bilinmeyen Satıcı") {
                          sellersMap.set(cleanedName, { name: cleanedName, price: sPrice, rating: rating });
                      }
                  }
              }
          }
      }
  });

  // C. FALLBACK TO KNOWN NODE CLASSES
  const sellerNodes = document.querySelectorAll(".merchant-box-wrapper, .seller-container, .pr-mc-wr, .other-merchants-wrapper, [class*='merchant']");
  sellerNodes.forEach(node => {
      let sName = safeQuery(".merchant-name, .seller-name-text, [data-drdoot='merchant-name']", node);
      if (sName) {
          let sPrice = parseTurkishPrice(safeQuery(".prc-dsc, .prc-slg, [class*='Price']", node));
          let sRating = parseFloat(safeQuery(".sl-scr, .seller-score", node).replace(',', '.')) || 0;
          if (sPrice > 0 && !sellersMap.has(sName)) {
              sellersMap.set(sName, { name: sName, price: sPrice, rating: sRating });
          }
      }
  });

  const sellers = Array.from(sellersMap.values());
  sellers.sort((a,b) => a.price - b.price); // Ucuzdan pahalıya sırala

  return { title, description, price: (price || "0 TL"), reviews, sellers };
}

// ---- 2. BUILD THE UI PANEL ----
function injectUI() {
  if (document.getElementById("ai-assistant-panel")) return;

  // Trigger button
  const triggerBtn = document.createElement("button");
  triggerBtn.id = "ai-trigger-btn";
  triggerBtn.innerHTML = "✨";
  triggerBtn.title = "AI Shopping Assistant";
  document.body.appendChild(triggerBtn);

  // Main panel
  const panel = document.createElement("div");
  panel.id = "ai-assistant-panel";
  panel.innerHTML = `
    <div class="ai-header" id="ai-header-drag" style="cursor: move;">
      <div class="ai-header-title">
        <span>✨</span> AI Shopping Assistant
      </div>
      <button class="ai-close-btn">&times;</button>
    </div>

    <div class="ai-tab-nav">
      <button class="ai-tab-btn active" data-tab="analyze">
        <span class="ai-tab-icon">📊</span> Analiz
      </button>
      <button class="ai-tab-btn" data-tab="size">
        <span class="ai-tab-icon">📐</span> Beden
      </button>
      <button class="ai-tab-btn" data-tab="sellers">
        <span class="ai-tab-icon">🏪</span> Satıcı
      </button>
      <button class="ai-tab-btn" data-tab="chat">
        <span class="ai-tab-icon">💬</span> Chat
      </button>
    </div>

    <div class="ai-content" id="ai-content-main">

      <!-- ========== TAB: ANALYZE ========== -->
      <div class="ai-tab-content active" id="ai-tab-analyze">
        <button class="ai-btn" id="ai-analyze-btn">🔍 Ürünü Analiz Et</button>

        <div id="ai-general-loader" class="ai-loader ai-hidden">
          <div class="ai-spinner"></div>
          <div class="ai-loader-text">Yapay zeka analiz ediyor...</div>
        </div>

        <div id="ai-general-results" class="ai-hidden">

          <!-- Score Card -->
          <div class="ai-card">
            <div class="ai-card-title">🏆 AI Ürün Skoru</div>
            <div class="ai-score-container">
              <div class="ai-score-circle">
                <svg viewBox="0 0 80 80">
                  <circle class="ai-score-bg" cx="40" cy="40" r="36"/>
                  <circle class="ai-score-fg" id="ai-score-ring" cx="40" cy="40" r="36"/>
                </svg>
                <div class="ai-score-number" id="ai-score-num">-<small>/10</small></div>
              </div>
              <div class="ai-score-info">
                <div class="ai-score-label">AI Değerlendirmesi</div>
                <div class="ai-score-explanation" id="ai-score-explain">-</div>
              </div>
            </div>
          </div>

          <!-- Positive / Negative Ratio -->
          <div class="ai-card">
            <div class="ai-card-title">📈 Yorum Duygu Analizi</div>
            <div class="ai-ratio-bar-container">
              <div class="ai-ratio-bar">
                <div class="ai-ratio-positive" id="ai-ratio-pos" style="width:50%"></div>
                <div class="ai-ratio-negative" id="ai-ratio-neg" style="width:50%"></div>
              </div>
              <div class="ai-ratio-info">
                <span class="positive" id="ai-ratio-pos-text">-</span>
                <span class="negative" id="ai-ratio-neg-text">-</span>
              </div>
            </div>
            <div class="ai-highlight-row" style="margin-top: 12px;">
              <div class="ai-highlight-box praised">
                <div class="ai-hl-label">👍 En Çok Övülen</div>
                <div class="ai-hl-value" id="ai-most-praised">-</div>
              </div>
              <div class="ai-highlight-box complained">
                <div class="ai-hl-label">👎 En Çok Şikayet</div>
                <div class="ai-hl-value" id="ai-most-complained">-</div>
              </div>
            </div>
          </div>

          <!-- Summary -->
          <div class="ai-card">
            <div class="ai-card-title">📝 Yorum Özeti</div>
            <div class="ai-summary-text" id="ai-summary-text">-</div>
          </div>

          <!-- Pros & Cons -->
          <div class="ai-card">
            <div class="ai-card-title">⚖️ Artılar & Eksiler</div>
            <div style="margin-bottom: 8px;">
              <div class="ai-tag-group-label">✅ Artılar</div>
              <div class="ai-tag-list" id="ai-pros"></div>
            </div>
            <div>
              <div class="ai-tag-group-label">❌ Eksiler</div>
              <div class="ai-tag-list" id="ai-cons"></div>
            </div>
          </div>

          <!-- Fake Review Warning -->
          <div class="ai-fake-card ai-hidden" id="ai-fake-card">
            <div class="ai-fake-title">⚠️ Sahte Yorum Analizi</div>
            <div class="ai-fake-item"><strong>İhtimal:</strong> <span id="ai-fake-prob">-</span></div>
            <div class="ai-fake-item"><strong>Tekrar Eden:</strong> <span id="ai-fake-repeat">-</span></div>
            <div class="ai-fake-item"><strong>Kısa Yorumlar:</strong> <span id="ai-fake-short">-</span></div>
          </div>

          <!-- Buy Recommendation Button -->
          <button class="ai-btn-buy" id="ai-buy-btn">🤔 Bu Ürünü Almalı mıyım?</button>
          <div class="ai-buy-card ai-hidden" id="ai-buy-card">
            <div class="ai-buy-title">💡 Satın Alma Önerisi</div>
            <div class="ai-buy-text" id="ai-buy-text">-</div>
          </div>

          <div class="ai-voice-row">
            <button class="ai-voice-btn" id="ai-voice-btn" type="button" aria-label="Sesli ozet" aria-pressed="false">
              <span class="ai-voice-icon">🔊</span>
              <span class="ai-voice-label">Sesli Ozet</span>
            </button>
          </div>

        </div>
      </div>

      <!-- ========== TAB: SIZE ========== -->
      <div class="ai-tab-content" id="ai-tab-size">
        <div class="ai-card">
          <div class="ai-card-title">📐 Beden Önerisi</div>
          <p style="font-size:12px; color:var(--ai-text-dim); margin-bottom:12px;">
            Bilgilerinizi girin, AI yorumlardan kalıp analizi yaparak size en uygun bedeni önersin.
          </p>
          <div class="ai-form-group">
            <select id="ai-gender" class="ai-select">
              <option value="erkek">Erkek</option>
              <option value="kadın">Kadın</option>
              <option value="unisex">Unisex</option>
            </select>
          </div>
          <div class="ai-form-group">
            <input type="number" id="ai-height" class="ai-input" placeholder="Boy (cm)" min="100" max="220">
            <input type="number" id="ai-weight" class="ai-input" placeholder="Kilo (kg)" min="30" max="200">
          </div>
          <button class="ai-btn" id="ai-size-btn">👕 Beden Öner</button>
          <div id="ai-size-loader" class="ai-loader ai-hidden">
            <div class="ai-spinner"></div>
            <div class="ai-loader-text">Beden analiz ediliyor...</div>
          </div>
          <div id="ai-size-result" class="ai-result-box ai-hidden"></div>
        </div>
      </div>

      <!-- ========== TAB: SELLERS ========== -->
      <div class="ai-tab-content" id="ai-tab-sellers">
        <div class="ai-card">
          <div class="ai-card-title">🏪 Satıcı Fiyat Analizi</div>
          <button class="ai-btn" id="ai-seller-btn">💰 Satıcıları Karşılaştır</button>
          <div id="ai-seller-loader" class="ai-loader ai-hidden">
            <div class="ai-spinner"></div>
            <div class="ai-loader-text">Satıcılar analiz ediliyor...</div>
          </div>
          <div id="ai-seller-results" class="ai-hidden" style="margin-top:12px;">
            <div id="ai-seller-summary" class="ai-result-box" style="margin-top:0;"></div>
            <div id="ai-seller-table-wrap" style="margin-top:10px; overflow-x:auto;"></div>
          </div>
        </div>
      </div>

      <!-- ========== TAB: CHAT ========== -->
      <div class="ai-tab-content" id="ai-tab-chat">
        <div class="ai-card" style="padding: 12px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <div class="ai-card-title" style="margin-bottom:0;">💬 Ürün Asistanı</div>
            <button id="ai-chat-clear-btn" class="ai-btn secondary" style="width:auto; padding:4px 10px; font-size:11px;">Temizle</button>
          </div>
          <div id="ai-chat-error" class="ai-inline-error ai-hidden"></div>
          <div id="ai-chat-window" class="ai-chat-window">
            <div class="ai-chat-msg ai-bot-msg">Merhaba! 👋 Bu ürünle ilgili ne öğrenmek istersin?</div>
          </div>
          <div class="ai-chat-input-area">
            <input type="text" id="ai-chat-input" class="ai-input" placeholder="Soru sor...">
            <button id="ai-chat-send-btn" class="ai-btn" style="width:auto; padding:10px 14px;">➤</button>
          </div>
        </div>
      </div>

    </div>
  `;
  document.body.appendChild(panel);
  syncSpeechButtonState();

  // ---- EVENT LISTENERS ----
  triggerBtn.addEventListener("click", () => {
    panel.classList.add("ai-visible");
    // Auto-analyze if opened for the first time and not analyzed yet
    const resultsPanel = document.getElementById("ai-general-results");
    if (resultsPanel && resultsPanel.classList.contains("ai-hidden")) {
      const loader = document.getElementById("ai-general-loader");
      if (loader && loader.classList.contains("ai-hidden")) {
        performAnalysis();
      }
    }
  });
  panel.querySelector(".ai-close-btn").addEventListener("click", () => {
    stopSpeech();
    panel.classList.remove("ai-visible");
  });

  // Tab switching
  panel.querySelectorAll(".ai-tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      panel.querySelectorAll(".ai-tab-btn").forEach(b => b.classList.remove("active"));
      panel.querySelectorAll(".ai-tab-content").forEach(c => c.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`ai-tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Feature buttons
  document.getElementById("ai-analyze-btn").addEventListener("click", performAnalysis);
  document.getElementById("ai-buy-btn").addEventListener("click", showBuyRecommendation);
  document.getElementById("ai-voice-btn").addEventListener("click", toggleSpeechSummary);
  document.getElementById("ai-size-btn").addEventListener("click", performSizeAnalysis);
  document.getElementById("ai-seller-btn").addEventListener("click", performSellerAnalysis);

  // Chat events
  document.getElementById("ai-chat-send-btn").addEventListener("click", handleChatSend);
  document.getElementById("ai-chat-input").addEventListener("keypress", (e) => {
    if (e.key === "Enter") handleChatSend();
  });
  document.getElementById("ai-chat-clear-btn").addEventListener("click", clearChatHistory);

  // ---- DRAGGABLE PANEL ----
  const headerDrag = document.getElementById("ai-header-drag");
  let isDragging = false;
  let offsetX, offsetY;

  headerDrag.addEventListener("mousedown", (e) => {
    isDragging = true;
    offsetX = e.clientX - panel.getBoundingClientRect().left;
    offsetY = e.clientY - panel.getBoundingClientRect().top;
    panel.style.transition = "none";
  });

  document.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    let newX = e.clientX - offsetX;
    let newY = e.clientY - offsetY;
    const maxRight = window.innerWidth - panel.offsetWidth;
    const maxBottom = window.innerHeight - panel.offsetHeight;
    newX = Math.max(0, Math.min(newX, maxRight));
    newY = Math.max(0, Math.min(newY, maxBottom));
    panel.style.left = newX + "px";
    panel.style.top = newY + "px";
    panel.style.right = "auto";
  });

  document.addEventListener("mouseup", () => {
    if (isDragging) {
      isDragging = false;
      panel.style.transition = "all 0.35s cubic-bezier(0.25, 0.8, 0.25, 1)";
    }
  });
}

// ---- DATA HELPERS ----
function ensureDataScraped() {
  globalProductData = scrapeProductData();
  console.log("Scraped data:", globalProductData);
  return globalProductData;
}

function showInlineError(insertAfterId, message) {
  let errorEl = document.getElementById(insertAfterId + "-error");
  if (!errorEl) {
    errorEl = document.createElement("div");
    errorEl.id = insertAfterId + "-error";
    errorEl.className = "ai-inline-error";
    const refNode = document.getElementById(insertAfterId);
    refNode.parentNode.insertBefore(errorEl, refNode.nextSibling);
  }
  errorEl.innerText = "⚠️ " + message;
  errorEl.classList.remove("ai-hidden");
  setTimeout(() => errorEl.classList.add("ai-hidden"), 5000);
}

// ---- SCORE RING ANIMATION ----
function animateScoreRing(score) {
  const ring = document.getElementById("ai-score-ring");
  const numEl = document.getElementById("ai-score-num");
  if (!ring || !numEl) return;

  const circumference = 2 * Math.PI * 36; // r = 36
  const offset = circumference - (score / 10) * circumference;

  // Color based on score
  let color = "#f87171"; // red
  if (score >= 7) color = "#34d399"; // green
  else if (score >= 5) color = "#fbbf24"; // yellow

  ring.style.stroke = color;
  ring.style.strokeDasharray = circumference;
  // Force reflow
  ring.style.strokeDashoffset = circumference;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      ring.style.strokeDashoffset = offset;
    });
  });

  numEl.innerHTML = `${score}<small>/10</small>`;
  numEl.style.color = color;
}

// ---- PARSE RATIO ----
function parseRatio(ratioStr) {
  // Try to extract percentages like "%75 pozitif, %25 negatif" or "75% pozitif"
  const percentages = ratioStr.match(/(\d+)/g);
  if (percentages && percentages.length >= 2) {
    return { positive: parseInt(percentages[0]), negative: parseInt(percentages[1]) };
  }
  if (percentages && percentages.length === 1) {
    const pos = parseInt(percentages[0]);
    return { positive: pos, negative: 100 - pos };
  }
  return { positive: 50, negative: 50 };
}

// ---- 3. PERFORM ANALYSIS ----
async function performAnalysis() {
  const btn = document.getElementById("ai-analyze-btn");
  btn.classList.add("ai-disabled");
  btn.disabled = true;
  document.getElementById("ai-general-loader").classList.remove("ai-hidden");
  document.getElementById("ai-general-results").classList.add("ai-hidden");

  const data = ensureDataScraped();

  // Lazy load kontrolü: Üründe değerlendirme var ama DOM'da yorum yoksa
  const hasReviewsText = safeQuery(".pr-rvw-rtng, .total-review-count, .rating-line-count, a[href*='#Reviews']");
  if (hasReviewsText && hasReviewsText.match(/\d+/) && data.reviews.length === 0) {
      showInlineError("ai-general-loader", "Lütfen sayfayı yorumlar bölgesine kadar aşağı kaydırın. Yorumlar yüklendikten sonra tekrar butona basın.");
      document.getElementById("ai-general-loader").classList.add("ai-hidden");
      btn.classList.remove("ai-disabled");
      btn.disabled = false;
      return;
  }

  try {
    const result = await sendAiRequest("analyze", data);
    console.log("Analysis Result:", result);

    // Score
    const scoreMatch = (result.score || "0/10").match(/(\d+)/);
    const scoreNum = scoreMatch ? parseInt(scoreMatch[1]) : 0;
    animateScoreRing(scoreNum);

    // Score explanation
    document.getElementById("ai-score-explain").innerText = result.score_explanation || "-";

    // Ratio bar
    const ratio = parseRatio(result.positive_ratio || "");
    document.getElementById("ai-ratio-pos").style.width = ratio.positive + "%";
    document.getElementById("ai-ratio-neg").style.width = ratio.negative + "%";
    document.getElementById("ai-ratio-pos-text").innerText = `👍 ${ratio.positive}% Pozitif`;
    document.getElementById("ai-ratio-neg-text").innerText = `👎 ${ratio.negative}% Negatif`;

    // Most praised / complained
    document.getElementById("ai-most-praised").innerText = result.most_praised || "-";
    document.getElementById("ai-most-complained").innerText = result.most_complained || "-";

    // Summary
    document.getElementById("ai-summary-text").innerText = result.summary || "Özet bulunamadı.";

    // Pros
    const prosHtml = (result.pros || []).map(p => `<span class="ai-tag pro">✓ ${escapeHtml(p)}</span>`).join("");
    document.getElementById("ai-pros").innerHTML = prosHtml;

    // Cons
    const consHtml = (result.cons || []).map(c => `<span class="ai-tag con">✗ ${escapeHtml(c)}</span>`).join("");
    document.getElementById("ai-cons").innerHTML = consHtml;

    // Fake review details
    const fakeCard = document.getElementById("ai-fake-card");
    const fakeDetails = result.fake_review_details;
    if (fakeDetails) {
      document.getElementById("ai-fake-prob").innerText = fakeDetails.probability || "-";
      document.getElementById("ai-fake-repeat").innerText = fakeDetails.repeated_reviews || "-";
      document.getElementById("ai-fake-short").innerText = fakeDetails.short_reviews || "-";
      fakeCard.classList.remove("ai-hidden");
    }

    // Buy recommendation (stored for button click)
    const recommendationText = result.buy_recommendation || result.decision_summary || "";
    document.getElementById("ai-buy-btn").dataset.recommendation = recommendationText;
    setSpeechSummary(recommendationText);

    // Show results
    document.getElementById("ai-general-loader").classList.add("ai-hidden");
    document.getElementById("ai-general-results").classList.remove("ai-hidden");
    btn.classList.remove("ai-disabled");
    btn.disabled = false;
    btn.innerText = "🔄 Yeniden Analiz Et";

  } catch (error) {
    console.error("Analysis Failed:", error);
    showInlineError("ai-general-loader", formatAiError(error, "Analiz başarısız oldu. API baglantisini kontrol edin."));
    document.getElementById("ai-general-loader").classList.add("ai-hidden");
    btn.classList.remove("ai-disabled");
    btn.disabled = false;
  }
}

// ---- 4. BUY RECOMMENDATION ----
function showBuyRecommendation() {
  const btn = document.getElementById("ai-buy-btn");
  const card = document.getElementById("ai-buy-card");
  const text = btn.dataset.recommendation || "Henüz analiz yapılmadı. Önce ürünü analiz edin.";
  document.getElementById("ai-buy-text").innerText = text;
  card.classList.toggle("ai-hidden");
}

// ---- 5. SIZE RECOMMENDATION ----
async function performSizeAnalysis() {
  const height = document.getElementById("ai-height").value;
  const weight = document.getElementById("ai-weight").value;
  const gender = document.getElementById("ai-gender").value;
  const btn = document.getElementById("ai-size-btn");
  const loader = document.getElementById("ai-size-loader");
  const resultDiv = document.getElementById("ai-size-result");

  if (!height || !weight) {
    showInlineError("ai-size-btn", "Lütfen boy ve kilo değerlerini giriniz.");
    return;
  }

  btn.classList.add("ai-disabled");
  btn.disabled = true;
  loader.classList.remove("ai-hidden");
  resultDiv.classList.add("ai-hidden");

  ensureDataScraped();

  try {
    const payload = {
      height, weight, gender,
      reviews: globalProductData ? globalProductData.reviews : []
    };
    const result = await sendAiRequest("size", payload);
    resultDiv.innerText = result.recommendation || "Beden önerilemiyor.";
    resultDiv.classList.remove("ai-hidden");
  } catch (error) {
    resultDiv.innerText = formatAiError(error, "Beden analizi basarisiz oldu. API baglantisini kontrol edin.");
    resultDiv.classList.remove("ai-hidden");
  } finally {
    loader.classList.add("ai-hidden");
    btn.classList.remove("ai-disabled");
    btn.disabled = false;
  }
}

// ---- 6. SELLER ANALYSIS ----
async function performSellerAnalysis() {
  const btn = document.getElementById("ai-seller-btn");
  btn.classList.add("ai-disabled");
  btn.disabled = true;
  document.getElementById("ai-seller-loader").classList.remove("ai-hidden");
  document.getElementById("ai-seller-results").classList.add("ai-hidden");

  const data = ensureDataScraped();

  if (!data.sellers || data.sellers.length === 0) {
    document.getElementById("ai-seller-summary").innerText = "Sayfada satıcı verisi bulunamadı.";
    document.getElementById("ai-seller-results").classList.remove("ai-hidden");
    document.getElementById("ai-seller-loader").classList.add("ai-hidden");
    btn.classList.remove("ai-disabled");
    btn.disabled = false;
    return;
  }

  try {
    const result = await sendAiRequest("sellers", data.sellers);

    // Summary
    const summaryHtml = `
      <strong style="color:var(--ai-green);">🏆 En Ucuz:</strong> ${escapeHtml(result.cheapest_seller)} (${escapeHtml(result.seller_rating)}★)<br>
      <span style="color:var(--ai-text-dim); font-size:12px;">${escapeHtml(result.price_difference)}</span><br><br>
      <strong style="color:var(--ai-blue);">💡 Öneri:</strong> ${escapeHtml(result.recommendation)}
    `;
    document.getElementById("ai-seller-summary").innerHTML = summaryHtml;

    // Seller table
    const sellersTable = result.sellers_table || [];
    if (sellersTable.length > 0) {
      let tableHtml = `<table class="ai-seller-table">
        <thead><tr><th>Satıcı</th><th>Fiyat</th><th>Puan</th><th>Fark</th></tr></thead><tbody>`;
      sellersTable.forEach((s, i) => {
        const isCheapest = i === 0 || (s.diff && s.diff.includes("En ucuz"));
        tableHtml += `<tr>
          <td>${escapeHtml(s.name)}${isCheapest ? '<span class="ai-seller-badge">En Ucuz</span>' : ''}</td>
          <td class="${isCheapest ? 'ai-seller-cheapest' : ''}">${escapeHtml(typeof s.price === 'number' ? s.price.toFixed(2) + ' TL' : s.price)}</td>
          <td>${escapeHtml(s.rating || '-')}★</td>
          <td>${escapeHtml(s.diff || '-')}</td>
        </tr>`;
      });
      tableHtml += '</tbody></table>';
      document.getElementById("ai-seller-table-wrap").innerHTML = tableHtml;
    }

    document.getElementById("ai-seller-results").classList.remove("ai-hidden");
  } catch (e) {
    document.getElementById("ai-seller-summary").innerText = formatAiError(e, "Satici analizi basarisiz. API baglantisini kontrol edin.");
    document.getElementById("ai-seller-results").classList.remove("ai-hidden");
  } finally {
    document.getElementById("ai-seller-loader").classList.add("ai-hidden");
    btn.classList.remove("ai-disabled");
    btn.disabled = false;
    btn.innerText = "🔄 Yeniden Karşılaştır";
  }
}

// ---- 7. CHATBOT ----
async function handleChatSend() {
  const inputEl = document.getElementById("ai-chat-input");
  const sendBtn = document.getElementById("ai-chat-send-btn");
  const userText = inputEl.value.trim();
  const errorEl = document.getElementById("ai-chat-error");

  if (!userText) return;

  errorEl.classList.add("ai-hidden");
  sendBtn.disabled = true;
  sendBtn.classList.add("ai-disabled");

  appendChatMessage("ai-user-msg", userText);
  inputEl.value = "";
  chatHistory.push({ role: "user", content: userText });

  const data = ensureDataScraped();
  const typingIndicator = appendChatMessage("ai-bot-msg", "Düşünüyor...");

  try {
    const result = await sendAiRequest("chat", {
      messages: chatHistory,
      product_context: data
    });
    typingIndicator.remove();

    const replyText = result.reply || "Bir hata oluştu.";
    appendChatMessage("ai-bot-msg", replyText, true);
    chatHistory.push({ role: "assistant", content: replyText });
  } catch (error) {
    typingIndicator.remove();
    errorEl.innerText = `⚠️ ${formatAiError(error, "Baglanti hatasi: API'ye ulasilamiyor.")}`;
    errorEl.classList.remove("ai-hidden");
  } finally {
    sendBtn.disabled = false;
    sendBtn.classList.remove("ai-disabled");
  }
}

function parseMarkdown(text) {
  let html = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code class="ai-inline-code">$1</code>')
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>');
  html = html.replace(/(?:<br>)?- (.*?)(?=<br>|$)/g, '<li style="margin-left: 15px;">$1</li>');
  return html;
}

function appendChatMessage(className, text, isMarkdown = false) {
  const windowEl = document.getElementById("ai-chat-window");
  const msgDiv = document.createElement("div");
  msgDiv.className = `ai-chat-msg ${className}`;

  if (isMarkdown && className === "ai-bot-msg") {
    msgDiv.innerHTML = parseMarkdown(text);
  } else {
    msgDiv.innerText = text;
  }

  windowEl.appendChild(msgDiv);
  windowEl.scrollTop = windowEl.scrollHeight;
  return msgDiv;
}

function clearChatHistory() {
  chatHistory = [];
  const windowEl = document.getElementById("ai-chat-window");
  windowEl.innerHTML = '<div class="ai-chat-msg ai-bot-msg">Merhaba! 👋 Sohbet temizlendi. Bu ürünle ilgili ne öğrenmek istersin?</div>';
}

// ---- INIT ----
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    injectUI();
    if (isProductPage()) {
      setTimeout(() => {
        ensureDataScraped();
        scheduleFraudShieldCheck();
      }, 1000);
    }
  });
} else {
  injectUI();
  if (isProductPage()) {
    setTimeout(() => {
      ensureDataScraped();
      scheduleFraudShieldCheck();
    }, 1000);
  }
}
