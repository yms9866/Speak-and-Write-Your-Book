import { FileText } from "lucide-react";

export function TranscriptBox({
  value,
  onChange,
  suggestions = [],
  selectedSuggestionId,
  onSelectSuggestion,
}) {
  const wordCount = value.trim() ? value.trim().split(/\s+/).length : 0;
  const charCount = value.length;
  const pendingSuggestions = suggestions.filter((suggestion) => suggestion.status !== "rejected");

  return (
    <section className="editor-panel">
      <div className="editor-toolbar">
        <div className="panel-heading">
          <FileText size={17} />
          <h2>Transcript</h2>
        </div>
        <div className="text-stats">
          <span>{wordCount} words</span>
          <span>{charCount} chars</span>
          {pendingSuggestions.length > 0 ? (
            <span>{pendingSuggestions.length} flagged changes</span>
          ) : null}
        </div>
      </div>

      {pendingSuggestions.length > 0 ? (
        <div className="review-preview" lang="am">
          <div className="review-preview-label">AI change flags</div>
          <HighlightedText
            text={value}
            suggestions={pendingSuggestions}
            selectedSuggestionId={selectedSuggestionId}
            onSelectSuggestion={onSelectSuggestion}
          />
        </div>
      ) : null}

      <textarea
        className="transcript-area"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck="false"
        lang="am"
        dir="ltr"
        placeholder="የአማርኛ ጽሑፍዎ እዚህ ይታያል..."
      />
    </section>
  );
}

function HighlightedText({
  text,
  suggestions,
  selectedSuggestionId,
  onSelectSuggestion,
}) {
  if (!text) {
    return <p className="preview-placeholder">No text yet.</p>;
  }

  const matches = [];

  suggestions.forEach((suggestion, index) => {
    if (!suggestion.original) {
      return;
    }

    const start = text.indexOf(suggestion.original);

    if (start === -1) {
      return;
    }

    matches.push({
      start,
      end: start + suggestion.original.length,
      suggestion,
      number: index + 1,
    });
  });

  matches.sort((a, b) => a.start - b.start);

  const nonOverlapping = [];
  let lastEnd = -1;

  for (const match of matches) {
    if (match.start >= lastEnd) {
      nonOverlapping.push(match);
      lastEnd = match.end;
    }
  }

  if (!nonOverlapping.length) {
    return <p className="preview-text">{text}</p>;
  }

  const parts = [];
  let cursor = 0;

  nonOverlapping.forEach((match) => {
    if (match.start > cursor) {
      parts.push({
        type: "text",
        text: text.slice(cursor, match.start),
      });
    }

    parts.push({
      type: "change",
      text: text.slice(match.start, match.end),
      match,
    });

    cursor = match.end;
  });

  if (cursor < text.length) {
    parts.push({
      type: "text",
      text: text.slice(cursor),
    });
  }

  return (
    <p className="preview-text">
      {parts.map((part, index) => {
        if (part.type === "text") {
          return <span key={index}>{part.text}</span>;
        }

        const isSelected = part.match.suggestion.id === selectedSuggestionId;

        return (
          <button
            key={index}
            className={isSelected ? "change-highlight selected" : "change-highlight"}
            onClick={() => onSelectSuggestion?.(part.match.suggestion.id)}
            title={part.match.suggestion.reason}
            type="button"
          >
            <span>{part.text}</span>
            <sup>{part.match.number}</sup>
          </button>
        );
      })}
    </p>
  );
}
