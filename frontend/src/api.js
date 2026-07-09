export const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";
export const WS_BASE = API_BASE.replace(/^http/, "ws");

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || response.statusText);
  }

  if (response.status === 204) return null;
  return response.json();
}

async function uploadRequest(path, formData) {
  const response = await fetch(`${API_BASE}${path}`, { method: "POST", body: formData });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || response.statusText);
  }
  return response.json();
}

export function getProjects() { return request("/api/projects"); }
export function createProject(name) { return request("/api/projects", { method: "POST", body: JSON.stringify({ name }) }); }
export function renameProject(projectId, name) { return request(`/api/projects/${projectId}`, { method: "PUT", body: JSON.stringify({ name }) }); }
export function deleteProject(projectId) { return request(`/api/projects/${projectId}`, { method: "DELETE" }); }

export function createChapter(projectId, title) { return request("/api/chapters", { method: "POST", body: JSON.stringify({ project_id: projectId, title }) }); }
export function getChapter(chapterId) { return request(`/api/chapters/${chapterId}`); }
export function updateChapter(chapterId, payload) { return request(`/api/chapters/${chapterId}`, { method: "PUT", body: JSON.stringify(payload) }); }
export function autosaveChapter(chapterId, payload) { return request(`/api/chapters/${chapterId}/autosave`, { method: "PATCH", body: JSON.stringify(payload) }); }
export function renameChapter(chapterId, title) { return request(`/api/chapters/${chapterId}/title`, { method: "PATCH", body: JSON.stringify({ title }) }); }
export function deleteChapter(chapterId) { return request(`/api/chapters/${chapterId}`, { method: "DELETE" }); }
export function getVersions(chapterId) { return request(`/api/chapters/${chapterId}/versions`); }
export function reorderProjectChapters(projectId, chapterIds) { return request(`/api/projects/${projectId}/chapters/reorder`, { method: "PATCH", body: JSON.stringify({ chapterIds }) }); }

export function processText(text, options = {}) {
  return request("/api/process-text", {
    method: "POST",
    body: JSON.stringify({
      text,
      editStrength: options.editStrength,
      writingMode: options.writingMode,
      protectedTerms: options.protectedTerms,
    }),
  });
}

export function processChapterText(chapterId, text, options = {}) {
  return request(`/api/chapters/${chapterId}/process-text`, {
    method: "POST",
    body: JSON.stringify({
      text,
      editStrength: options.editStrength,
      writingMode: options.writingMode,
      protectedTerms: options.protectedTerms,
    }),
  });
}

export function applyCorrections(chapterId, text, suggestions, approvedIds) {
  return request(`/api/chapters/${chapterId}/apply-corrections`, {
    method: "POST",
    body: JSON.stringify({ text, suggestions, approved_ids: approvedIds }),
  });
}

export function generateImage(prompt) {
  return request("/api/generate-image", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
}

export function warmTranscriber() { return request("/api/transcriber/warmup", { method: "POST", body: JSON.stringify({}) }); }

export function transcribeChapterAudio(chapterId, blob, { append = false, saveRecording = true, mode = "batch", engine = "gemini", filename = "recording.webm" } = {}) {
  const formData = new FormData();
  formData.append("file", blob, filename);
  const params = new URLSearchParams({ mode, engine, append: String(append), save_recording: String(saveRecording) });
  return uploadRequest(`/api/chapters/${chapterId}/transcribe?${params}`, formData);
}

export function saveChapterRecording(chapterId, blob, filename = "recording.webm") {
  const formData = new FormData();
  formData.append("file", blob, filename);
  return uploadRequest(`/api/chapters/${chapterId}/recording`, formData);
}

export const uploadChapterRecording = saveChapterRecording;

export async function downloadChapter(chapterId, format) {
  if (!chapterId) return;
  return downloadFile(`/api/chapters/${chapterId}/export.${format}`, `chapter.${format}`);
}

export async function downloadChapterAudio(chapterId) {
  if (!chapterId) return;
  return downloadFile(`/api/chapters/${chapterId}/export-audio`, "recording.webm");
}

export async function downloadChapterBundle(chapterId) {
  if (!chapterId) return;
  return downloadFile(`/api/chapters/${chapterId}/export-all.zip`, "chapter_export.zip");
}

export async function downloadProject(projectId, format) {
  if (!projectId) return;
  return downloadFile(`/api/projects/${projectId}/export.${format}`, `project.${format}`);
}

export async function downloadProjectBundle(projectId) {
  if (!projectId) return;
  return downloadFile(`/api/projects/${projectId}/export-all.zip`, "project_export.zip");
}

async function downloadFile(path, fallbackFilename) {
  const response = await fetch(`${API_BASE}${path}`);
  if (!response.ok) throw new Error(await response.text());

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filenameFromDisposition(response.headers.get("content-disposition"), fallbackFilename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function filenameFromDisposition(disposition, fallback) {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try { return decodeURIComponent(utf8Match[1]); } catch { return utf8Match[1]; }
  }
  const asciiMatch = disposition.match(/filename="([^"]+)"/i);
  return asciiMatch?.[1] || fallback;
}
