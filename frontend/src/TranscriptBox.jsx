import { FileText } from "lucide-react";

export function TranscriptBox({
  value,
  onChange,
  suggestions = [],
  selectedSuggestionId,
  onSelectSuggestion,
}) {
  const wordCount = countWords(value);
  const charCount = value.length;

  return (
    <section className="editor-card">
      <div className="editor-meta-row">
        <div className="editor-label">
          <FileText size={17} />
          <span>Transcript</span>
        </div>

        <div className="editor-stats">
          <span>{wordCount} words</span>
          <span>{charCount} chars</span>
        </div>
      </div>

      {suggestions.length > 0 && (
        <div className="suggestion-strip">
          <span>{suggestions.length} Gemini suggestions ready</span>
          {suggestions.slice(0, 5).map((suggestion) => (
            <button
              key={suggestion.id}
              type="button"
              className={
                selectedSuggestionId === suggestion.id
                  ? "suggestion-chip active"
                  : "suggestion-chip"
              }
              onClick={() => onSelectSuggestion?.(suggestion.id)}
            >
              {suggestion.label || "Edit"}
            </button>
          ))}
        </div>
      )}

      <textarea
        className="transcript-editor"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Start recording, or type your Amharic text here..."
        spellCheck={false}
      />
    </section>
  );
}

function countWords(value) {
  const cleaned = value.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}
