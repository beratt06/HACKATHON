const OPENAI_API_BASE = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_TIMEOUT_MS = 60000;
const STORAGE_KEY = "openaiApiKey";
const API_KEY_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_USER_IMAGES = 3;
const MAX_IMAGE_BYTES = 1_500_000;
const REQUEST_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_RETRIES = 2;

let cachedApiKey = null;
let cachedApiKeyAt = 0;
const requestCache = new Map();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STORAGE_KEY]) return;
  cachedApiKey = changes[STORAGE_KEY].newValue || null;
  cachedApiKeyAt = Date.now();
});

async function getApiKey() {
  const isCacheValid = cachedApiKey && (Date.now() - cachedApiKeyAt) < API_KEY_CACHE_TTL_MS;
  if (isCacheValid) return cachedApiKey;
  const result = await chrome.storage.local.get(STORAGE_KEY);
  cachedApiKey = result[STORAGE_KEY] || null;
  cachedApiKeyAt = Date.now();
  return cachedApiKey;
}

const REVIEW_AGENT_SYSTEM_PROMPT =
  "You are the Review Agent for Trendyol. Focus only on user reviews. " +
  "Do not use product specs, price, or seller data. " +
  "Return valid JSON only. All string values must be in Turkce. " +
  "Do not include markdown or code fences.";

const SPEC_AGENT_SYSTEM_PROMPT =
  "You are the Spec Agent for Trendyol. Focus only on objective data such as " +
  "product description, technical details, price, and seller ratings. " +
  "Do not analyze user reviews. Return valid JSON only. " +
  "All string values must be in Turkce. Do not include markdown or code fences.";

const MANAGER_AGENT_SYSTEM_PROMPT =
  "You are the Manager Agent for Trendyol. Synthesize the Review Agent and " +
  "Spec Agent JSON outputs into a final decision. " +
  "Return valid JSON only. All string values must be in Turkce. " +
  "Do not include markdown or code fences.";

const RAG_CHAT_SYSTEM_PROMPT =
  "You are a shopping assistant for Trendyol. " +
  "Answer ONLY using the provided page context. " +
  "If the answer is not in the context, say: 'Bu bilgi sayfada bulunamadi.' " +
  "Do not use general knowledge or assumptions. " +
  "Return valid JSON only. All string values must be in Turkce. " +
  "Do not include markdown or code fences.";

const VISION_COMPARE_SYSTEM_PROMPT =
  "You are a visual mismatch analyst for e-commerce. " +
  "Compare the official seller image with real user photos. " +
  "Focus on color tone consistency, material/texture feel, and form/shape fidelity. " +
  "Return valid JSON only. All string values must be in Turkce. " +
  "Do not include markdown or code fences.";

const FRAUD_GUARD_SYSTEM_PROMPT =
  "You are a review fraud detector. Focus only on user reviews. " +
  "Detect templated praise, repeated patterns, bot-like language, and manipulation. " +
  "Return valid JSON only. All string values must be in Turkce. " +
  "Do not include markdown or code fences.";

const REVIEW_AGENT_SCHEMA = {
  type: "object",
  properties: {
    sentiment_summary: { type: "string" },
    positive_ratio: { type: "string" },
    most_praised: { type: "string" },
    most_complained: { type: "string" },
    manipulation_risk: { type: "string" },
    fake_review_details: {
      type: "object",
      properties: {
        probability: { type: "string" },
        repeated_reviews: { type: "string" },
        short_reviews: { type: "string" }
      },
      required: ["probability", "repeated_reviews", "short_reviews"],
      additionalProperties: false
    }
  },
  required: [
    "sentiment_summary",
    "positive_ratio",
    "most_praised",
    "most_complained",
    "manipulation_risk",
    "fake_review_details"
  ],
  additionalProperties: false
};

const SPEC_AGENT_SCHEMA = {
  type: "object",
  properties: {
    spec_summary: { type: "string" },
    value_for_money: { type: "string" },
    seller_reliability: { type: "string" },
    key_strengths: { type: "array", items: { type: "string" } },
    key_weaknesses: { type: "array", items: { type: "string" } }
  },
  required: [
    "spec_summary",
    "value_for_money",
    "seller_reliability",
    "key_strengths",
    "key_weaknesses"
  ],
  additionalProperties: false
};

const MANAGER_AGENT_SCHEMA = {
  type: "object",
  properties: {
    purchase_score: { type: "number" },
    decision_summary: { type: "string" },
    score: { type: "string" },
    score_explanation: { type: "string" },
    positive_ratio: { type: "string" },
    most_praised: { type: "string" },
    most_complained: { type: "string" },
    summary: { type: "string" },
    pros: { type: "array", items: { type: "string" } },
    cons: { type: "array", items: { type: "string" } },
    fake_review_details: {
      type: "object",
      properties: {
        probability: { type: "string" },
        repeated_reviews: { type: "string" },
        short_reviews: { type: "string" }
      },
      required: ["probability", "repeated_reviews", "short_reviews"],
      additionalProperties: false
    },
    buy_recommendation: { type: "string" }
  },
  required: [
    "purchase_score",
    "decision_summary",
    "score",
    "score_explanation",
    "positive_ratio",
    "most_praised",
    "most_complained",
    "summary",
    "pros",
    "cons",
    "fake_review_details",
    "buy_recommendation"
  ],
  additionalProperties: false
};

const VISION_COMPARE_SCHEMA = {
  type: "object",
  properties: {
    riskSkoru: { type: "string" },
    sebep: { type: "string" }
  },
  required: ["riskSkoru", "sebep"],
  additionalProperties: false
};

const CHAT_SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" }
  },
  required: ["reply"],
  additionalProperties: false
};

const FRAUD_GUARD_SCHEMA = {
  type: "object",
  properties: {
    fraud_score: { type: "number" },
    risk_level: { type: "string" },
    summary: { type: "string" },
    reasons: { type: "array", items: { type: "string" } }
  },
  required: ["fraud_score", "risk_level", "summary", "reasons"],
  additionalProperties: false
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return;

  if (message.type === "SET_API_KEY") {
    chrome.storage.local
      .set({ [STORAGE_KEY]: message.apiKey || "" })
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "Failed to store API key" }));
    return true;
  }


  if (message.type === "AI_REQUEST") {
    handleAiRequest(message)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error.message || "AI request failed",
          code: error.code || "UNKNOWN"
        });
      });
    return true;
  }
});

async function handleAiRequest({ task, payload }) {
  const cacheKey = buildCacheKey(task, payload);
  const cached = getCachedResponse(cacheKey);
  if (cached) return cached;

  const apiKey = await getApiKey();
  if (!apiKey) {
    const error = new Error("OpenAI API key is missing.");
    error.code = "MISSING_API_KEY";
    throw error;
  }

  if (task === "analyze") {
    const result = await runAnalyzeChain(apiKey, payload);
    setCachedResponse(cacheKey, result);
    return applyDefaults(task, result);
  }

  if (task === "vision_compare") {
    const result = await runVisionCompare(apiKey, payload);
    setCachedResponse(cacheKey, result);
    return result;
  }

  if (task === "fraud_guard") {
    const result = await runFraudGuard(apiKey, payload);
    setCachedResponse(cacheKey, result);
    return result;
  }

  const prompt = buildPrompt(task, payload);
  const responseText = await callGemini({
    apiKey,
    model: prompt.model,
    systemInstruction: prompt.systemInstruction,
    userPrompt: prompt.userPrompt,
    timeoutMs: prompt.timeoutMs,
    maxOutputTokens: prompt.maxOutputTokens
  });

  const json = parseModelJson(responseText);
  const result = applyDefaults(task, json);
  setCachedResponse(cacheKey, result);
  return result;
}

function buildCacheKey(task, payload) {
  const normalized = JSON.stringify(payload, (key, value) => {
    if (key === "reviews" && Array.isArray(value)) return value.slice(0, 20);
    if (key === "messages" && Array.isArray(value)) return value.slice(-6);
    return value;
  });
  return `${task}:${normalized}`;
}

function getCachedResponse(key) {
  const entry = requestCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > REQUEST_CACHE_TTL_MS) {
    requestCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedResponse(key, value) {
  requestCache.set(key, { timestamp: Date.now(), value });
}

function buildPrompt(task, payload) {
  switch (task) {
    case "size":
      return buildSizePrompt(payload);
    case "sellers":
      return buildSellersPrompt(payload);
    case "chat":
      return buildChatPrompt(payload);
    case "fraud_guard":
      return buildFraudGuardPrompt(payload);
    default: {
      const error = new Error("Unsupported task.");
      error.code = "UNSUPPORTED_TASK";
      throw error;
    }
  }
}

function buildSizePrompt(payload) {
  const reviews = Array.isArray(payload?.reviews) ? payload.reviews.slice(0, 30) : [];
  return {
    systemInstruction:
      "You are a shopping assistant for Trendyol. Return valid JSON only. " +
      "All string values must be in Turkce. Do not include markdown or code fences.",
    userPrompt:
      "User info JSON:\n" +
      JSON.stringify({
        height: payload?.height,
        weight: payload?.weight,
        gender: payload?.gender
      }) +
      "\n\nReview snippets JSON:\n" +
      JSON.stringify(reviews) +
      "\n\nReturn JSON with key: recommendation (string).",
    maxOutputTokens: 300
  };
}

function buildSellersPrompt(sellers) {
  const safeSellers = Array.isArray(sellers) ? sellers.slice(0, 30) : [];
  return {
    systemInstruction:
      "You are a shopping assistant for Trendyol. Return valid JSON only. " +
      "All string values must be in Turkce. Do not include markdown or code fences.",
    userPrompt:
      "Sellers JSON:\n" +
      JSON.stringify(safeSellers) +
      "\n\nReturn JSON with keys: cheapest_seller (string), seller_rating (string or number), " +
      "price_difference (string), recommendation (string), " +
      "sellers_table (array of {name, price, rating, diff}).",
    maxOutputTokens: 600
  };
}

function buildChatPrompt(payload) {
  const safeContext = normalizeProductContext(payload?.product_context);
  const safeMessages = Array.isArray(payload?.messages) ? payload.messages.slice(-12) : [];
  return {
    systemInstruction: RAG_CHAT_SYSTEM_PROMPT,
    userPrompt:
      "Chat messages JSON:\n" +
      JSON.stringify(safeMessages) +
      "\n\nPage context JSON:\n" +
      JSON.stringify(safeContext) +
      "\n\nReturn JSON with key: reply (string).",
    maxOutputTokens: 500,
    responseSchema: CHAT_SCHEMA
  };
}

function buildFraudGuardPrompt(payload) {
  const reviews = Array.isArray(payload?.reviews) ? payload.reviews.slice(0, 80) : [];
  return {
    systemInstruction: FRAUD_GUARD_SYSTEM_PROMPT,
    userPrompt:
      "Review list JSON:\n" +
      JSON.stringify(reviews) +
      "\n\nReturn JSON with keys: fraud_score (0-100 number), risk_level (string), " +
      "summary (string), reasons (array of strings).",
    maxOutputTokens: 400,
    responseSchema: FRAUD_GUARD_SCHEMA
  };
}

function normalizeProductContext(context) {
  if (!context || typeof context !== "object") return context || null;
  const normalized = { ...context };
  if (Array.isArray(normalized.reviews)) {
    normalized.reviews = normalized.reviews.slice(0, 40);
  }
  if (Array.isArray(normalized.sellers)) {
    normalized.sellers = normalized.sellers.slice(0, 30);
  }
  return normalized;
}

async function callGemini({
  apiKey,
  model = DEFAULT_MODEL,
  systemInstruction,
  userPrompt,
  userImages,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputTokens = 800
}) {
  const url = `${OPENAI_API_BASE}/chat/completions`;
  const userContent = Array.isArray(userImages) && userImages.length > 0
    ? [
        { type: "text", text: userPrompt },
        ...userImages.map((url) => ({ type: "image_url", image_url: { url } }))
      ]
    : userPrompt;

  const body = {
    model,
    messages: [
      {
        role: "system",
        content: systemInstruction
      },
      {
        role: "user",
        content: userContent
      }
    ],
    temperature: 0.3,
    top_p: 0.9,
    max_tokens: maxOutputTokens,
    response_format: { type: "json_object" }
  };

  const response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    },
    timeoutMs
  );

  let payload = {};
  try {
    payload = await response.json();
  } catch (_) {
    payload = {};
  }

  if (!response.ok) {
    const errorMessage = payload?.error?.message || `OpenAI error: ${response.status}`;
    const error = new Error(errorMessage);
    error.code = statusToErrorCode(response.status);
    throw error;
  }

  const text = (payload?.choices?.[0]?.message?.content || "").trim();
  if (!text) {
    const error = new Error("OpenAI response was empty.");
    error.code = "EMPTY_RESPONSE";
    throw error;
  }

  return text;
}

function extractOllamaParts(parts) {
  const textSegments = [];
  const images = [];

  parts.forEach((part) => {
    if (part?.text) textSegments.push(part.text);
    if (part?.inline_data?.data) {
      const mimeType = part.inline_data.mime_type || "image/jpeg";
      images.push(`data:${mimeType};base64,${part.inline_data.data}`);
    }
  });

  return {
    content: textSegments.join("\n"),
    images
  };
}

async function callGeminiWithParts({
  apiKey,
  model = DEFAULT_MODEL,
  systemInstruction,
  parts,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputTokens = 600
}) {
  const message = extractOllamaParts(parts);
  return callGemini({
    apiKey,
    model,
    systemInstruction,
    userPrompt: message.content,
    userImages: message.images,
    timeoutMs,
    maxOutputTokens
  });
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      const timeoutError = new Error("Request timeout");
      timeoutError.code = "TIMEOUT";
      throw timeoutError;
    }
    const networkError = new Error("Network error");
    networkError.code = "NETWORK";
    throw networkError;
  } finally {
    clearTimeout(timeoutId);
  }
}

function statusToErrorCode(status) {
  if (status === 401 || status === 403) return "UNAUTHORIZED";
  if (status === 404) return "MODEL_NOT_FOUND";
  if (status === 429) return "RATE_LIMIT";
  if (status === 408 || status === 504) return "TIMEOUT";
  if (status >= 500) return "UPSTREAM";
  return `HTTP_${status}`;
}

function parseModelJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1]);
    }

    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(text.slice(firstBrace, lastBrace + 1));
    }
  }

  const error = new Error("Gemini response did not contain valid JSON.");
  error.code = "INVALID_JSON";
  throw error;
}

async function callGeminiJson({
  apiKey,
  model,
  systemInstruction,
  userPrompt,
  timeoutMs,
  maxOutputTokens
}) {
  const responseText = await callGemini({
    apiKey,
    model,
    systemInstruction,
    userPrompt,
    timeoutMs,
    maxOutputTokens
  });

  return parseModelJson(responseText);
}

async function runAnalyzeChain(apiKey, productData) {
  const safeData = normalizeProductContext(productData);
  const reviewPrompt = buildReviewAgentPrompt(safeData);
  const specPrompt = buildSpecAgentPrompt(safeData);

  const [reviewReport, specReport] = await Promise.all([
    callGeminiJson({ apiKey, ...reviewPrompt }),
    callGeminiJson({ apiKey, ...specPrompt })
  ]);

  const managerPrompt = buildManagerAgentPrompt({
    product: {
      title: safeData?.title || "",
      description: safeData?.description || "",
      price: safeData?.price || "",
      sellers: Array.isArray(safeData?.sellers) ? safeData.sellers : []
    },
    review_report: reviewReport,
    spec_report: specReport
  });

  const managerReport = await callGeminiJson({ apiKey, ...managerPrompt });
  return mergeManagerReport(managerReport, reviewReport, specReport);
}

async function runVisionCompare(apiKey, payload) {
  const officialImageUrl = payload?.officialImageUrl || "";
  const userImageUrls = Array.isArray(payload?.userImageUrls) ? payload.userImageUrls : [];

  if (!officialImageUrl || userImageUrls.length === 0) {
    const error = new Error("Missing images for vision comparison");
    error.code = "NO_IMAGES";
    throw error;
  }

  const limitedUserUrls = userImageUrls.slice(0, MAX_USER_IMAGES);
  const officialImage = await fetchImageAsBase64(officialImageUrl);
  if (!officialImage) {
    const error = new Error("Official image could not be loaded");
    error.code = "IMAGE_LOAD_FAILED";
    throw error;
  }

  const userImages = await Promise.all(limitedUserUrls.map((url) => fetchImageAsBase64(url)));
  const validUserImages = userImages.filter(Boolean).slice(0, MAX_USER_IMAGES);

  if (validUserImages.length === 0) {
    const error = new Error("User images could not be loaded");
    error.code = "IMAGE_LOAD_FAILED";
    throw error;
  }

  const parts = [
    { text: buildVisionCompareUserPrompt(validUserImages.length) },
    { text: "Official seller image:" },
    {
      inline_data: {
        mime_type: officialImage.mimeType,
        data: officialImage.base64
      }
    },
    { text: "User review images:" }
  ];

  validUserImages.forEach((image, index) => {
    parts.push({ text: `User image ${index + 1}:` });
    parts.push({ inline_data: { mime_type: image.mimeType, data: image.base64 } });
  });

  const responseText = await callGeminiWithParts({
    apiKey,
    systemInstruction: VISION_COMPARE_SYSTEM_PROMPT,
    parts,
    maxOutputTokens: 400
  });

  return parseModelJson(responseText);
}

async function runFraudGuard(apiKey, payload) {
  const prompt = buildFraudGuardPrompt(payload);
  const responseText = await callGemini({
    apiKey,
    model: prompt.model,
    systemInstruction: prompt.systemInstruction,
    userPrompt: prompt.userPrompt,
    timeoutMs: prompt.timeoutMs,
    maxOutputTokens: prompt.maxOutputTokens
  });

  return parseModelJson(responseText);
}

function buildVisionCompareUserPrompt(userImageCount) {
  return (
    "You will receive 1 official seller image and " +
    `${userImageCount} user review images. ` +
    "Compare them for color tone consistency, material/texture feel, and form/shape fidelity. " +
    "Return JSON only in this format: { \"riskSkoru\": \"%75\", \"sebep\": \"...\" }."
  );
}

async function fetchImageAsBase64(url) {
  try {
    const response = await fetchWithTimeout(url, { method: "GET" }, DEFAULT_TIMEOUT_MS);
    if (!response.ok) return null;

    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength && contentLength > MAX_IMAGE_BYTES) return null;

    const contentType = response.headers.get("content-type") || "image/jpeg";
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) return null;

    return {
      base64: arrayBufferToBase64(buffer),
      mimeType: contentType.split(";")[0]
    };
  } catch (_) {
    return null;
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function buildReviewAgentPrompt(productData) {
  const reviews = Array.isArray(productData?.reviews) ? productData.reviews.slice(0, 60) : [];
  return {
    systemInstruction: REVIEW_AGENT_SYSTEM_PROMPT,
    userPrompt:
      "Review list JSON:\n" +
      JSON.stringify(reviews) +
      "\n\nReturn JSON with keys: sentiment_summary, positive_ratio, most_praised, " +
      "most_complained, manipulation_risk, fake_review_details {probability, repeated_reviews, short_reviews}.",
    maxOutputTokens: 600,
    responseSchema: REVIEW_AGENT_SCHEMA
  };
}

function buildSpecAgentPrompt(productData) {
  const payload = {
    title: productData?.title || "",
    description: productData?.description || "",
    price: productData?.price || "",
    sellers: Array.isArray(productData?.sellers) ? productData.sellers.slice(0, 30) : []
  };

  return {
    systemInstruction: SPEC_AGENT_SYSTEM_PROMPT,
    userPrompt:
      "Product info JSON:\n" +
      JSON.stringify(payload) +
      "\n\nReturn JSON with keys: spec_summary, value_for_money, seller_reliability, " +
      "key_strengths (array), key_weaknesses (array).",
    maxOutputTokens: 600,
    responseSchema: SPEC_AGENT_SCHEMA
  };
}

function buildManagerAgentPrompt(input) {
  return {
    systemInstruction: MANAGER_AGENT_SYSTEM_PROMPT,
    userPrompt:
      "Product JSON:\n" +
      JSON.stringify(input.product) +
      "\n\nReview agent report JSON:\n" +
      JSON.stringify(input.review_report) +
      "\n\nSpec agent report JSON:\n" +
      JSON.stringify(input.spec_report) +
      "\n\nReturn JSON with keys: purchase_score (number 1-10), decision_summary, " +
      "score (string like '7/10'), score_explanation, positive_ratio, most_praised, " +
      "most_complained, summary, pros (array), cons (array), " +
      "fake_review_details {probability, repeated_reviews, short_reviews}, buy_recommendation.",
    maxOutputTokens: 700,
    responseSchema: MANAGER_AGENT_SCHEMA
  };
}

function mergeManagerReport(managerReport, reviewReport, specReport) {
  if (!managerReport || typeof managerReport !== "object") return managerReport;
  const merged = { ...managerReport };

  if (!merged.positive_ratio && reviewReport?.positive_ratio) {
    merged.positive_ratio = reviewReport.positive_ratio;
  }

  if (!merged.most_praised && reviewReport?.most_praised) {
    merged.most_praised = reviewReport.most_praised;
  }

  if (!merged.most_complained && reviewReport?.most_complained) {
    merged.most_complained = reviewReport.most_complained;
  }

  if (!merged.fake_review_details && reviewReport?.fake_review_details) {
    merged.fake_review_details = reviewReport.fake_review_details;
  }

  if (!Array.isArray(merged.pros) || merged.pros.length === 0) {
    if (Array.isArray(specReport?.key_strengths)) {
      merged.pros = specReport.key_strengths;
    }
  }

  if (!Array.isArray(merged.cons) || merged.cons.length === 0) {
    if (Array.isArray(specReport?.key_weaknesses)) {
      merged.cons = specReport.key_weaknesses;
    }
  }

  if (!merged.summary) {
    const parts = [reviewReport?.sentiment_summary, specReport?.spec_summary].filter(Boolean);
    merged.summary = parts.join(" ");
  }

  if (!merged.score && typeof merged.purchase_score === "number") {
    const rounded = Math.max(1, Math.min(10, Math.round(merged.purchase_score)));
    merged.score = `${rounded}/10`;
  }

  if (!merged.score_explanation && merged.decision_summary) {
    merged.score_explanation = merged.decision_summary;
  }

  if (!merged.buy_recommendation && merged.decision_summary) {
    merged.buy_recommendation = merged.decision_summary;
  }

  return merged;
}

function applyDefaults(task, data) {
  if (!data || typeof data !== "object") return data;

  if (task === "analyze") {
    const scoreFromPurchase =
      typeof data.purchase_score === "number"
        ? `${Math.max(1, Math.min(10, Math.round(data.purchase_score)))}/10`
        : "";

    return {
      score: data.score || scoreFromPurchase || "0/10",
      score_explanation: data.score_explanation || data.decision_summary || "",
      positive_ratio: data.positive_ratio || "",
      most_praised: data.most_praised || "",
      most_complained: data.most_complained || "",
      summary: data.summary || "",
      pros: Array.isArray(data.pros) ? data.pros : [],
      cons: Array.isArray(data.cons) ? data.cons : [],
      fake_review_details: data.fake_review_details || null,
      buy_recommendation: data.buy_recommendation || data.decision_summary || "",
      purchase_score: typeof data.purchase_score === "number" ? data.purchase_score : undefined,
      decision_summary: data.decision_summary || ""
    };
  }

  if (task === "size") {
    return {
      recommendation: data.recommendation || ""
    };
  }

  if (task === "sellers") {
    return {
      cheapest_seller: data.cheapest_seller || "",
      seller_rating: data.seller_rating || "",
      price_difference: data.price_difference || "",
      recommendation: data.recommendation || "",
      sellers_table: Array.isArray(data.sellers_table) ? data.sellers_table : []
    };
  }

  if (task === "chat") {
    return {
      reply: data.reply || ""
    };
  }

  return data;
}
