"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

// Stub the DB module before loading the AI service so unit tests never touch MongoDB.
const dbPath = require.resolve("../src/config/db");
const fakeSpecialists = [
  {
    _id: "66c0000000000000000000d1",
    name: "Dr. Mock Specialist",
    specialty: "Orthopedics",
    profileImage: "",
    consultationFee: 1200,
    location: "Dhaka",
    ratingAverage: 4.8,
  },
];

require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    COLLECTIONS: { USERS: "user" },
    col: () => ({
      find: () => ({
        sort() { return this; },
        limit() { return this; },
        async toArray() { return fakeSpecialists; },
      }),
    }),
  },
};

const { getHealthGuidance, isEmergencyMessage } = require("../src/services/ai");

function geminiOk(payload) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                { thought: true, text: "internal chain of thought that must be ignored" },
                { text: JSON.stringify(payload) },
              ],
            },
          },
        ],
      };
    },
  };
}

function geminiError(status, statusText) {
  return {
    ok: false,
    status,
    async json() {
      return { error: { message: `Simulated ${statusText}`, status: statusText } };
    },
  };
}

test("isEmergencyMessage flags red-flag symptoms and ignores routine complaints", () => {
  const emergencies = [
    "I have severe chest pain radiating to my left arm",
    "I can't breathe and feel like I am choking",
    "My face is drooping and I have slurred speech since morning",
    "He is unconscious and not responding",
    "I feel suicidal and want to end my life",
  ];
  for (const text of emergencies) {
    assert.equal(isEmergencyMessage(text), true, `expected emergency: ${text}`);
  }

  const routine = [
    "Hello",
    "I have a mild knee pain when climbing stairs",
    "Which specialist should I see for acne?",
  ];
  for (const text of routine) {
    assert.equal(isEmergencyMessage(text), false, `expected non-emergency: ${text}`);
  }
});

test("getHealthGuidance rejects blank input with 400 before calling Gemini", async (t) => {
  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    throw new Error("fetch should not be called");
  });

  await assert.rejects(() => getHealthGuidance("   "), (err) => {
    assert.equal(err.statusCode, 400);
    assert.equal(err.code, "VALIDATION_ERROR");
    return true;
  });
  assert.equal(fetchCalls, 0);
});

test("emergency guidance short-circuits Gemini immediately and keeps disclaimer", async (t) => {
  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    throw new Error("Gemini must not be called for emergencies");
  });

  const result = await getHealthGuidance("I am having chest pain and shortness of breath");
  assert.equal(result.urgency, "emergency");
  assert.equal(result.suggestedDepartment, "Emergency Care");
  assert.deepEqual(result.specialists, []);
  assert.match(result.reply, /emergency/i);
  assert.match(result.disclaimer, /not a diagnosis/i);
  assert.equal(fetchCalls, 0);
});

test("non-emergency chat retries on 503 high-demand, filters thoughts, sends mapped history, and keeps disclaimer", async (t) => {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return geminiError(503, "UNAVAILABLE");
    }
    return geminiOk({
      reply: "For ongoing knee pain, an Orthopedics specialist can assess joint mobility. General information only, not a diagnosis.",
      suggestedDepartment: "Orthopedics",
      urgency: "routine",
      careAdvice: ["Avoid heavy lifting", "Apply ice for short intervals"],
    });
  });

  const history = [
    { role: "user", text: "My knee hurts" },
    { role: "user", text: "Especially on stairs" },
    { role: "assistant", text: "How long has this been going on?" },
  ];
  const result = await getHealthGuidance("Which department should I visit?", history);

  assert.equal(bodies.length, 2, "expected one retry after 503");
  assert.match(bodies[0].systemInstruction.parts[0].text, /NEVER claim to diagnose/);

  const contents = bodies[1].contents;
  assert.deepEqual(contents.map((c) => c.role), ["user", "model", "user"]);
  assert.match(contents[0].parts[0].text, /My knee hurts\n\nEspecially on stairs/);
  assert.equal(contents[2].parts[0].text, "Which department should I visit?");

  assert.equal(result.urgency, "routine");
  assert.equal(result.suggestedDepartment, "Orthopedics");
  assert.doesNotMatch(result.reply, /internal chain of thought/);
  assert.ok(result.disclaimer.length > 20);
  assert.equal(result.specialists.length, 1);
  assert.equal(result.specialists[0].profileImage, "");
});

test("model fallback switches to next candidate on 404 without retrying the missing model", async (t) => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(String(url));
    if (urls.length === 1) return geminiError(404, "NOT_FOUND");
    return geminiOk({
      reply: "General skin care advice. This is not a diagnosis.",
      suggestedDepartment: "Dermatology",
      urgency: "routine",
      careAdvice: ["Use gentle cleanser"],
    });
  });

  const result = await getHealthGuidance("What helps mild acne?", []);
  assert.equal(urls.length, 2);
  assert.notEqual(urls[0], urls[1]);
  assert.equal(result.suggestedDepartment, "Dermatology");
});

test("non-retryable Gemini rejection returns a safe 502 AppError without leaking upstream details", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return geminiError(400, "INVALID_ARGUMENT");
  });

  await assert.rejects(() => getHealthGuidance("Routine health question"), (err) => {
    assert.equal(err.statusCode, 502);
    assert.equal(err.code, "AI_UNAVAILABLE");
    assert.doesNotMatch(err.message, /Simulated 400/);
    return true;
  });
  assert.equal(calls, 1);
});
