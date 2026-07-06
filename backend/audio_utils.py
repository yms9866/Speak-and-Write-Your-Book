from __future__ import annotations

import uuid
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
TMP_CHUNK_DIR = DATA_DIR / "tmp_chunks"
RECORDING_DIR = DATA_DIR / "recordings"

TMP_CHUNK_DIR.mkdir(parents=True, exist_ok=True)
RECORDING_DIR.mkdir(parents=True, exist_ok=True)


def new_session_id() -> str:
    return uuid.uuid4().hex


def suffix_for_mime(mime_type: str | None) -> str:
    mime = (mime_type or "").lower()

    if "wav" in mime:
        return ".wav"
    if "mpeg" in mime or "mp3" in mime:
        return ".mp3"
    if "ogg" in mime:
        return ".ogg"
    if "mp4" in mime or "m4a" in mime or "aac" in mime:
        return ".m4a"
    if "flac" in mime:
        return ".flac"
    if "webm" in mime:
        return ".webm"

    return ".webm"


def save_temp_audio_chunk(
    data: bytes,
    *,
    session_id: str,
    chunk_index: int,
    mime_type: str | None,
) -> Path:
    suffix = suffix_for_mime(mime_type)
    path = TMP_CHUNK_DIR / f"{session_id}_{chunk_index:04d}{suffix}"
    path.write_bytes(data)
    return path


def save_chapter_recording(
    chapter_id: int,
    data: bytes,
    *,
    mime_type: str | None,
) -> Path:
    suffix = suffix_for_mime(mime_type)
    path = RECORDING_DIR / f"chapter_{chapter_id}{suffix}"
    path.write_bytes(data)
    return path


def delete_chapter_recording(chapter_id: int) -> None:
    for path in RECORDING_DIR.glob(f"chapter_{chapter_id}.*"):
        try:
            path.unlink()
        except OSError:
            pass
