import { Mic, Radio, Square, Upload, Wifi, WifiOff } from "lucide-react";
import { useRef, useState } from "react";

import { WS_BASE, transcribeChapterAudio, warmTranscriber } from "./api";

// Live Draft chunks. Use 6-8 seconds for Amharic.
// Short 1-2 second chunks are usually too weak for Amharic on CPU.
const LIVE_CHUNK_MS = 6000;

export function Recorder({
  chapterId,
  mode,
  onLiveTranscript,
  onBatchTranscript,
  onRecording,
  onStatus,
  disabled,
}) {
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState("idle");
  const [detail, setDetail] = useState("");
  const [sentCount, setSentCount] = useState(0);
  const [textCount, setTextCount] = useState(0);
  const [socketOnline, setSocketOnline] = useState(false);

  const streamRef = useRef(null);
  const socketRef = useRef(null);

  const fullRecorderRef = useRef(null);
  const fullAudioPartsRef = useRef([]);

  const chunkRecorderRef = useRef(null);
  const chunkTimerRef = useRef(null);

  const shouldRecordRef = useRef(false);
  const mimeTypeRef = useRef("");

  async function start() {
    if (!chapterId || recording) {
      return;
    }

    setStatus(mode === "live" ? "starting live draft" : "starting high quality recording");
    setDetail("");
    setSentCount(0);
    setTextCount(0);
    fullAudioPartsRef.current = [];
    shouldRecordRef.current = true;

    const mimeType = pickMimeType();
    mimeTypeRef.current = mimeType || "audio/webm";

    // Only warm up Whisper for Live Draft.
    // Gemini High Quality does not need warmup.
    if (mode === "live") {
      try {
        await warmTranscriber();
      } catch (error) {
        setStatus("live engine unavailable");
        setDetail(error?.message || "Could not warm up live transcriber.");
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
      startFullRecorder(stream, mimeType);

      if (mode === "live") {
        startLiveSocket(stream, mimeType);
      }

      setRecording(true);
      setStatus(mode === "live" ? "live recording" : "recording");
      onStatus?.(mode === "live" ? "Live Draft started" : "Recording started");
    } catch (error) {
      shouldRecordRef.current = false;
      setStatus("microphone blocked");
      setDetail(error?.message || "");
      cleanupStream();
    }
  }

  function startFullRecorder(stream, mimeType) {
    const options = mimeType ? { mimeType } : undefined;
    const recorder = new MediaRecorder(stream, options);

    fullRecorderRef.current = recorder;

    recorder.ondataavailable = (event) => {
      if (event.data?.size) {
        fullAudioPartsRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      finishRecording();
    };

    recorder.start();
  }

  function startLiveSocket(stream, mimeType) {
    const socket = new WebSocket(
      `${WS_BASE}/ws/transcribe?chapter_id=${chapterId}&mime_type=${encodeURIComponent(
        mimeTypeRef.current,
      )}&persist=false`,
    );

    socketRef.current = socket;

    socket.onopen = () => {
      setSocketOnline(true);
      startNextLiveChunk(stream, socket, mimeType);
    };

    socket.onmessage = (event) => {
      let payload;

      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      if (payload.type === "status") {
        setStatus(payload.transcriber?.loaded ? "live ready" : "waiting for live model");
        setDetail(payload.transcriber?.error || "");
      }

      if (payload.type === "transcript") {
        if (payload.text) {
          onLiveTranscript(payload.text, payload);
          setTextCount((count) => count + 1);
          setStatus("live text added");
          setDetail("");
        } else if (payload.detail) {
          setStatus(payload.status || "listening");
          setDetail(payload.detail);
        }
      }

      if (payload.type === "error") {
        setStatus("live transcription error");
        setDetail(payload.detail || payload.message || "");
      }
    };

    socket.onclose = () => {
      setSocketOnline(false);
    };

    socket.onerror = () => {
      setSocketOnline(false);
      setStatus("socket error");
      setDetail("Could not connect to live transcription socket.");
    };
  }

  function startNextLiveChunk(stream, socket, mimeType) {
    if (!shouldRecordRef.current || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const options = mimeType ? { mimeType } : undefined;
    const recorder = new MediaRecorder(stream, options);

    chunkRecorderRef.current = recorder;

    recorder.ondataavailable = async (event) => {
      if (!event.data?.size || socket.readyState !== WebSocket.OPEN) {
        return;
      }

      socket.send(await event.data.arrayBuffer());
      setSentCount((count) => count + 1);
      setStatus("sent live chunk");
    };

    recorder.onstop = () => {
      clearChunkTimer();

      if (shouldRecordRef.current) {
        startNextLiveChunk(stream, socket, mimeType);
      }
    };

    recorder.start();

    chunkTimerRef.current = window.setTimeout(() => {
      if (recorder.state === "recording") {
        recorder.stop();
      }
    }, LIVE_CHUNK_MS);
  }

  function stop() {
    if (!recording) {
      return;
    }

    shouldRecordRef.current = false;
    setRecording(false);
    setStatus(mode === "live" ? "stopping live draft" : "transcribing with Gemini");
    clearChunkTimer();

    if (chunkRecorderRef.current?.state === "recording") {
      chunkRecorderRef.current.stop();
    }

    try {
      if (socketRef.current?.readyState === WebSocket.OPEN) {
        socketRef.current.send(JSON.stringify({ type: "stop" }));
      }
    } catch {
      // Ignore close errors.
    }

    setTimeout(() => {
      socketRef.current?.close();
    }, 100);

    if (fullRecorderRef.current?.state === "recording") {
      fullRecorderRef.current.stop();
    } else {
      finishRecording();
    }
  }

  async function finishRecording() {
    const blob = new Blob(fullAudioPartsRef.current, {
      type: mimeTypeRef.current,
    });

    cleanupStream();

    if (!blob.size) {
      setStatus("no audio");
      return;
    }

    onRecording?.(blob, {
      mimeType: mimeTypeRef.current,
      parts: fullAudioPartsRef.current.length,
    });

    // High Quality mode: upload full recording and transcribe using Gemini.
    if (mode === "batch") {
      try {
        setStatus("uploading to Gemini");
        onStatus?.("Uploading full audio for Gemini transcription...");

        const result = await transcribeChapterAudio(chapterId, blob, {
          append: true,
          saveRecording: true,
          mode: "batch",
          engine: "gemini",
          filename: "recording.webm",
        });

        onBatchTranscript?.(result);
        setStatus("Gemini transcription ready");
        onStatus?.("Gemini transcription completed");
      } catch (error) {
        setStatus("Gemini transcription failed");
        setDetail(error?.message || "Could not transcribe full audio.");
        onStatus?.(error?.message || "Could not transcribe full audio.");
      }
    } else {
      setStatus("idle");
      onStatus?.("Live Draft stopped. Audio is ready to save/download.");
    }
  }

  function clearChunkTimer() {
    if (chunkTimerRef.current) {
      window.clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
  }

  function cleanupStream() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }

  return (
    <div className="recorder">
      <button
        className={recording ? "record-button active" : "record-button"}
        onClick={recording ? stop : start}
        disabled={disabled}
      >
        {recording ? <Square size={18} /> : <Mic size={18} />}
        <span>
          {recording ? "Stop" : mode === "live" ? "Speak Live" : "Record"}
        </span>
      </button>

      <div className="recorder-meta">
        <span className={recording ? "pulse-dot live" : "pulse-dot"} />
        <span title={detail}>{detail ? `${status}: ${detail}` : status}</span>
      </div>

      {mode === "live" ? (
        <>
          <div className="recorder-meta" title="Live chunks sent to backend">
            <Radio size={15} />
            <span>sent {sentCount}</span>
          </div>

          <div className="recorder-meta" title="Live transcript chunks returned">
            <span>text {textCount}</span>
          </div>

          <div className="recorder-meta" title={socketOnline ? "Connected" : "Offline"}>
            {socketOnline ? <Wifi size={15} /> : <WifiOff size={15} />}
          </div>
        </>
      ) : (
        <div className="recorder-meta" title="High Quality Gemini mode">
          <Upload size={15} />
          <span>Gemini after stop</span>
        </div>
      )}
    </div>
  );
}

function pickMimeType() {
  const options = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];

  return options.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}
