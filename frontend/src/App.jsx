import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  FileArchive,
  FileDown,
  Folder,
  GripVertical,
  History,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  autosaveChapter,
  createChapter,
  createProject,
  deleteChapter,
  deleteProject,
  downloadChapter,
  downloadChapterAudio,
  downloadChapterBundle,
  downloadProject,
  downloadProjectBundle,
  getChapter,
  getProjects,
  getVersions,
  processChapterText,
  renameChapter,
  renameProject,
  reorderProjectChapters,
  saveChapterRecording,
  transcribeChapterAudio,
  updateChapter,
} from "./api";
import { Recorder } from "./Recorder";
import { TranscriptBox } from "./TranscriptBox";

const DEFAULT_PROTECTED_TERMS = [
  "ልዑል እግዚአብሔር",
  "እግዚአብሔር",
  "ቤተ ክርስቲያን",
  "ማኅበር",
  "ጸሎት",
  "ቅዱስ",
  "ወንጌል",
];

const EDIT_STRENGTHS = [
  { value: "light", label: "Light", description: "Punctuation, spacing, repeated words, and obvious spelling only." },
  { value: "standard", label: "Standard", description: "Grammar, punctuation, paragraphing, and small flow improvements." },
  { value: "strong", label: "Strong", description: "More readable paragraphs while preserving meaning." },
  { value: "rewrite", label: "Rewrite", description: "Turn spoken draft into polished writing." },
];

const WRITING_MODES = [
  { value: "raw", label: "Raw Transcript", description: "Keep it close to the spoken text." },
  { value: "notes", label: "Clean Notes", description: "Make clear notes from the recording." },
  { value: "chapter", label: "Book Chapter", description: "Polished chapter-style paragraphs." },
  { value: "teaching", label: "Teaching / Sermon", description: "Organize as a lesson or sermon." },
  { value: "summary", label: "Summary", description: "Create a concise summary." },
];

const TABS = ["write", "review", "versions", "export", "settings"];

export default function App() {
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState(null);
  const [activeChapterId, setActiveChapterId] = useState(null);
  const [chapterTitle, setChapterTitle] = useState("");
  const [transcript, setTranscript] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [versions, setVersions] = useState([]);

  const [activeTab, setActiveTab] = useState("write");
  const [transcriptionMode, setTranscriptionMode] = useState("batch");
  const [editStrength, setEditStrength] = useState("standard");
  const [writingMode, setWritingMode] = useState("chapter");
  const [protectedTerms, setProtectedTerms] = useState(DEFAULT_PROTECTED_TERMS);
  const [newProtectedTerm, setNewProtectedTerm] = useState("");

  const [review, setReview] = useState({ correctedText: "", suggestions: [] });
  const [selectedSuggestionId, setSelectedSuggestionId] = useState(null);
  const [recordingBlob, setRecordingBlob] = useState(null);
  const [recordingMeta, setRecordingMeta] = useState(null);
  const [audioUploaded, setAudioUploaded] = useState(false);
  const [undoStack, setUndoStack] = useState([]);
  const [busy, setBusy] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [uploadingTranscription, setUploadingTranscription] = useState(false);
  const [notice, setNotice] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(() => {
    if (typeof window === "undefined") return true;
    return !window.matchMedia("(max-width: 1050px)").matches;
  });
  const [expandedProjectIds, setExpandedProjectIds] = useState(() => new Set());

  const [ dialog, setDialog ] = useState( null );
  const autosaveTimerRef = useRef(null);
  const draftByChapterRef = useRef(new Map());
  const activeChapterIdRef = useRef(null);
  
  useEffect(() => {
    loadSettings();
    loadProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeChapterId) loadChapter(activeChapterId);
    activeChapterIdRef.current = activeChapterId;
  }, [activeChapterId]);

  useEffect(() => {
    setExpandedProjectIds((currentIds) => {
      const validIds = new Set(projects.map((project) => project.id));
      const nextIds = new Set([...currentIds].filter((id) => validIds.has(id)));

      if (!currentIds.size) {
        projects.forEach((project) => nextIds.add(project.id));
      }

      if (activeProjectId && validIds.has(activeProjectId)) {
        nextIds.add(activeProjectId);
      }

      return sameIdSet(currentIds, nextIds) ? currentIds : nextIds;
    });
  }, [projects, activeProjectId]);

  useEffect(() => {
    localStorage.setItem(
      "ጸሐፌ ድምጽ-gemini-settings",
      JSON.stringify({ editStrength, writingMode, protectedTerms }),
    );
  }, [editStrength, writingMode, protectedTerms]);

  useEffect(() => () => {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
    }
  }, []);

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId),
    [projects, activeProjectId],
  );

  const pendingSuggestions = useMemo(
    () => review.suggestions.filter((suggestion) => suggestion.status !== "rejected"),
    [review.suggestions],
  );

  const selectedSuggestion = useMemo(
    () => pendingSuggestions.find((item) => item.id === selectedSuggestionId),
    [pendingSuggestions, selectedSuggestionId],
  );

  function loadSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem("ጸሐፌ ድምጽ-gemini-settings") || "{}");
      if (stored.editStrength) setEditStrength(stored.editStrength);
      if (stored.writingMode) setWritingMode(stored.writingMode);
      if (Array.isArray(stored.protectedTerms) && stored.protectedTerms.length) {
        setProtectedTerms(stored.protectedTerms);
      }
    } catch {
      // keep defaults
    }
  }

  async function loadProjects(nextChapterId) {
    const list = await getProjects();
    setProjects(list);
    const firstProject = list[0];
    if (!firstProject) return;

    const projectId = activeProjectId ?? firstProject.id;
    const project = list.find((item) => item.id === projectId) ?? firstProject;
    const chapterId = nextChapterId ?? activeChapterId ?? project.chapters?.[0]?.id ?? null;

    setActiveProjectId(project.id);
    setActiveChapterId(chapterId);
  }

  function rememberDraft(chapterId, title, body, htmlValue = plainTextToHtml(body), dirty = true) {
    if (!chapterId) return;
    draftByChapterRef.current.set(chapterId, {
      title: title || "Untitled",
      body,
      bodyHtml: htmlValue,
      dirty,
    });
  }

  function updateChapterPreview(chapterId, title, body) {
    setProjects((currentProjects) => currentProjects.map((project) => ({
      ...project,
      chapters: (project.chapters ?? []).map((chapter) => (
        chapter.id === chapterId
          ? { ...chapter, title: title || "Untitled", body, body_length: body.length }
          : chapter
      )),
    })));
  }

  function scheduleAutosave(chapterId) {
    if (!chapterId) return;

    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
    }

    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      saveDraft(chapterId);
    }, 900);
  }

  async function saveDraft(chapterId) {
    const draft = draftByChapterRef.current.get(chapterId);
    if (!chapterId || !draft?.dirty) return;

    try {
      const saved = await autosaveChapter(chapterId, {
        title: draft.title || "Untitled",
        body: draft.body,
        bodyHtml: draft.bodyHtml ?? plainTextToHtml(draft.body),
      });

      const latestDraft = draftByChapterRef.current.get(chapterId);
      if (
        latestDraft?.title === draft.title
        && latestDraft?.body === draft.body
        && latestDraft?.bodyHtml === draft.bodyHtml
      ) {
        draftByChapterRef.current.set(chapterId, { ...latestDraft, dirty: false });
      }

      updateChapterPreview(chapterId, saved.title, saved.body || "");
      if (chapterId === activeChapterIdRef.current) setNotice("Autosaved");
    } catch (error) {
      if (chapterId === activeChapterIdRef.current) {
        setNotice(error?.message || "Autosave failed");
      }
    }
  }

  async function flushActiveDraft() {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }

    if (activeChapterId) {
      await saveDraft(activeChapterId);
    }
  }

  async function loadChapter(chapterId) {
    const [chapter, chapterVersions] = await Promise.all([getChapter(chapterId), getVersions(chapterId)]);
    const draft = draftByChapterRef.current.get(chapterId);
    const title = draft?.title ?? chapter.title;
    const body = draft?.body ?? (chapter.body || "");
    const htmlValue = draft?.bodyHtml ?? (chapter.body_html || plainTextToHtml(body));

    rememberDraft(chapterId, title, body, htmlValue, draft?.dirty ?? false);
    setChapterTitle(title);
    setTranscript(body);
    setBodyHtml(htmlValue);
    setVersions(chapterVersions);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setUndoStack([]);
    setAudioUploaded(Boolean(chapter.recording_path));
    setNotice(chapter.recording_path ? "Saved audio available" : "");
    setActiveTab("write");
  }

  function handleChapterTitleInput(value) {
    setChapterTitle(value);
    rememberDraft(activeChapterId, value || "Untitled", transcript, bodyHtml);
    updateChapterPreview(activeChapterId, value || "Untitled", transcript);
    scheduleAutosave(activeChapterId);
  }

  function handleTranscriptChange(value, htmlValue = plainTextToHtml(value)) {
    setTranscript(value);
    setBodyHtml(htmlValue);
    rememberDraft(activeChapterId, chapterTitle || "Untitled", value, htmlValue);
    updateChapterPreview(activeChapterId, chapterTitle || "Untitled", value);
    scheduleAutosave(activeChapterId);
  }

  async function handleSelectProject(project) {
    await flushActiveDraft();
    setActiveProjectId(project.id);
    setActiveChapterId(project.chapters?.[0]?.id ?? null);
    closeLibraryOnSmallScreen();
  }

  async function handleSelectChapter(chapter) {
    await flushActiveDraft();
    const ownerProject = projects.find((project) => (
      project.id === chapter.project_id
      || project.chapters?.some((item) => item.id === chapter.id)
    ));
    if (ownerProject) setActiveProjectId(ownerProject.id);
    setActiveChapterId(chapter.id);
    closeLibraryOnSmallScreen();
  }

  async function handleOpenProject(project) {
    await flushActiveDraft();
    setExpandedProjectIds((currentIds) => new Set(currentIds).add(project.id));
    setActiveProjectId(project.id);
    setActiveChapterId(project.chapters?.[0]?.id ?? null);
  }

  function toggleProjectExpanded(projectId) {
    setExpandedProjectIds((currentIds) => {
      const nextIds = new Set(currentIds);
      if (nextIds.has(projectId)) {
        nextIds.delete(projectId);
      } else {
        nextIds.add(projectId);
      }
      return nextIds;
    });
  }

  function handleNewProject() {
  setDialog({
    type: "text",
    title: "Create project",
    message: "Give your new project a name.",
    defaultValue: "አዲስ ፕሮጀክት",
    confirmLabel: "Create",
    onConfirm: async (name) => {
      const project = await createProject(name.trim());
      const chapter = await createChapter(project.id, "ምዕራፍ 1");

      setActiveProjectId(project.id);
      setActiveChapterId(chapter.id);
      setExpandedProjectIds((currentIds) => new Set(currentIds).add(project.id));
      await loadProjects(chapter.id);
    },
  });
}

function handleRenameProject(project) {
  setDialog({
    type: "text",
    title: "Rename project",
    message: "Update the project name.",
    defaultValue: project.name,
    confirmLabel: "Rename",
    onConfirm: async (name) => {
      if (!name?.trim() || name.trim() === project.name) return;

      await renameProject(project.id, name.trim());
      await loadProjects(activeChapterId);
    },
  });
}

function handleDeleteProject(project) {
  setDialog({
    type: "confirm",
    tone: "danger",
    title: "Delete project?",
    message: `This will delete "${project.name}" and all its chapters. This cannot be undone.`,
    confirmLabel: "Delete project",
    onConfirm: async () => {
      await deleteProject(project.id);
      setExpandedProjectIds((currentIds) => {
        const nextIds = new Set(currentIds);
        nextIds.delete(project.id);
        return nextIds;
      });
      setActiveProjectId(null);
      setActiveChapterId(null);
      await loadProjects();
    },
  });
}

function handleNewChapter(projectId = activeProjectId) {
  if (!projectId) return;

  setDialog({
    type: "text",
    title: "Create chapter",
    message: "Give your new chapter a title.",
    defaultValue: "አዲስ ምዕራፍ",
    confirmLabel: "Create",
    onConfirm: async (title) => {
      const chapter = await createChapter(projectId, title.trim());

      setActiveProjectId(projectId);
      setActiveChapterId(chapter.id);
      setExpandedProjectIds((currentIds) => new Set(currentIds).add(projectId));
      await loadProjects(chapter.id);
    },
  });
}

function handleRenameChapter(chapter) {
  setDialog({
    type: "text",
    title: "Rename chapter",
    message: "Update the chapter title.",
    defaultValue: chapter.title,
    confirmLabel: "Rename",
    onConfirm: async (title) => {
      if (!title?.trim() || title.trim() === chapter.title) return;

      await renameChapter(chapter.id, title.trim());

      if (chapter.id === activeChapterId) {
        setChapterTitle(title.trim());
      }

      await loadProjects(chapter.id);
    },
  });
}

function handleDeleteChapter(chapter) {
  const ownerProject = projects.find((project) => project.chapters?.some((item) => item.id === chapter.id));
  setDialog({
    type: "confirm",
    tone: "danger",
    title: "Delete chapter?",
    message: `This will delete "${chapter.title}". This cannot be undone.`,
    confirmLabel: "Delete chapter",
    onConfirm: async () => {
      await deleteChapter(chapter.id);

      const remaining = (ownerProject?.chapters ?? []).filter(
        (item) => item.id !== chapter.id,
      );

      const deletedActiveChapter = chapter.id === activeChapterId;
      const nextChapterId = deletedActiveChapter ? remaining[0]?.id ?? null : activeChapterId;

      if (deletedActiveChapter) {
        setActiveProjectId(ownerProject?.id ?? activeProjectId);
        setActiveChapterId(nextChapterId);
      }
      await loadProjects(nextChapterId);
    },
  });
}

  async function handleReorderChapters(projectId, nextChapters) {
    if (!projectId) return;

    const chapterIds = nextChapters.map((chapter) => chapter.id);
    setProjects((currentProjects) => currentProjects.map((project) => (
      project.id === projectId ? { ...project, chapters: nextChapters } : project
    )));
    setNotice("Saving chapter order...");

    try {
      const updatedProject = await reorderProjectChapters(projectId, chapterIds);
      setProjects((currentProjects) => currentProjects.map((project) => (
        project.id === updatedProject.id ? updatedProject : project
      )));
      setNotice("Chapter order saved");
    } catch (error) {
      setNotice(error?.message || "Chapter reorder failed");
      await loadProjects(activeChapterId);
    }
  }

  async function handleSave() {
    if (!activeChapterId) return;
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setBusy(true);
    setNotice("");
    try {
      await updateChapter(activeChapterId, { title: chapterTitle || "Untitled", body: transcript, bodyHtml });
      rememberDraft(activeChapterId, chapterTitle || "Untitled", transcript, bodyHtml, false);
      await Promise.all([loadProjects(activeChapterId), refreshVersions()]);
      setNotice("Saved");
    } catch (error) {
      setNotice(error?.message || "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function refreshVersions() {
    if (activeChapterId) setVersions(await getVersions(activeChapterId));
  }

  async function handleProcess() {
    if (!activeChapterId || !transcript.trim()) return;
    setBusy(true);
    setReviewing(true);
    setNotice("Gemini is reviewing your text...");
    try {
      const result = await processChapterText(activeChapterId, transcript, {
        editStrength,
        writingMode,
        protectedTerms,
      });
      const normalized = normalizeReviewResult(result, transcript);
      setReview(normalized);
      setSelectedSuggestionId(normalized.suggestions[0]?.id ?? null);
      setActiveTab("review");
      setNotice(normalized.suggestions.length ? "Review ready" : "Text already looks clean");
    } catch (error) {
      setNotice(error?.message || "Text processing failed");
    } finally {
      setReviewing(false);
      setBusy(false);
    }
  }

  function appendLiveTranscript(text) {
    if (!text) return;
    setTranscript((current) => {
      const next = `${current}${current.trim() ? " " : ""}${text}`;
      const nextHtml = plainTextToHtml(next);
      setBodyHtml(nextHtml);
      rememberDraft(activeChapterId, chapterTitle || "Untitled", next, nextHtml);
      updateChapterPreview(activeChapterId, chapterTitle || "Untitled", next);
      scheduleAutosave(activeChapterId);
      return next;
    });
  }

  function handleRecording(blob, meta) {
    setRecordingBlob(blob);
    setRecordingMeta(meta || null);
    if (transcriptionMode === "live") {
      setAudioUploaded(false);
      if (blob?.size) setNotice("Live preview audio ready. Click Save Audio to keep it.");
    }
  }

  async function handleBatchTranscript(result) {
    pushUndo();
    const nextBody = result.body || result.text || "";
    const nextHtml = plainTextToHtml(nextBody);
    setTranscript(nextBody);
    setBodyHtml(nextHtml);
    rememberDraft(activeChapterId, chapterTitle || "Untitled", nextBody, nextHtml, false);
    setAudioUploaded(Boolean(result.recordingSaved));
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setActiveTab("write");
    await Promise.all([loadProjects(activeChapterId), refreshVersions()]);
    setNotice(result.text ? `Transcription ready${result.recordingSaved ? " · audio saved" : ""}` : result.detail || "No text detected");
  }

  async function handleUploadAudioForTranscription(file) {
    if (!activeChapterId || !file) return;

    pushUndo();
    setUploadingTranscription(true);
    setNotice(`Gemini is transcribing ${file.name || "uploaded audio"}...`);

    try {
      const result = await transcribeChapterAudio(activeChapterId, file, {
        append: true,
        saveRecording: true,
        mode: "batch",
        engine: "gemini",
        filename: file.name || "uploaded-audio",
      });

      const nextBody = result.body || result.text || "";
      const nextHtml = plainTextToHtml(nextBody);
      setTranscript(nextBody);
      setBodyHtml(nextHtml);
      rememberDraft(activeChapterId, chapterTitle || "Untitled", nextBody, nextHtml, false);
      setRecordingBlob(file);
      setRecordingMeta({
        mimeType: file.type || "application/octet-stream",
        name: file.name || "uploaded audio",
        size: file.size,
        source: "upload",
      });
      setAudioUploaded(Boolean(result.recordingSaved));
      setReview({ correctedText: "", suggestions: [] });
      setSelectedSuggestionId(null);
      setActiveTab("write");
      await Promise.all([loadProjects(activeChapterId), refreshVersions()]);
      setNotice(result.text ? `Uploaded audio transcribed${result.recordingSaved ? " - audio saved" : ""}` : result.detail || "No text detected");
    } catch (error) {
      setNotice(error?.message || "Audio upload transcription failed");
    } finally {
      setUploadingTranscription(false);
    }
  }

  async function handleUploadRecording() {
    if (!activeChapterId || !recordingBlob) return;
    setUploadingAudio(true);
    setNotice("");
    try {
      await saveChapterRecording(activeChapterId, recordingBlob, `${safeFilename(chapterTitle || "recording")}.webm`);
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
    setUndoStack((stack) => [{ transcript, bodyHtml, review, selectedSuggestionId }, ...stack.slice(0, 29)]);
  }

  function undo() {
    const [previous, ...rest] = undoStack;
    if (!previous) return;
    setTranscript(previous.transcript);
    setBodyHtml(previous.bodyHtml ?? plainTextToHtml(previous.transcript));
    setReview(previous.review);
    setSelectedSuggestionId(previous.selectedSuggestionId);
    setUndoStack(rest);
    setNotice("Undone");
  }

  function applySuggestion(suggestion) {
    const replacement = suggestion.replacement ?? suggestion.suggested ?? "";
    pushUndo();
    setTranscript((current) => {
      let next = current;

      if (suggestion.kind === "full-text" || suggestion.id === "full-text") {
        next = replacement || review.correctedText || current;
      } else if (suggestion.original && current.includes(suggestion.original)) {
        next = current.replace(suggestion.original, replacement);
      }

      if (next === current) return current;

      const nextHtml = suggestion.kind === "full-text" || suggestion.id === "full-text"
        ? plainTextToHtml(next)
        : replaceTextInHtml(bodyHtml, suggestion.original, replacement) ?? plainTextToHtml(next);
      setBodyHtml(nextHtml);
      rememberDraft(activeChapterId, chapterTitle || "Untitled", next, nextHtml);
      updateChapterPreview(activeChapterId, chapterTitle || "Untitled", next);
      scheduleAutosave(activeChapterId);
      return next;
    });
    removeSuggestion(suggestion.id);
    setNotice("Change accepted");
  }

  function rejectSuggestion(id) {
    removeSuggestion(id);
    setNotice("Change rejected");
  }

  function removeSuggestion(id) {
    setReview((current) => ({ ...current, suggestions: current.suggestions.filter((item) => item.id !== id) }));
    setSelectedSuggestionId((currentId) => {
      if (currentId !== id) return currentId;
      const next = review.suggestions.find((item) => item.id !== id);
      return next?.id ?? null;
    });
  }

  function approveAll() {
    if (!review.correctedText) return;
    pushUndo();
    setTranscript(review.correctedText);
    const nextHtml = plainTextToHtml(review.correctedText);
    setBodyHtml(nextHtml);
    rememberDraft(activeChapterId, chapterTitle || "Untitled", review.correctedText, nextHtml);
    updateChapterPreview(activeChapterId, chapterTitle || "Untitled", review.correctedText);
    scheduleAutosave(activeChapterId);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setActiveTab("write");
    setNotice("All changes accepted");
  }

  function rejectAll() {
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setActiveTab("write");
    setNotice("All changes rejected");
  }

  function restoreVersion(version) {
    pushUndo();
    setChapterTitle(version.title);
    setTranscript(version.body);
    const nextHtml = version.body_html || plainTextToHtml(version.body);
    setBodyHtml(nextHtml);
    rememberDraft(activeChapterId, version.title, version.body, nextHtml);
    setReview({ correctedText: "", suggestions: [] });
    setSelectedSuggestionId(null);
    setActiveTab("write");
    setNotice("Version restored. Save to keep it.");
  }

  function addProtectedTerm() {
    const value = newProtectedTerm.trim();
    if (!value || protectedTerms.includes(value)) {
      setNewProtectedTerm("");
      return;
    }
    setProtectedTerms((terms) => [...terms, value]);
    setNewProtectedTerm("");
  }

  function removeProtectedTerm(value) {
    setProtectedTerms((terms) => terms.filter((term) => term !== value));
  }

  function downloadLocalRecording() {
    if (!recordingBlob) return;
    const url = URL.createObjectURL(recordingBlob);
    const link = document.createElement("a");
    link.href = url;
    link.download = recordingMeta?.source === "upload" && recordingMeta?.name
      ? safeFilename(recordingMeta.name)
      : `${safeFilename(chapterTitle || "recording")}.webm`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadAudio() {
    try {
      await downloadChapterAudio(activeChapterId);
    } catch (error) {
      setNotice(recordingBlob && !audioUploaded ? "Click Save Audio first, or use Local Audio." : error?.message || "Audio export failed");
    }
  }

  function closeLibraryOnSmallScreen() {
    if (window.matchMedia("(max-width: 1050px)").matches) {
      setLibraryOpen(false);
    }
  }

  return (
    <div className={libraryOpen ? "app-shell" : "app-shell library-collapsed"}>
      <button
        className="library-scrim"
        type="button"
        aria-label="Close library"
        onClick={() => setLibraryOpen(false)}
      />
      <button
        className="library-slider-toggle"
        type="button"
        aria-label={libraryOpen ? "Hide library" : "Show library"}
        aria-expanded={libraryOpen}
        title={libraryOpen ? "Hide library" : "Show library"}
        onClick={() => setLibraryOpen((open) => !open)}
      >
        {libraryOpen ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
      </button>
      <aside className="library-panel" inert={libraryOpen ? undefined : ""}>
        <div className="brand-block">
          <div><p>ጸሐፌ ድምጽ</p><h1>ይናገሩ ልጻፍልዎ</h1></div>
        </div>

        <ProjectExplorer
          projects={projects}
          expandedProjectIds={expandedProjectIds}
          activeProjectId={activeProjectId}
          activeChapterId={activeChapterId}
          onToggleProject={toggleProjectExpanded}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
          onNewChapter={handleNewChapter}
          onRenameProject={handleRenameProject}
          onDeleteProject={handleDeleteProject}
          onSelectChapter={handleSelectChapter}
          onRenameChapter={handleRenameChapter}
          onDeleteChapter={handleDeleteChapter}
          onReorderChapters={handleReorderChapters}
        />
      </aside>

      <main className="editor-workspace">
        <header className="editor-topbar">
          <div className="title-stack">
            <input className="chapter-title-input" value={chapterTitle} onChange={(event) => handleChapterTitleInput(event.target.value)} placeholder="Untitled chapter" />
            <div className="chapter-subline"><span>{activeProject?.name || "No project"}</span>{notice && <span>· {notice}</span>}</div>
          </div>
          <div className="top-actions">
            <button className="ghost-button" type="button" onClick={undo} disabled={!undoStack.length}><Undo2 size={16} />Undo</button>
            <button className="primary-button" type="button" onClick={handleSave} disabled={busy || !activeChapterId}><Save size={16} />Save This Version</button>
          </div>
        </header>

        <nav className="workspace-tabs">
          {TABS.map((tab) => (
            <button key={tab} type="button" className={activeTab === tab ? "workspace-tab active" : "workspace-tab"} onClick={() => setActiveTab(tab)}>
              {capitalize(tab)}{tab === "review" && pendingSuggestions.length > 0 && <span className="tab-badge">{pendingSuggestions.length}</span>}
            </button>
          ))}
        </nav>

        <div className="workspace-body">
          {activeTab === "write" && <TranscriptBox value={transcript} htmlValue={bodyHtml} onChange={handleTranscriptChange} suggestions={pendingSuggestions} selectedSuggestionId={selectedSuggestionId} onSelectSuggestion={(id) => { setSelectedSuggestionId(id); setActiveTab("review"); }} />}
          {activeTab === "review" && <ReviewPanel sourceText={transcript} suggestions={pendingSuggestions} selectedSuggestion={selectedSuggestion} selectedSuggestionId={selectedSuggestionId} onSelectSuggestion={setSelectedSuggestionId} onAccept={applySuggestion} onReject={rejectSuggestion} onAcceptAll={approveAll} onRejectAll={rejectAll} onUndo={undo} undoDisabled={!undoStack.length} correctedText={review.correctedText} />}
          {activeTab === "versions" && <VersionsPanel versions={versions} onRestore={restoreVersion} />}
          {activeTab === "export" && <ExportPanel activeChapterId={activeChapterId} activeProjectId={activeProjectId} recordingBlob={recordingBlob} audioUploaded={audioUploaded} onExportText={(format) => downloadChapter(activeChapterId, format)} onExportProject={(format) => downloadProject(activeProjectId, format)} onDownloadAudio={handleDownloadAudio} onDownloadLocalAudio={downloadLocalRecording} onDownloadBundle={() => downloadChapterBundle(activeChapterId)} onDownloadProjectBundle={() => downloadProjectBundle(activeProjectId)} />}
          {activeTab === "settings" && <SettingsPanel editStrength={editStrength} writingMode={writingMode} protectedTerms={protectedTerms} newProtectedTerm={newProtectedTerm} onEditStrength={setEditStrength} onWritingMode={setWritingMode} onNewProtectedTerm={setNewProtectedTerm} onAddProtectedTerm={addProtectedTerm} onRemoveProtectedTerm={removeProtectedTerm} />}
        </div>

        <FloatingActionBar
          activeChapterId={activeChapterId}
          transcriptionMode={transcriptionMode}
          editStrength={editStrength}
          writingMode={writingMode}
          busy={busy}
          reviewing={reviewing}
          uploadingAudio={uploadingAudio}
          uploadingTranscription={uploadingTranscription}
          transcript={transcript}
          recordingBlob={recordingBlob}
          recordingMeta={recordingMeta}
          audioUploaded={audioUploaded}
          onTranscriptionMode={setTranscriptionMode}
          onEditStrength={setEditStrength}
          onWritingMode={setWritingMode}
          onStatus={setNotice}
          onRecording={handleRecording}
          onLiveTranscript={appendLiveTranscript}
          onBatchTranscript={handleBatchTranscript}
          onUploadAudio={handleUploadAudioForTranscription}
          onProcess={handleProcess}
          onSave={handleSave}
          onSaveAudio={handleUploadRecording}
          onOpenSettings={() => setActiveTab("settings")}
        />
      </main>

      {dialog && (
        <AppDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function ProjectExplorer({
  projects,
  expandedProjectIds,
  activeProjectId,
  activeChapterId,
  onToggleProject,
  onOpenProject,
  onNewProject,
  onNewChapter,
  onRenameProject,
  onDeleteProject,
  onSelectChapter,
  onRenameChapter,
  onDeleteChapter,
  onReorderChapters,
}) {
  const [draggedChapterId, setDraggedChapterId] = useState(null);
  const [dropTargetChapterId, setDropTargetChapterId] = useState(null);
  const [dragItems, setDragItems] = useState(null);
  const dragCommittedRef = useRef(false);

  function chaptersForProject(project) {
    return dragItems?.projectId === project.id ? dragItems.items : project.chapters ?? [];
  }

  function movedChapters(sourceId, targetId, sourceItems) {
    if (sourceId === targetId) return sourceItems;

    const sourceIndex = sourceItems.findIndex((item) => item.id === sourceId);
    const targetIndex = sourceItems.findIndex((item) => item.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return null;

    const nextItems = [...sourceItems];
    const [movedItem] = nextItems.splice(sourceIndex, 1);
    nextItems.splice(targetIndex, 0, movedItem);
    return nextItems;
  }

  function commitDragOrder() {
    if (!dragItems) return;
    const project = projects.find((item) => item.id === dragItems.projectId);
    const originalItems = project?.chapters ?? [];
    if (!sameOrder(dragItems.items, originalItems)) {
      dragCommittedRef.current = true;
      onReorderChapters(dragItems.projectId, dragItems.items);
    }
  }

  function clearDragState() {
    setDraggedChapterId(null);
    setDropTargetChapterId(null);
    setDragItems(null);
  }

  function handleDragStart(event, project, chapter) {
    setDraggedChapterId(chapter.id);
    setDragItems({ projectId: project.id, items: project.chapters ?? [] });
    dragCommittedRef.current = false;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(chapter.id));
  }

  function handleDragOver(event, project, chapter) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";

    const sourceId = draggedChapterId ?? Number(event.dataTransfer.getData("text/plain"));
    const sourceItems = dragItems?.projectId === project.id ? dragItems.items : project.chapters ?? [];
    const nextItems = movedChapters(sourceId, chapter.id, sourceItems);

    if (nextItems && !sameOrder(nextItems, sourceItems)) {
      setDragItems({ projectId: project.id, items: nextItems });
    }

    setDropTargetChapterId(chapter.id);
  }

  function handleDrop(event) {
    event.preventDefault();
    commitDragOrder();
    clearDragState();
  }

  function handleDragEnd() {
    if (!dragCommittedRef.current) commitDragOrder();
    clearDragState();
  }

  function handleChapterKeyDown(event, project, chapter) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;

    event.preventDefault();
    const chapters = project.chapters ?? [];
    const currentIndex = chapters.findIndex((item) => item.id === chapter.id);
    const targetIndex = event.key === "ArrowUp" ? currentIndex - 1 : currentIndex + 1;

    if (targetIndex < 0 || targetIndex >= chapters.length) return;
    const nextItems = movedChapters(chapter.id, chapters[targetIndex].id, chapters);
    if (nextItems && !sameOrder(nextItems, chapters)) {
      onReorderChapters(project.id, nextItems);
    }
  }

  return (
    <section className="library-section project-tree-section">
      <div className="library-heading">
        <Folder size={16} />
        <span>Projects</span>
        <button className="section-add-button" type="button" onClick={onNewProject} title="New project" aria-label="New project"><Plus size={15} /></button>
      </div>

      <div className="project-tree" role="tree" aria-label="Projects and chapters">
        {projects.map((project) => {
          const expanded = expandedProjectIds.has(project.id);
          const chapters = chaptersForProject(project);
          const projectActive = project.id === activeProjectId;

          return (
            <div className="tree-project" key={project.id}>
              <div className={projectActive ? "tree-row project-row active" : "tree-row project-row"}>
                <button
                  className="tree-disclosure"
                  type="button"
                  aria-label={expanded ? `Collapse ${project.name}` : `Expand ${project.name}`}
                  aria-expanded={expanded}
                  onClick={() => onToggleProject(project.id)}
                >
                  {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                <button className="tree-main project-main" type="button" onClick={() => onOpenProject(project)}>
                  <Folder size={16} />
                  <span className="tree-title">{project.name}</span>
                  <small className="tree-meta">{project.chapters?.length ?? 0}</small>
                </button>
                <div className="tree-actions">
                  <button className="row-mini-button" type="button" title="New chapter" aria-label={`New chapter in ${project.name}`} onClick={() => onNewChapter(project.id)}><Plus size={14} /></button>
                  <button className="row-mini-button" type="button" title="Rename project" aria-label={`Rename ${project.name}`} onClick={() => onRenameProject(project)}><Edit3 size={14} /></button>
                  <button className="row-mini-button danger" type="button" title="Delete project" aria-label={`Delete ${project.name}`} onClick={() => onDeleteProject(project)}><Trash2 size={14} /></button>
                </div>
              </div>

              {expanded && (
                <div className="tree-children" role="group">
                  {chapters.length ? chapters.map((chapter) => (
                    <div
                      key={chapter.id}
                      className={[
                        "tree-row",
                        "chapter-row",
                        chapter.id === activeChapterId ? "active" : "",
                        draggedChapterId === chapter.id ? "dragging" : "",
                        dropTargetChapterId === chapter.id && draggedChapterId !== chapter.id ? "drop-target" : "",
                      ].filter(Boolean).join(" ")}
                      onDragOver={(event) => handleDragOver(event, project, chapter)}
                      onDrop={handleDrop}
                      onDragLeave={() => {
                        if (dropTargetChapterId === chapter.id) setDropTargetChapterId(null);
                      }}
                    >
                      <button
                        className="drag-handle"
                        type="button"
                        draggable
                        title="Drag to reorder"
                        aria-label={`Reorder ${chapter.title}`}
                        onDragStart={(event) => handleDragStart(event, project, chapter)}
                        onDragEnd={handleDragEnd}
                        onKeyDown={(event) => handleChapterKeyDown(event, project, chapter)}
                      >
                        <GripVertical size={14} />
                      </button>
                      <button className="tree-main chapter-main" type="button" onClick={() => onSelectChapter(chapter)}>
                        <BookOpen size={15} />
                        <span className="tree-title">{chapter.title}</span>
                        <small className="tree-meta">{chapter.body_length ?? 0}</small>
                      </button>
                      <div className="tree-actions">
                        <button className="row-mini-button" type="button" title="Rename chapter" aria-label={`Rename ${chapter.title}`} onClick={() => onRenameChapter(chapter)}><Edit3 size={14} /></button>
                        <button className="row-mini-button danger" type="button" title="Delete chapter" aria-label={`Delete ${chapter.title}`} onClick={() => onDeleteChapter(chapter)}><Trash2 size={14} /></button>
                      </div>
                    </div>
                  )) : (
                    <div className="tree-empty">No chapters</div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function LibrarySection({ icon, title, items, activeId, onSelect, onRename, onDelete, getCount, onAdd, onReorder }) {
  const [draggedId, setDraggedId] = useState(null);
  const [dropTargetId, setDropTargetId] = useState(null);
  const [dragItems, setDragItems] = useState(null);
  const dragCommittedRef = useRef(false);
  const reorderable = Boolean(onReorder);
  const visibleItems = dragItems ?? items;

  function movedItems(sourceId, targetId, sourceItems = visibleItems) {
    if (!reorderable || sourceId === targetId) return sourceItems;

    const sourceIndex = sourceItems.findIndex((item) => item.id === sourceId);
    const targetIndex = sourceItems.findIndex((item) => item.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;

    const nextItems = [...sourceItems];
    const [movedItem] = nextItems.splice(sourceIndex, 1);
    nextItems.splice(targetIndex, 0, movedItem);
    return nextItems;
  }

  function moveItem(sourceId, targetId) {
    const nextItems = movedItems(sourceId, targetId, items);
    if (nextItems && !sameOrder(nextItems, items)) onReorder(nextItems);
  }

  function commitDragOrder() {
    if (!dragItems || sameOrder(dragItems, items)) return;
    dragCommittedRef.current = true;
    onReorder(dragItems);
  }

  function clearDragState() {
    setDraggedId(null);
    setDropTargetId(null);
    setDragItems(null);
  }

  function handleDragStart(event, item) {
    if (!reorderable) return;

    setDraggedId(item.id);
    setDragItems(items);
    dragCommittedRef.current = false;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", String(item.id));
  }

  function handleDragOver(event, item) {
    if (!reorderable) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";

    const sourceId = draggedId ?? Number(event.dataTransfer.getData("text/plain"));
    const nextItems = movedItems(sourceId, item.id, visibleItems);

    if (nextItems && !sameOrder(nextItems, visibleItems)) {
      setDragItems(nextItems);
    }

    setDropTargetId(item.id);
  }

  function handleDrop(event, item) {
    event.preventDefault();
    commitDragOrder();
    clearDragState();
  }

  function handleDragEnd() {
    if (!dragCommittedRef.current) commitDragOrder();
    clearDragState();
  }

  function handleHandleKeyDown(event, item) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;

    event.preventDefault();
    const currentIndex = visibleItems.findIndex((candidate) => candidate.id === item.id);
    const targetIndex = event.key === "ArrowUp" ? currentIndex - 1 : currentIndex + 1;

    if (targetIndex < 0 || targetIndex >= visibleItems.length) return;
    moveItem(item.id, visibleItems[targetIndex].id);
  }

  return (
    <section className="library-section">
      <div className="library-heading">{icon}<span>{title}</span>{onAdd && <button className="section-add-button" type="button" onClick={onAdd}><Plus size={15} /></button>}</div>
      <div className="library-list">
        {visibleItems.map((item) => (
          <div
            key={item.id}
            className={[
              "library-row",
              item.id === activeId ? "active" : "",
              reorderable ? "reorderable" : "",
              draggedId === item.id ? "dragging" : "",
              dropTargetId === item.id && draggedId !== item.id ? "drop-target" : "",
            ].filter(Boolean).join(" ")}
            onDragOver={(event) => handleDragOver(event, item)}
            onDrop={(event) => handleDrop(event, item)}
            onDragLeave={() => {
              if (dropTargetId === item.id) setDropTargetId(null);
            }}
          >
            {reorderable && (
              <button
                className="drag-handle"
                type="button"
                draggable
                aria-label={`Reorder ${item.title || item.name}`}
                title="Drag to reorder"
                onDragStart={(event) => handleDragStart(event, item)}
                onDragEnd={handleDragEnd}
                onKeyDown={(event) => handleHandleKeyDown(event, item)}
              >
                <GripVertical size={15} />
              </button>
            )}
            <button className="library-main" type="button" onClick={() => onSelect(item)}><span>{item.name || item.title}</span><small>{getCount(item)}</small></button>
            <button className="row-mini-button" type="button" onClick={() => onRename(item)}><Edit3 size={14} /></button>
            <button className="row-mini-button danger" type="button" onClick={() => onDelete(item)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
    </section>
  );
}

function FloatingActionBar(props) {
  const audioInputRef = useRef(null);
  const progressLabel = props.uploadingTranscription
    ? "Uploading audio"
    : props.reviewing
      ? "Reviewing text"
      : props.uploadingAudio
        ? "Saving audio"
        : "";

  function handleAudioFileChange(event) {
    const file = event.target.files?.[0];
    if (file) props.onUploadAudio?.(file);
    event.target.value = "";
  }

  return (
    <section className="floating-action-bar">
      <Recorder chapterId={props.activeChapterId} mode={props.transcriptionMode} disabled={!props.activeChapterId || props.busy || props.uploadingTranscription} onStatus={props.onStatus} onRecording={props.onRecording} onLiveTranscript={props.onLiveTranscript} onBatchTranscript={props.onBatchTranscript} />
      <ProgressRing active={Boolean(progressLabel)} label={progressLabel} />
      <input
        ref={audioInputRef}
        className="hidden-file-input"
        type="file"
        accept="audio/*,.aac,.aiff,.flac,.m4a,.mp3,.ogg,.opus,.wav,.webm"
        onChange={handleAudioFileChange}
      />
      <button
        className="ghost-button compact"
        type="button"
        onClick={() => audioInputRef.current?.click()}
        disabled={!props.activeChapterId || props.busy || props.uploadingTranscription}
      >
        <Upload size={16} />
        {props.uploadingTranscription ? "Uploading..." : "Upload audio"}
      </button>
      <div className="bar-divider" />
      <Select label="Voice" value={props.transcriptionMode} onChange={props.onTranscriptionMode} options={[{ value: "batch", label: "High Quality" }, { value: "live", label: "Live Preview" }]} />
      <Select label="Gemini" value={props.editStrength} onChange={props.onEditStrength} options={EDIT_STRENGTHS} />
      <Select label="Mode" value={props.writingMode} onChange={props.onWritingMode} options={WRITING_MODES} />
      <button className="spark-button" type="button" onClick={props.onProcess} disabled={props.busy || props.uploadingTranscription || !props.transcript.trim()}><Sparkles size={17} />{props.reviewing ? "Reviewing..." : "Review"}</button>
      <button className="ghost-button compact" type="button" onClick={props.onSaveAudio} disabled={!props.recordingBlob || props.uploadingAudio || !props.activeChapterId || props.audioUploaded}>{props.uploadingAudio ? "Saving..." : props.audioUploaded ? "Audio saved" : "Save audio"}</button>
      <button className="circle-tool-button" type="button" onClick={props.onOpenSettings}><Settings size={17} /></button>
      {props.recordingMeta?.source === "upload" ? <span className="bar-note">{props.recordingMeta.name}</span> : null}
      {props.recordingMeta?.parts ? <span className="bar-note">audio parts {props.recordingMeta.parts}</span> : null}
    </section>
  );
}

function ProgressRing({ active, label }) {
  const [progressState, setProgressState] = useState({ visible: false, value: 0, done: false });
  const intervalRef = useRef(null);
  const hideTimerRef = useRef(null);

  useEffect(() => {
    if (intervalRef.current) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }

    if (active) {
      setProgressState((current) => ({
        visible: true,
        value: current.value > 0 && current.value < 95 ? current.value : 8,
        done: false,
      }));

      intervalRef.current = window.setInterval(() => {
        setProgressState((current) => {
          const nextValue = Math.min(94, current.value + Math.max(1.2, (94 - current.value) * 0.08));
          return { visible: true, value: nextValue, done: false };
        });
      }, 260);

      return () => {
        if (intervalRef.current) {
          window.clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
      };
    }

    setProgressState((current) => (
      current.visible ? { visible: true, value: 100, done: true } : current
    ));

    hideTimerRef.current = window.setTimeout(() => {
      setProgressState({ visible: false, value: 0, done: false });
      hideTimerRef.current = null;
    }, 850);

    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [active]);

  if (!progressState.visible) return null;

  const percent = Math.round(progressState.value);
  return (
    <div className={progressState.done ? "progress-chip done" : "progress-chip"} role="status" aria-live="polite">
      <span className="progress-ring" style={{ "--progress": percent }}><span>{percent}</span></span>
      <span>{progressState.done ? "Done" : label}</span>
    </div>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <label className="smart-select"><span>{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}>{options.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
  );
}

function ReviewPanel({ sourceText, suggestions, selectedSuggestion, selectedSuggestionId, onSelectSuggestion, onAccept, onReject, onAcceptAll, onRejectAll, onUndo, undoDisabled, correctedText }) {
  return (
    <section className="tab-panel review-layout">
      <div className="panel-header-row">
        <div><p className="eyebrow">Gemini Review</p><h2>{suggestions.length ? `${suggestions.length} changes suggested` : "No suggestions"}</h2></div>
        <div className="panel-actions">
          <button className="success-button" type="button" onClick={onAcceptAll} disabled={!suggestions.length}><Check size={16} />Accept all</button>
          <button className="ghost-button" type="button" onClick={onRejectAll} disabled={!suggestions.length}><X size={16} />Reject all</button>
          <button className="ghost-button" type="button" onClick={onUndo} disabled={undoDisabled}><Undo2 size={16} />Undo</button>
        </div>
      </div>
      {!suggestions.length ? (
        <EmptyCard icon={<Sparkles size={24} />} title="No pending changes" text="Go to Write and click Review when you want Gemini to polish the text." />
      ) : (
        <div className="review-focus-grid">
          <article className="review-text-card">
            <div className="review-text-heading"><h3>Full text</h3><span>{suggestions.length} marked</span></div>
            <div className="review-full-text">
              <HighlightedReviewText
                text={sourceText}
                suggestions={suggestions}
                selectedSuggestionId={selectedSuggestionId}
                onSelectSuggestion={onSelectSuggestion}
                onAccept={onAccept}
                onReject={onReject}
              />
            </div>
          </article>
          <article className="suggestion-detail-card review-detail-card">
            {selectedSuggestion ? (
              <>
                <span className="pill-label">{selectedSuggestion.type}</span>
                <h3>{selectedSuggestion.label}</h3>
                <p>{selectedSuggestion.reason}</p>
                <div className="diff-modern">
                  <div><small>Original</small><p>{selectedSuggestion.original || "-"}</p></div>
                  <div><small>Gemini suggestion</small><p>{selectedSuggestion.replacement || "Remove text"}</p></div>
                </div>
                <div className="detail-actions">
                  <button className="success-button" type="button" onClick={() => onAccept(selectedSuggestion)}><Check size={16} />Accept</button>
                  <button className="ghost-button" type="button" onClick={() => onReject(selectedSuggestion.id)}><X size={16} />Reject</button>
                </div>
                <div className="suggestion-list-modern compact">
                  {suggestions.map((s, i) => (
                    <button key={s.id} type="button" className={selectedSuggestionId === s.id ? "suggestion-row-modern active" : "suggestion-row-modern"} onClick={() => onSelectSuggestion(s.id)}>
                      <span className="suggestion-number">{i + 1}</span>
                      <span><strong>{s.label}</strong><small>{s.reason}</small></span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>Select a suggestion.</p>
            )}
          </article>
        </div>
      )}
      {correctedText && <details className="corrected-preview"><summary>Preview full corrected text</summary><p>{correctedText}</p></details>}
    </section>
  );
}

function HighlightedReviewText({ text, suggestions, selectedSuggestionId, onSelectSuggestion, onAccept, onReject }) {
  const segments = buildReviewSegments(text, suggestions);

  if (!segments.length) {
    return <p className="review-empty-text">{text || "No text available."}</p>;
  }

  return segments.map((segment, index) => {
    if (!segment.suggestion) {
      return <span key={`text-${index}`}>{segment.text}</span>;
    }

    const active = selectedSuggestionId === segment.suggestion.id;
    const replacement = segment.suggestion.replacement || "Remove text";
    return (
      <span
        key={`${segment.suggestion.id}-${index}`}
        role="button"
        tabIndex={0}
        className={active ? "review-highlight active" : "review-highlight"}
        aria-label={`${segment.suggestion.label}: ${segment.suggestion.original} to ${replacement}`}
        onMouseEnter={() => onSelectSuggestion(segment.suggestion.id)}
        onFocus={() => onSelectSuggestion(segment.suggestion.id)}
        onClick={(event) => {
          event.currentTarget.focus();
          onSelectSuggestion(segment.suggestion.id);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectSuggestion(segment.suggestion.id);
          }
        }}
      >
        {segment.text}
        <span className="review-change-popover" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <span className="review-change-popover-scroll">
            <span className="review-change-title">{segment.suggestion.label}</span>
            <span className="review-change-copy"><strong>Original</strong><span>{segment.suggestion.original}</span></span>
            <span className="review-change-copy"><strong>Change to</strong><span>{replacement}</span></span>
            {segment.suggestion.reason && <span className="review-change-reason">{segment.suggestion.reason}</span>}
            <span className="review-change-actions">
              <button className="success-button compact" type="button" onClick={() => onAccept(segment.suggestion)}><Check size={14} />Accept</button>
              <button className="ghost-button compact" type="button" onClick={() => onReject(segment.suggestion.id)}><X size={14} />Reject</button>
            </span>
          </span>
        </span>
      </span>
    );
  });
}

function buildReviewSegments(text, suggestions) {
  if (!text) return [];

  const ranges = [];

  for (const suggestion of suggestions) {
    const original = suggestion.original || "";
    if (!original) continue;

    let start = text.indexOf(original);
    while (start >= 0 && ranges.some((range) => rangesOverlap(start, start + original.length, range.start, range.end))) {
      start = text.indexOf(original, start + 1);
    }

    if (start >= 0) {
      ranges.push({
        start,
        end: start + original.length,
        suggestion,
      });
    }
  }

  ranges.sort((a, b) => a.start - b.start);

  const segments = [];
  let cursor = 0;

  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start) });
    }

    segments.push({
      text: text.slice(range.start, range.end),
      suggestion: range.suggestion,
    });
    cursor = range.end;
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }

  return segments;
}

function rangesOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

function sameOrder(left, right) {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item.id === right[index]?.id);
}

function sameIdSet(left, right) {
  if (left.size !== right.size) return false;
  return [...left].every((id) => right.has(id));
}

function VersionsPanel({ versions, onRestore }) {
  return <section className="tab-panel"><div className="panel-header-row"><div><p className="eyebrow">History</p><h2>Versions</h2></div></div>{versions.length ? <div className="version-timeline">{versions.map((v) => <button key={v.id} className="version-card" type="button" onClick={() => onRestore(v)}><History size={17} /><span><strong>{new Date(v.created_at).toLocaleString()}</strong><small>{v.title}</small></span><RotateCcw size={15} /></button>)}</div> : <EmptyCard icon={<History size={24} />} title="No saved versions yet" text="Versions appear after you save changes to a chapter." />}</section>;
}

function ExportPanel({
  activeChapterId,
  activeProjectId,
  recordingBlob,
  audioUploaded,
  onExportText,
  onExportProject,
  onDownloadAudio,
  onDownloadLocalAudio,
  onDownloadBundle,
  onDownloadProjectBundle,
}) {
  return (
    <section className="tab-panel">
      <div className="panel-header-row"><div><p className="eyebrow">Export</p><h2>Take your writing anywhere</h2></div></div>
      <div className="export-groups">
        <div className="export-group">
          <h3>Chapter</h3>
          <div className="export-grid">
            <ExportCard icon={<Download size={20} />} title="TXT" text="Plain text export" disabled={!activeChapterId} onClick={() => onExportText("txt")} />
            <ExportCard icon={<FileDown size={20} />} title="DOCX" text="Word document" disabled={!activeChapterId} onClick={() => onExportText("docx")} />
            <ExportCard icon={<FileDown size={20} />} title="PDF" text="Readable PDF file" disabled={!activeChapterId} onClick={() => onExportText("pdf")} />
            <ExportCard icon={<FileArchive size={20} />} title="ZIP" text="Text, docs, PDF, and audio" disabled={!activeChapterId} onClick={onDownloadBundle} />
            <ExportCard icon={<Download size={20} />} title="Saved Audio" text="Download backend audio" disabled={!activeChapterId || !audioUploaded} onClick={onDownloadAudio} />
            <ExportCard icon={<Download size={20} />} title="Local Audio" text="This browser session" disabled={!recordingBlob} onClick={onDownloadLocalAudio} />
          </div>
        </div>

        <div className="export-group">
          <h3>Project</h3>
          <div className="export-grid">
            <ExportCard icon={<Download size={20} />} title="TXT" text="All chapters as text" disabled={!activeProjectId} onClick={() => onExportProject("txt")} />
            <ExportCard icon={<FileDown size={20} />} title="DOCX" text="All chapters in Word" disabled={!activeProjectId} onClick={() => onExportProject("docx")} />
            <ExportCard icon={<FileDown size={20} />} title="PDF" text="All chapters as PDF" disabled={!activeProjectId} onClick={() => onExportProject("pdf")} />
            <ExportCard icon={<FileArchive size={20} />} title="ZIP" text="All chapters and saved audio" disabled={!activeProjectId} onClick={onDownloadProjectBundle} />
          </div>
        </div>
      </div>
    </section>
  );
}

function ExportCard({ icon, title, text, disabled, onClick }) {
  return <button className="export-card" type="button" disabled={disabled} onClick={onClick}>{icon}<strong>{title}</strong><span>{text}</span></button>;
}

function SettingsPanel({ editStrength, writingMode, protectedTerms, newProtectedTerm, onEditStrength, onWritingMode, onNewProtectedTerm, onAddProtectedTerm, onRemoveProtectedTerm }) {
  return <section className="tab-panel settings-grid"><SettingsCard icon={<Sparkles size={18} />} title="Gemini edit strength" text="Choose how much Gemini is allowed to change your text." items={EDIT_STRENGTHS} value={editStrength} onChange={onEditStrength} /><SettingsCard icon={<Settings size={18} />} title="Writing mode" text="Tell Gemini what kind of output you want." items={WRITING_MODES} value={writingMode} onChange={onWritingMode} /><div className="settings-card protected-card"><div className="settings-heading"><Settings size={18} /><div><h2>Protected terms</h2><p>Gemini should avoid changing these sacred names, church terms, and custom words.</p></div></div><div className="protected-input-row"><input value={newProtectedTerm} onChange={(e) => onNewProtectedTerm(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onAddProtectedTerm(); }} placeholder="Add term, name, or phrase..." /><button className="primary-button" type="button" onClick={onAddProtectedTerm}>Add</button></div><div className="term-cloud">{protectedTerms.map((term) => <button key={term} type="button" className="term-pill" onClick={() => onRemoveProtectedTerm(term)}>{term}<X size={13} /></button>)}</div></div></section>;
}

function SettingsCard({ icon, title, text, items, value, onChange }) {
  return <div className="settings-card"><div className="settings-heading">{icon}<div><h2>{title}</h2><p>{text}</p></div></div><div className="choice-list">{items.map((item) => <button key={item.value} type="button" className={value === item.value ? "choice-card active" : "choice-card"} onClick={() => onChange(item.value)}><strong>{item.label}</strong><span>{item.description}</span></button>)}</div></div>;
}

function EmptyCard({ icon, title, text }) {
  return <div className="empty-card">{icon}<h3>{title}</h3><p>{text}</p></div>;
}

function normalizeReviewResult(result, fallbackText) {
  const rawSuggestions = result?.suggestions ?? result?.changes ?? [];
  const correctedText = result?.correctedText ?? result?.corrected_text ?? fallbackText;
  const suggestions = rawSuggestions.map((item, index) => ({
    id: String(item.id ?? item.change_id ?? `change-${index + 1}`),
    type: item.type ?? "edit",
    label: item.label ?? labelForType(item.type ?? "edit"),
    original: item.original ?? item.original_text ?? item.before ?? "",
    replacement: item.replacement ?? item.suggested ?? item.suggested_text ?? item.after ?? "",
    reason: item.reason ?? item.explanation ?? "Suggested by Gemini.",
    confidence: item.confidence ?? null,
    status: "pending",
    kind: item.kind ?? "",
  })).filter((item) => item.original || item.replacement);

  if (!suggestions.length && correctedText && correctedText !== fallbackText) {
    suggestions.push({ id: "full-text", type: "rewrite", label: "Full text cleanup", original: fallbackText, replacement: correctedText, reason: "Gemini returned a cleaned version of the full text.", confidence: null, status: "pending", kind: "full-text" });
  }

  return { correctedText, suggestions };
}

function labelForType(type) {
  const labels = { punctuation: "Punctuation", spelling: "Spelling", grammar: "Grammar", paragraph: "Paragraphing", repeated_word: "Repeated word", spacing: "Spacing", religious_term: "Religious term", wording: "Wording", rewrite: "Rewrite", structure: "Structure", edit: "Suggested edit" };
  return labels[type] || "Suggested edit";
}

function plainTextToHtml(value) {
  const lines = String(value || "").split(/\r?\n/);
  return (lines.length ? lines : [""]).map((line) => `<p>${escapeHtml(line) || "<br>"}</p>`).join("");
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function replaceTextInHtml(htmlValue, original, replacement) {
  if (!original || typeof document === "undefined") return null;

  const template = document.createElement("template");
  template.innerHTML = htmlValue || "";
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);

  let node = walker.nextNode();
  while (node) {
    const index = node.nodeValue.indexOf(original);
    if (index >= 0) {
      node.nodeValue = `${node.nodeValue.slice(0, index)}${replacement}${node.nodeValue.slice(index + original.length)}`;
      return template.innerHTML;
    }

    node = walker.nextNode();
  }

  return null;
}

function safeFilename(value) {
  return value.trim().replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, "_").slice(0, 80) || "recording";
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function AppDialog({ dialog, onClose }) {
  const [value, setValue] = useState(dialog.defaultValue || "");
  const [loading, setLoading] = useState(false);

  async function handleConfirm() {
    if (dialog.type === "text" && !value.trim()) {
      return;
    }

    setLoading(true);

    try {
      if (dialog.type === "text") {
        await dialog.onConfirm(value);
      } else {
        await dialog.onConfirm();
      }

      onClose();
    } catch (error) {
      alert(error?.message || "Action failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="app-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-header">
          <h2>{dialog.title}</h2>
          <button className="dialog-close" type="button" onClick={onClose}>
            ×
          </button>
        </div>
        {dialog.message && <p className="dialog-message">{dialog.message}</p>}

        {dialog.type === "text" && (
          <input
            className="dialog-input"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                handleConfirm();
              }

              if (event.key === "Escape") {
                onClose();
              }
            }}
          />
        )}

        <div className="dialog-actions">
          <button className="ghost-button" type="button" onClick={onClose}>
            Cancel
          </button>

          <button
            className={dialog.tone === "danger" ? "danger-button" : "primary-button"}
            type="button"
            onClick={handleConfirm}
            disabled={loading || (dialog.type === "text" && !value.trim())}
          >
            {loading ? "Working..." : dialog.confirmLabel || "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}
