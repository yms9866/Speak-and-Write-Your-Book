import {
  BookOpen,
  Check,
  Download,
  Edit3,
  FileArchive,
  FileDown,
  Folder,
  History,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
  createChapter,
  createProject,
  deleteChapter,
  deleteProject,
  downloadChapter,
  downloadChapterAudio,
  downloadChapterBundle,
  getChapter,
  getProjects,
  getVersions,
  processChapterText,
  renameChapter,
  renameProject,
  saveChapterRecording,
  updateChapter,
} from "./api";
import { Recorder } from "./Recorder";
import { TranscriptBox } from "./TranscriptBox";

export default function App() {
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [activeChapterId, setActiveChapterId] = useState(null);
  const [chapterTitle, setChapterTitle] = useState("");
  const [transcript, setTranscript] = useState("");
  const [versions, setVersions] = useState([]);

  const [review, setReview] = useState({
    correctedText: "",
    suggestions: [],
  });
  const [selectedSuggestionId, setSelectedSuggestionId] = useState(null);

  // "batch" = High Quality Gemini mode
  // "live" = Live Draft Whisper mode
  const [transcriptionMode, setTranscriptionMode] = useState("batch");

  const [recordingBlob, setRecordingBlob] = useState(null);
  const [recordingMeta, setRecordingMeta] = useState(null);
  const [audioUploaded, setAudioUploaded] = useState(false);

  const [undoStack, setUndoStack] = useState([]);
  const [busy, setBusy] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    loadProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeChapterId) {
      loadChapter(activeChapterId);
    }
  }, [activeChapterId]);

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId),
    [projects, activeProjectId],
  );

  const pendingSuggestions = useMemo(
    () => review.suggestions.filter((suggestion) => suggestion.status !== "rejected"),
    [review.suggestions],
  );

  async function loadProjects(nextChapterId) {
    const list = await getProjects();
    setProjects(list);

    const firstProject = list[0];

    if (!firstProject) {
      setActiveProjectId(null);
      setActiveChapterId(null);
      return;
    }

    const projectId = activeProjectId ?? firstProject.id;
    const project = list.find((item) => item.id === projectId) ?? firstProject;

    const chapterId =
      nextChapterId ??
      activeChapterId ??
      project.chapters?.[0]?.id ??
      firstProject.chapters?.[0]?.id ??
      null;

    setActiveProjectId(project.id);
    setActiveChapterId(chapterId);
  }

  async function loadChapter(chapterId) {
    const [chapter, chapterVersions] = await Promise.all([
      getChapter(chapterId),
      getVersions(chapterId),
    ]);

    setChapterTitle(chapter.title);
    setTranscript(chapter.body || "");
    setVersions(chapterVersions);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setUndoStack([]);
    setNotice(chapter.recording_path ? "Saved audio available" : "");
    setAudioUploaded(Boolean(chapter.recording_path));
  }

  async function handleNewProject() {
    const name = window.prompt("Project name", "አዲስ ፕሮጀክት");

    if (!name?.trim()) {
      return;
    }

    const project = await createProject(name.trim());
    const chapter = await createChapter(project.id, "ምዕራፍ 1");

    setActiveProjectId(project.id);
    setActiveChapterId(chapter.id);
    await loadProjects(chapter.id);
  }

  async function handleRenameProject(project) {
    const name = window.prompt("Rename project", project.name);

    if (!name?.trim() || name.trim() === project.name) {
      return;
    }

    await renameProject(project.id, name.trim());
    await loadProjects(activeChapterId);
  }

  async function handleDeleteProject(project) {
    if (!window.confirm(`Delete project "${project.name}" and all its chapters?`)) {
      return;
    }

    await deleteProject(project.id);
    setActiveProjectId(null);
    setActiveChapterId(null);
    await loadProjects();
  }

  async function handleNewChapter() {
    if (!activeProjectId) {
      return;
    }

    const title = window.prompt("Chapter title", "አዲስ ምዕራፍ");

    if (!title?.trim()) {
      return;
    }

    const chapter = await createChapter(activeProjectId, title.trim());
    setActiveChapterId(chapter.id);
    await loadProjects(chapter.id);
  }

  async function handleRenameChapter(chapter) {
    const title = window.prompt("Rename chapter", chapter.title);

    if (!title?.trim() || title.trim() === chapter.title) {
      return;
    }

    await renameChapter(chapter.id, title.trim());

    if (chapter.id === activeChapterId) {
      setChapterTitle(title.trim());
    }

    await loadProjects(chapter.id);
  }

  async function handleDeleteChapter(chapter) {
    if (!window.confirm(`Delete chapter "${chapter.title}"?`)) {
      return;
    }

    await deleteChapter(chapter.id);

    const remaining = (activeProject?.chapters ?? []).filter(
      (item) => item.id !== chapter.id,
    );
    const nextChapterId = remaining[0]?.id ?? null;

    setActiveChapterId(nextChapterId);
    await loadProjects(nextChapterId);
  }

  async function handleSave() {
    if (!activeChapterId) {
      return;
    }

    setBusy(true);
    setNotice("");

    try {
      await updateChapter(activeChapterId, {
        title: chapterTitle || "Untitled",
        body: transcript,
      });

      await Promise.all([loadProjects(activeChapterId), refreshVersions()]);
      setNotice("Saved");
    } catch (error) {
      setNotice(error?.message || "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function refreshVersions() {
    if (!activeChapterId) {
      return;
    }

    setVersions(await getVersions(activeChapterId));
  }

  async function handleProcess() {
    if (!activeChapterId || !transcript.trim()) {
      return;
    }

    setBusy(true);
    setNotice("");

    try {
      const result = await processChapterText(activeChapterId, transcript);
      const normalized = normalizeReviewResult(result, transcript);

      setReview(normalized);
      setSelectedSuggestionId(normalized.suggestions[0]?.id ?? null);
      setNotice(normalized.suggestions.length ? "Review ready" : "Clean");
    } catch (error) {
      setNotice(error?.message || "Text processing failed");
    } finally {
      setBusy(false);
    }
  }

  function appendLiveTranscript(text) {
    if (!text) {
      return;
    }

    setTranscript((current) => {
      const separator = current.trim() ? " " : "";
      return `${current}${separator}${text}`;
    });
  }

  function handleRecording(blob, meta) {
    setRecordingBlob(blob);
    setRecordingMeta(meta || null);

    if (transcriptionMode === "live") {
      setAudioUploaded(false);
      if (blob?.size) {
        setNotice("Live audio ready. Click Save Audio to keep it for export.");
      }
    }
  }

  async function handleBatchTranscript(result) {
    pushUndo();

    setTranscript(result.body || result.text || "");
    setAudioUploaded(Boolean(result.recordingSaved));
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);

    await Promise.all([loadProjects(activeChapterId), refreshVersions()]);

    setNotice(
      result.text
        ? `Gemini transcription completed${result.recordingSaved ? " · audio saved" : ""}`
        : result.detail || "No text was detected in the audio",
    );
  }

  async function handleUploadRecording() {
    if (!activeChapterId || !recordingBlob) {
      return;
    }

    setUploadingAudio(true);
    setNotice("");

    try {
      const filename = `${safeFilename(chapterTitle || "recording")}.webm`;
      await saveChapterRecording(activeChapterId, recordingBlob, filename);
      setAudioUploaded(true);
      setNotice("Audio saved");
      await loadProjects(activeChapterId);
    } catch (error) {
      setNotice(error?.message || "Audio save failed");
    } finally {
      setUploadingAudio(false);
    }
  }

  function pushUndo() {
    setUndoStack((stack) => [
      {
        transcript,
        review,
        selectedSuggestionId,
      },
      ...stack.slice(0, 29),
    ]);
  }

  function undo() {
    const [previous, ...rest] = undoStack;

    if (!previous) {
      return;
    }

    setTranscript(previous.transcript);
    setReview(previous.review);
    setSelectedSuggestionId(previous.selectedSuggestionId);
    setUndoStack(rest);
    setNotice("Undone");
  }

  function applySuggestion(suggestion) {
    const replacement = suggestion.replacement ?? suggestion.suggested ?? "";

    if (!suggestion.original && !replacement) {
      rejectSuggestion(suggestion.id);
      return;
    }

    pushUndo();

    setTranscript((current) => {
      if (suggestion.kind === "full-text" || suggestion.id === "normalize") {
        return replacement || review.correctedText || current;
      }

      if (!suggestion.original || !current.includes(suggestion.original)) {
        return current;
      }

      return current.replace(suggestion.original, replacement);
    });

    removeSuggestion(suggestion.id);
    setNotice("Change approved");
  }

  function rejectSuggestion(id) {
    removeSuggestion(id);
    setNotice("Change rejected");
  }

  function removeSuggestion(id) {
    setReview((current) => {
      const remaining = current.suggestions.filter((item) => item.id !== id);
      return {
        ...current,
        suggestions: remaining,
      };
    });

    setSelectedSuggestionId((currentId) => {
      if (currentId !== id) {
        return currentId;
      }

      const next = review.suggestions.find((item) => item.id !== id);
      return next?.id ?? null;
    });
  }

  function approveAll() {
    if (!review.correctedText) {
      return;
    }

    pushUndo();
    setTranscript(review.correctedText);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setNotice("All changes approved");
  }

  function rejectAll() {
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setNotice("All changes rejected");
  }

  function restoreVersion(version) {
    pushUndo();
    setChapterTitle(version.title);
    setTranscript(version.body);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setNotice("Version restored. Save to keep it.");
  }

  function downloadLocalRecording() {
    if (!recordingBlob) {
      return;
    }

    const url = URL.createObjectURL(recordingBlob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `${safeFilename(chapterTitle || "recording")}.webm`;
    link.click();

    URL.revokeObjectURL(url);
  }

  async function handleDownloadAudio() {
    try {
      await downloadChapterAudio(activeChapterId);
    } catch (error) {
      if (recordingBlob && !audioUploaded) {
        setNotice("Click Save Audio first, or use Local Audio.");
      } else {
        setNotice(error?.message || "Audio export failed");
      }
    }
  }

  async function handleDownloadBundle() {
    try {
      await downloadChapterBundle(activeChapterId);
    } catch (error) {
      setNotice(error?.message || "Bundle export failed");
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div>
            <p className="eyebrow">QalFlow</p>
            <h1>Amharic Voice Writer</h1>
          </div>

          <button className="icon-button" title="New project" onClick={handleNewProject}>
            <Plus size={18} />
          </button>
        </div>

        <div className="nav-section">
          <div className="section-label">
            <Folder size={16} />
            <span>Projects</span>
          </div>

          <div className="project-list">
            {projects.map((project) => (
              <div
                key={project.id}
                className={
                  project.id === activeProjectId ? "nav-item-row active" : "nav-item-row"
                }
              >
                <button
                  className="nav-item-main"
                  onClick={() => {
                    setActiveProjectId(project.id);
                    setActiveChapterId(project.chapters?.[0]?.id ?? null);
                  }}
                >
                  <span>{project.name}</span>
                  <small>{project.chapters?.length ?? 0}</small>
                </button>

                <button
                  className="row-action"
                  title="Rename project"
                  onClick={() => handleRenameProject(project)}
                >
                  <Edit3 size={14} />
                </button>

                <button
                  className="row-action danger"
                  title="Delete project"
                  onClick={() => handleDeleteProject(project)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="nav-section">
          <div className="section-label">
            <BookOpen size={16} />
            <span>Chapters</span>

            <button className="mini-button" title="New chapter" onClick={handleNewChapter}>
              <Plus size={14} />
            </button>
          </div>

          <div className="chapter-list">
            {(activeProject?.chapters ?? []).map((chapter) => (
              <div
                key={chapter.id}
                className={
                  chapter.id === activeChapterId ? "nav-item-row active" : "nav-item-row"
                }
              >
                <button
                  className="nav-item-main"
                  onClick={() => setActiveChapterId(chapter.id)}
                >
                  <span>{chapter.title}</span>
                  <small>{chapter.body_length ?? 0}</small>
                </button>

                <button
                  className="row-action"
                  title="Rename chapter"
                  onClick={() => handleRenameChapter(chapter)}
                >
                  <Edit3 size={14} />
                </button>

                <button
                  className="row-action danger"
                  title="Delete chapter"
                  onClick={() => handleDeleteChapter(chapter)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar">
          <input
            className="chapter-title"
            value={chapterTitle}
            onChange={(event) => setChapterTitle(event.target.value)}
            aria-label="Chapter title"
          />

          <div className="topbar-actions">
            <button className="tool-button" onClick={handleSave} disabled={busy}>
              <Save size={17} />
              <span>Save</span>
            </button>

            <button
              className="tool-button"
              onClick={() => downloadChapter(activeChapterId, "txt")}
              disabled={!activeChapterId}
            >
              <Download size={17} />
              <span>TXT</span>
            </button>

            <button
              className="tool-button"
              onClick={() => downloadChapter(activeChapterId, "docx")}
              disabled={!activeChapterId}
            >
              <FileDown size={17} />
              <span>DOCX</span>
            </button>

            <button
              className="tool-button"
              onClick={() => downloadChapter(activeChapterId, "pdf")}
              disabled={!activeChapterId}
            >
              <FileDown size={17} />
              <span>PDF</span>
            </button>

            <button
              className="tool-button"
              onClick={handleDownloadBundle}
              disabled={!activeChapterId}
            >
              <FileArchive size={17} />
              <span>ZIP</span>
            </button>
          </div>
        </header>

        <section className="dictation-band">
          <div className="mode-toggle" title="Choose how transcription works">
            <button
              className={
                transcriptionMode === "batch" ? "mode-button active" : "mode-button"
              }
              onClick={() => setTranscriptionMode("batch")}
              disabled={busy}
              type="button"
            >
              High Quality
            </button>

            <button
              className={
                transcriptionMode === "live" ? "mode-button active" : "mode-button"
              }
              onClick={() => setTranscriptionMode("live")}
              disabled={busy}
              type="button"
            >
              Live Draft
            </button>
          </div>

          <Recorder
            chapterId={activeChapterId}
            mode={transcriptionMode}
            disabled={!activeChapterId || busy}
            onStatus={setNotice}
            onRecording={handleRecording}
            onLiveTranscript={appendLiveTranscript}
            onBatchTranscript={handleBatchTranscript}
          />

          <button
            className="tool-button accent"
            onClick={handleProcess}
            disabled={busy || !transcript.trim()}
          >
            <Wand2 size={17} />
            <span>{busy ? "Processing..." : "Process Text"}</span>
          </button>

          <button
            className="tool-button"
            onClick={handleUploadRecording}
            disabled={!recordingBlob || uploadingAudio || !activeChapterId}
            title={
              transcriptionMode === "batch"
                ? "High Quality mode saves audio automatically after transcription"
                : "Save the full Live Draft audio to backend"
            }
          >
            <Save size={17} />
            <span>{uploadingAudio ? "Saving..." : "Save Audio"}</span>
          </button>

          <button
            className="tool-button"
            onClick={handleDownloadAudio}
            disabled={!activeChapterId}
            title="Download saved chapter audio from backend"
          >
            <Download size={17} />
            <span>Audio</span>
          </button>

          <button
            className="tool-button"
            onClick={downloadLocalRecording}
            disabled={!recordingBlob}
            title="Download the local audio captured in this browser session"
          >
            <Download size={17} />
            <span>Local Audio</span>
          </button>

          <span className="status-text">
            {notice}
            {recordingMeta?.parts ? ` · full audio parts ${recordingMeta.parts}` : ""}
            {audioUploaded ? " · saved audio" : ""}
          </span>
        </section>

        <TranscriptBox
          value={transcript}
          onChange={setTranscript}
          suggestions={pendingSuggestions}
          selectedSuggestionId={selectedSuggestionId}
          onSelectSuggestion={setSelectedSuggestionId}
        />
      </main>

      <aside className="review-panel">
        <section className="panel-section">
          <div className="panel-heading">
            <Wand2 size={17} />
            <h2>AI Review</h2>
          </div>

          {pendingSuggestions.length > 0 ? (
            <>
              <div className="review-actions">
                <button className="tool-button compact success" onClick={approveAll}>
                  <Check size={16} />
                  <span>Approve All</span>
                </button>

                <button className="tool-button compact" onClick={rejectAll}>
                  <X size={16} />
                  <span>Reject All</span>
                </button>

                <button
                  className="tool-button compact"
                  onClick={undo}
                  disabled={!undoStack.length}
                >
                  <Undo2 size={16} />
                  <span>Undo</span>
                </button>
              </div>

              <div className="suggestion-list">
                {pendingSuggestions.map((suggestion, index) => (
                  <article
                    className={
                      suggestion.id === selectedSuggestionId
                        ? "suggestion selected"
                        : "suggestion"
                    }
                    key={suggestion.id}
                    onClick={() => setSelectedSuggestionId(suggestion.id)}
                  >
                    <div className="suggestion-header">
                      <span className="suggestion-index">{index + 1}</span>

                      <div>
                        <strong>{suggestion.label}</strong>
                        <p>{suggestion.reason}</p>
                      </div>
                    </div>

                    <div className="diff-box">
                      <div>
                        <small>Original</small>
                        <p>{suggestion.original || "—"}</p>
                      </div>

                      <div>
                        <small>Suggested</small>
                        <p>{suggestion.replacement || "—"}</p>
                      </div>
                    </div>

                    <div className="suggestion-actions">
                      <button
                        className="icon-button success"
                        title="Approve"
                        onClick={(event) => {
                          event.stopPropagation();
                          applySuggestion(suggestion);
                        }}
                      >
                        <Check size={16} />
                      </button>

                      <button
                        className="icon-button"
                        title="Reject"
                        onClick={(event) => {
                          event.stopPropagation();
                          rejectSuggestion(suggestion.id);
                        }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <p className="empty-state">
              No suggestions. Click <strong>Process Text</strong> after dictation.
            </p>
          )}
        </section>

        <section className="panel-section">
          <div className="panel-heading">
            <History size={17} />
            <h2>Versions</h2>
          </div>

          <div className="version-list">
            {versions.length ? (
              versions.map((version) => (
                <button
                  className="version-item"
                  key={version.id}
                  onClick={() => restoreVersion(version)}
                >
                  <RotateCcw size={15} />
                  <span>{new Date(version.created_at).toLocaleString()}</span>
                </button>
              ))
            ) : (
              <p className="empty-state">No versions</p>
            )}
          </div>
        </section>
      </aside>
    </div>
  );
}

function normalizeReviewResult(result, fallbackText) {
  const container =
    Array.isArray(result?.suggestions) || result?.correctedText || result?.corrected_text
      ? result
      : result?.suggestions && typeof result.suggestions === "object"
        ? result.suggestions
        : result;

  const rawSuggestions =
    container?.suggestions ??
    container?.changes ??
    result?.changes ??
    [];

  const correctedText =
    container?.correctedText ??
    container?.corrected_text ??
    result?.correctedText ??
    result?.corrected_text ??
    fallbackText;

  const suggestions = rawSuggestions
    .map((item, index) => {
      const original = item.original ?? item.original_text ?? item.before ?? "";
      const replacement =
        item.replacement ??
        item.suggested ??
        item.suggested_text ??
        item.after ??
        "";

      return {
        id: String(item.id ?? item.change_id ?? `change-${index + 1}`),
        type: item.type ?? "edit",
        label: item.label ?? labelForType(item.type ?? "edit"),
        original,
        replacement,
        reason: item.reason ?? item.explanation ?? "Suggested by Gemini.",
        confidence: item.confidence ?? null,
        status: "pending",
        kind: item.kind ?? "",
      };
    })
    .filter((item) => item.original || item.replacement);

  if (!suggestions.length && correctedText && correctedText !== fallbackText) {
    suggestions.push({
      id: "full-text",
      type: "rewrite",
      label: "Full text cleanup",
      original: fallbackText,
      replacement: correctedText,
      reason: "Gemini returned a cleaned version of the full text.",
      confidence: null,
      status: "pending",
      kind: "full-text",
    });
  }

  return {
    correctedText,
    suggestions,
  };
}

function labelForType(type) {
  const labels = {
    punctuation: "Punctuation",
    spelling: "Spelling",
    grammar: "Grammar",
    paragraph: "Paragraphing",
    repeated_word: "Repeated word",
    spacing: "Spacing",
    religious_term: "Religious term",
    wording: "Wording",
    rewrite: "Rewrite",
    edit: "Suggested edit",
  };

  return labels[type] || "Suggested edit";
}

function safeFilename(value) {
  return (
    value
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 80) || "recording"
  );
}
