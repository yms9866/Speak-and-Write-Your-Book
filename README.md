# QalFlow Amharic Voice Writer

Real-time Amharic dictation MVP using a React frontend, FastAPI backend, WebSocket audio chunks, SQLite storage, and a `faster-whisper` transcription adapter.

## What is included

- Project and chapter workspace
- Browser microphone recording through `MediaRecorder`
- WebSocket audio chunk upload every 3 seconds
- `faster-whisper` Amharic transcription hook
- Editable transcript with normalization review
- Version history on save
- TXT, DOCX, and PDF export endpoints
- Local WebM recording download from the browser

## Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Install the ASR engine when you are ready for real transcription:

```powershell
pip install -r requirements-asr.txt
```

By default the backend uses CPU-friendly settings:

```powershell
$env:QALFLOW_WHISPER_MODEL="small"
$env:QALFLOW_WHISPER_DEVICE="cpu"
$env:QALFLOW_WHISPER_COMPUTE_TYPE="int8"
```

For an NVIDIA GPU:

```powershell
$env:QALFLOW_WHISPER_DEVICE="cuda"
$env:QALFLOW_WHISPER_COMPUTE_TYPE="float16"
```

The first transcription may take longer because the model has to load.

## Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

If the backend is on a different URL:

```powershell
$env:VITE_API_URL="http://127.0.0.1:8000"
npm run dev
```

## Notes

- Live transcription starts with 3-second chunks, matching the staged MVP from the design chat.
- PDF export attempts to use an Ethiopic-capable system font such as Nyala or Noto Sans Ethiopic.
- Recorded chunks are stored under `backend/data/recordings`; SQLite lives under `backend/data/qalflow.sqlite3`.
