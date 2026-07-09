from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv


BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", override=True)


RELIGIOUS_TERM_FIXES: dict[str, str] = {
    "የሉል እግዚአብሔር": "የልዑል እግዚአብሔር",
    "ሉል እግዚአብሔር": "ልዑል እግዚአብሔር",
    "ልኡል እግዚአብሔር": "ልዑል እግዚአብሔር",
    "ልኡል": "ልዑል",
    "እግዚአብሄር": "እግዚአብሔር",
    "ቤተክርስቲያን": "ቤተ ክርስቲያን",
    "ቤተ ክርስትያን": "ቤተ ክርስቲያን",
    "ማህበር": "ማኅበር",
    "ፀሎት": "ጸሎት",
}

EDIT_STRENGTH_RULES = {
    "light": "Fix only punctuation, spacing, repeated words, and obvious spelling. Do not restructure sentences.",
    "standard": "Fix punctuation, spelling, grammar, paragraphing, and small sentence flow issues while preserving voice.",
    "strong": "Improve readability and paragraph flow. Remove unnecessary filler words, but do not add new ideas.",
    "rewrite": "Turn spoken dictation into polished written Amharic while preserving meaning and adding no new ideas.",
}

WRITING_MODE_RULES = {
    "raw": "Keep the text close to the original spoken transcript.",
    "notes": "Organize the content into clear notes when helpful.",
    "chapter": "Shape the transcript into readable book-chapter style prose.",
    "teaching": "Organize the content like a lesson or sermon, with clear flow.",
    "summary": "Create a concise summary of the transcript while preserving the main message.",
}



@dataclass
class TranscriptionResult:
    text: str
    language: str = "am"
    duration: float | None = None
    status: str = "ok"
    detail: str | None = None
    provider: str = "unknown"


class FasterWhisperTranscriber:
    """
    Optional engine for Live Draft.

    Gemini is used for High Quality batch transcription.
    Whisper is kept only for live preview chunks because Gemini full-audio
    transcription is not ideal for simple browser chunk streaming.
    """

    def __init__(self) -> None:
        self.model_name = os.getenv("QALFLOW_WHISPER_MODEL", "small")
        self.device = os.getenv("QALFLOW_WHISPER_DEVICE", "cpu")
        self.compute_type = os.getenv("QALFLOW_WHISPER_COMPUTE_TYPE", "int8")
        self._model: Any | None = None
        self._load_error: str | None = None

    def status(self) -> dict[str, Any]:
        return {
            "engine": "faster-whisper",
            "model": self.model_name,
            "device": self.device,
            "computeType": self.compute_type,
            "loaded": self._model is not None,
            "error": self._load_error,
        }

    def warm_up(self) -> dict[str, Any]:
        self._get_model()
        return self.status()

    def transcribe_file(
        self,
        audio_path: Path,
        *,
        mode: str = "live",
        previous_text: str = "",
    ) -> TranscriptionResult:
        model = self._get_model()
        if model is None:
            return TranscriptionResult(
                text="",
                status="unavailable",
                detail=self._load_error
                or "Install faster-whisper and configure the model to enable live draft transcription.",
                provider="whisper",
            )

        try:
            print(
                f"[WHISPER] transcribing mode={mode}, path={audio_path}, "
                f"exists={audio_path.exists()}, "
                f"size={audio_path.stat().st_size if audio_path.exists() else 0}",
                flush=True,
            )

            is_live = mode == "live"

            transcribe_kwargs: dict[str, Any] = {
                "language": "am",
                "task": "transcribe",
                "beam_size": 1 if is_live else 5,
                "best_of": 1 if is_live else 5,
                "vad_filter": False if is_live else True,
                "condition_on_previous_text": False if is_live else True,
                "no_speech_threshold": 0.25 if is_live else 0.45,
                "compression_ratio_threshold": 2.4,
                "log_prob_threshold": -1.0,
                "initial_prompt": (
                    "ይህ የአማርኛ ዲክቴሽን ነው። "
                    "በአማርኛ ፊደል ብቻ ጻፍ። "
                    "ልዑል እግዚአብሔር፣ ቤተ ክርስቲያን፣ ማኅበር፣ ጸሎት።"
                ),
            }

            if not is_live and previous_text.strip():
                transcribe_kwargs["initial_prompt"] += f"\nPrevious text:\n{previous_text[-1000:]}"

            if transcribe_kwargs["vad_filter"]:
                transcribe_kwargs["vad_parameters"] = {
                    "min_silence_duration_ms": 500,
                    "speech_pad_ms": 250,
                }

            segments, info = model.transcribe(str(audio_path), **transcribe_kwargs)

            raw_text = " ".join(segment.text.strip() for segment in segments).strip()
            print(f"[WHISPER] raw_text={raw_text!r}", flush=True)

            normalized = normalize_amharic_text(raw_text)
            print(f"[WHISPER] normalized={normalized!r}", flush=True)

            if is_likely_bad_transcript(normalized):
                return TranscriptionResult(
                    text="",
                    language=getattr(info, "language", "am") or "am",
                    duration=getattr(info, "duration", None),
                    status="ignored",
                    detail="Ignored non-Amharic/noise-like transcription chunk.",
                    provider="whisper",
                )

            return TranscriptionResult(
                text=normalized,
                language=getattr(info, "language", "am") or "am",
                duration=getattr(info, "duration", None),
                provider="whisper",
            )

        except Exception as exc:  # noqa: BLE001
            print(f"[WHISPER] error={type(exc).__name__}: {exc}", flush=True)
            return TranscriptionResult(
                text="",
                status="error",
                detail=f"{type(exc).__name__}: {exc}",
                provider="whisper",
            )

    def _get_model(self) -> Any | None:
        if self._model is not None:
            return self._model
        if self._load_error:
            return None

        try:
            print(
                "[WHISPER] loading faster-whisper model:",
                {
                    "model": self.model_name,
                    "device": self.device,
                    "compute_type": self.compute_type,
                },
                flush=True,
            )

            from faster_whisper import WhisperModel

            self._model = WhisperModel(
                self.model_name,
                device=self.device,
                compute_type=self.compute_type,
            )

            print("[WHISPER] model loaded", flush=True)
            return self._model

        except Exception as exc:  # noqa: BLE001
            self._load_error = f"{type(exc).__name__}: {exc}"
            print(f"[WHISPER] model load error={self._load_error}", flush=True)
            return None


def transcribe_audio_with_gemini(
    audio_path: Path,
    mime_type: str | None = None,
) -> TranscriptionResult:
    """
    High Quality mode: transcribe the full recorded audio using Gemini.

    Browser audio is usually audio/webm. Gemini audio docs list formats such as
    WAV/MP3/AIFF/AAC/OGG/FLAC, so this function converts unsupported browser
    WebM audio to WAV before uploading.
    """
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model = os.getenv("GEMINI_AUDIO_MODEL", "gemini-3.5-flash")

    if not api_key:
        return TranscriptionResult(
            text="",
            status="unavailable",
            detail="GEMINI_API_KEY is not set.",
            provider="gemini",
        )

    converted_path: Path | None = None

    try:
        from google import genai

        upload_path, upload_mime = prepare_audio_for_gemini(audio_path, mime_type)
        if upload_path != audio_path:
            converted_path = upload_path

        print(
            f"[GEMINI-ASR] uploading audio path={upload_path}, "
            f"mime={upload_mime}, size={upload_path.stat().st_size}",
            flush=True,
        )

        client = genai.Client(api_key=api_key)
        uploaded_file = client.files.upload(file=str(upload_path))

        prompt = """
Transcribe this audio accurately.

Rules:
1. The speech is mainly Amharic.
2. Write the transcript in Ethiopic Amharic script.
3. Do not translate to English.
4. Do not summarize.
5. Do not explain.
6. Preserve the speaker's meaning.
7. Add simple punctuation only when obvious.
8. Keep religious and Orthodox Christian terms accurate.
9. Important vocabulary: ልዑል, እግዚአብሔር, ቤተ ክርስቲያን, ማኅበር, ጸሎት, ቅዱስ, ወንጌል.
10. Return only the transcript text. No markdown. No labels.
""".strip()

        interaction = client.interactions.create(
            model=model,
            input=[
                {"type": "text", "text": prompt},
                {
                    "type": "audio",
                    "uri": uploaded_file.uri,
                    "mime_type": getattr(uploaded_file, "mime_type", None)
                    or getattr(uploaded_file, "mimeType", None)
                    or upload_mime,
                },
            ],
        )

        raw_text = getattr(interaction, "output_text", "") or ""
        print(f"[GEMINI-ASR] raw_text={raw_text!r}", flush=True)

        text = normalize_amharic_text(raw_text)
        print(f"[GEMINI-ASR] normalized={text!r}", flush=True)

        if not text:
            return TranscriptionResult(
                text="",
                status="ignored",
                detail="Gemini returned an empty transcript.",
                provider="gemini",
            )

        if is_likely_bad_transcript(text):
            return TranscriptionResult(
                text="",
                status="ignored",
                detail="Gemini returned a non-Amharic/noise-like transcript.",
                provider="gemini",
            )

        return TranscriptionResult(
            text=text,
            language="am",
            status="ok",
            detail="Transcribed by Gemini.",
            provider="gemini",
        )

    except Exception as exc:  # noqa: BLE001
        print(f"[GEMINI-ASR] error={type(exc).__name__}: {exc}", flush=True)
        return TranscriptionResult(
            text="",
            status="error",
            detail=f"{type(exc).__name__}: {exc}",
            provider="gemini",
        )

    finally:
        if converted_path:
            try:
                converted_path.unlink()
            except OSError:
                pass


def prepare_audio_for_gemini(
    audio_path: Path,
    mime_type: str | None,
) -> tuple[Path, str]:
    mime = (mime_type or "").lower()

    supported = {
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/aiff": ".aiff",
        "audio/aac": ".aac",
        "audio/ogg": ".ogg",
        "audio/flac": ".flac",
    }

    for supported_mime, suffix in supported.items():
        if supported_mime in mime and audio_path.suffix.lower() == suffix:
            return audio_path, supported_mime

    # Browser usually gives audio/webm; convert to WAV for Gemini.
    return convert_audio_to_wav(audio_path), "audio/wav"


def convert_audio_to_wav(audio_path: Path) -> Path:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError(
            "ffmpeg is required to convert browser WebM audio to WAV for Gemini. "
            "Install ffmpeg and make sure it is available in PATH."
        )

    output_path = audio_path.with_suffix(".gemini.wav")

    command = [
        ffmpeg,
        "-y",
        "-i",
        str(audio_path),
        "-ac",
        "1",
        "-ar",
        "16000",
        str(output_path),
    ]

    print(f"[AUDIO] converting for Gemini: {' '.join(command)}", flush=True)

    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        check=False,
    )

    if completed.returncode != 0:
        raise RuntimeError(
            "ffmpeg conversion failed: "
            f"{completed.stderr[-1000:] if completed.stderr else completed.stdout}"
        )

    return output_path


def normalize_amharic_text(text: str) -> str:
    text = strip_model_labels(text)
    text = normalize_spaces(text)
    if not text:
        return ""

    replacements = {
        ",": "፣",
        ";": "፤",
        ":": "፥",
    }

    for source, target in replacements.items():
        text = text.replace(source, target)

    text = re.sub(r"\s+([።፣፤፥!?])", r"\1", text)
    text = remove_repeated_words(text)

    # Apply deterministic church term fixes.
    for wrong, right in RELIGIOUS_TERM_FIXES.items():
        text = text.replace(wrong, right)

    if text and contains_ethiopic(text) and text[-1] not in "።!?":
        text += "።"

    return text


def strip_model_labels(text: str) -> str:
    text = text.strip()
    text = re.sub(r"^```(?:text|amharic|json)?", "", text, flags=re.IGNORECASE).strip()
    text = re.sub(r"```$", "", text).strip()
    text = re.sub(r"^(transcript|transcription|amharic transcript)\s*:\s*", "", text, flags=re.IGNORECASE)
    return text.strip()


def normalize_spaces(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def normalize_for_compare(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def remove_repeated_words(text: str) -> str:
    tokens = text.split(" ")
    cleaned: list[str] = []
    previous = ""

    for token in tokens:
        normalized = token.strip("።፣፤፥!?").lower()
        if normalized and normalized == previous:
            continue

        cleaned.append(token)
        previous = normalized

    return " ".join(cleaned)


def contains_ethiopic(text: str) -> bool:
    return bool(re.search(r"[\u1200-\u137F]", text))


def ethiopic_ratio(text: str) -> float:
    letters = [ch for ch in text if ch.isalpha()]
    if not letters:
        return 0.0

    ethiopic = [ch for ch in letters if "\u1200" <= ch <= "\u137F"]
    return len(ethiopic) / len(letters)


def is_likely_bad_transcript(text: str) -> bool:
    cleaned = text.strip()

    if not cleaned:
        return True

    if not contains_ethiopic(cleaned):
        return True

    # Allow some English names/technical terms, but reject mostly foreign/gibberish text.
    if ethiopic_ratio(cleaned) < 0.25:
        return True

    lower = cleaned.lower()
    bad_phrases = [
        "thank you",
        "thanks for watching",
        "subscribe",
        "bye",
        "music",
        "applause",
    ]

    return any(phrase in lower for phrase in bad_phrases)


def suggest_corrections(
    text: str,
    *,
    edit_strength: str = "standard",
    writing_mode: str = "raw",
    protected_terms: list[str] | None = None,
) -> dict[str, Any]:
    text = text or ""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    protected_terms = clean_protected_terms(protected_terms)

    print("GEMINI_API_KEY loaded:", bool(api_key), flush=True)
    print(
        f"[GEMINI-EDIT] options edit_strength={edit_strength}, "
        f"writing_mode={writing_mode}, protected_terms={len(protected_terms)}",
        flush=True,
    )

    if api_key:
        try:
            print("[GEMINI-EDIT] suggestion", flush=True)
            return suggest_corrections_with_gemini(
                text,
                api_key,
                edit_strength=edit_strength,
                writing_mode=writing_mode,
                protected_terms=protected_terms,
            )

        except Exception as exc:  # noqa: BLE001
            fallback = suggest_corrections_locally(text)
            fallback["provider"] = "local-fallback"
            fallback["error"] = f"{type(exc).__name__}: {exc}"
            print("[GEMINI-EDIT] fallback:", fallback["error"], flush=True)
            return fallback

    result = suggest_corrections_locally(text)
    result["provider"] = "local"
    result["error"] = "GEMINI_API_KEY is not set."
    return result


def generate_image_with_gemini(prompt: str) -> dict[str, Any]:
    prompt = (prompt or "").strip()
    if not prompt:
        raise RuntimeError("Select text in the editor before generating an image.")

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set.")

    model = os.getenv("GEMINI_IMAGE_MODEL", "gemini-3.1-flash-image").strip()
    image_prompt = f"""
Create a polished, useful image for this selected passage from an Amharic writing project.
Keep the composition clear and editorial. Do not add large readable text unless the passage explicitly asks for text in the image.

Selected passage:
{prompt}
""".strip()

    payload = {
        "model": model,
        "input": [{"type": "text", "text": image_prompt}],
        "response_format": {
            "type": "image",
            "mime_type": "image/jpeg",
            "aspect_ratio": "16:9",
        },
    }

    configured_timeout = os.getenv("GEMINI_IMAGE_TIMEOUT_SECONDS", "").strip()
    try:
        read_timeout = max(60.0, float(configured_timeout)) if configured_timeout else 180.0
    except ValueError:
        read_timeout = 180.0

    print(
        f"[GEMINI-IMAGE] request chars={len(prompt)} model={model} timeout={read_timeout:.0f}s",
        flush=True,
    )

    response = requests.post(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        json=payload,
        timeout=(15, read_timeout),
    )

    if not response.ok:
        safe_error = response.text[:700]
        raise RuntimeError(
            f"Gemini image generation failed: HTTP {response.status_code}: {safe_error}"
        )

    image = extract_generated_image(response.json())
    if not image:
        raise RuntimeError("Gemini did not return an image.")

    image_data, mime_type = image
    return {
        "provider": "gemini",
        "model": model,
        "mimeType": mime_type,
        "data": image_data,
        "prompt": prompt,
    }


def extract_generated_image(value: Any) -> tuple[str, str] | None:
    if isinstance(value, dict):
        preferred = value.get("output_image") or value.get("outputImage")
        image = read_generated_image_block(preferred)
        if image:
            return image

        image = read_generated_image_block(value)
        if image:
            return image

        for child in value.values():
            image = extract_generated_image(child)
            if image:
                return image

    if isinstance(value, list):
        for item in value:
            image = extract_generated_image(item)
            if image:
                return image

    return None


def read_generated_image_block(value: Any) -> tuple[str, str] | None:
    if not isinstance(value, dict):
        return None

    inline_data = value.get("inlineData") or value.get("inline_data")
    if isinstance(inline_data, dict) and inline_data.get("data"):
        return (
            str(inline_data["data"]),
            str(inline_data.get("mimeType") or inline_data.get("mime_type") or "image/jpeg"),
        )

    data = value.get("data") or value.get("base64") or value.get("bytesBase64Encoded")
    mime_type = value.get("mime_type") or value.get("mimeType") or "image/jpeg"
    block_type = str(value.get("type") or "").lower()

    if data and (block_type == "image" or str(mime_type).startswith("image/")):
        return (str(data), str(mime_type))

    return None


def suggest_corrections_with_gemini(
    text: str,
    api_key: str,
    *,
    edit_strength: str = "standard",
    writing_mode: str = "raw",
    protected_terms: list[str] | None = None,
) -> dict[str, Any]:
    model = os.getenv("GEMINI_TEXT_MODEL", os.getenv("GEMINI_AUDIO_MODEL", "gemini-3.5-flash"))
    edit_strength = normalize_option(edit_strength, EDIT_STRENGTH_RULES, "standard")
    writing_mode = normalize_option(writing_mode, WRITING_MODE_RULES, "raw")
    protected_terms = clean_protected_terms(protected_terms)

    pre_corrected_text, local_suggestions = apply_custom_term_fixes(text)
    protected_terms_prompt = "\n".join(f"- {term}" for term in protected_terms) or "- None"

    prompt = f"""
You are a professional Amharic editor for QalFlow, an Amharic voice-writing app.

The user dictated Amharic speech. Improve it according to these selected controls.

EDIT STRENGTH: {edit_strength}
{EDIT_STRENGTH_RULES[edit_strength]}

WRITING MODE: {writing_mode}
{WRITING_MODE_RULES[writing_mode]}

PROTECTED TERMS:
Gemini should not change these terms unless the transcript clearly contains a wrong spelling of the same term:
{protected_terms_prompt}

General rules:
1. Preserve meaning. Do not add new ideas, facts, dates, names, Bible references, or explanations.
2. Keep Amharic in Ethiopic script.
3. Use Ethiopian punctuation where natural: ። ፣ ፤ ፥
4. Return every change separately for approve/reject UI.
5. Each change must include the exact original phrase that appears in the raw text.
6. Prefer word-level or phrase-level changes. Avoid full paragraph rewrites unless edit strength is rewrite or writing mode requires it.
7. Do not change correct Amharic words just for style.
8. Correct church/Bible/Orthodox terms carefully.
9. Collapse multiple spaces.
10. Never return a change where original and replacement are identical.
11. If no correction is needed, return correctedText equal to the input and changes as [].
12. Return ONLY valid JSON. No markdown.

Important religious vocabulary:
ልዑል, እግዚአብሔር, ቤተ ክርስቲያን, ማኅበር, ጸሎት, ቅዱስ, ቅድስት, ወንጌል, ሐዋርያ

Return schema:
{{
  "correctedText": "full corrected Amharic text",
  "changes": [
    {{
      "id": "c1",
      "type": "punctuation | spelling | grammar | paragraph | repeated_word | wording | spacing | religious_term | structure",
      "label": "short label",
      "original": "exact original phrase",
      "replacement": "replacement phrase",
      "reason": "short reason",
      "confidence": 0.0
    }}
  ]
}}

Raw text:
{pre_corrected_text}
""".strip()

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.15, "responseMimeType": "application/json"},
    }

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    read_timeout = gemini_edit_timeout_seconds(len(pre_corrected_text))
    print(
        f"[GEMINI-EDIT] request chars={len(pre_corrected_text)} timeout={read_timeout:.0f}s",
        flush=True,
    )
    response = requests.post(url, params={"key": api_key}, json=payload, timeout=(15, read_timeout))

    if not response.ok:
        safe_error = response.text[:700]
        raise RuntimeError(
            f"Gemini text correction failed: HTTP {response.status_code}: {safe_error}"
        )

    data = response.json()
    content = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
    )

    parsed = json.loads(strip_json_fence(content))
    corrected_text = str(parsed.get("correctedText") or parsed.get("corrected_text") or pre_corrected_text)
    changes = parsed.get("changes") or parsed.get("suggestions") or []
    gemini_suggestions = normalize_gemini_changes(changes)
    all_suggestions = local_suggestions + gemini_suggestions

    cleaned = clean_correction_result(raw_text=text, corrected_text=corrected_text, suggestions=all_suggestions)

    return {
        "provider": "gemini",
        "editStrength": edit_strength,
        "writingMode": writing_mode,
        "protectedTerms": protected_terms,
        **cleaned,
    }


def gemini_edit_timeout_seconds(text_length: int) -> float:
    configured = os.getenv("GEMINI_EDIT_TIMEOUT_SECONDS", "").strip()
    if configured:
        try:
            return max(30.0, float(configured))
        except ValueError:
            pass

    return min(300.0, max(90.0, 60.0 + (text_length / 75.0)))


def normalize_gemini_changes(changes: list[Any]) -> list[dict[str, Any]]:
    normalized_changes: list[dict[str, Any]] = []

    for index, change in enumerate(changes, start=1):
        if not isinstance(change, dict):
            continue

        original = str(change.get("original") or change.get("original_text") or change.get("before") or "")
        replacement = str(change.get("replacement") or change.get("suggested") or change.get("suggested_text") or change.get("after") or "")

        if not original and not replacement:
            continue

        change_type = str(change.get("type") or "edit")
        normalized_changes.append({
            "id": str(change.get("id") or change.get("change_id") or f"c{index}"),
            "type": change_type,
            "label": str(change.get("label") or label_for_type(change_type)),
            "original": original,
            "replacement": replacement,
            "reason": str(change.get("reason") or "Suggested by Gemini."),
            "confidence": change.get("confidence"),
        })

    return normalized_changes


def suggest_corrections_locally(text: str) -> dict[str, Any]:
    text = text or ""
    term_corrected, term_suggestions = apply_custom_term_fixes(text)
    corrected = normalize_amharic_text(term_corrected)

    suggestions: list[dict[str, Any]] = []
    suggestions.extend(term_suggestions)

    if has_repeated_spaces(text):
        suggestions.append({
            "id": "spacing-1",
            "type": "spacing",
            "label": "Spacing",
            "original": text,
            "replacement": normalize_spaces(text),
            "reason": "Collapsed multiple spaces between words.",
            "confidence": 0.95,
        })

    suggestions.extend(repeated_word_suggestions(text))

    if normalize_for_compare(corrected) != normalize_for_compare(text) and not suggestions:
        suggestions.append({
            "id": "normalize",
            "type": "punctuation",
            "label": "Normalize punctuation",
            "original": text,
            "replacement": corrected,
            "reason": "Spacing, repeated words, and Ethiopic punctuation were normalized.",
            "confidence": 0.75,
        })

    return clean_correction_result(raw_text=text, corrected_text=corrected, suggestions=suggestions)


def apply_custom_term_fixes(text: str) -> tuple[str, list[dict[str, Any]]]:
    corrected = text
    suggestions: list[dict[str, Any]] = []

    for index, (wrong, right) in enumerate(RELIGIOUS_TERM_FIXES.items(), start=1):
        if wrong in corrected:
            corrected = corrected.replace(wrong, right)
            suggestions.append({
                "id": f"term-{index}",
                "type": "religious_term",
                "label": "Religious term",
                "original": wrong,
                "replacement": right,
                "reason": "Corrected a common Amharic religious/church term transcription error.",
                "confidence": 0.95,
            })

    return corrected, suggestions


def repeated_word_suggestions(text: str) -> list[dict[str, Any]]:
    suggestions: list[dict[str, Any]] = []
    matches = re.finditer(r"(?P<word>[^\s።፣፤፥!?]+)\s+(?P=word)(?=$|\s|[።፣፤፥!?])", text)

    for index, match in enumerate(matches, start=1):
        phrase = match.group(0)
        word = match.group("word")
        suggestions.append({
            "id": f"repeat-{index}",
            "type": "repeated_word",
            "label": "Repeated word",
            "original": phrase,
            "replacement": word,
            "reason": "Removed an accidental repeated word.",
            "confidence": 0.9,
        })
        if index >= 8:
            break

    return suggestions


def has_repeated_spaces(text: str) -> bool:
    return bool(re.search(r"[ \t]{2,}", text))


def clean_correction_result(raw_text: str, corrected_text: str, suggestions: list[dict[str, Any]]) -> dict[str, Any]:
    raw_text = raw_text or ""
    corrected_text = normalize_spaces(corrected_text or raw_text)
    raw_normalized = normalize_for_compare(raw_text)
    corrected_normalized = normalize_for_compare(corrected_text)

    cleaned: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()

    for index, item in enumerate(suggestions, start=1):
        original = normalize_spaces(str(item.get("original") or ""))
        replacement = normalize_spaces(str(item.get("replacement") or ""))

        if not original and not replacement:
            continue
        if normalize_for_compare(original) == normalize_for_compare(replacement):
            continue

        item_type = str(item.get("type") or "edit")
        if item_type not in {"spacing", "paragraph", "structure", "rewrite"} and original and original not in raw_text and original not in normalize_spaces(raw_text):
            continue

        key = (item_type, original, replacement)
        if key in seen:
            continue
        seen.add(key)

        cleaned.append({
            "id": str(item.get("id") or f"c{index}"),
            "type": item_type,
            "label": str(item.get("label") or label_for_type(item_type)),
            "original": original,
            "replacement": replacement,
            "reason": str(item.get("reason") or "Suggested correction."),
            "confidence": item.get("confidence"),
        })

    if raw_normalized == corrected_normalized:
        return {"correctedText": corrected_normalized, "suggestions": []}

    return {"correctedText": corrected_text, "suggestions": cleaned}


def apply_suggestions(text: str, suggestions: list[dict[str, Any]], approved_ids: list[str]) -> dict[str, Any]:
    approved = set(approved_ids)
    final_text = text or ""
    applied: list[dict[str, Any]] = []

    for suggestion in suggestions:
        suggestion_id = str(suggestion.get("id") or "")
        if suggestion_id not in approved:
            continue
        original = str(suggestion.get("original") or "")
        replacement = str(suggestion.get("replacement") or "")
        if original and original in final_text:
            final_text = final_text.replace(original, replacement, 1)
            applied.append(suggestion)

    return {"text": final_text, "applied": applied}


def strip_json_fence(value: str) -> str:
    value = value.strip()
    if value.startswith("```"):
        value = re.sub(r"^```(?:json)?", "", value).strip()
        value = re.sub(r"```$", "", value).strip()
    return value


def label_for_type(value: Any) -> str:
    labels = {
        "punctuation": "Punctuation",
        "spelling": "Spelling",
        "grammar": "Grammar",
        "paragraph": "Paragraphing",
        "wording": "Wording",
        "repeated_word": "Repeated word",
        "spacing": "Spacing",
        "religious_term": "Religious term",
        "structure": "Structure",
        "rewrite": "Rewrite",
        "edit": "Suggested edit",
    }
    return labels.get(str(value), "Suggested edit")


def clean_protected_terms(terms: list[str] | None) -> list[str]:
    if not terms:
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for term in terms:
        value = normalize_spaces(str(term))
        if value and value not in seen:
            cleaned.append(value)
            seen.add(value)
    return cleaned[:60]


def normalize_option(value: str, allowed: dict[str, str], fallback: str) -> str:
    value = str(value or "").strip().lower()
    return value if value in allowed else fallback


_TRANSCRIBER = FasterWhisperTranscriber()


def get_transcriber() -> FasterWhisperTranscriber:
    return _TRANSCRIBER
