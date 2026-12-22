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
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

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
app.use(express.static(path.join(__dirname, "public")));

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

  return [
    "Sen ingliz tili o‘qituvchisisan. Quyidagi material asosida o‘zbek tilida eng sodda, tizimli va amaliy dars tayyorla.",
    `Mavzu: ${safeTopic}`,
    `O‘quvchi darajasi (CEFR): ${safeLevel}`,
    `Manba turi: ${sourceType || "topic"}`,
    trimmedSource
      ? `Ajratilgan manba matni:\n${trimmedSource}`
      : "Qo‘shimcha matn berilmagan — mavzuni noldan tushuntir.",
    `Dars tarkibida albatta bo‘lsin:
1. Qisqa va sodda tushuntirish (o‘zbek tilida)
2. Asosiy qoida va formulalar
3. Hayotiy inglizcha misollar (tarjimasi va izohi bilan)
4. Ko‘p uchraydigan xatolar va maslahatlar
5. 5 ta amaliy mashq (oxirida javoblari bilan)`,
  ].join("\n\n");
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

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000);

    const apiResponse = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: action === "chat" ? 0.6 : 0.4,
        },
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

    return res.status(200).json(action === "chat" ? { reply: text } : { lesson: text });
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
