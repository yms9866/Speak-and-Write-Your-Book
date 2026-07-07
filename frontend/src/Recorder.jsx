import { Mic, Square, Wifi, WifiOff } from "lucide-react";
import { useRef, useState } from "react";

import { WS_BASE, transcribeChapterAudio, warmTranscriber } from "./api";

const LIVE_CHUNK_MS = 6000;

export function Recorder({ chapterId, mode, onLiveTranscript, onBatchTranscript, onRecording, onStatus, disabled }) {
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState("Ready");
  const [elapsed, setElapsed] = useState(0);
  const [socketOnline, setSocketOnline] = useState(false);

  const streamRef = useRef(null);
  const socketRef = useRef(null);
  const fullRecorderRef = useRef(null);
  const fullAudioPartsRef = useRef([]);
  const chunkRecorderRef = useRef(null);
  const chunkTimerRef = useRef(null);
  const elapsedTimerRef = useRef(null);
  const shouldRecordRef = useRef(false);
  const startedAtRef = useRef(0);
  const mimeTypeRef = useRef("");

  async function start() {
    if (!chapterId || recording) return;

    setStatus(mode === "live" ? "Starting live preview" : "Starting recording");
    setElapsed(0);
    fullAudioPartsRef.current = [];
    shouldRecordRef.current = true;

    const mimeType = pickMimeType();
    mimeTypeRef.current = mimeType || "audio/webm";

    if (mode === "live") {
      try {
        await warmTranscriber();
      } catch (error) {
        setStatus("Live preview unavailable");
        onStatus?.(error?.message || "Could not warm up live preview.");
        shouldRecordRef.current = false;
        return;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });

      streamRef.current = stream;
      startedAtRef.current = Date.now();
      elapsedTimerRef.current = window.setInterval(() => {
        setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 500);

      startFullRecorder(stream, mimeType);
      if (mode === "live") startLiveSocket(stream, mimeType);

      setRecording(true);
      setStatus(mode === "live" ? "Live preview" : "Recording");
      onStatus?.(mode === "live" ? "Live preview started" : "Recording started");
    } catch (error) {
      shouldRecordRef.current = false;
      setStatus("Microphone blocked");
      onStatus?.(error?.message || "Microphone access failed.");
      cleanupStream();
    }
  }

  function startFullRecorder(stream, mimeType) {
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    fullRecorderRef.current = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data?.size) fullAudioPartsRef.current.push(event.data);
    };

    recorder.onstop = () => finishRecording();
    recorder.start();
  }

  function startLiveSocket(stream, mimeType) {
    const socket = new WebSocket(`${WS_BASE}/ws/transcribe?chapter_id=${chapterId}&mime_type=${encodeURIComponent(mimeTypeRef.current)}&persist=false`);
    socketRef.current = socket;

    socket.onopen = () => {
      setSocketOnline(true);
      startNextLiveChunk(stream, socket, mimeType);
    };

    socket.onmessage = (event) => {
      let payload;
      try { payload = JSON.parse(event.data); } catch { return; }

      if (payload.type === "transcript") {
        if (payload.text) {
          onLiveTranscript?.(payload.text, payload);
          setStatus("Live text added");
        } else if (payload.detail) {
          setStatus(payload.status || "Listening");
        }
      }

      if (payload.type === "error") {
        setStatus("Live error");
        onStatus?.(payload.detail || payload.message || "Live transcription failed.");
      }
    };

    socket.onclose = () => setSocketOnline(false);
    socket.onerror = () => {
      setSocketOnline(false);
      setStatus("Socket error");
      onStatus?.("Could not connect to live preview socket.");
    };
  }

  function startNextLiveChunk(stream, socket, mimeType) {
    if (!shouldRecordRef.current || socket.readyState !== WebSocket.OPEN) return;

    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunkRecorderRef.current = recorder;

    recorder.ondataavailable = async (event) => {
      if (!event.data?.size || socket.readyState !== WebSocket.OPEN) return;
      socket.send(await event.data.arrayBuffer());
      setStatus("Listening");
    };

    recorder.onstop = () => {
      clearChunkTimer();
      if (shouldRecordRef.current) startNextLiveChunk(stream, socket, mimeType);
    };

    recorder.start();
    chunkTimerRef.current = window.setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, LIVE_CHUNK_MS);
  }

  function stop() {
    if (!recording) return;

    shouldRecordRef.current = false;
    setRecording(false);
    setStatus(mode === "live" ? "Stopping" : "Transcribing");
    clearChunkTimer();
    clearElapsedTimer();

    if (chunkRecorderRef.current?.state === "recording") chunkRecorderRef.current.stop();

    try {
      if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ type: "stop" }));
    } catch {
      // ignore
    }

    setTimeout(() => socketRef.current?.close(), 100);

    if (fullRecorderRef.current?.state === "recording") fullRecorderRef.current.stop();
    else finishRecording();
  }

  async function finishRecording() {
    const blob = new Blob(fullAudioPartsRef.current, { type: mimeTypeRef.current });
    cleanupStream();
    clearElapsedTimer();

    if (!blob.size) {
      setStatus("No audio");
      return;
    }

    onRecording?.(blob, { mimeType: mimeTypeRef.current, parts: fullAudioPartsRef.current.length });

    if (mode === "batch") {
      try {
        setStatus("Gemini is transcribing");
        onStatus?.("Gemini is transcribing the full recording...");
        const result = await transcribeChapterAudio(chapterId, blob, {
          append: true,
          saveRecording: true,
          mode: "batch",
          engine: "gemini",
          filename: "recording.webm",
        });
        onBatchTranscript?.(result);
        setStatus("Done");
      } catch (error) {
        setStatus("Failed");
        onStatus?.(error?.message || "Gemini transcription failed.");
      }
    } else {
      setStatus("Ready");
      onStatus?.("Live preview stopped. Audio is ready to save/download.");
    }
  }

  function clearChunkTimer() {
    if (chunkTimerRef.current) {
      window.clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
  }

  function clearElapsedTimer() {
    if (elapsedTimerRef.current) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }

  function cleanupStream() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  return (
    <div className="recorder-compact">
      <button className={recording ? "record-pill recording" : "record-pill"} onClick={recording ? stop : start} disabled={disabled} type="button">
        {recording ? <Square size={18} /> : <Mic size={18} />}
        <span>{recording ? "Stop" : "Record"}</span>
      </button>

      <div className="recording-state">
        <span className={recording ? "live-dot active" : "live-dot"} />
        <span>{recording ? formatTime(elapsed) : status}</span>
        {mode === "live" && <span title={socketOnline ? "Live preview connected" : "Live preview offline"}>{socketOnline ? <Wifi size={14} /> : <WifiOff size={14} />}</span>}
      </div>
    </div>
  );
}

function pickMimeType() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function formatTime(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
