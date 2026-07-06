from __future__ import annotations

import tempfile
from datetime import datetime
from pathlib import Path
from uuid import uuid4


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
RECORDING_DIR = DATA_DIR / "recordings"
TEMP_CHUNK_DIR = DATA_DIR / "tmp_chunks"


def ensure_dirs() -> None:
    RECORDING_DIR.mkdir(parents=True, exist_ok=True)
    TEMP_CHUNK_DIR.mkdir(parents=True, exist_ok=True)


def suffix_for_mime(mime_type: str | None) -> str:
    if not mime_type:
        return ".webm"

    mime_type = mime_type.lower()
    if "wav" in mime_type:
        return ".wav"
    if "mpeg" in mime_type or "mp3" in mime_type:
        return ".mp3"
    if "mp4" in mime_type or "aac" in mime_type:
        return ".m4a"
    if "ogg" in mime_type:
        return ".ogg"
    return ".webm"


def save_temp_audio_chunk(
    audio_bytes: bytes,
    *,
    session_id: str,
    chunk_index: int,
    mime_type: str | None = None,
) -> Path:
    """
    Save a temporary chunk only so Whisper/faster-whisper can read it from disk.
    The websocket endpoint deletes this file immediately after transcription.
    """
    ensure_dirs()
    suffix = suffix_for_mime(mime_type)
    safe_session = safe_name(session_id)
    path = TEMP_CHUNK_DIR / f"{safe_session}_{chunk_index:04d}{suffix}"
    path.write_bytes(audio_bytes)
    return path


def save_chapter_recording(
    chapter_id: int,
    audio_bytes: bytes,
    *,
    mime_type: str | None = None,
) -> Path:
    """
    Save ONE full recording for the chapter. This replaces any previous recording.
    """
    ensure_dirs()
    suffix = suffix_for_mime(mime_type)
    path = RECORDING_DIR / f"chapter_{chapter_id}{suffix}"

    # Remove old recordings for this chapter with any supported suffix.
    for old in RECORDING_DIR.glob(f"chapter_{chapter_id}.*"):
        try:
            old.unlink()
        except OSError:
            pass

    path.write_bytes(audio_bytes)
    return path


def delete_chapter_recording(chapter_id: int) -> None:
    ensure_dirs()
    for old in RECORDING_DIR.glob(f"chapter_{chapter_id}.*"):
        try:
            old.unlink()
        except OSError:
            pass


def new_session_id() -> str:
    return uuid4().hex


def safe_name(value: str) -> str:
    return "".join(ch for ch in value if ch.isalnum() or ch in "-_") or uuid4().hex
