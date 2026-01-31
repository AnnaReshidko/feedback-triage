import { Ai } from "@cloudflare/ai";
async function analyzeWithAI(env: any, text: string) {
  const ai = new Ai(env.AI);

  const prompt = `You are a feedback triage assistant.
Return STRICT JSON with keys: category, urgency, sentiment, summary.
Rules:
- category: one of ["bug","feature_request","ux","billing","other"]
- urgency: one of ["high","medium","low"]
- sentiment: one of ["positive","neutral","negative"]
- summary: <= 140 characters.
Feedback: ${JSON.stringify(text)}`;

  const res: any = await ai.run("@cf/meta/llama-3.1-8b-instruct", {
    messages: [
      { role: "system", content: "Return only valid JSON. No extra text." },
      { role: "user", content: prompt },
    ],
  });

  // Cloudflare returns model output in a few shapes; handle common ones:
  const raw =
    res?.response ??
    res?.result ??
    res?.output_text ??
    (typeof res === "string" ? res : JSON.stringify(res));

  // Try to parse JSON out of it safely
  const firstBrace = raw.indexOf("{");
  const lastBrace = raw.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1) throw new Error("AI output not JSON");

  const jsonStr = raw.slice(firstBrace, lastBrace + 1);
  const parsed = JSON.parse(jsonStr);

  return {
    category: parsed.category ?? "other",
    urgency: parsed.urgency ?? "low",
    sentiment: parsed.sentiment ?? "neutral",
    summary: parsed.summary ?? (text.length > 80 ? text.slice(0, 77) + "..." : text),
  };
}
export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url);

    // 1) POST /api/feedback  -> insert feedback into D1
    if (url.pathname === "/api/feedback" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as any;

      const source = (body?.source ?? "unknown").toString();
      const text = (body?.text ?? "").toString().trim();

      if (!text) {
        return new Response("Missing 'text' in body", { status: 400 });
      }

      // Placeholder analysis (we’ll improve later)
const lower = text.toLowerCase();

let category = "other";
let urgency = "low";
let sentiment = "neutral";
let summary = text.length > 80 ? text.slice(0, 77) + "..." : text;

try {
  const aiResult = await analyzeWithAI(env, text);
  category = aiResult.category;
  urgency = aiResult.urgency;
  sentiment = aiResult.sentiment;
  summary = aiResult.summary;
} catch (e) {
  console.log("AI ERROR:", e);
// fallback: keep defaults if AI fails
}

      const stmt = env.DB.prepare(
        `INSERT INTO feedback (source, text, category, sentiment, urgency, summary)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(source, text, category, sentiment, urgency, summary);

      const result = await stmt.run();

      return Response.json({ ok: true, insertedId: result.meta.last_row_id });
    }

    // 2) GET /api/feedback -> list latest feedback
    if (url.pathname === "/api/feedback" && request.method === "GET") {
      const res = await env.DB.prepare(
        `SELECT * FROM feedback ORDER BY created_at DESC LIMIT 50`
      ).all();

      return Response.json({ ok: true, rows: res.results });
    }

    // 3) Homepage
    if (url.pathname === "/") {
      const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Feedback Triage</title>
  </head>
  <body style="font-family: system-ui; max-width: 720px; margin: 40px auto; padding: 0 16px;">
    <h1>Feedback Triage (Prototype)</h1>

    <p>Paste feedback, save it, and see it in a list (D1-backed).</p>

    <label>Source:</label>
    <select id="source">
      <option value="support">support</option>
      <option value="twitter">twitter</option>
      <option value="github">github</option>
      <option value="other">other</option>
    </select>

    <br/><br/>

    <textarea id="text" rows="6" style="width: 100%;" placeholder="Paste feedback here..."></textarea>
    <br/><br/>
    <button id="save">Save feedback</button>
    <button id="refresh">Refresh list</button>

    <pre id="out" style="background:#f6f6f6; padding:12px; border-radius:8px; overflow:auto;"></pre>

    <script>
      const out = document.getElementById("out");
      const txt = document.getElementById("text");
      const src = document.getElementById("source");

      async function refresh() {
        const r = await fetch("/api/feedback");
        const j = await r.json();
        out.textContent = JSON.stringify(j, null, 2);
      }

      document.getElementById("save").addEventListener("click", async () => {
        const payload = { source: src.value, text: txt.value };
        const r = await fetch("/api/feedback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const j = await r.json();
        out.textContent = JSON.stringify(j, null, 2);
      });

      document.getElementById("refresh").addEventListener("click", refresh);

      refresh();
    </script>
  </body>
</html>`;
      return new Response(html, { headers: { "content-type": "text/html; charset=UTF-8" } });
    }

    return new Response("Not found", { status: 404 });
  },
};

