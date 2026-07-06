from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv


BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")


# Common ASR mistakes for Amharic church/religious dictation.
# Add more terms here as you notice repeated mistakes from Whisper.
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


@dataclass
class TranscriptionResult:
    text: str
    language: str = "am"
    duration: float | None = None
    status: str = "ok"
    detail: str | None = None


class FasterWhisperTranscriber:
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

    def transcribe_file(self, audio_path: Path) -> TranscriptionResult:
        model = self._get_model()
        if model is None:
            return TranscriptionResult(
                text="",
                status="unavailable",
                detail=self._load_error
                or "Install faster-whisper and configure the model to enable transcription.",
            )

        try:
            print(f"[ASR] transcribe_file path={audio_path}", flush=True)
            print(
                f"[ASR] file exists={audio_path.exists()} "
                f"size={audio_path.stat().st_size if audio_path.exists() else 0}",
                flush=True,
            )

            segments, info = model.transcribe(
                str(audio_path),
                language="am",
                task="transcribe",
                beam_size=5,
                vad_filter=True,
                vad_parameters=dict(
                    min_silence_duration_ms=500
                ),
                initial_prompt=(
                    "ይህ የአማርኛ የመጽሐፍ ጽሑፍ ዲክቴሽን ነው። "
                    "በአማርኛ ፊደል ብቻ ጻፍ። "
                    "የኦርቶዶክስ ቤተ ክርስቲያን ቃላትን በትክክል ጻፍ። "
                    "ልዑል እግዚአብሔር፣ ቤተ ክርስቲያን፣ ማኅበር፣ ጸሎት።"
                ),
                condition_on_previous_text=False,
                no_speech_threshold=0.6,
            )

            raw_text = " ".join(segment.text.strip() for segment in segments).strip()
            print(f"[ASR] raw_text={raw_text!r}", flush=True)

            normalized = normalize_amharic_text(raw_text)
            print(f"[ASR] normalized={normalized!r}", flush=True)

            is_bad = is_likely_bad_transcript(normalized)
            print(f"[ASR] is_bad={is_bad}", flush=True)

            if is_bad:
                return TranscriptionResult(
                    text="",
                    language=getattr(info, "language", "am") or "am",
                    duration=getattr(info, "duration", None),
                    status="ignored",
                    detail="Ignored non-Amharic/noise-like transcription chunk.",
                )

            return TranscriptionResult(
                text=normalized,
                language=getattr(info, "language", "am") or "am",
                duration=getattr(info, "duration", None),
            )

        except Exception as exc:  # noqa: BLE001
            print(f"[ASR] error={type(exc).__name__}: {exc}", flush=True)
            return TranscriptionResult(
                text="",
                status="error",
                detail=f"{type(exc).__name__}: {exc}",
            )

    def _get_model(self) -> Any | None:
        if self._model is not None:
            return self._model
        if self._load_error:
            return None

        try:
            print(
                "[ASR] loading faster-whisper model:",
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

            print("[ASR] model loaded", flush=True)
            return self._model

        except Exception as exc:  # noqa: BLE001
            self._load_error = f"{type(exc).__name__}: {exc}"
            print(f"[ASR] model load error={self._load_error}", flush=True)
            return None


def normalize_amharic_text(text: str) -> str:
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

    # Do not force period on non-Amharic/noise text.
    if text and contains_ethiopic(text) and text[-1] not in "።!?":
        text += "።"

    return text


def normalize_spaces(text: str) -> str:
    """
    Collapse multiple spaces/tabs into one space.
    Keep newlines, but clean spaces around them.
    """
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def normalize_for_compare(text: str) -> str:
    """
    Used only to decide if a suggestion is meaningful.
    It ignores extra spacing differences.
    """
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

    # Whisper can hallucinate English text during silence/noise.
    if not contains_ethiopic(cleaned):
        return True

    # Ignore chunks dominated by Latin alphabet hallucinations.
    if ethiopic_ratio(cleaned) < 0.35:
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


def suggest_corrections(text: str) -> dict[str, Any]:
    text = text or ""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()

    # Do not print the actual API key.
    print("GEMINI_API_KEY loaded:", bool(api_key), flush=True)

    if api_key:
        try:
            print("gemini suggestion", flush=True)
            return suggest_corrections_with_gemini(text, api_key)

        except Exception as exc:  # noqa: BLE001
            fallback = suggest_corrections_locally(text)
            fallback["provider"] = "local-fallback"
            fallback["error"] = f"{type(exc).__name__}: {exc}"
            print("local suggestion", flush=True)
            print(fallback["error"], flush=True)
            return fallback

    result = suggest_corrections_locally(text)
    result["provider"] = "local"
    result["error"] = "GEMINI_API_KEY is not set."
    print("local suggestion", flush=True)
    return result


def suggest_corrections_with_gemini(text: str, api_key: str) -> dict[str, Any]:
    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    pre_corrected_text, local_suggestions = apply_custom_term_fixes(text)

    prompt = f"""
You are a professional Amharic editor for book writers.

The user dictated Amharic speech. Improve it carefully.

Core rules:
1. Preserve the author's meaning. Do not add new ideas, examples, facts, names, dates, or explanations.
2. Keep the text in Amharic Ethiopic script unless a word was originally English, a name, a technical term, or an abbreviation.
3. Fix punctuation, spelling, repeated words, grammar, sentence flow, and paragraphing.
4. Use Ethiopian punctuation where natural: ። ፣ ፤ ፥
5. Do not over-polish. Keep the author's natural voice, tone, and speaking style.
6. Do not make the text sound artificial, overly formal, or like a translated document.
7. Return every change separately so the UI can show a flag near changed words, phrases, or sentences.
8. Each change must include the exact original phrase that appears in the raw text. Do not paraphrase the original field.
9. Each replacement must be short enough to approve or reject safely. Prefer word-level or phrase-level changes.
10. Avoid whole-paragraph rewrites unless absolutely necessary.
11. If a sentence needs major improvement, split the correction into smaller changes whenever possible.
12. Do not change correct Amharic words just to make the style different.
13. Do not replace the user's dialect, religious wording, cultural expressions, or personal style unless it is clearly an error.
14. Do not remove meaningful repetition if it is used for emphasis. Only remove accidental repeated words.
15. Do not change names of people, places, organizations, Bible/church terms, or quoted speech unless there is an obvious spelling issue.
16. If the raw text is unclear, make the smallest reasonable correction and mention uncertainty in the reason.
17. If punctuation is missing, add it naturally without changing the sentence meaning.
18. If paragraphing is needed, suggest paragraph breaks as separate changes with type "paragraph".
19. If no correction is needed, return the original text as correctedText and an empty changes array.
20. The correctedText must equal the raw text plus all approved-style suggested changes applied consistently.
21. Each change must be independently understandable and independently approvable.
22. The original value must appear exactly once in the raw text when possible. If it appears multiple times, include enough surrounding words to identify the correct occurrence.
23. Avoid suggesting the same correction more than once.
24. Use clear, short reasons in simple English.
25. Return ONLY valid JSON. Do not include markdown, explanations, comments, or code fences.
26. Pay attention to religious, church, Bible, and Orthodox Christian expressions. Correct common ASR mistakes in these terms when the context clearly shows the intended phrase.
27. Use context to fix near-sounding Amharic words. For example, if the text says "የሉል እግዚአብሔር", suggest "የልዑል እግዚአብሔር".
28. Treat "ልዑል", "እግዚአብሔር", "ቤተ ክርስቲያን", "ማኅበር", "ጸሎት", "ቅዱስ", "ቅድስት", "ወንጌል", "ሐዋርያ", and similar church terms as important vocabulary.
29. Collapse multiple spaces between words into one space in correctedText.
30. Do not create a visible suggestion only for invisible spacing changes unless the spacing issue appears repeatedly or affects readability.
31. If the only issue is extra spaces, fix correctedText but return either an empty changes array or one spacing change with type "spacing".
32. Do not return suggestions when the original text and correctedText are effectively the same after trimming and normalizing spaces.
33. Before adding a change, check that it is meaningful. Do not suggest style-only changes when the sentence is already correct.
34. Do not suggest changing punctuation if the current punctuation is already acceptable.
35. Do not suggest replacing a word with the exact same word.
36. Never return a change where original and replacement are identical after trimming spaces.
37. If the text is already correct, return correctedText as the same text and changes as an empty array.

Examples:
- Raw: "የሉል እግዚአብሔር ቤተሰቦች"
  Correct: "የልዑል እግዚአብሔር ቤተሰቦች"
  Change type: "religious_term"

- Raw: "ሰላም   እንዴት   ናችሁ"
  Correct: "ሰላም እንዴት ናችሁ"
  Change type: "spacing"

- Raw: "ሰላም እንዴት ናችሁ?"
  Correct: "ሰላም እንዴት ናችሁ?"
  Changes: []

Return ONLY valid JSON using this schema:
{{
  "correctedText": "the full corrected Amharic text",
  "changes": [
    {{
      "id": "c1",
      "type": "punctuation | spelling | grammar | paragraph | repeated_word | wording | spacing | religious_term",
      "label": "short label",
      "original": "exact original phrase from raw text",
      "replacement": "suggested replacement",
      "reason": "short explanation",
      "confidence": 0.0
    }}
  ]
}}

Raw text:
{pre_corrected_text}
""".strip()

    payload = {
        "contents": [
            {
                "parts": [
                    {
                        "text": prompt,
                    }
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.15,
            "responseMimeType": "application/json",
        },
    }

    response = requests.post(
        url,
        params={"key": api_key},
        json=payload,
        timeout=45,
    )
    response.raise_for_status()
    data = response.json()

    content = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
    )

    parsed = json.loads(strip_json_fence(content))

    corrected_text = str(
        parsed.get("correctedText")
        or parsed.get("corrected_text")
        or pre_corrected_text
    )

    changes = parsed.get("changes") or parsed.get("suggestions") or []
    gemini_suggestions = normalize_gemini_changes(changes)

    # Merge deterministic local fixes with Gemini suggestions.
    all_suggestions = local_suggestions + gemini_suggestions

    cleaned = clean_correction_result(
        raw_text=text,
        corrected_text=corrected_text,
        suggestions=all_suggestions,
    )

    return {
        "provider": "gemini",
        **cleaned,
    }


def normalize_gemini_changes(changes: list[Any]) -> list[dict[str, Any]]:
    normalized_changes: list[dict[str, Any]] = []

    for index, change in enumerate(changes, start=1):
        if not isinstance(change, dict):
            continue

        original = str(
            change.get("original")
            or change.get("original_text")
            or change.get("before")
            or ""
        )
        replacement = str(
            change.get("replacement")
            or change.get("suggested")
            or change.get("suggested_text")
            or change.get("after")
            or ""
        )

        if not original and not replacement:
            continue

        change_type = str(change.get("type") or "edit")

        normalized_changes.append(
            {
                "id": str(change.get("id") or change.get("change_id") or f"c{index}"),
                "type": change_type,
                "label": str(change.get("label") or label_for_type(change_type)),
                "original": original,
                "replacement": replacement,
                "reason": str(change.get("reason") or "Suggested by Gemini."),
                "confidence": change.get("confidence"),
            }
        )

    return normalized_changes


def suggest_corrections_locally(text: str) -> dict[str, Any]:
    text = text or ""

    term_corrected, term_suggestions = apply_custom_term_fixes(text)
    corrected = normalize_amharic_text(term_corrected)

    suggestions: list[dict[str, Any]] = []
    suggestions.extend(term_suggestions)

    if has_repeated_spaces(text):
        suggestions.append(
            {
                "id": "spacing-1",
                "type": "spacing",
                "label": "Spacing",
                "original": text,
                "replacement": normalize_spaces(text),
                "reason": "Collapsed multiple spaces between words.",
                "confidence": 0.95,
            }
        )

    suggestions.extend(repeated_word_suggestions(text))

    # Add a normalize suggestion only when it is more than simple spaces and not already covered.
    if normalize_for_compare(corrected) != normalize_for_compare(text):
        if not suggestions:
            suggestions.append(
                {
                    "id": "normalize",
                    "type": "punctuation",
                    "label": "Normalize punctuation",
                    "original": text,
                    "replacement": corrected,
                    "reason": "Spacing, repeated words, and Ethiopic punctuation were normalized.",
                    "confidence": 0.75,
                }
            )

    return clean_correction_result(
        raw_text=text,
        corrected_text=corrected,
        suggestions=suggestions,
    )


def apply_custom_term_fixes(text: str) -> tuple[str, list[dict[str, Any]]]:
    corrected = text
    suggestions: list[dict[str, Any]] = []

    for index, (wrong, right) in enumerate(RELIGIOUS_TERM_FIXES.items(), start=1):
        if wrong in corrected:
            corrected = corrected.replace(wrong, right)
            suggestions.append(
                {
                    "id": f"term-{index}",
                    "type": "religious_term",
                    "label": "Religious term",
                    "original": wrong,
                    "replacement": right,
                    "reason": "Corrected a common Amharic religious/church term transcription error.",
                    "confidence": 0.95,
                }
            )

    return corrected, suggestions


def repeated_word_suggestions(text: str) -> list[dict[str, Any]]:
    suggestions: list[dict[str, Any]] = []

    # Works for Ethiopic words and avoids relying only on \b behavior.
    matches = re.finditer(
        r"(?P<word>[^\s።፣፤፥!?]+)\s+(?P=word)(?=$|\s|[።፣፤፥!?])",
        text,
    )

    for index, match in enumerate(matches, start=1):
        phrase = match.group(0)
        word = match.group("word")

        suggestions.append(
            {
                "id": f"repeat-{index}",
                "type": "repeated_word",
                "label": "Repeated word",
                "original": phrase,
                "replacement": word,
                "reason": "Removed an accidental repeated word.",
                "confidence": 0.9,
            }
        )

        if index >= 8:
            break

    return suggestions


def has_repeated_spaces(text: str) -> bool:
    return bool(re.search(r"[ \t]{2,}", text))


def clean_correction_result(
    raw_text: str,
    corrected_text: str,
    suggestions: list[dict[str, Any]],
) -> dict[str, Any]:
    raw_text = raw_text or ""
    corrected_text = corrected_text or raw_text

    corrected_text = normalize_spaces(corrected_text)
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

        # For phrase/word changes, avoid suggestions that cannot be highlighted.
        # Allow whole-text spacing/paragraph suggestions because they may use the full raw text.
        if (
            item_type not in {"spacing", "paragraph"}
            and original
            and original not in raw_text
            and original not in normalize_spaces(raw_text)
        ):
            continue

        key = (item_type, original, replacement)
        if key in seen:
            continue

        seen.add(key)

        cleaned.append(
            {
                "id": str(item.get("id") or f"c{index}"),
                "type": item_type,
                "label": str(item.get("label") or label_for_type(item_type)),
                "original": original,
                "replacement": replacement,
                "reason": str(item.get("reason") or "Suggested correction."),
                "confidence": item.get("confidence"),
            }
        )

    # If the text is effectively the same, do not show suggestions.
    if raw_normalized == corrected_normalized:
        return {
            "correctedText": corrected_normalized,
            "suggestions": [],
        }

    return {
        "correctedText": corrected_text,
        "suggestions": cleaned,
    }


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
        "edit": "Suggested edit",
    }

    return labels.get(str(value), "Suggested edit")


_TRANSCRIBER = FasterWhisperTranscriber()


def get_transcriber() -> FasterWhisperTranscriber:
    return _TRANSCRIBER
