export interface Env {
  DB: D1Database;
  MEDIA: R2Bucket;
  TASK_QUEUE: Queue;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  ADMIN_TOKEN?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
  APP_NAME?: string;
  APPROVAL_REQUIRED?: string;
  DEFAULT_TIMEZONE?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  YOUTUBE_REFRESH_TOKEN?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
}

type Task = {
  id: string;
  task_type: string;
  prompt: string;
  status: string;
  result_json?: string | null;
  created_at: string;
  updated_at: string;
};

const now = () => new Date().toISOString();
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });

function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS");
  headers.set("access-control-allow-headers", "content-type,authorization,x-telegram-bot-api-secret-token");
  return new Response(response.body, { status: response.status, headers });
}

async function log(env: Env, event: string, detail = "", taskId: string | null = null) {
  await env.DB.prepare(
    "INSERT INTO activity_logs (task_id,event,detail,created_at) VALUES (?,?,?,?)"
  ).bind(taskId, event, detail.slice(0, 2000), now()).run();
}

async function telegram(env: Env, chatId: string | number, text: string) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
  });
}

function adminAuthorized(request: Request, env: Env): boolean {
  if (!env.ADMIN_TOKEN) return false;
  return request.headers.get("authorization") === `Bearer ${env.ADMIN_TOKEN}`;
}

async function createTask(env: Env, prompt: string, taskType = "content_plan"): Promise<string> {
  const id = crypto.randomUUID();
  const timestamp = now();
  const approvalRequired = env.APPROVAL_REQUIRED !== "false";
  const status = approvalRequired ? "pending_approval" : "queued";
  await env.DB.prepare(
    "INSERT INTO tasks (id,task_type,prompt,status,created_at,updated_at) VALUES (?,?,?,?,?,?)"
  ).bind(id, taskType, prompt, status, timestamp, timestamp).run();
  await log(env, "task_created", prompt, id);
  if (!approvalRequired) {
    await env.TASK_QUEUE.send({ taskId: id });
  }
  return id;
}

async function callAI(env: Env, prompt: string): Promise<string> {
  if (!env.AI_API_KEY) {
    throw new Error("AI_API_KEY belum dikonfigurasi. Tambahkan API key AI di Worker Settings > Variables and Secrets.");
  }
  const base = (env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${env.AI_API_KEY}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: env.AI_MODEL || "gpt-4o-mini",
      temperature: 0.7,
      messages: [
        {
          role: "system",
          content: "Kamu adalah AI Content Strategist untuk pemasaran digital Indonesia. Berikan output terstruktur, faktual, tidak membuat klaim produk yang tidak terbukti, dan tandai informasi yang perlu diverifikasi."
        },
        { role: "user", content: prompt }
      ]
    })
  });
  const data = await response.json() as any;
  if (!response.ok) throw new Error(data?.error?.message || `AI provider error: ${response.status}`);
  return data?.choices?.[0]?.message?.content || "AI tidak mengembalikan konten.";
}

async function processTask(env: Env, taskId: string) {
  const task = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(taskId).first<Task>();
  if (!task) throw new Error("Task tidak ditemukan.");
  await env.DB.prepare("UPDATE tasks SET status='processing',updated_at=? WHERE id=?").bind(now(), taskId).run();
  await log(env, "task_processing", "AI sedang memproses tugas.", taskId);
  try {
    const result = await callAI(env, task.prompt);
    await env.DB.prepare(
      "UPDATE tasks SET status='completed',result_json=?,updated_at=?,completed_at=? WHERE id=?"
    ).bind(JSON.stringify({ content: result }), now(), now(), taskId).run();
    await log(env, "task_completed", "Hasil AI berhasil dibuat.", taskId);
    if (env.TELEGRAM_CHAT_ID) {
      await telegram(env, env.TELEGRAM_CHAT_ID, `✅ Tugas selesai\nID: ${taskId}\n\n${result.slice(0, 3500)}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown processing error";
    await env.DB.prepare("UPDATE tasks SET status='failed',error_text=?,updated_at=? WHERE id=?")
      .bind(message, now(), taskId).run();
    await log(env, "task_failed", message, taskId);
    throw error;
  }
}

async function handleTelegram(request: Request, env: Env): Promise<Response> {
  const secret = request.headers.get("x-telegram-bot-api-secret-token");
  if (env.TELEGRAM_WEBHOOK_SECRET && secret !== env.TELEGRAM_WEBHOOK_SECRET) {
    return json({ ok: false, error: "Invalid Telegram webhook secret" }, 401);
  }
  const update = await request.json() as any;
  const message = update.message;
  if (!message?.text || !message?.chat?.id) return json({ ok: true });
  const chatId = message.chat.id;
  const text = String(message.text).trim();

  if (env.TELEGRAM_CHAT_ID && String(chatId) !== String(env.TELEGRAM_CHAT_ID)) {
    await telegram(env, chatId, "Akses ditolak. Chat ID ini belum diizinkan.");
    return json({ ok: true });
  }

  if (text === "/start" || text === "/help") {
    await telegram(env, chatId,
      "AI COMMAND CENTER siap menerima perintah.\\n\\n" +
      "Perintah:\\n/status - status sistem\\n/new <instruksi> - buat tugas AI\\n/pending - lihat tugas menunggu persetujuan\\n/approve <task_id> - setujui dan jalankan tugas\\n\\n" +
      "Contoh: /new Buat 3 ide video affiliate produk perlengkapan rumah untuk TikTok dan YouTube Shorts."
    );
  } else if (text === "/status") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM tasks").first<{ total: number }>();
    await telegram(env, chatId, `🟢 AI COMMAND CENTER aktif. Total tugas: ${row?.total ?? 0}`);
  } else if (text === "/pending") {
    const result = await env.DB.prepare(
      "SELECT id,task_type,prompt,created_at FROM tasks WHERE status='pending_approval' ORDER BY created_at DESC LIMIT 5"
    ).all<any>();
    const rows = result.results || [];
    await telegram(env, chatId, rows.length
      ? rows.map((r: any) => `ID: ${r.id}\\n${r.prompt.slice(0, 220)}\\nSetujui: /approve ${r.id}`).join("\\n\\n")
      : "Tidak ada tugas yang menunggu persetujuan.");
  } else if (text.startsWith("/new ")) {
    const prompt = text.slice(5).trim();
    if (prompt.length < 8) {
      await telegram(env, chatId, "Instruksi terlalu pendek. Jelaskan tugas yang ingin dibuat.");
    } else {
      const id = await createTask(env, prompt);
      await telegram(env, chatId,
        `📥 Tugas diterima.\\nID: ${id}\\nStatus: menunggu persetujuan.\\nKetik /approve ${id} untuk menjalankan.`
      );
    }
  } else if (text.startsWith("/approve ")) {
    const id = text.slice(9).trim();
    const task = await env.DB.prepare("SELECT id,status FROM tasks WHERE id=?").bind(id).first<{id:string,status:string}>();
    if (!task) {
      await telegram(env, chatId, "Task ID tidak ditemukan.");
    } else if (task.status !== "pending_approval") {
      await telegram(env, chatId, `Tugas tidak dapat disetujui. Status saat ini: ${task.status}`);
    } else {
      await env.DB.prepare("UPDATE tasks SET status='queued',approved_at=?,updated_at=? WHERE id=?")
        .bind(now(), now(), id).run();
      await env.TASK_QUEUE.send({ taskId: id });
      await log(env, "task_approved", "Disetujui melalui Telegram.", id);
      await telegram(env, chatId, `👍 Tugas disetujui dan masuk antrean.\\nID: ${id}`);
    }
  } else {
    await telegram(env, chatId, "Perintah tidak dikenali. Ketik /help.");
  }
  return json({ ok: true });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/health") return json({ ok: true, app: env.APP_NAME || "AI COMMAND CENTER", time: now() });
  if (path === "/telegram/webhook" && request.method === "POST") return handleTelegram(request, env);
  if (path === "/" || path === "/dashboard") {
    return new Response(DASHBOARD_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
  }

  if (path.startsWith("/api/")) {
    if (!adminAuthorized(request, env)) return json({ error: "Unauthorized. Configure ADMIN_TOKEN and send Authorization: Bearer <token>." }, 401);
    if (path === "/api/tasks" && request.method === "GET") {
      const result = await env.DB.prepare(
        "SELECT id,task_type,prompt,status,error_text,created_at,updated_at,completed_at FROM tasks ORDER BY created_at DESC LIMIT 100"
      ).all();
      return json(result.results || []);
    }
    if (path === "/api/logs" && request.method === "GET") {
      const result = await env.DB.prepare(
        "SELECT id,task_id,event,detail,created_at FROM activity_logs ORDER BY id DESC LIMIT 100"
      ).all();
      return json(result.results || []);
    }
    if (path === "/api/tasks" && request.method === "POST") {
      const body = await request.json() as { prompt?: string };
      const prompt = String(body.prompt || "").trim();
      if (prompt.length < 8) return json({ error: "Prompt minimal 8 karakter." }, 400);
      const id = await createTask(env, prompt);
      return json({ id, status: env.APPROVAL_REQUIRED === "false" ? "queued" : "pending_approval" }, 201);
    }
    const approveMatch = path.match(/^\/api\/tasks\/([a-f0-9-]+)\/approve$/i);
    if (approveMatch && request.method === "POST") {
      const id = approveMatch[1];
      const task = await env.DB.prepare("SELECT id,status FROM tasks WHERE id=?").bind(id).first<{id:string,status:string}>();
      if (!task) return json({ error: "Task tidak ditemukan." }, 404);
      if (task.status !== "pending_approval") return json({ error: `Task berstatus ${task.status}.` }, 409);
      await env.DB.prepare("UPDATE tasks SET status='queued',approved_at=?,updated_at=? WHERE id=?").bind(now(),now(),id).run();
      await env.TASK_QUEUE.send({ taskId: id });
      await log(env, "task_approved", "Disetujui melalui dashboard.", id);
      return json({ id, status: "queued" });
    }
    return json({ error: "API endpoint tidak ditemukan." }, 404);
  }
  return json({ error: "Not found" }, 404);
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AI Command Center</title>
<style>
:root{color-scheme:dark;--bg:#0b1220;--panel:#121e30;--line:#26364d;--muted:#9aabc0;--text:#eef5ff;--accent:#f48120}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 Inter,system-ui,Arial,sans-serif}
main{max-width:1100px;margin:auto;padding:28px 18px}.top{display:flex;justify-content:space-between;align-items:center;gap:15px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:12px}.logo{width:42px;height:42px;border-radius:12px;background:var(--accent);display:grid;place-items:center;font-weight:900;color:#111}
h1{font-size:22px;margin:0}p{color:var(--muted);margin:4px 0}.pill{border:1px solid #28634a;color:#8ce0ae;border-radius:30px;padding:6px 11px;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:22px 0}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px}
.metric{font-size:28px;font-weight:750}.label{font-size:12px;color:var(--muted)}
h2{font-size:16px;margin:0 0 13px}.form{display:flex;gap:10px;flex-wrap:wrap}input,textarea{width:100%;background:#0b1627;color:var(--text);border:1px solid var(--line);border-radius:10px;padding:12px;font:inherit}
textarea{min-height:100px;resize:vertical;flex:1 1 400px}button{background:var(--accent);color:#16110c;border:0;border-radius:10px;padding:11px 16px;font-weight:750;cursor:pointer}
button.secondary{background:#26364d;color:var(--text)}.row{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid var(--line);align-items:flex-start}
.small{font-size:12px;color:var(--muted);overflow-wrap:anywhere}.status{font-size:12px;border-radius:20px;padding:4px 8px;background:#26364d;white-space:nowrap}
#notice{margin-top:10px;color:#9ce4b4}.wide{grid-column:1/-1}
@media(max-width:700px){.grid{grid-template-columns:1fr}.top{align-items:flex-start}}
</style></head><body><main>
<div class="top"><div class="brand"><div class="logo">AI</div><div><h1>AI COMMAND CENTER</h1><p>Multi-Agent Digital Marketing Control Panel</p></div></div><span class="pill">CORE ONLINE</span></div>
<div class="grid">
<div class="card"><div class="metric" id="total">—</div><div class="label">TOTAL TASKS</div></div>
<div class="card"><div class="metric" id="pending">—</div><div class="label">WAITING APPROVAL</div></div>
<div class="card"><div class="metric" id="done">—</div><div class="label">COMPLETED</div></div>
<div class="card wide"><h2>Buat tugas AI</h2><p>Masukkan instruksi. Secara default, tugas menunggu persetujuan sebelum diproses.</p>
<div class="form"><textarea id="prompt" placeholder="Contoh: Buat 3 ide video affiliate untuk produk perlengkapan rumah, target Indonesia. Sertakan hook, script, caption, dan hashtag."></textarea><button id="create">Buat tugas</button></div><div id="notice"></div></div>
<div class="card wide"><div class="top"><h2>Daftar tugas</h2><button class="secondary" id="refresh">Refresh</button></div><div id="tasks" class="small">Masukkan Admin API Token untuk memuat data.</div></div>
<div class="card wide"><h2>Konfigurasi koneksi</h2><p>Dashboard ini membutuhkan Admin API Token untuk membaca dan membuat tugas. Token tidak disimpan di browser oleh aplikasi ini.</p>
<input id="token" type="password" placeholder="Admin API Token"><p class="small">Integrasi Telegram, AI provider, dan platform sosial diatur melalui Worker Settings → Variables and Secrets.</p></div>
</div></main>
<script>
const $=id=>document.getElementById(id);
const headers=()=>({authorization:'Bearer '+$('token').value,'content-type':'application/json'});
async function load(){if(!$('token').value){$('tasks').textContent='Masukkan Admin API Token terlebih dahulu.';return}
try{const r=await fetch('/api/tasks',{headers:headers()});if(!r.ok)throw new Error('API '+r.status);const rows=await r.json();
$('total').textContent=rows.length;$('pending').textContent=rows.filter(x=>x.status==='pending_approval').length;$('done').textContent=rows.filter(x=>x.status==='completed').length;
$('tasks').innerHTML=rows.map(x=>'<div class="row"><div><b>'+esc(x.task_type)+'</b><div>'+esc(x.prompt)+'</div><div class="small">'+esc(x.id)+' · '+esc(x.created_at)+'</div></div><span class="status">'+esc(x.status)+'</span></div>').join('')||'Belum ada tugas.';
}catch(e){$('tasks').textContent='Gagal memuat: '+e.message}}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
$('refresh').onclick=load;
$('create').onclick=async()=>{const prompt=$('prompt').value.trim();if(prompt.length<8){$('notice').textContent='Instruksi minimal 8 karakter.';return}
try{const r=await fetch('/api/tasks',{method:'POST',headers:headers(),body:JSON.stringify({prompt})});const d=await r.json();if(!r.ok)throw new Error(d.error||r.status);$('notice').textContent='Tugas dibuat: '+d.id+' · '+d.status;$('prompt').value='';load()}catch(e){$('notice').textContent='Gagal: '+e.message}};
</script></body></html>`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try { return cors(await route(request, env)); }
    catch (error) {
      const message = error instanceof Error ? error.message : "Internal server error";
      return cors(json({ error: message }, 500));
    }
  },

  async queue(batch: MessageBatch<{ taskId: string }>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      try {
        await processTask(env, message.body.taskId);
        message.ack();
      } catch {
        message.retry();
      }
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(log(env, "cron_heartbeat", "Scheduled trigger berjalan."));
  }
};
