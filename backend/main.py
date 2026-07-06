from __future__ import annotations

import asyncio
import json
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote

from dotenv import load_dotenv
from fastapi import (
    FastAPI,
    File,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from audio_utils import (
    delete_chapter_recording,
    new_session_id,
    save_chapter_recording,
    save_temp_audio_chunk,
)
from storage import (
    append_chapter_text,
    clear_chapter_recording,
    create_chapter,
    create_project,
    delete_chapter,
    delete_project,
    ensure_seed_data,
    get_chapter,
    init_db,
    list_projects,
    list_versions,
    rename_chapter,
    rename_project,
    set_chapter_recording,
    update_chapter,
)
from transcriber import get_transcriber, suggest_corrections


load_dotenv()


app = FastAPI(title="QalFlow Amharic Live Transcription API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ProjectUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ChapterCreate(BaseModel):
    project_id: int
    title: str = Field(min_length=1, max_length=120)


class ChapterRename(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class ChapterUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    body: str = ""


class ProcessTextRequest(BaseModel):
    text: str = ""


@app.on_event("startup")
async def startup() -> None:
    print("[APP] startup: initializing database", flush=True)
    init_db()
    ensure_seed_data()
    print("[APP] startup complete", flush=True)


@app.get("/health")
async def health() -> dict[str, Any]:
    transcriber = get_transcriber()
    return {
        "ok": True,
        "transcriber": transcriber.status(),
    }


@app.post("/api/transcriber/warmup")
async def api_warmup_transcriber() -> dict[str, Any]:
    print("[API] warmup requested", flush=True)
    transcriber = get_transcriber()
    await asyncio.to_thread(transcriber.warm_up)
    status = transcriber.status()
    print(f"[API] warmup status={status}", flush=True)
    return status


@app.get("/api/projects")
async def api_list_projects() -> list[dict[str, Any]]:
    return list_projects()


@app.post("/api/projects")
async def api_create_project(payload: ProjectCreate) -> dict[str, Any]:
    return create_project(payload.name)


@app.put("/api/projects/{project_id}")
async def api_rename_project(project_id: int, payload: ProjectUpdate) -> dict[str, Any]:
    project = rename_project(project_id, payload.name)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@app.delete("/api/projects/{project_id}")
async def api_delete_project(project_id: int) -> dict[str, Any]:
    projects = list_projects()
    project = next((item for item in projects if item["id"] == project_id), None)

    if not project:
        raise HTTPException(status_code=404, detail="Project not found")

    for chapter in project.get("chapters", []):
        delete_chapter_recording(chapter["id"])

    if not delete_project(project_id):
        raise HTTPException(status_code=404, detail="Project not found")

    return {"ok": True, "deletedProjectId": project_id}


@app.post("/api/chapters")
async def api_create_chapter(payload: ChapterCreate) -> dict[str, Any]:
    return create_chapter(payload.project_id, payload.title)


@app.get("/api/chapters/{chapter_id}")
async def api_get_chapter(chapter_id: int) -> dict[str, Any]:
    return _require_chapter(chapter_id)


@app.put("/api/chapters/{chapter_id}")
async def api_update_chapter(chapter_id: int, payload: ChapterUpdate) -> dict[str, Any]:
    chapter = update_chapter(chapter_id, payload.title, payload.body)
    if not chapter:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return chapter


@app.patch("/api/chapters/{chapter_id}/title")
async def api_rename_chapter(chapter_id: int, payload: ChapterRename) -> dict[str, Any]:
    chapter = rename_chapter(chapter_id, payload.title)
    if not chapter:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return chapter


@app.delete("/api/chapters/{chapter_id}")
async def api_delete_chapter(chapter_id: int) -> dict[str, Any]:
    deleted = delete_chapter(chapter_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Chapter not found")

    delete_chapter_recording(chapter_id)

    return {"ok": True, "deletedChapterId": chapter_id}


@app.get("/api/chapters/{chapter_id}/versions")
async def api_chapter_versions(chapter_id: int) -> list[dict[str, Any]]:
    if not get_chapter(chapter_id):
        raise HTTPException(status_code=404, detail="Chapter not found")
    return list_versions(chapter_id)


@app.post("/api/process-text")
async def api_process_text(payload: ProcessTextRequest) -> dict[str, Any]:
    return suggest_corrections(payload.text)


@app.post("/api/chapters/{chapter_id}/process-text")
async def api_process_chapter_text(
    chapter_id: int,
    payload: ProcessTextRequest,
) -> dict[str, Any]:
    chapter = _require_chapter(chapter_id)
    text = payload.text.strip() or chapter["body"]

    result = suggest_corrections(text)

    return {
        "chapterId": chapter_id,
        "originalText": text,
        **result,
    }


@app.post("/api/chapters/{chapter_id}/recording")
async def api_upload_recording(
    chapter_id: int,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    _require_chapter(chapter_id)

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Recording file is empty")

    path = save_chapter_recording(
        chapter_id,
        data,
        mime_type=file.content_type,
    )

    chapter = set_chapter_recording(chapter_id, str(path), file.content_type)

    return {
        "ok": True,
        "chapter": chapter,
        "recordingPath": str(path),
        "mimeType": file.content_type,
        "size": len(data),
    }


@app.delete("/api/chapters/{chapter_id}/recording")
async def api_delete_recording(chapter_id: int) -> dict[str, Any]:
    _require_chapter(chapter_id)
    delete_chapter_recording(chapter_id)
    clear_chapter_recording(chapter_id)
    return {"ok": True}


@app.get("/api/chapters/{chapter_id}/export.txt")
async def api_export_txt(chapter_id: int) -> StreamingResponse:
    chapter = _require_chapter(chapter_id)
    data = chapter["body"].encode("utf-8")
    return _download(data, f"{chapter['title']}.txt", "text/plain; charset=utf-8")


@app.get("/api/chapters/{chapter_id}/export.docx")
async def api_export_docx(chapter_id: int) -> StreamingResponse:
    chapter = _require_chapter(chapter_id)
    return _download(
        _build_docx(chapter),
        f"{chapter['title']}.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )


@app.get("/api/chapters/{chapter_id}/export.pdf")
async def api_export_pdf(chapter_id: int) -> StreamingResponse:
    chapter = _require_chapter(chapter_id)
    return _download(_build_pdf(chapter), f"{chapter['title']}.pdf", "application/pdf")


@app.get("/api/chapters/{chapter_id}/export-audio")
async def api_export_audio(chapter_id: int) -> StreamingResponse:
    chapter = _require_chapter(chapter_id)
    path_value = chapter.get("recording_path")

    if not path_value:
        raise HTTPException(status_code=404, detail="No uploaded recording for this chapter")

    path = Path(path_value)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Recording file is missing on disk")

    suffix = path.suffix or ".webm"
    media_type = chapter.get("recording_mime_type") or "application/octet-stream"

    return _download(path.read_bytes(), f"{chapter['title']}_recording{suffix}", media_type)


@app.get("/api/chapters/{chapter_id}/export-all.zip")
async def api_export_all(chapter_id: int) -> StreamingResponse:
    chapter = _require_chapter(chapter_id)
    buffer = BytesIO()

    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("chapter.txt", chapter["body"].encode("utf-8"))
        archive.writestr("chapter.docx", _build_docx(chapter))
        archive.writestr("chapter.pdf", _build_pdf(chapter))

        path_value = chapter.get("recording_path")
        if path_value:
            path = Path(path_value)
            if path.exists():
                archive.writestr(f"recording{path.suffix or '.webm'}", path.read_bytes())

    return _download(buffer.getvalue(), f"{chapter['title']}_export.zip", "application/zip")


@app.websocket("/ws/transcribe")
async def ws_transcribe(
    websocket: WebSocket,
    chapter_id: int | None = Query(default=None),
    mime_type: str | None = Query(default="audio/webm"),
) -> None:
    """
    Live transcription endpoint.

    Debug purpose:
    If frontend shows "sent" count but "text" is 0, watch these terminal logs.

    Important logs:
    - [WS] chunk received: frontend is sending audio
    - [ASR] raw_text: Whisper result before filtering
    - [WS] transcription result: final backend decision
    - [WS] sending payload: backend sent response to frontend
    """

    print("\n[WS] New websocket request", flush=True)
    print(f"[WS] chapter_id={chapter_id}, mime_type={mime_type}", flush=True)

    await websocket.accept()
    print("[WS] accepted", flush=True)

    transcriber = get_transcriber()
    session_id = new_session_id()
    chunk_index = 0

    print(f"[WS] session_id={session_id}", flush=True)
    print(f"[WS] transcriber_status={transcriber.status()}", flush=True)

    await websocket.send_json(
        {
            "type": "status",
            "status": "connected",
            "sessionId": session_id,
            "transcriber": transcriber.status(),
        }
    )

    try:
        while True:
            print("[WS] waiting for message...", flush=True)
            message = await websocket.receive()

            print(f"[WS] received message type={message.get('type')}", flush=True)

            if message.get("type") == "websocket.disconnect":
                print("[WS] client disconnected", flush=True)
                break

            if message.get("text"):
                print(f"[WS] text/control message={message.get('text')}", flush=True)
                try:
                    control = json.loads(message["text"])
                    if control.get("type") == "stop":
                        print("[WS] stop message received", flush=True)
                        break
                except json.JSONDecodeError:
                    print("[WS] text message is not valid JSON", flush=True)
                continue

            audio_bytes = message.get("bytes")
            if not audio_bytes:
                print("[WS] no audio bytes in message", flush=True)
                continue

            chunk_index += 1
            print(
                f"[WS] chunk #{chunk_index} received, size={len(audio_bytes)} bytes",
                flush=True,
            )

            temp_path = save_temp_audio_chunk(
                audio_bytes,
                session_id=session_id,
                chunk_index=chunk_index,
                mime_type=mime_type,
            )

            print(f"[WS] chunk #{chunk_index} saved to {temp_path}", flush=True)

            try:
                print(f"[WS] transcribing chunk #{chunk_index}...", flush=True)
                result = await asyncio.to_thread(transcriber.transcribe_file, temp_path)

                print(
                    "[WS] transcription result:",
                    {
                        "chunk": chunk_index,
                        "text": result.text,
                        "status": result.status,
                        "language": result.language,
                        "duration": result.duration,
                        "detail": result.detail,
                    },
                    flush=True,
                )
            except Exception as exc:  # noqa: BLE001
                print(
                    f"[WS] transcription crashed: {type(exc).__name__}: {exc}",
                    flush=True,
                )
                await websocket.send_json(
                    {
                        "type": "error",
                        "chunkIndex": chunk_index,
                        "message": "Transcription crashed",
                        "detail": f"{type(exc).__name__}: {exc}",
                    }
                )
                continue
            finally:
                try:
                    temp_path.unlink()
                    print(f"[WS] deleted temp chunk {temp_path}", flush=True)
                except OSError as exc:
                    print(f"[WS] could not delete temp chunk: {exc}", flush=True)

            text = result.text.strip()

            if text and chapter_id:
                print(f"[WS] appending text to chapter {chapter_id}: {text}", flush=True)
                append_chapter_text(chapter_id, text)
            else:
                print(
                    f"[WS] not appending. text_empty={not bool(text)}, chapter_id={chapter_id}",
                    flush=True,
                )

            payload = {
                "type": "transcript",
                "chunkIndex": chunk_index,
                "text": text,
                "language": result.language,
                "duration": result.duration,
                "status": result.status,
                "detail": result.detail,
            }

            print(f"[WS] sending payload to frontend: {payload}", flush=True)
            await websocket.send_json(payload)

    except WebSocketDisconnect:
        print("[WS] WebSocketDisconnect caught", flush=True)
        return
    except RuntimeError as exc:
        print(f"[WS] RuntimeError: {exc}", flush=True)
        if "disconnect message" not in str(exc):
            raise
    except Exception as exc:
        print(f"[WS] unexpected error: {type(exc).__name__}: {exc}", flush=True)
        raise
    finally:
        print("[WS] closing websocket", flush=True)
        try:
            await websocket.close()
        except Exception:
            pass


def _require_chapter(chapter_id: int) -> dict[str, Any]:
    chapter = get_chapter(chapter_id)
    if not chapter:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return chapter


def _build_docx(chapter: dict[str, Any]) -> bytes:
    try:
        from docx import Document
    except ImportError as exc:
        raise HTTPException(
            status_code=501,
            detail="DOCX export needs python-docx. Install backend requirements.",
        ) from exc

    document = Document()
    document.add_heading(chapter["title"], level=1)

    for paragraph in (chapter.get("body") or "").splitlines() or [""]:
        document.add_paragraph(paragraph)

    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _build_pdf(chapter: dict[str, Any]) -> bytes:
    try:
        from reportlab.lib.pagesizes import A4
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        from reportlab.pdfgen import canvas
    except ImportError as exc:
        raise HTTPException(
            status_code=501,
            detail="PDF export needs reportlab. Install backend requirements.",
        ) from exc

    buffer = BytesIO()
    page_width, page_height = A4
    pdf = canvas.Canvas(buffer, pagesize=A4)

    font_name = "Helvetica"
    font_path = _find_ethiopic_font()
    if font_path:
        font_name = "QalFlowEthiopic"
        pdfmetrics.registerFont(TTFont(font_name, str(font_path)))

    margin = 54
    y = page_height - margin

    pdf.setFont(font_name, 16)
    pdf.drawString(margin, y, chapter["title"])

    y -= 32
    pdf.setFont(font_name, 11)

    for paragraph in ((chapter.get("body") or "").splitlines() or [""]):
        for line in _wrap_line(paragraph, 88):
            if y < margin:
                pdf.showPage()
                pdf.setFont(font_name, 11)
                y = page_height - margin

            pdf.drawString(margin, y, line)
            y -= 16

        y -= 8

    pdf.save()
    return buffer.getvalue()


def _download(data: bytes, filename: str, media_type: str) -> StreamingResponse:
    ascii_name = _ascii_filename(filename)
    utf8_name = quote(filename, safe="")

    headers = {
        "Content-Disposition": (
            f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'
        )
    }

    return StreamingResponse(BytesIO(data), media_type=media_type, headers=headers)


def _ascii_filename(filename: str) -> str:
    path = Path(filename)
    suffix = path.suffix
    stem = path.stem if suffix else filename

    cleaned = "".join(
        ch if ord(ch) < 128 and (ch.isalnum() or ch in " ._-()[]{}") else "_"
        for ch in stem
    )

    cleaned = cleaned.strip(" ._")[:120]
    return f"{cleaned or 'chapter'}{suffix}"


def _wrap_line(text: str, max_chars: int) -> list[str]:
    if len(text) <= max_chars:
        return [text]

    words = text.split(" ")
    lines: list[str] = []
    current = ""

    for word in words:
        candidate = f"{current} {word}".strip()

        if len(candidate) > max_chars and current:
            lines.append(current)
            current = word
        else:
            current = candidate

    if current:
        lines.append(current)

    return lines or [""]


def _find_ethiopic_font() -> Path | None:
    candidates = [
        Path("C:/Windows/Fonts/nyala.ttf"),
        Path("C:/Windows/Fonts/Nyala.ttf"),
        Path("/usr/share/fonts/truetype/noto/NotoSansEthiopic-Regular.ttf"),
        Path("/usr/share/fonts/noto/NotoSansEthiopic-Regular.ttf"),
        Path("/Library/Fonts/NotoSansEthiopic-Regular.ttf"),
    ]

    for candidate in candidates:
        if candidate.exists():
            return candidate

    return None
