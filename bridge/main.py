import asyncio
import json
import os
import time
import uuid
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse

HF_SPACE_BASE = os.getenv(
    "HF_SPACE_BASE",
    "https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space",
).rstrip("/")
HF_FN_NAME = os.getenv("HF_FN_NAME", "generate_video")
MAX_IMAGE_BYTES = 8 * 1024 * 1024
FILE_TTL_SECONDS = 30 * 60
NEGATIVE_PROMPT = (
    "色调艳丽, 过曝, 静态, 细节模糊不清, 字幕, 风格, 作品, 画作, 画面, 静止, 整体发灰, "
    "最差质量, 低质量, JPEG压缩残留, 丑陋的, 残缺的, 多余的手指, 画得不好的手部, "
    "画得不好的脸部, 畸形的, 毁容的, 形态畸形的肢体, 手指融合, 静止不动的画面, "
    "杂乱的背景, 三条腿, 背景人很多, 倒着走"
)

app = FastAPI(title="LIKA Gradio HTTP/2 bridge")
# One long-lived HTTP/2 client is intentionally shared by upload, submit,
# event-stream polling, and output download within each generation request.
# This keeps the upstream connection reusable instead of opening independent
# Cloudflare fetch connections that may land on different HF replicas.
client = httpx.AsyncClient(
    http2=True,
    timeout=httpx.Timeout(connect=30.0, read=None, write=60.0, pool=30.0),
    follow_redirects=True,
    headers={"x-gradio-user": "lika-bridge"},
)
video_cache: dict[str, tuple[float, bytes]] = {}


@app.get("/health")
async def health():
    return {"ok": True, "service": "lika-gradio-http2-bridge", "http2": True}


@app.post("/generate")
async def generate(
    request: Request,
    image: UploadFile = File(...),
    params: str = Form("{}"),
):
    raw = await image.read()
    if not raw:
        raise HTTPException(400, "File gambar kosong.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "Ukuran gambar maksimal 8 MB.")

    try:
        user_params = json.loads(params)
    except Exception:
        user_params = {}
    if not isinstance(user_params, dict):
        user_params = {}

    prompt = str(user_params.get("prompt") or "make this image come alive, cinematic motion, smooth animation").strip()
    duration = min(4.5, max(0.5, float(user_params.get("duration_seconds", 3.5))))
    steps = min(8, max(1, int(user_params.get("steps", 4))))
    session_hash = uuid.uuid4().hex

    async def events():
        try:
            # 1) Upload image using the persistent HTTP/2 client.
            upload = await client.post(
                f"{HF_SPACE_BASE}/gradio_api/upload",
                files={"files": (image.filename or "input.png", raw, image.content_type or "image/png")},
            )
            upload.raise_for_status()
            paths = upload.json()
            if not isinstance(paths, list) or not paths:
                raise RuntimeError("Hugging Face mengembalikan path upload kosong.")

            data = [
                {"path": paths[0], "meta": {"_type": "gradio.FileData"}},
                prompt,
                steps,
                NEGATIVE_PROMPT,
                duration,
                1,
                1,
                42,
                True,
            ]

            # 2) Submit on the same client/connection pool.
            submitted = await client.post(
                f"{HF_SPACE_BASE}/gradio_api/call/{HF_FN_NAME}",
                json={"data": data, "session_hash": session_hash},
            )
            submitted.raise_for_status()
            event_id = submitted.json().get("event_id")
            if not event_id:
                raise RuntimeError("Hugging Face tidak mengembalikan event_id.")

            # 3) Poll SSE on the same HTTP/2 client. Emit keepalives so the
            # caller sees activity while the shared GPU queue is processing.
            event_url = f"{HF_SPACE_BASE}/gradio_api/call/{HF_FN_NAME}/{event_id}?session_hash={session_hash}"
            async with client.stream("GET", event_url, headers={"Accept": "text/event-stream"}) as stream:
                stream.raise_for_status()
                buffer = ""
                last_keepalive = time.monotonic()
                iterator = stream.aiter_text().__aiter__()
                while True:
                    try:
                        chunk = await asyncio.wait_for(iterator.__anext__(), timeout=10)
                    except asyncio.TimeoutError:
                        yield ": lika-bridge-keepalive\\n\\n"
                        continue
                    except StopAsyncIteration:
                        break
                    buffer += chunk
                    while "\\n\\n" in buffer or "\\r\\n\\r\\n" in buffer:
                        # Gradio normally emits LF boundaries; normalize CRLF.
                        normalized = buffer.replace("\\r\\n", "\\n")
                        if "\\n\\n" not in normalized:
                            break
                        block, rest = normalized.split("\\n\\n", 1)
                        buffer = rest
                        name = "message"
                        payload_lines = []
                        for line in block.split("\\n"):
                            if line.startswith("event:"):
                                name = line[6:].strip()
                            elif line.startswith("data:"):
                                payload_lines.append(line[5:].strip())
                        payload_text = "\\n".join(payload_lines)
                        if not payload_text:
                            continue
                        if name == "error":
                            yield f"event: error\\ndata: {json.dumps(payload_text)}\\n\\n"
                            return
                        if name == "complete":
                            result = json.loads(payload_text)
                            if not isinstance(result, list) or not result:
                                raise RuntimeError("Format hasil video dari Gradio tidak valid.")
                            original_file = result[0]
                            if isinstance(original_file, str):
                                remote_url = urljoin(HF_SPACE_BASE + "/", "gradio_api/file=" + original_file)
                            elif isinstance(original_file, dict):
                                remote_url = original_file.get("url") or original_file.get("path")
                                if remote_url and not remote_url.startswith("http"):
                                    if remote_url.startswith("/"):
                                        remote_url = HF_SPACE_BASE + remote_url
                                    else:
                                        remote_url = HF_SPACE_BASE + "/gradio_api/file=" + remote_url
                            else:
                                remote_url = None
                            if not remote_url:
                                raise RuntimeError("Hasil Gradio tidak memiliki URL file video.")
                            parsed = urlparse(remote_url)
                            if parsed.netloc != urlparse(HF_SPACE_BASE).netloc:
                                raise RuntimeError("URL file video dari Gradio tidak diizinkan.")

                            # 4) Download while still using the same HTTP/2 client.
                            video_response = await client.get(remote_url)
                            video_response.raise_for_status()
                            video_bytes = video_response.content
                            if not video_bytes.startswith(b"\\x00\\x00\\x00") and b"ftyp" not in video_bytes[:32]:
                                raise RuntimeError("File hasil bukan MP4 yang valid.")
                            file_id = uuid.uuid4().hex
                            video_cache[file_id] = (time.time(), video_bytes)
                            public_base = str(request.base_url).rstrip("/")
                            file_data = {
                                "path": f"files/{file_id}",
                                "url": f"{public_base}/files/{file_id}",
                                "orig_name": "lika-ai-video.mp4",
                                "size": len(video_bytes),
                                "mime_type": "video/mp4",
                                "meta": {"_type": "gradio.FileData"},
                            }
                            seed = result[2] if len(result) > 2 else 42
                            output = [file_data, file_data, seed]
                            yield "event: complete\\ndata: " + json.dumps(output) + "\\n\\n"
                            return
                        # Forward progress events in Gradio's SSE format.
                        yield f"event: {name}\\ndata: {payload_text}\\n\\n"

            if buffer.strip():
                yield "event: error\\ndata: " + json.dumps("Koneksi Hugging Face terputus sebelum video selesai.") + "\\n\\n"
        except Exception as exc:
            message = str(exc)[:1000] or "Kesalahan bridge tidak diketahui."
            yield "event: error\\ndata: " + json.dumps(message, ensure_ascii=False) + "\\n\\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@app.get("/files/{file_id}")
async def get_file(file_id: str):
    now = time.time()
    for key, (created, _) in list(video_cache.items()):
        if now - created > FILE_TTL_SECONDS:
            video_cache.pop(key, None)
    item = video_cache.get(file_id)
    if not item:
        raise HTTPException(404, "File video tidak ditemukan atau sudah kedaluwarsa.")
    return Response(
        content=item[1],
        media_type="video/mp4",
        headers={"Cache-Control": "no-store", "Accept-Ranges": "bytes"},
    )


@app.on_event("shutdown")
async def close_client():
    await client.aclose()
