
/**
 * Lika AI Studio Worker
 * AI Video + AI Image + AI Voice (MP3)
 */
export interface Env {
  readonly ALLOWED_ORIGINS: string;
  readonly HF_SPACE_BASE: string;
  readonly HF_FN_NAME: string;
  readonly AI: Ai;
  readonly APIPEDIA_API_KEY?: string;
}

const DEFAULT_NEGATIVE_PROMPT =
  "色调艳丽, 过曝, 静态, 细节模糊不清, 字幕, 风格, 作品, 画作, 画面, 静止, 整体发灰, " +
  "最差质量, 低质量, JPEG压缩残留, 丑陋的, 残缺的, 多余的手指, 画得不好的手部, " +
  "画得不好的脸部, 畸形的, 毁容的, 形态畸形的肢体, 手指融合, 静止不动的画面, " +
  "杂乱的背景, 三条腿, 背景人很多, 倒着走";

interface UserParams {
  prompt?: string;
  duration_seconds?: number;
  steps?: number;
}

interface ImageParams {
  prompt?: string;
  steps?: number;
}

interface TTSParams {
  text?: string;
  voice?: string;
  rate?: number;
  pitch?: number;
  volume?: number;
  bitrate?: number;
  server?: number;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("Origin") ?? "";

    if (req.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), origin, env);
    }

    if (req.method === "POST" && url.pathname === "/generate") {
      try {
        return withCors(await handleGenerate(req, env), origin, env);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return withCors(jsonResponse({ error: msg }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/image") {
      try {
        return withCors(await handleImage(req, env), origin, env);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return withCors(jsonResponse({ error: msg }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/tts") {
      try {
        return withCors(await handleTTS(req, env), origin, env);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return withCors(jsonResponse({ error: msg }, 500), origin, env);
      }
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return withCors(jsonResponse({ ok: true }), origin, env);
    }

    return withCors(jsonResponse({ error: "Not found" }, 404), origin, env);
  },
} satisfies ExportedHandler<Env>;

/** AI Voice: generate downloadable MP3 through APIPedia. */
async function handleTTS(req: Request, env: Env): Promise<Response> {
  if (!env.APIPEDIA_API_KEY) {
    return jsonResponse({ error: "APIPEDIA_API_KEY is not configured." }, 500);
  }

  const body = (await req.json().catch(() => null)) as TTSParams | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";

  if (!text) {
    return jsonResponse({ error: "Text is required." }, 400);
  }

  if (text.length > 5000) {
    return jsonResponse({ error: "Text must be 5000 characters or fewer." }, 400);
  }

  const allowedVoices = ["id-ID-ArdiNeural", "id-ID-GadisNeural"];
  const voice = allowedVoices.includes(body?.voice ?? "")
    ? body!.voice!
    : "id-ID-GadisNeural";

  const rate = clampInt(body?.rate ?? 0, -50, 100);
  const pitch = clampInt(body?.pitch ?? 0, -50, 50);
  const volume = clampInt(body?.volume ?? 0, -50, 50);
  const bitrate = body?.bitrate === 48 ? 48 : 96;
  const server = body?.server === 2 ? 2 : 1;

  const upstream = await fetch("https://api.apipedia.id/v1/tts", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.APIPEDIA_API_KEY}`,
      "Content-Type": "application/json",
      "Accept": "audio/mpeg",
    },
    body: JSON.stringify({
      text,
      voice,
      rate,
      pitch,
      volume,
      bitrate,
      server,
    }),
  });

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    return jsonResponse({
      error: `TTS provider error (${upstream.status}).`,
      detail: detail.slice(0, 500),
    }, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "audio/mpeg",
      "Content-Disposition": 'attachment; filename="lika-ai-voice.mp3"',
      "Cache-Control": "no-store",
    },
  });
}

/** Generate one JPEG using Cloudflare Workers AI FLUX.1 Schnell. */
async function handleImage(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => null)) as ImageParams | null;
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";

  if (!prompt) return jsonResponse({ error: "Prompt is required." }, 400);
  if (prompt.length > 2048) {
    return jsonResponse({ error: "Prompt must be 2048 characters or fewer." }, 400);
  }

  const steps = clampInt(body?.steps ?? 4, 4, 8);
  const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", {
    prompt,
    steps,
  });

  if (!result || typeof result.image !== "string") {
    throw new Error("Workers AI returned no image data.");
  }

  const binary = atob(result.image);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));

  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
      "Content-Disposition": 'inline; filename="lika-ai-image.jpg"',
    },
  });
}

/** Existing Wan 2.2 image-to-video flow. */
async function handleGenerate(req: Request, env: Env): Promise<Response> {
  const form = await req.formData();
  const image = form.get("image") as unknown;
  const paramsRaw = form.get("params");

  if (!(image instanceof File)) {
    return jsonResponse({ error: "Missing 'image' form field" }, 400);
  }

  if (image.size > 8 * 1024 * 1024) {
    return jsonResponse({ error: "Image must be 8 MB or smaller" }, 413);
  }

  const parsed = typeof paramsRaw === "string" ? safeJsonParse(paramsRaw) : null;
  const userParams: UserParams =
    parsed !== null && typeof parsed === "object" ? (parsed as UserParams) : {};

  const imageRef = await uploadImageToSpace(image, env);
  const eventId = await submitJob(imageRef, image.name, userParams, env);

  const upstream = await fetch(
    `${env.HF_SPACE_BASE}/gradio_api/call/${env.HF_FN_NAME}/${eventId}`,
    { method: "GET", headers: { Accept: "text/event-stream" } },
  );

  if (!upstream.ok || !upstream.body) {
    throw new Error(`Could not open result stream (${upstream.status}).`);
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

async function uploadImageToSpace(file: File, env: Env): Promise<string> {
  const fd = new FormData();
  fd.append("files", file, file.name || "input.png");

  const res = await fetch(`${env.HF_SPACE_BASE}/gradio_api/upload`, {
    method: "POST",
    body: fd,
  });

  if (!res.ok) {
    throw new Error(`Image upload failed (${res.status}). The Space may be sleeping or rate-limited.`);
  }

  const paths = (await res.json()) as string[];

  if (!Array.isArray(paths) || !paths[0]) {
    throw new Error("Upload returned an unexpected response shape.");
  }

  return paths[0];
}

async function submitJob(
  imagePath: string,
  origName: string,
  params: UserParams,
  env: Env,
): Promise<string> {
  const inputImage = {
    path: imagePath,
    url: `${env.HF_SPACE_BASE}/gradio_api/file=${imagePath}`,
    orig_name: origName,
    size: null,
    mime_type: null,
    meta: { _type: "gradio.FileData" },
  };

  const data = [
    inputImage,
    null,
    params.prompt?.trim() || "make this image come alive, cinematic motion, smooth animation",
    clampInt(params.steps ?? 6, 1, 12),
    DEFAULT_NEGATIVE_PROMPT,
    clampFloat(params.duration_seconds ?? 3.5, 0.5, 4.5),
    1,
    1,
    42,
    true,
    6,
    "UniPCMultistep",
    3.0,
    16,
    false,
    true,
  ];

  const res = await fetch(`${env.HF_SPACE_BASE}/gradio_api/call/${env.HF_FN_NAME}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data }),
  });

  if (!res.ok) throw new Error(`Job submission failed (${res.status}).`);

  const body = (await res.json()) as { event_id?: string };

  if (!body.event_id) {
    throw new Error("Job submission returned no event_id.");
  }

  return body.event_id;
}

function clampInt(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withCors(res: Response, origin: string, env: Env): Response {
  const allowed = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim());
  const headers = new Headers(res.headers);

  if (origin && allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }

  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  headers.set("Access-Control-Max-Age", "86400");

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}
