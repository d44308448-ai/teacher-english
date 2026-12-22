import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import rateLimit from "express-rate-limit";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

app.set("trust proxy", 1);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "*")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("CORS ruxsat berilmagan"));
    },
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
  })
);

app.use(express.json({ limit: "2mb" }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_MAX) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Juda ko‘p so‘rov yuborildi. Biroz kutib, qayta urinib ko‘ring." },
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// index.html ni ham public/, ham asosiy papkadan ochish
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    mode: GEMINI_API_KEY ? "live" : "missing_api_key",
    model: GEMINI_MODEL,
  });
});

function buildPrompt({ action, topic, level, sourceType, sourceText, question }) {
  const safeLevel = level || "B1";
  const safeTopic = topic || "Umumiy ingliz tili grammatikasi";
  const trimmedSource = typeof sourceText === "string" ? sourceText.slice(0, 25000) : "";

  if (action === "chat") {
    return [
      "Sen o‘zbek tilida sodda, samimiy va aniq tushuntiradigan professional ingliz tili o‘qituvchisisan.",
      `Mavzu: ${safeTopic}`,
      `O‘quvchi darajasi (CEFR): ${safeLevel}`,
      trimmedSource ? `Dars/manba konteksti:\n${trimmedSource}` : "",
      `O‘quvchi savoli:\n${question || ""}`,
      "Javobni o‘zbek tilida, kerakli joylarda inglizcha misollar va ularning o‘zbekcha tarjimasi bilan yoz.",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return `Sen o‘zbek tilida dars o‘tadigan professional ingliz tili o‘qituvchisisan.
Quyidagi mavzu va manba asosida ${safeLevel} darajaga mos, sodda o‘zbek tilida TO‘LIQ dars JSON obyektini yarat.
Faqat va faqat toza JSON qaytar (hech qanday markdown \`\`\` belgisiz).

Mavzu: ${safeTopic}
CEFR darajasi: ${safeLevel}
Manba turi: ${sourceType || "topic"}
Manba matni: ${trimmedSource || "Faqat mavzu nomi berilgan"}

JSON tuzilmasi AYNAN quyidagicha bo‘lsin:
{
  "title": "${safeTopic}",
  "level": "${safeLevel}",
  "sourceLabel": "Gemini AI (${GEMINI_MODEL})",
  "sourceFaithfulness": "Qisqa izoh (o‘zbek tilida)",
  "warnings": [],
  "intro": {
    "about": "Mavzu nima haqida?",
    "why": "Nima uchun kerak?",
    "where": "Qayerda ishlatiladi?",
    "daily": "Kundalik hayotda qo‘llanilishi"
  },
  "rules": [
    {
      "name": "1. Qoida nomi",
      "explanation": "Sodda o‘zbekcha tushuntirish",
      "formula": "Formula",
      "why": "Nima uchun shunday?",
      "examples": [
        { "en": "English sentence", "uz": "O‘zbekcha tarjima" },
        { "en": "English sentence 2", "uz": "O‘zbekcha tarjima 2" }
      ],
      "mistake": "Xato va to‘g‘ri shakli",
      "exception": "Istisno yoki eslatma"
    }
  ],
  "lifeExamples": [
    { "cat": "Kundalik hayot", "en": "English sentence", "uz": "O‘zbekcha tarjima" }
  ],
  "comparison": {
    "title": "Taqqoslash jadvali nomi",
    "headers": ["Belgi", "1-holat", "2-holat"],
    "rows": [["Qator", "Qiymat 1", "Qiymat 2"]]
  },
  "summary": "Qisqa yakuniy xulosa",
  "keyTakeaways": ["Muhim fikr 1", "Muhim fikr 2", "Muhim fikr 3"],
  "quizBasic": [
    {
      "q": "Savol matni",
      "opts": ["A variant", "B variant", "C variant", "D variant"],
      "ans": 0,
      "exp": "O‘zbekcha izoh"
    }
  ],
  "quizHard": [
    {
      "q": "Murakkabroq savol",
      "opts": ["A variant", "B variant", "C variant", "D variant"],
      "ans": 0,
      "exp": "O‘zbekcha izoh"
    }
  ]
}

Talablar:
- "rules" ichida kamida 2-3 ta to‘liq qoida bo‘lsin.
- "lifeExamples" ichida 6 ta hayotiy misol (Kundalik hayot, Universitet, Oila, Ta’lim, Ish, IELTS) bo‘lsin.
- "quizBasic" ichida 10 ta, "quizHard" ichida 5 ta sifatli test savoli bo‘lsin.
- Har bir savolda "ans" — to‘g‘ri javob indeksi (0, 1, 2 yoki 3).`;
}

app.post("/api/teacher-english", apiLimiter, async (req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(500).json({
      error: "Serverda GEMINI_API_KEY muhit o‘zgaruvchisi sozlanmagan.",
    });
  }

  const {
    action = "generate_lesson",
    topic,
    level,
    sourceType,
    sourceText,
    question,
  } = req.body || {};

  if (!["generate_lesson", "chat"].includes(action)) {
    return res.status(400).json({
      error: "Noto‘g‘ri action qiymati. Faqat 'generate_lesson' yoki 'chat' qabul qilinadi.",
    });
  }

  if (action === "chat" && (!question || !String(question).trim())) {
    return res.status(400).json({ error: "Savol (question) bo‘sh bo‘lishi mumkin emas." });
  }

  if (action === "generate_lesson" && !topic && !sourceText) {
    return res.status(400).json({ error: "Mavzu nomi (topic) yoki manba matni (sourceText) kerak." });
  }

  const prompt = buildPrompt({ action, topic, level, sourceType, sourceText, question });
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    GEMINI_MODEL
  )}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const generationConfig =
    action === "chat"
      ? { temperature: 0.6 }
      : { temperature: 0.4, responseMimeType: "application/json" };

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    const apiResponse = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      }),
    });

    clearTimeout(timeoutId);

    const data = await apiResponse.json();

    if (!apiResponse.ok) {
      const apiMsg = data?.error?.message || "Gemini API xatoligi yuz berdi.";
      console.error("Gemini API error:", apiResponse.status, apiMsg);
      return res.status(apiResponse.status >= 500 ? 502 : apiResponse.status).json({
        error: "AI xizmatidan javob olishda xatolik yuz berdi.",
        details: process.env.NODE_ENV === "production" ? undefined : apiMsg,
      });
    }

    const text =
      data?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("")
        .trim() || "";

    if (!text) {
      return res.status(502).json({
        error: "AI bo‘sh javob qaytardi. Qayta urinib ko‘ring.",
      });
    }

    if (action === "chat") {
      return res.status(200).json({ reply: text });
    }

    try {
      const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const lessonObj = JSON.parse(cleaned);
      if (!lessonObj.title) lessonObj.title = topic || "Yangi dars";
      lessonObj.id = lessonObj.id || `ai-${Date.now()}`;
      return res.status(200).json({ lesson: lessonObj });
    } catch (parseErr) {
      console.error("JSON parse error:", parseErr.message);
      return res.status(502).json({
        error: "AI dars JSON formatini noto‘g‘ri qaytardi. Qayta urinib ko‘ring.",
      });
    }
  } catch (err) {
    if (err.name === "AbortError") {
      return res.status(504).json({ error: "AI serverdan javob kutish vaqti tugadi." });
    }
    console.error("Server error:", err);
    return res.status(500).json({ error: "Ichki server xatoligi yuz berdi." });
  }
});

app.use("/api/*", (_req, res) => {
  res.status(404).json({ error: "API manzil topilmadi." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Teacher English backend http://0.0.0.0:${PORT} manzilida ishlamoqda`);
});
