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
from pydantic import BaseModel, ConfigDict, Field

from audio_utils import (
    delete_chapter_recording,
    new_session_id,
    save_chapter_recording,
    save_temp_audio_chunk,
)
from storage import (
    append_chapter_text,
    autosave_chapter,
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
    reorder_chapters,
    set_chapter_recording,
    update_chapter,
)
from transcriber import (
    apply_suggestions,
    generate_image_with_gemini,
    get_transcriber,
    suggest_corrections,
    transcribe_audio_with_gemini,
)


load_dotenv(override=True)


app = FastAPI(title="QalFlow Amharic Gemini Transcription API")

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
    model_config = ConfigDict(populate_by_name=True)

    title: str = Field(min_length=1, max_length=120)
    body: str = ""
    body_html: str | None = Field(default=None, alias="bodyHtml")


class ChapterOrderUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    chapter_ids: list[int] = Field(alias="chapterIds")


class ProcessTextRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    text: str = ""
    edit_strength: str = Field(default="standard", alias="editStrength")
    writing_mode: str = Field(default="raw", alias="writingMode")
    protected_terms: list[str] = Field(default_factory=list, alias="protectedTerms")


class ApplyCorrectionsRequest(BaseModel):
    text: str = ""
    suggestions: list[dict[str, Any]] = Field(default_factory=list)
    approved_ids: list[str] = Field(default_factory=list)


class ImageGenerateRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)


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
        "liveDraftTranscriber": transcriber.status(),
    }


@app.post("/api/transcriber/warmup")
async def api_warmup_transcriber() -> dict[str, Any]:
    """
    Warm up Whisper only for Live Draft.
    Gemini batch transcription does not need warmup.
    """
    print("[API] live draft warmup requested", flush=True)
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


@app.patch("/api/projects/{project_id}/chapters/reorder")
async def api_reorder_project_chapters(
    project_id: int,
    payload: ChapterOrderUpdate,
) -> dict[str, Any]:
    _require_project(project_id)
    project = reorder_chapters(project_id, payload.chapter_ids)

    if not project:
        raise HTTPException(
            status_code=400,
            detail="Chapter order must include every chapter in this project.",
        )

    return project


@app.get("/api/projects/{project_id}/export.txt")
async def api_export_project_txt(project_id: int) -> StreamingResponse:
    project = _require_project(project_id)
    return _download(
        _build_project_text(project),
        f"{project['name']}.txt",
        "text/plain; charset=utf-8",
    )


@app.get("/api/projects/{project_id}/export.docx")
async def api_export_project_docx(project_id: int) -> StreamingResponse:
    project = _require_project(project_id)
    return _download(
        _build_project_docx(project),
        f"{project['name']}.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )


@app.get("/api/projects/{project_id}/export.pdf")
async def api_export_project_pdf(project_id: int) -> StreamingResponse:
    project = _require_project(project_id)
    return _download(_build_project_pdf(project), f"{project['name']}.pdf", "application/pdf")


@app.get("/api/projects/{project_id}/export-all.zip")
async def api_export_project_all(project_id: int) -> StreamingResponse:
    project = _require_project(project_id)
    buffer = BytesIO()

    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("project.txt", _build_project_text(project))
        archive.writestr("project.docx", _build_project_docx(project))
        archive.writestr("project.pdf", _build_project_pdf(project))

        for index, chapter in enumerate(_project_chapters(project), start=1):
            chapter_name = _archive_filename(
                f"{index:02d}_{chapter['title']}",
                fallback=f"chapter_{index:02d}",
            )
            archive.writestr(f"chapters/{chapter_name}.txt", _build_chapter_text(chapter))
            archive.writestr(f"chapters/{chapter_name}.docx", _build_docx(chapter))
            archive.writestr(f"chapters/{chapter_name}.pdf", _build_pdf(chapter))

            path_value = chapter.get("recording_path")
            if path_value:
                path = Path(path_value)
                if path.exists():
                    suffix = path.suffix or ".webm"
                    archive.writestr(
                        f"recordings/{chapter_name}_recording{suffix}",
                        path.read_bytes(),
                    )

    return _download(buffer.getvalue(), f"{project['name']}_export.zip", "application/zip")


@app.post("/api/chapters")
async def api_create_chapter(payload: ChapterCreate) -> dict[str, Any]:
    return create_chapter(payload.project_id, payload.title)


@app.get("/api/chapters/{chapter_id}")
async def api_get_chapter(chapter_id: int) -> dict[str, Any]:
    return _require_chapter(chapter_id)


@app.put("/api/chapters/{chapter_id}")
async def api_update_chapter(chapter_id: int, payload: ChapterUpdate) -> dict[str, Any]:
    chapter = update_chapter(chapter_id, payload.title, payload.body, payload.body_html)
    if not chapter:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return chapter


@app.patch("/api/chapters/{chapter_id}/autosave")
async def api_autosave_chapter(chapter_id: int, payload: ChapterUpdate) -> dict[str, Any]:
    chapter = autosave_chapter(chapter_id, payload.title, payload.body, payload.body_html)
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
    return suggest_corrections(
        payload.text,
        edit_strength=payload.edit_strength,
        writing_mode=payload.writing_mode,
        protected_terms=payload.protected_terms,
    )


@app.post("/api/chapters/{chapter_id}/process-text")
async def api_process_chapter_text(
    chapter_id: int,
    payload: ProcessTextRequest,
) -> dict[str, Any]:
    chapter = _require_chapter(chapter_id)
    text = payload.text.strip() or chapter["body"]

    result = suggest_corrections(
        text,
        edit_strength=payload.edit_strength,
        writing_mode=payload.writing_mode,
        protected_terms=payload.protected_terms,
    )

    return {
        "chapterId": chapter_id,
        "originalText": text,
        **result,
    }


@app.post("/api/generate-image")
async def api_generate_image(payload: ImageGenerateRequest) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(generate_image_with_gemini, payload.prompt)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/chapters/{chapter_id}/apply-corrections")
async def api_apply_corrections(
    chapter_id: int,
    payload: ApplyCorrectionsRequest,
) -> dict[str, Any]:
    _require_chapter(chapter_id)

    result = apply_suggestions(
        payload.text,
        payload.suggestions,
        payload.approved_ids,
    )

    return {
        "chapterId": chapter_id,
        **result,
    }


@app.post("/api/chapters/{chapter_id}/transcribe")
async def api_transcribe_chapter(
    chapter_id: int,
    file: UploadFile = File(...),
    mode: str = Query(default="batch"),
    append: bool = Query(default=False),
    save_recording: bool = Query(default=True),
    engine: str = Query(default="gemini"),
) -> dict[str, Any]:
    """
    High Quality / non-live transcription endpoint.

    Default:
    - engine=gemini
    - mode=batch
    - saves uploaded audio for later download/export

    Example:
    POST /api/chapters/5/transcribe?mode=batch&append=true&save_recording=true&engine=gemini
    """
    chapter = _require_chapter(chapter_id)

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Audio file is empty")

    transcribe_mode = "live" if mode == "live" else "batch"
    transcribe_engine = "whisper" if engine == "whisper" else "gemini"
    previous_text = chapter["body"] if append else ""

    temp_path = save_temp_audio_chunk(
        data,
        session_id=new_session_id(),
        chunk_index=1,
        mime_type=file.content_type,
    )

    try:
        print(
            f"[BATCH] chapter={chapter_id}, engine={transcribe_engine}, "
            f"mode={transcribe_mode}, append={append}, size={len(data)}, "
            f"content_type={file.content_type}",
            flush=True,
        )

        if transcribe_engine == "gemini":
            result = await asyncio.to_thread(
                transcribe_audio_with_gemini,
                temp_path,
                file.content_type,
            )
        else:
            result = await asyncio.to_thread(
                get_transcriber().transcribe_file,
                temp_path,
                mode=transcribe_mode,
                previous_text=previous_text,
            )
    finally:
        try:
            temp_path.unlink()
        except OSError:
            pass

    text = result.text.strip()

    if not text and result.status not in {"ok", "ignored"}:
        raise HTTPException(
            status_code=422,
            detail=result.detail or "Transcription produced no text.",
        )

    recording_path = None
    if save_recording:
        recording_path = save_chapter_recording(
            chapter_id,
            data,
            mime_type=file.content_type,
        )
        set_chapter_recording(chapter_id, str(recording_path), file.content_type)

    updated = get_chapter(chapter_id)

    if text:
        if append and chapter["body"].strip():
            updated = append_chapter_text(chapter_id, text)
        else:
            updated = update_chapter(chapter_id, chapter["title"], text)

    return {
        "ok": True,
        "chapterId": chapter_id,
        "text": text,
        "body": updated.get("body", "") if updated else "",
        "language": result.language,
        "duration": result.duration,
        "status": result.status,
        "detail": result.detail,
        "mode": transcribe_mode,
        "engine": transcribe_engine,
        "provider": result.provider,
        "recordingSaved": bool(recording_path),
        "recordingPath": str(recording_path) if recording_path else None,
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
    persist: bool = Query(default=False),
) -> None:
    """
    Live Draft endpoint.

    This remains Whisper-based. For best High Quality results use the normal
    /api/chapters/{chapter_id}/transcribe endpoint, which uses Gemini.
    """
    print("\n[WS] New websocket request", flush=True)
    print(f"[WS] chapter_id={chapter_id}, mime_type={mime_type}, persist={persist}", flush=True)

    await websocket.accept()
    print("[WS] accepted", flush=True)

    transcriber = get_transcriber()
    session_id = new_session_id()
    chunk_index = 0
    session_text = ""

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
            message = await websocket.receive()

            if message.get("type") == "websocket.disconnect":
                print("[WS] client disconnected", flush=True)
                break

            if message.get("text"):
                try:
                    control = json.loads(message["text"])
                    if control.get("type") == "stop":
                        print("[WS] stop message received", flush=True)
                        break
                except json.JSONDecodeError:
                    pass
                continue

            audio_bytes = message.get("bytes")
            if not audio_bytes:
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

            try:
                result = await asyncio.to_thread(
                    transcriber.transcribe_file,
                    temp_path,
                    mode="live",
                    previous_text=session_text,
                )
            except Exception as exc:  # noqa: BLE001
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
                except OSError:
                    pass

            text = result.text.strip()

            if text:
                separator = " " if session_text.strip() else ""
                session_text = f"{session_text}{separator}{text}".strip()

            if text and chapter_id and persist:
                append_chapter_text(chapter_id, text)

            await websocket.send_json(
                {
                    "type": "transcript",
                    "chunkIndex": chunk_index,
                    "text": text,
                    "sessionText": session_text,
                    "language": result.language,
                    "duration": result.duration,
                    "status": result.status,
                    "detail": result.detail,
                }
            )

    except WebSocketDisconnect:
        print("[WS] WebSocketDisconnect caught", flush=True)
        return
    except RuntimeError as exc:
        print(f"[WS] RuntimeError: {exc}", flush=True)
        if "disconnect message" not in str(exc):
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


def _require_project(project_id: int) -> dict[str, Any]:
    project = next((item for item in list_projects() if item["id"] == project_id), None)
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


def _build_chapter_text(chapter: dict[str, Any]) -> bytes:
    return (chapter.get("body") or "").encode("utf-8")


def _build_project_text(project: dict[str, Any]) -> bytes:
    parts = [project["name"]]

    for chapter in _project_chapters(project):
        body = chapter.get("body") or ""
        parts.append(f"{chapter['title']}\n\n{body}".strip())

    return "\n\n".join(part for part in parts if part).encode("utf-8")


def _build_docx(chapter: dict[str, Any]) -> bytes:
    return _build_docx_document(
        chapter["title"],
        [{"body": chapter.get("body") or ""}],
    )


def _build_project_docx(project: dict[str, Any]) -> bytes:
    sections = [
        {"title": chapter["title"], "body": chapter.get("body") or ""}
        for chapter in _project_chapters(project)
    ]
    return _build_docx_document(project["name"], sections or [{"body": ""}])


def _build_docx_document(title: str, sections: list[dict[str, Any]]) -> bytes:
    try:
        from docx import Document
    except ImportError as exc:
        raise HTTPException(
            status_code=501,
            detail="DOCX export needs python-docx. Install backend requirements.",
        ) from exc

    document = Document()
    document.add_heading(title, level=1)

    for section in sections:
        section_title = section.get("title")
        if section_title:
            document.add_heading(section_title, level=2)

        for paragraph in (section.get("body") or "").splitlines() or [""]:
            document.add_paragraph(paragraph)

    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _build_pdf(chapter: dict[str, Any]) -> bytes:
    return _build_pdf_document(
        chapter["title"],
        [{"body": chapter.get("body") or ""}],
    )


def _build_project_pdf(project: dict[str, Any]) -> bytes:
    sections = [
        {"title": chapter["title"], "body": chapter.get("body") or ""}
        for chapter in _project_chapters(project)
    ]
    return _build_pdf_document(project["name"], sections or [{"body": ""}])


def _build_pdf_document(title: str, sections: list[dict[str, Any]]) -> bytes:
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

    def draw_line(text: str, size: int, leading: int) -> None:
        nonlocal y

        if y < margin:
            pdf.showPage()
            y = page_height - margin

        pdf.setFont(font_name, size)
        pdf.drawString(margin, y, text)
        y -= leading

    draw_line(title, 16, 32)

    for section in sections:
        section_title = section.get("title")
        if section_title:
            y -= 4
            for line in _wrap_line(section_title, 82):
                draw_line(line, 13, 18)
            y -= 6

        for paragraph in ((section.get("body") or "").splitlines() or [""]):
            for line in _wrap_line(paragraph, 88):
                draw_line(line, 11, 16)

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


def _archive_filename(value: str, fallback: str) -> str:
    cleaned = "".join(
        ch if ord(ch) >= 32 and ch not in '\\/:*?"<>|' else "_"
        for ch in value
    )
    return cleaned.strip(" ._")[:120] or fallback


def _project_chapters(project: dict[str, Any]) -> list[dict[str, Any]]:
    return sorted(
        project.get("chapters", []),
        key=lambda chapter: (chapter.get("sort_order") or 0, chapter.get("id") or 0),
    )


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
