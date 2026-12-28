
/**
 * Lika AI Studio Worker
 * AI Video + AI Image + AI Voice MP3
 * Production Space URL is configured in worker/wrangler.toml.
 */

export interface Env {
  ALLOWED_ORIGINS: string;
  HF_SPACE_BASE: string;
  HF_FN_NAME: string;
  GRADIO_BRIDGE_URL?: string;
  AI: Ai;
  APIPEDIA_API_KEY?: string;
  LIKA_API_TOKEN?: string;
}

const DEFAULT_NEGATIVE_PROMPT =
  "blurry, low quality, chaotic, deformed, watermark, bad anatomy, shaky camera view point";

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

    // Private API for authorized external clients (for example, a configured GPT Action).
    if (url.pathname.startsWith("/api/")) {
      if (!isAuthorizedLikaApi(req, env)) {
        return withCors(jsonResponse({ error: "Unauthorized" }, 401), origin, env);
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        return withCors(jsonResponse({ ok: true, service: "lika-ai-video-api" }), origin, env);
      }

      if (req.method === "POST" && url.pathname === "/api/generate") {
        try {
          return withCors(await handleGenerate(req, env), origin, env);
        } catch (err) {
          return withCors(jsonResponse({
            error: err instanceof Error ? err.message : String(err)
          }, 500), origin, env);
        }
      }

      if (req.method === "GET" && (url.pathname === "/api/video" || url.pathname === "/api/download")) {
        try {
          return withCors(await handleVideoFile(req, env, url.pathname === "/api/download"), origin, env);
        } catch (err) {
          return withCors(jsonResponse({
            error: err instanceof Error ? err.message : String(err)
          }, 502), origin, env);
        }
      }

      return withCors(jsonResponse({ error: "Not found" }, 404), origin, env);
    }

    if (req.method === "POST" && url.pathname === "/hf-token/check") {
      const hfToken = (req.headers.get("X-HF-Token") ?? "").trim();
      if (!hfToken || hfToken.length > 512 || !hfToken.startsWith("hf_")) {
        return withCors(jsonResponse({ ok: false, error: "Token Hugging Face tidak valid." }, 400), origin, env);
      }
      const validation = await fetch("https://huggingface.co/api/whoami-v2", {
        headers: { Authorization: `Bearer ${hfToken}`, Accept: "application/json" }
      });
      if (!validation.ok) {
        return withCors(jsonResponse({ ok: false, error: "Token ditolak Hugging Face. Periksa token Read kamu." }, 401), origin, env);
      }
      return withCors(jsonResponse({ ok: true, message: "Token Hugging Face valid." }), origin, env);
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return withCors(jsonResponse({
        ok: true,
        ttsConfigured: Boolean(env.APIPEDIA_API_KEY?.trim())
      }), origin, env);
    }

    // Safe, read-only upstream diagnostics. This reveals no credentials or cookies.
    if (req.method === "GET" && url.pathname === "/diagnostics") {
      try {
        const base = env.HF_SPACE_BASE.replace(/\/$/, "");
        const [root, config, openapi] = await Promise.all([
          fetch(base + "/", { headers: { Accept: "text/html" } }),
          fetch(base + "/config", { headers: { Accept: "application/json" } }),
          fetch(base + "/gradio_api/openapi.json", { headers: { Accept: "application/json" } })
        ]);
        let apiNames: string[] = [];
        let dependencyCount = 0;
        let apiPrefix = "";
        let protocol = "";
        let gradioVersion = "";
        if (config.ok) {
          const cfg = await config.json() as { dependencies?: Array<{ api_name?: string | null }>; api_prefix?: string; protocol?: string; version?: string };
          apiPrefix = cfg.api_prefix ?? "";
          protocol = cfg.protocol ?? "";
          gradioVersion = cfg.version ?? "";
          const dependencies = Array.isArray(cfg.dependencies) ? cfg.dependencies : [];
          dependencyCount = dependencies.length;
          apiNames = [...new Set(dependencies.map(d => d.api_name).filter((n): n is string => typeof n === "string" && n.length > 0))];
        }
        let openapiPaths: string[] = [];
        if (openapi.ok) {
          const spec = await openapi.json() as { paths?: Record<string, unknown> };
          openapiPaths = Object.keys(spec.paths ?? {}).filter(p => p.includes("/call/") || p.includes("generate"));
        }
        return withCors(jsonResponse({
          ok: root.ok && config.ok,
          spaceBase: base,
          configuredApiName: env.HF_FN_NAME,
          apiPrefix,
          protocol,
          gradioVersion,
          rootStatus: root.status,
          configStatus: config.status,
          openapiStatus: openapi.status,
          dependencyCount,
          apiNames,
          openapiPaths
        }), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        }, 502), origin, env);
      }
    }


    if (req.method === "GET" && (url.pathname === "/video" || url.pathname === "/download")) {
      try {
        return withCors(await handleVideoFile(req, env, url.pathname === "/download"), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 502), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/generate") {
      try {
        return withCors(await handleGenerate(req, env), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/assistant") {
      try {
        return withCors(await handleAssistant(req, env), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/assistant/video") {
      try {
        return withCors(await handleAssistantVideo(req, env), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/image") {
      try {
        return withCors(await handleImage(req, env), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 500), origin, env);
      }
    }

    if (req.method === "POST" && url.pathname === "/tts") {
      try {
        return withCors(await handleTTS(req, env), origin, env);
      } catch (err) {
        return withCors(jsonResponse({
          error: err instanceof Error ? err.message : String(err)
        }, 500), origin, env);
      }
    }

    return withCors(jsonResponse({ error: "Not found" }, 404), origin, env);
  }
} satisfies ExportedHandler<Env>;


function isAuthorizedLikaApi(req: Request, env: Env): boolean {
  const expected = env.LIKA_API_TOKEN?.trim();
  const authorization = req.headers.get("Authorization") || "";
  if (!expected || !authorization.startsWith("Bearer ")) return false;

  const supplied = authorization.slice(7).trim();
  const a = new TextEncoder().encode(supplied);
  const b = new TextEncoder().encode(expected);
  if (a.length !== b.length) return false;

  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return mismatch === 0;
}

/* ================= AI VOICE ================= */

async function handleTTS(req: Request, env: Env): Promise<Response> {
  const apiKey = env.APIPEDIA_API_KEY?.trim();

  if (!apiKey) {
    return jsonResponse({
      error: "API Key APIPedia belum terbaca oleh Worker Production.",
      code: "MISSING_API_KEY"
    }, 500);
  }

  const body = await req.json().catch(() => null) as TTSParams | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";

  if (!text) {
    return jsonResponse({ error: "Teks narasi masih kosong." }, 400);
  }

  if (text.length > 5000) {
    return jsonResponse({ error: "Maksimal 5000 karakter." }, 400);
  }

  const allowedVoices = [
    "id-ID-ArdiNeural",
    "id-ID-GadisNeural"
  ];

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
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "audio/mpeg"
    },
    body: JSON.stringify({
      text,
      voice,
      rate,
      pitch,
      volume,
      bitrate,
      server
    })
  });

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    return jsonResponse({
      error: `APIPedia gagal (${upstream.status}).`,
      detail: detail.slice(0, 500)
    }, upstream.status);
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "audio/mpeg",
      "Content-Disposition": 'attachment; filename="lika-ai-voice.mp3"',
      "Cache-Control": "no-store"
    }
  });
}

/* ================= FREE AI ASSISTANT ================= */

async function handleAssistant(req: Request, env: Env): Promise<Response> {
  const body = await req.json().catch(() => null) as {
    messages?: Array<{ role?: string; content?: string }>
  } | null;

  const incoming = Array.isArray(body?.messages) ? body!.messages! : [];
  const messages = incoming
    .filter((m) =>
      m && (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" && m.content.trim()
    )
    .slice(-10)
    .map((m) => ({
      role: m.role as "user" | "assistant",
      content: (m.content as string).trim().slice(0, 3000)
    }));

  if (!messages.length || messages[messages.length - 1]?.role !== "user") {
    return jsonResponse({ error: "Tulis pesan terlebih dahulu." }, 400);
  }

  const result = await (env.AI.run as any)(
    "@cf/zai-org/glm-4.7-flash",
    {
      messages: [
        {
          role: "system",
          content: "Kamu adalah LIKA Assistant, asisten kreatif di aplikasi LIKA AI STUDIO. Jawab dalam bahasa Indonesia yang santai, jelas, dan ringkas. Bantu pengguna menyusun ide video, storyboard, prompt gerakan, naskah narasi, dan langkah penggunaan fitur AI Video, AI Image, serta AI Voice. Jangan mengaku sudah membuat atau mengunduh video. Generator video saat ini membutuhkan satu gambar input dan hanya menghasilkan klip maksimal 4,5 detik per proses. Jika diminta video panjang, jelaskan bahwa perlu beberapa klip lalu disunting. Jangan menjanjikan layanan tanpa batas atau gratis tanpa kuota."
        },
        ...messages
      ],
      max_tokens: 700,
      max_completion_tokens: 700,
      temperature: 0.7,
      chat_template_kwargs: { enable_thinking: false }
    }
  ) as {
    response?: unknown;
    choices?: Array<{ message?: { content?: unknown } }>;
  };

  // Workers AI model responses may use either the legacy response field
  // or the OpenAI-compatible choices[0].message.content shape.
  const answer =
    typeof result?.response === "string" ? result.response :
    typeof result?.choices?.[0]?.message?.content === "string"
      ? result.choices[0].message.content
      : "";

  if (!answer.trim()) {
    throw new Error("Model AI tidak mengirim teks jawaban. Periksa kuota atau status Workers AI.");
  }

  return jsonResponse({ reply: answer.trim() });
}

/* ============== PROMPT-TO-VIDEO ASSISTANT ============== */

async function handleAssistantVideo(req: Request, env: Env): Promise<Response> {
  const body = await req.json().catch(() => null) as { prompt?: string } | null;
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return jsonResponse({ error: "Prompt video masih kosong." }, 400);
  if (prompt.length > 1800) return jsonResponse({ error: "Prompt maksimal 1.800 karakter." }, 400);

  // Create a starting frame automatically, then pass it to the existing Wan video pipeline.
  const imageResult = await (env.AI.run as any)(
    "@cf/black-forest-labs/flux-1-schnell",
    { prompt: "2D animated cinematic storyboard frame, consistent human character, " + prompt, steps: 4 }
  ) as { image?: unknown };

  if (!imageResult || typeof imageResult.image !== "string") {
    throw new Error("AI belum berhasil membuat gambar awal.");
  }

  // Workers AI FLUX returns PNG bytes. Keep filename and MIME aligned for Gradio.
  let binary: string;
  try {
    binary = atob(imageResult.image);
  } catch {
    throw new Error("Data gambar awal dari AI tidak valid (base64 rusak).");
  }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || !pngSignature.every((value, index) => bytes[index] === value)) {
    throw new Error("Format gambar awal dari AI bukan PNG yang valid.");
  }
  const imageFile = new File([bytes], "lika-assistant-frame.png", { type: "image/png" });
  const form = new FormData();
  form.append("image", imageFile);
  form.append("params", JSON.stringify({
    prompt: prompt + ", smooth continuous human body movement, natural walking cycle, fluid camera motion, consistent character design",
    duration_seconds: 4.5,
    steps: 6
  }));

  return await handleGenerate(
    new Request(req.url, {
      method: "POST",
      headers: { ...(req.headers.get("X-HF-Token") ? { "X-HF-Token": req.headers.get("X-HF-Token")! } : {}) },
      body: form
    }),
    env
  );
}

/* ================= AI IMAGE ================= */

async function handleImage(req: Request, env: Env): Promise<Response> {
  const body = await req.json().catch(() => null) as ImageParams | null;
  const prompt = typeof body?.prompt === "string"
    ? body.prompt.trim()
    : "";

  if (!prompt) {
    return jsonResponse({ error: "Prompt is required." }, 400);
  }

  if (prompt.length > 2048) {
    return jsonResponse({ error: "Prompt terlalu panjang." }, 400);
  }

  const steps = clampInt(body?.steps ?? 4, 4, 8);

  // Cloudflare's generated Workers AI type definitions may lag behind
  // the FLUX model response shape. Keep the runtime response validated.
  const result = await (env.AI.run as any)(
    "@cf/black-forest-labs/flux-1-schnell",
    { prompt, steps }
  ) as { image?: unknown };

  if (!result || typeof result.image !== "string") {
    throw new Error("Workers AI tidak menghasilkan gambar.");
  }

  const binary = atob(result.image);
  const bytes = Uint8Array.from(
    binary,
    char => char.charCodeAt(0)
  );

  return new Response(bytes, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
      "Content-Disposition": 'inline; filename="lika-ai-image.jpg"'
    }
  });
}

/* ================= AI VIDEO ================= */


async function handleVideoFile(req: Request, env: Env, attachment: boolean): Promise<Response> {
  const rawFileUrl = new URL(req.url).searchParams.get("url");
  if (!rawFileUrl) return jsonResponse({ error: "Alamat video tidak ditemukan." }, 400);

  let fileUrl: URL;
  try {
    fileUrl = new URL(rawFileUrl);
  } catch {
    return jsonResponse({ error: "Alamat video tidak valid." }, 400);
  }

  const spaceUrl = new URL(env.HF_SPACE_BASE);
  const bridgeBase = env.GRADIO_BRIDGE_URL?.trim();
  const bridgeUrl = bridgeBase ? new URL(bridgeBase) : null;
  const isHfFile =
    fileUrl.origin === spaceUrl.origin &&
    (fileUrl.pathname.startsWith("/gradio_api/file=") || fileUrl.pathname.startsWith("/file="));
  const isBridgeFile =
    Boolean(bridgeUrl) &&
    fileUrl.origin === bridgeUrl!.origin &&
    fileUrl.pathname.startsWith("/files/");
  if (!isHfFile && !isBridgeFile) {
    return jsonResponse({ error: "Alamat file video tidak diizinkan." }, 403);
  }

  const headers = new Headers({ "Cache-Control": "no-cache", "Pragma": "no-cache" });
  const range = req.headers.get("Range");
  if (range) headers.set("Range", range);
  // Gradio file routes can return 403/404 when a request is routed to a
  // replica that does not own the temporary output. Use a distinct cache key
  // on every retry so the edge does not replay the same failed response.
  let upstream: Response | null = null;
  let lastDetail = "";
  for (let attempt = 0; attempt < 10; attempt++) {
    const retryUrl = new URL(fileUrl.toString());
    retryUrl.searchParams.set("_lika_retry", `${Date.now()}-${attempt}-${crypto.randomUUID()}`);
    upstream = await fetch(retryUrl.toString(), { headers, cf: { cacheTtl: 0, cacheEverything: false } });
    if (upstream.ok || upstream.status === 206) break;
    lastDetail = (await upstream.clone().text().catch(() => "")).slice(0, 300);
    if (![403, 404, 429, 502, 503].includes(upstream.status) || attempt === 9) break;
    await new Promise(resolve => setTimeout(resolve, 300 + attempt * 200));
  }

  if (!upstream || (!upstream.ok && upstream.status !== 206)) {
    console.error("HF_VIDEO_FILE_FETCH_FAILED", upstream?.status, lastDetail);
    return jsonResponse({
      error: `Gagal mengambil file video dari server (${upstream?.status ?? "unknown"}).`,
      detail: lastDetail
    }, upstream?.status ?? 502);
  }

  const responseHeaders = new Headers({
    "Content-Type": upstream.headers.get("Content-Type") || "video/mp4",
    "Cache-Control": "no-store",
    "Accept-Ranges": upstream.headers.get("Accept-Ranges") || "bytes",
    "Content-Disposition": attachment
      ? 'attachment; filename="lika-ai-video.mp4"'
      : 'inline; filename="lika-ai-video.mp4"'
  });
  for (const name of ["Content-Length", "Content-Range"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders
  });
}

async function handleGenerate(req: Request, env: Env): Promise<Response> {
  const form = await req.formData();
  const image = form.get("image");
  const paramsRaw = form.get("params");

  if (!image || typeof image === "string") {
    return jsonResponse({ error: "Gambar belum dipilih." }, 400);
  }

  const imageFile = image as File;

  if (imageFile.size > 8 * 1024 * 1024) {
    return jsonResponse({ error: "Ukuran gambar maksimal 8 MB." }, 413);
  }

  const parsed = typeof paramsRaw === "string"
    ? safeJsonParse(paramsRaw)
    : null;

  const userParams: UserParams =
    parsed !== null && typeof parsed === "object"
      ? parsed as UserParams
      : {};

  const hfToken = (req.headers.get("X-HF-Token") ?? "").trim();
  if (hfToken && (hfToken.length > 512 || !hfToken.startsWith("hf_"))) {
    return jsonResponse({ error: "Token Hugging Face tidak valid." }, 400);
  }

  // When configured, use the persistent HTTP/2 bridge so upload, queue,
  // event stream, and MP4 download share one upstream client connection.
  // Forward the account token so bridge mode does not silently fall back to
  // anonymous Hugging Face quota.
  const bridgeBase = env.GRADIO_BRIDGE_URL?.trim();
  if (bridgeBase) {
    const bridgeForm = new FormData();
    bridgeForm.append("image", imageFile, imageFile.name || "input.png");
    bridgeForm.append("params", JSON.stringify(userParams));
    const bridgeResponse = await fetch(`${(bridgeBase.endsWith("/") ? bridgeBase.slice(0, -1) : bridgeBase)}/generate`, {
      method: "POST",
      body: bridgeForm,
      headers: {
        Accept: "text/event-stream",
        ...(hfToken ? { "X-HF-Token": hfToken } : {})
      }
    });
    if (!bridgeResponse.ok || !bridgeResponse.body) {
      const detail = await bridgeResponse.text().catch(() => "");
      throw new Error(`Bridge video gagal (${bridgeResponse.status}): ${detail.slice(0, 500)}`);
    }
    return new Response(bridgeResponse.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no"
      }
    });
  }

  // Mirror the official Gradio client transport: keep a persistent heartbeat
  // open for this session, upload the image, submit through /queue/join, and
  // read /queue/data. The /call/{api}/{event_id} shortcut can return 404 when
  // successive requests are routed to different Space replicas.
  const sessionHash = crypto.randomUUID();
  const session = await bootstrapGradioSession(env, hfToken);
  const heartbeat = await startGradioHeartbeat(env, sessionHash, session.cookies, session.apiPrefix, hfToken, session.replica);
  try {
    const uploaded = await uploadImageToSpace(imageFile, env, heartbeat.cookies, session.apiPrefix, hfToken, session.replica);
    const job = await submitQueueJob(
      uploaded.path,
      imageFile.name,
      userParams,
      env,
      uploaded.cookies,
      session.fnIndex,
      sessionHash,
      session.apiPrefix,
      hfToken,
      session.replica
    );

    const queuePrefix = session.apiPrefix ? `/${session.apiPrefix}` : "";
    const queueUrl =
      `${env.HF_SPACE_BASE.replace(/\/$/, "")}${queuePrefix}/queue/data?session_hash=${encodeURIComponent(sessionHash)}`;
    const upstream = await fetchGradioEventStreamWithReplicaRetry(
      queueUrl,
      job.cookies || uploaded.cookies || heartbeat.cookies,
      hfToken,
      session.replica
    );

    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => "");
      throw new Error(`Video gagal dibuka (${upstream.status}): ${detail.slice(0, 300)}`);
    }

    const queueStream = createGradioQueueResultStream(
      upstream.body,
      job.eventId,
      heartbeat.stop,
      env,
      job.cookies || uploaded.cookies || heartbeat.cookies,
      hfToken,
      session.replica,
      () => fetchGradioEventStreamWithReplicaRetry(
        queueUrl,
        job.cookies || uploaded.cookies || heartbeat.cookies,
        hfToken,
        session.replica
      )
    );
    return new Response(queueStream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no"
      }
    });
  } catch (error) {
    await heartbeat.stop();
    throw error;
  }
}

type GradioCookies = string;

function updateGradioCookies(current: GradioCookies, response: Response): GradioCookies {
  const headerBag = response.headers as Headers & { getSetCookie?: () => string[] };
  let setCookies = headerBag.getSetCookie?.() ?? [];
  if (!setCookies.length) {
    const combined = response.headers.get("set-cookie");
    if (combined) {
      // Split combined Set-Cookie values only at cookie boundaries, not commas
      // inside Expires attributes.
      setCookies = combined.split(/,\s*(?=[!#$%&'*+.^_\x60|~0-9A-Za-z-]+=)/);
    }
  }
  const jar = new Map<string, string>();
  for (const item of current.split(";")) {
    const part = item.trim();
    const equals = part.indexOf("=");
    if (equals > 0) jar.set(part.slice(0, equals), part.slice(equals + 1));
  }
  for (const item of setCookies) {
    const pair = item.split(";", 1)[0]?.trim() ?? "";
    const equals = pair.indexOf("=");
    if (equals > 0) jar.set(pair.slice(0, equals), pair.slice(equals + 1));
  }
  return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

async function bootstrapGradioSession(
  env: Env,
  hfToken: string
): Promise<{ cookies: GradioCookies; fnIndex: number; apiPrefix: string; replica: string }> {
  const base = env.HF_SPACE_BASE.replace(/\/$/, "");
  const root = await fetch(base + "/", {
    headers: {
      Accept: "text/html,application/xhtml+xml",
      ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {})
    },
    redirect: "follow"
  });
  if (!root.ok) {
    const detail = await root.text().catch(() => "");
    throw new Error(`Gagal membuka sesi Hugging Face (${root.status}): ${detail.slice(0, 250)}`);
  }
  let cookies = updateGradioCookies("", root);

  const configResponse = await fetch(base + "/config", {
    headers: {
      Accept: "application/json",
      ...(cookies ? { Cookie: cookies } : {}),
      ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {})
    }
  });
  if (!configResponse.ok) {
    const detail = await configResponse.text().catch(() => "");
    throw new Error(`Gagal membaca konfigurasi Gradio (${configResponse.status}): ${detail.slice(0, 250)}`);
  }
  cookies = updateGradioCookies(cookies, configResponse);
  const replica = configResponse.headers.get("x-proxied-replica") ??
    root.headers.get("x-proxied-replica") ?? "";
  const config = await configResponse.json() as {
    dependencies?: Array<{ id?: number; api_name?: string | null }>;
    api_prefix?: string;
    protocol?: string;
    version?: string;
  };
  const dependencies = Array.isArray(config.dependencies) ? config.dependencies : [];
  const index = dependencies.findIndex(dep =>
    (dep.api_name ?? "").replace(/^\/+/, "") === env.HF_FN_NAME.replace(/^\/+/, "")
  );
  if (index < 0) {
    const names = dependencies.map(dep => dep.api_name).filter(Boolean).join(", ");
    throw new Error(`Endpoint Gradio ${env.HF_FN_NAME} tidak ditemukan. Endpoint tersedia: ${names}`);
  }
  const fnIndex = dependencies[index]?.id ?? index;
  const apiPrefix = (config.api_prefix ?? "").replace(/^\/+|\/+$/g, "");
  return { cookies, fnIndex, apiPrefix, replica };
}

async function startGradioHeartbeat(
  env: Env,
  sessionHash: string,
  initialCookies: GradioCookies,
  apiPrefix: string,
  hfToken: string,
  replica: string
): Promise<{ cookies: GradioCookies; stop: () => Promise<void> }> {
  const prefix = apiPrefix ? `/${apiPrefix}` : "";
  const response = await fetch(
    `${env.HF_SPACE_BASE.replace(/\/$/, "")}${prefix}/heartbeat/${encodeURIComponent(sessionHash)}`,
    {
      headers: {
        Accept: "text/event-stream",
        ...(initialCookies ? { Cookie: initialCookies } : {}),
        ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {}),
        ...(replica ? { "X-Proxied-Replica": replica } : {})
      }
    }
  );
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Gagal membuka heartbeat Gradio (${response.status}): ${detail.slice(0, 250)}`);
  }

  const cookies = updateGradioCookies(initialCookies, response);
  const reader = response.body.getReader();
  let stopped = false;
  const pump = (async () => {
    try {
      while (!stopped) {
        const part = await reader.read();
        if (part.done) break;
      }
    } catch {
      // A heartbeat disconnect is surfaced by the queue stream or by stop().
    }
  })();

  return {
    cookies,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await reader.cancel().catch(() => undefined);
      await pump.catch(() => undefined);
    }
  };
}
async function uploadImageToSpace(
  file: File,
  env: Env,
  initialCookies: GradioCookies,
  apiPrefix: string,
  hfToken: string,
  replica: string
): Promise<{ path: string; cookies: GradioCookies }> {
  const fd = new FormData();
  fd.append("files", file, file.name || "input.png");

  const prefix = apiPrefix ? `/${apiPrefix}` : "";
  const res = await fetch(
    `${env.HF_SPACE_BASE.replace(/\/$/, "")}${prefix}/upload`,
    {
      method: "POST",
      headers: {
        ...(initialCookies ? { Cookie: initialCookies } : {}),
        ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {}),
        ...(replica ? { "X-Proxied-Replica": replica } : {})
      },
      body: fd
    }
  );

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Upload gambar gagal (${res.status}): ${detail.slice(0, 300)}`);
  }

  const cookies = updateGradioCookies(initialCookies, res);
  const paths = await res.json() as string[];

  if (!Array.isArray(paths) || !paths[0]) {
    throw new Error("Hasil upload gambar tidak valid.");
  }

  return { path: paths[0], cookies };
}

async function submitQueueJob(
  imagePath: string,
  origName: string,
  params: UserParams,
  env: Env,
  initialCookies: GradioCookies,
  fnIndex: number,
  sessionHash: string,
  apiPrefix: string,
  hfToken: string,
  replica: string
): Promise<{ eventId: string; cookies: GradioCookies }> {
  // Match gradio_client's FileData shape, including the original filename.
  const inputImage = {
    path: imagePath,
    orig_name: origName || "input.png",
    meta: { _type: "gradio.FileData" }
  };

  // Input order for the maintained zerogpu-aoti Wan 2.2 I2V Space.
  // This endpoint has nine inputs and two outputs (video + seed).
  const data = [
    inputImage,
    params.prompt?.trim() ||
      "make this image come alive, cinematic motion, smooth animation",
    clampInt(params.steps ?? 4, 1, 10),
    DEFAULT_NEGATIVE_PROMPT,
    clampFloat(params.duration_seconds ?? 3.5, 0.5, 5),
    1,
    1,
    42,
    true
  ];

  const prefix = apiPrefix ? `/${apiPrefix}` : "";
  const response = await fetch(
    `${env.HF_SPACE_BASE.replace(/\/$/, "")}${prefix}/queue/join`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(initialCookies ? { Cookie: initialCookies } : {}),
        ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {}),
        ...(replica ? { "X-Proxied-Replica": replica } : {})
      },
      body: JSON.stringify({ data, fn_index: fnIndex, session_hash: sessionHash })
    }
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Pengiriman job video gagal (${response.status}): ${detail.slice(0, 500)}`);
  }
  const cookies = updateGradioCookies(initialCookies, response);
  const body = await response.json() as { event_id?: string };
  if (!body.event_id) throw new Error("Gradio tidak memberikan event_id.");
  return { eventId: body.event_id, cookies };
}

/**
 * Hugging Face Spaces can route consecutive requests to different replicas.
 * A replica that does not own this Gradio session emits session_not_found
 * as an SSE error even though the job may still be running elsewhere.
 * Retry only that routing error (and transient HTTP routing failures), using
 * the SAME event id/session hash so we never submit duplicate GPU jobs.
 */
async function fetchGradioEventStreamWithReplicaRetry(
  url: string,
  initialCookies: GradioCookies,
  hfToken: string,
  initialReplica: string
): Promise<Response> {
  let lastResponse: Response | null = null;
  let cookies = initialCookies;
  let replica = initialReplica;

  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        ...(cookies ? { Cookie: cookies } : {}),
        ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {}),
        ...(replica ? { "X-Proxied-Replica": replica } : {})
      }
    });
    replica = response.headers.get("x-proxied-replica") || replica;
    cookies = updateGradioCookies(cookies, response);
    lastResponse = response;

    if (!response.ok || !response.body) {
      if (![403, 404, 502, 503].includes(response.status) || attempt === 9) {
        return response;
      }
      await new Promise(resolve => setTimeout(resolve, 300 + attempt * 250));
      continue;
    }

    // Read only until the first complete SSE event. Buffering the entire
    // generation here delays response headers and can cause mobile clients
    // to report "Network connection lost" while the GPU is still working.
    // Replay the small prefix, then stream the remaining upstream bytes live.
    const reader = response.body.getReader();
    const prefix: Uint8Array[] = [];
    const decoder = new TextDecoder();
    let pending = "";
    let shouldRetry = false;
    let reachedFirstUsefulEvent = false;
    let streamEnded = false;

    // A queued Space may send heartbeat events before it resolves the
    // replica/session. Do not commit to a replica on heartbeat alone:
    // continue until generating/complete/error, then retry session 404s.
    while (!reachedFirstUsefulEvent) {
      const part = await reader.read();
      if (part.done) {
        streamEnded = true;
        break;
      }
      prefix.push(part.value);
      pending += decoder.decode(part.value, { stream: true });

      let boundaryMatch = /\r?\n\r?\n/.exec(pending);
      while (boundaryMatch) {
        const eventBlock = pending.slice(0, boundaryMatch.index);
        pending = pending.slice(boundaryMatch.index + boundaryMatch[0].length);
        const eventName = eventBlock.split(/\r?\n/)
          .find(line => line.startsWith("event:"))?.slice(6).trim();
        const data = eventBlock.split(/\r?\n/)
          .filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trim()).join("\n");
        let detail: any = null;
        try { detail = JSON.parse(data); } catch { /* raw event may not be JSON */ }
        const messageType = detail?.msg;

        if (eventName === "heartbeat" ||
            messageType === "heartbeat" ||
            messageType === "log" ||
            messageType === "estimation") {
          boundaryMatch = /\r?\n\r?\n/.exec(pending);
          continue;
        }

        if (eventName === "error" || messageType === "error") {
          const message = typeof detail?.message === "string" ? detail.message : data;
          shouldRetry = detail?.session_not_found === true ||
            /404:\s*Not Found|session[_ ]not[_ ]found/i.test(message);
          reachedFirstUsefulEvent = true;
          break;
        }

        if (messageType === "process_starts" ||
            messageType === "process_generating" ||
            messageType === "process_completed" ||
            (eventName && eventName !== "data")) {
          reachedFirstUsefulEvent = true;
          break;
        }

        boundaryMatch = /\r?\n\r?\n/.exec(pending);
      }
    }

    // A replica may silently close the stream after only heartbeat events.
    // Retry the same event/session instead of returning a false early disconnect.
    if (streamEnded && !reachedFirstUsefulEvent) shouldRetry = true;
    if (shouldRetry && attempt < 9) {
      await reader.cancel().catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 300 + attempt * 250));
      continue;
    }

    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for (const chunk of prefix) controller.enqueue(chunk);
          if (streamEnded) {
            controller.close();
            return;
          }
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            controller.enqueue(part.value);
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      }
    });

    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  }

  return lastResponse ?? new Response("Hugging Face tidak merespons.", { status: 502 });
}

function createGradioQueueResultStream(
  upstream: ReadableStream<Uint8Array>,
  eventId: string,
  stopHeartbeat: () => Promise<void>,
  env: Env,
  sessionCookies: string,
  hfToken: string,
  replica: string,
  reconnectQueue: () => Promise<Response>
): ReadableStream<Uint8Array> {
  let reader = upstream.getReader();
  let reconnectAttempts = 0;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let finished = false;

  const errorEvent = (message: unknown) =>
    encoder.encode(`event: error\ndata: ${JSON.stringify(message)}\n\n`);

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        while (!finished) {
          const part = await reader.read();
          if (part.done) {
            if (reconnectAttempts < 8) {
              reconnectAttempts++;
              await new Promise(resolve => setTimeout(resolve, Math.min(1500, 250 * reconnectAttempts)));
              const resumed = await reconnectQueue().catch(() => null);
              if (resumed?.ok && resumed.body) {
                reader = resumed.body.getReader();
                continue;
              }
            }
            break;
          }
          pending += decoder.decode(part.value, { stream: true });

          let boundary = /\r?\n\r?\n/.exec(pending);
          while (boundary) {
            const block = pending.slice(0, boundary.index);
            pending = pending.slice(boundary.index + boundary[0].length);
            const data = block.split(/\r?\n/)
              .filter(line => line.startsWith("data:"))
              .map(line => line.slice(5).trim())
              .join("\n");
            if (!data) {
              boundary = /\r?\n\r?\n/.exec(pending);
              continue;
            }

            let message: any;
            try {
              message = JSON.parse(data);
            } catch {
              throw new Error("Format pesan antrean Gradio tidak valid.");
            }

            const msg = message?.msg;
            if (msg === "heartbeat" || msg === "log" || msg === "estimation") {
              boundary = /\r?\n\r?\n/.exec(pending);
              continue;
            }
            if (msg === "queue_full") {
              throw new Error("Antrean Hugging Face sedang penuh. Coba lagi nanti.");
            }
            if (message?.event_id && message.event_id !== eventId) {
              boundary = /\r?\n\r?\n/.exec(pending);
              continue;
            }

            if (msg === "process_completed") {
              if (message.success) {
                const outputs = message.output?.data;
                if (!Array.isArray(outputs) || !outputs.length) {
                  throw new Error("Gradio menyelesaikan job tanpa mengembalikan file video.");
                }
                // Fetch the temporary Gradio file while its session cookie is
                // still available. The browser cannot access this private
                // replica-local path later through a fresh unauthenticated request.
                const preferredIndex = outputs.findIndex((value: any) =>
                  typeof value === "string" ||
                  (value && typeof value === "object" &&
                    (typeof value.url === "string" || typeof value.path === "string"))
                );
                if (preferredIndex < 0) throw new Error("Gradio tidak mengembalikan file video.");
                const fileData = outputs[preferredIndex];
                const rawUrl = typeof fileData === "string"
                  ? (fileData.startsWith("http") ? fileData : `${env.HF_SPACE_BASE.replace(/\/$/, "")}/gradio_api/file=${fileData.replace(/^\//, "")}`)
                  : (typeof fileData?.url === "string" ? fileData.url :
                    typeof fileData?.path === "string" ? `${env.HF_SPACE_BASE.replace(/\/$/, "")}/gradio_api/file=${fileData.path.replace(/^\//, "")}` : "");
                if (!rawUrl) throw new Error("Alamat file video dari Gradio tidak ditemukan.");
                const fileHeaders = new Headers({
                  Accept: "video/mp4,application/octet-stream;q=0.9,*/*;q=0.8",
                  Referer: env.HF_SPACE_BASE.replace(/\/$/, "") + "/",
                  ...(sessionCookies ? { Cookie: sessionCookies } : {}),
                  ...(hfToken ? { Authorization: `Bearer ${hfToken}` } : {}),
                  ...(replica ? { "X-Proxied-Replica": replica } : {})
                });
                let fileResponse: Response | null = null;
                let fileDetail = "";
                let fileReplica = "";
                for (let attempt = 0; attempt < 8; attempt++) {
                  const retryUrl = new URL(rawUrl);
                  retryUrl.searchParams.set("_lika_file_retry", `${Date.now()}-${attempt}-${crypto.randomUUID()}`);
                  fileResponse = await fetch(retryUrl.toString(), {
                    headers: fileHeaders,
                    cf: { cacheTtl: 0, cacheEverything: false }
                  });
                  fileReplica = fileResponse.headers.get("x-proxied-replica") ?? "";
                  if (fileResponse.ok && (!replica || !fileReplica || fileReplica === replica)) break;
                  fileDetail = (await fileResponse.clone().text().catch(() => "")).slice(0, 300);
                  if (![403, 404, 429, 502, 503].includes(fileResponse.status) || attempt === 7) break;
                  await new Promise(resolve => setTimeout(resolve, 250 + attempt * 300));
                }
                if (!fileResponse?.ok) {
                  throw new Error(
                    `Gagal mengambil MP4 dari replika Gradio (HTTP ${fileResponse?.status ?? "unknown"}, sesi ${replica || "?"}, file ${fileReplica || "?"}): ${fileDetail}`
                  );
                }
                const videoBytes = new Uint8Array(await fileResponse.arrayBuffer());
                if (videoBytes.length < 1024 || !videoBytes.slice(0, 64).some((_, index) =>
                  index >= 4 && String.fromCharCode(...videoBytes.slice(index, index + 4)) === "ftyp")) {
                  throw new Error("File dari Gradio bukan MP4 yang valid.");
                }
                let binary = "";
                for (let offset = 0; offset < videoBytes.length; offset += 0x8000) {
                  binary += String.fromCharCode(...videoBytes.subarray(offset, Math.min(offset + 0x8000, videoBytes.length)));
                }
                const dataUrl = "data:video/mp4;base64," + btoa(binary);
                if (fileData && typeof fileData === "object") {
                  fileData.url = dataUrl;
                  delete fileData.path;
                } else {
                  outputs[preferredIndex] = { url: dataUrl };
                }
                controller.enqueue(encoder.encode(
                  `event: complete\ndata: ${JSON.stringify(outputs)}\n\n`
                ));
              } else {
                const detail = message.output?.error ??
                  message.output?.message ??
                  message.output ??
                  "Gradio gagal menyelesaikan job video.";
                controller.enqueue(errorEvent(detail));
              }
              finished = true;
              controller.close();
              return;
            }

            if (msg === "process_generating" && message.success === false) {
              const detail = message.output?.error ?? message.output?.message ??
                "Gradio melaporkan kegagalan saat memproses video.";
              controller.enqueue(errorEvent(detail));
              finished = true;
              controller.close();
              return;
            }

            if (msg === "process_starts" || msg === "process_generating") {
              controller.enqueue(encoder.encode(
                `event: generating\ndata: ${JSON.stringify({ status: msg })}\n\n`
              ));
            }
            boundary = /\r?\n\r?\n/.exec(pending);
          }
        }

        if (!finished) {
          controller.enqueue(errorEvent("Koneksi antrean Hugging Face terputus sebelum video selesai."));
          controller.close();
        }
      } catch (error) {
        if (!finished) {
          controller.enqueue(errorEvent(error instanceof Error ? error.message : String(error)));
          controller.close();
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        await stopHeartbeat();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      await stopHeartbeat();
    }
  });
}

function logVideoSseEvent(block: string): void {
  const lines = block.split(/\r?\n/);
  const eventName = lines.find(line => line.startsWith("event:"))
    ?.slice(6).trim();
  const data = lines
    .filter(line => line.startsWith("data:"))
    .map(line => line.slice(5).trim())
    .join("\n");

  if (eventName === "error") {
    console.error("HF_VIDEO_SSE_ERROR", data.slice(0, 1500) || "(empty error payload)");
  } else if (eventName === "complete") {
    console.log("HF_VIDEO_SSE_COMPLETE", data ? "completion event received" : "empty completion payload");
  }
}

/* ================= HELPERS ================= */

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
    headers: { "Content-Type": "application/json" }
  });
}

function withCors(
  res: Response,
  origin: string,
  env: Env
): Response {
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(s => s.trim());

  const headers = new Headers(res.headers);

  if (origin && allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }

  headers.set(
    "Access-Control-Allow-Methods",
    "GET, POST, OPTIONS"
  );
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, X-HF-Token"
  );
  headers.set("Access-Control-Max-Age", "86400");

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}
