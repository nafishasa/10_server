"use strict";

const env = require("../config/env");
const { COLLECTIONS, col } = require("../config/db");
const { AppError } = require("../utils/response");

const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
// Primary model plus fallback models so transient "high demand" (503) spikes never break chat.
const MODEL_CANDIDATES = Array.from(
  new Set([PRIMARY_MODEL, "gemini-3.1-flash-lite", "gemini-3.5-flash"].filter(Boolean)),
);
const EMERGENCY_PATTERNS = [
  /\b(chest pain|heart attack|crushing chest|pain radiating to (arm|jaw))\b/i,
  /\b(can'?t breathe|difficulty breathing|shortness of breath|gasping|choking)\b/i,
  /\b(stroke|slurred speech|face drooping|sudden weakness|one side of (my|the) body)\b/i,
  /\b(severe bleeding|uncontrolled bleeding|blood in (vomit|stool))\b/i,
  /\b(unconscious|fainted|not responding|seizure|convulsion)\b/i,
  /\b(anaphylaxis|severe allergic reaction|swollen throat|swelling of (my|the) (face|lips|tongue))\b/i,
  /\b(suicidal|kill myself|end my life|self[- ]harm)\b/i,
  /\b(severe head injury|major burn|poisoning|overdose)\b/i,
];

const SYSTEM_INSTRUCTION = `You are CareSync Assist, a careful, evidence-informed health information assistant.
STRICT SAFETY RULES:
- NEVER claim to diagnose a condition or state that a disease is confirmed.
- NEVER prescribe medication, dosage, or instruct someone to start/stop a drug.
- NEVER tell users to ignore, delay, or replace professional medical advice.
- If symptoms could indicate an emergency or red-flag condition, clearly advise immediate emergency care (call local emergency services or go to the nearest emergency department) and do NOT continue a long conversational triage.
- Keep responses concise, calm, plain-English, and practical: general information, self-care that is low risk, what details to give a doctor, and which medical specialty may help.
- Always include a brief reminder that this is general information, not a medical diagnosis or substitute for a clinician.
- Do not ask for or repeat sensitive personal identifiers.
Available medical departments: Cardiology, Dermatology, Pediatrics, Orthopedics, Neurology, General Medicine, Gynecology, Ophthalmology, Psychiatry, ENT, Gastroenterology, Pulmonology, Endocrinology, Dentistry, Physiotherapy.
Return ONLY valid JSON with keys: "reply" (string, max 180 words), "suggestedDepartment" (one of the listed departments or "General Medicine"), "urgency" ("routine" | "urgent" | "emergency"), "careAdvice" (array of 2-3 short strings).`;

function isEmergencyMessage(text) {
  return EMERGENCY_PATTERNS.some((pattern) => pattern.test(text));
}

const EMERGENCY_ADVICE =
  "This may be a medical emergency. Call your local emergency number or go to the nearest emergency department immediately. Do not wait for an online consultation or chatbot guidance.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryableStatus(status, errorStatus) {
  return (
    status === 429 ||
    status === 500 ||
    status === 503 ||
    status === 502 ||
    errorStatus === "UNAVAILABLE" ||
    errorStatus === "RESOURCE_EXHAUSTED" ||
    errorStatus === "INTERNAL"
  );
}

function buildGeminiContents(history, message) {
  const contents = [];
  const pushTurn = (role, text) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text += `\n\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  };

  for (const item of history) {
    const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
    pushTurn(role, item.text);
  }
  pushTurn("user", message);
  return contents;
}

async function requestGeminiModel(model, contents) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.googleApiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents,
        generationConfig: { temperature: 0.3, maxOutputTokens: 2048, responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(25_000),
    },
  );

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const err = new Error(body?.error?.message || `Gemini HTTP ${response.status}`);
    err.status = response.status;
    err.googleStatus = body?.error?.status || `HTTP ${response.status}`;
    throw err;
  }

  const candidate = body?.candidates?.[0];
  if (candidate?.finishReason === "SAFETY") {
    throw new AppError(
      400,
      "I could not process that request. Please describe general symptoms or ask about which specialist to visit.",
      "AI_SAFETY_BLOCK",
    );
  }

  // Ignore internal "thought" parts when reading generated JSON.
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts.filter((part) => !part.thought).map((part) => part.text || "").join("").trim();
  if (!text) {
    const err = new Error(`Empty Gemini response (${candidate?.finishReason || "unknown"})`);
    err.status = 503;
    err.googleStatus = "EMPTY_RESPONSE";
    throw err;
  }
  return text;
}

function parseGeminiPayload(text) {
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        // fall through to plain-text reply
      }
    }
    return {
      reply: text,
      suggestedDepartment: "General Medicine",
      urgency: "routine",
      careAdvice: [],
    };
  }
}

async function callGemini(message, history = []) {
  if (!env.googleApiKey) {
    throw new AppError(503, "AI Health Assistant is not configured on the server", "SERVICE_UNAVAILABLE");
  }

  const contents = buildGeminiContents(history, message);
  let lastError = null;

  for (const model of MODEL_CANDIDATES) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const text = await requestGeminiModel(model, contents);
        return parseGeminiPayload(text);
      } catch (error) {
        if (error instanceof AppError) throw error;
        lastError = error;
        const retryable =
          !error.status ||
          isRetryableStatus(error.status, error.googleStatus) ||
          error.name === "TimeoutError" ||
          error.name === "AbortError";
        // 404 means the model is unavailable to this key — move to next candidate immediately.
        if (error.status === 404) break;
        if (!retryable) {
          throw new AppError(502, "AI service rejected the request. Please rephrase your message.", "AI_UNAVAILABLE");
        }
        if (attempt === 0) {
          await sleep(400 + Math.floor(Math.random() * 300));
        }
      }
    }
  }

  console.error("[CareSync AI] Gemini unavailable after retries:", lastError?.googleStatus || lastError?.status || lastError?.message);
  throw new AppError(502, "AI service temporarily unavailable. Please try again in a moment.", "AI_UNAVAILABLE");
}

const SPECIALIST_PROJECTION = {
  name: 1,
  specialty: 1,
  profileImage: 1,
  image: 1,
  consultationFee: 1,
  location: 1,
  ratingAverage: 1,
  ratingCount: 1,
};

function serializeSpecialist(doc) {
  return {
    id: String(doc._id),
    name: doc.name || "",
    specialty: doc.specialty || "",
    profileImage: doc.profileImage || doc.image || "",
    consultationFee: doc.consultationFee === undefined ? null : Number(doc.consultationFee),
    location: doc.location || "",
    ratingAverage: Number(doc.ratingAverage || 0),
  };
}

async function getSuggestedSpecialists(departmentName, limit = 3) {
  const doctors = await col(COLLECTIONS.USERS)
    .find(
      {
        role: "operator",
        verificationStatus: "verified",
        accountStatus: "active",
        $or: [
          { specialty: new RegExp(String(departmentName || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
          { departmentName: departmentName },
        ],
      },
      { projection: SPECIALIST_PROJECTION },
    )
    .sort({ ratingAverage: -1, ratingCount: -1 })
    .limit(limit)
    .toArray();

  if (doctors.length > 0) return doctors.map(serializeSpecialist);

  const fallback = await col(COLLECTIONS.USERS)
    .find(
      { role: "operator", verificationStatus: "verified", accountStatus: "active" },
      { projection: SPECIALIST_PROJECTION },
    )
    .sort({ ratingAverage: -1, ratingCount: -1 })
    .limit(limit)
    .toArray();
  return fallback.map(serializeSpecialist);
}

async function getHealthGuidance(rawMessage, rawHistory = []) {
  const message = typeof rawMessage === "string" ? rawMessage.trim().slice(0, 1200) : "";
  if (!message) {
    throw new AppError(400, "Please enter a health question or describe your symptoms", "VALIDATION_ERROR");
  }

  // Emergency signs are detected server-side before any AI call so care is never delayed.
  if (isEmergencyMessage(message)) {
    return {
      reply: EMERGENCY_ADVICE,
      suggestedDepartment: "Emergency Care",
      urgency: "emergency",
      careAdvice: ["Call local emergency services now", "Do not drive yourself if you feel faint or weak", "Seek in-person emergency evaluation immediately"],
      specialists: [],
      disclaimer: "CareSync Assist provides general health information only, not a diagnosis or substitute for emergency or professional medical care.",
    };
  }

  // Keep recent conversational context so follow-up questions work naturally.
  const history = (Array.isArray(rawHistory) ? rawHistory : [])
    .filter((item) => item && typeof item.text === "string" && item.text.trim())
    .slice(-12)
    .map((item) => ({
      role: item.role === "assistant" || item.role === "model" ? "assistant" : "user",
      text: item.text.trim().slice(0, 1500),
    }));

  const ai = await callGemini(message, history);
  const urgency = isEmergencyMessage(`${ai.reply || ""} ${(ai.careAdvice || []).join(" ")}`)
    ? "emergency"
    : ["routine", "urgent", "emergency"].includes(ai.urgency)
      ? ai.urgency
      : "routine";

  const department = String(ai.suggestedDepartment || "General Medicine").slice(0, 80);
  const specialists = await getSuggestedSpecialists(department);

  return {
    reply: urgency === "emergency" ? `${EMERGENCY_ADVICE}\n\n${ai.reply || ""}` : ai.reply || "",
    suggestedDepartment: department,
    urgency,
    careAdvice: Array.isArray(ai.careAdvice) ? ai.careAdvice.slice(0, 3).map(String) : [],
    specialists,
    disclaimer: "CareSync Assist provides general health information only, not a diagnosis, prescription, or substitute for professional medical care.",
  };
}

module.exports = { getHealthGuidance, isEmergencyMessage };
