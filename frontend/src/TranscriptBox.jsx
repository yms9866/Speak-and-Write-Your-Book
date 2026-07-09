import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  FileText,
  Highlighter,
  Image,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListOrdered,
  Plus,
  Redo2,
  Sparkles,
  Strikethrough,
  Table,
  Trash2,
  Type,
  Underline,
  Undo2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { generateImage } from "./api";

const CUSTOM_BULLET_CLASSES = ["bullet-dash", "bullet-check", "bullet-diamond", "bullet-square"];
const CUSTOM_NUMBER_CLASSES = ["outline-numbered"];

const DEFAULT_ACTIVE_STATE = {
  bold: false,
  italic: false,
  underline: false,
  strikeThrough: false,
  justifyLeft: false,
  justifyCenter: false,
  justifyRight: false,
  justifyFull: false,
  insertUnorderedList: false,
  insertOrderedList: false,
};

export function TranscriptBox({
  value,
  htmlValue,
  onChange,
  suggestions = [],
  selectedSuggestionId,
  onSelectSuggestion,
}) {
  const editorRef = useRef(null);
  const imageInputRef = useRef(null);
  const savedRangeRef = useRef(null);
  const lastHtmlRef = useRef("");
  const selectedImageRef = useRef(null);
  const selectedTableRef = useRef(null);
  const selectedCellRef = useRef(null);
  const [activeState, setActiveState] = useState(DEFAULT_ACTIVE_STATE);
  const [tablePanelOpen, setTablePanelOpen] = useState(false);
  const [tableConfig, setTableConfig] = useState({ rows: 3, columns: 3, header: true });
  const [linkPanelOpen, setLinkPanelOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [selectedImage, setSelectedImage] = useState(null);
  const [selectedTable, setSelectedTable] = useState(null);
  const [generatingImage, setGeneratingImage] = useState(false);
  const wordCount = countWords(value);
  const charCount = value.length;
  const displayHtml = htmlValue || (value ? plainTextToHtml(value) : "");

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    const editorHasFocus = document.activeElement === editor || editor.contains(document.activeElement);
    if (!editorHasFocus && displayHtml !== lastHtmlRef.current) {
      editor.innerHTML = displayHtml;
      lastHtmlRef.current = displayHtml;
    }
  }, [displayHtml]);

  useEffect(() => {
    function handleSelectionChange() {
      updateActiveState();
      saveSelection();
    }

    document.addEventListener("selectionchange", handleSelectionChange);
    return () => document.removeEventListener("selectionchange", handleSelectionChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function saveSelection() {
    const editor = editorRef.current;
    const selection = window.getSelection();

    if (!editor || !selection?.rangeCount) return;
    if (!editor.contains(selection.anchorNode)) return;
    savedRangeRef.current = selection.getRangeAt(0).cloneRange();
  }

  function updateActiveState() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || !editor.contains(selection.anchorNode)) return;

    setActiveState({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      underline: document.queryCommandState("underline"),
      strikeThrough: document.queryCommandState("strikeThrough"),
      justifyLeft: document.queryCommandState("justifyLeft"),
      justifyCenter: document.queryCommandState("justifyCenter"),
      justifyRight: document.queryCommandState("justifyRight"),
      justifyFull: document.queryCommandState("justifyFull"),
      insertUnorderedList: document.queryCommandState("insertUnorderedList"),
      insertOrderedList: document.queryCommandState("insertOrderedList"),
    });
  }

  function restoreSelection(collapseToEnd = false) {
    const editor = editorRef.current;
    const selection = window.getSelection();

    editor?.focus();
    if (!selection || !savedRangeRef.current) return;

    const range = savedRangeRef.current.cloneRange();
    if (collapseToEnd) range.collapse(false);

    selection.removeAllRanges();
    selection.addRange(range);
  }

  function emitChange() {
    const editor = editorRef.current;
    if (!editor) return;

    const selectedImage = selectedImageRef.current;
    const selectedTableElement = selectedTableRef.current;
    const selectedCellElement = selectedCellRef.current;
    selectedImage?.classList.remove("selected-editor-image");
    selectedTableElement?.classList.remove("selected-editor-table");
    selectedCellElement?.classList.remove("selected-editor-cell");
    const html = editor.innerHTML;
    selectedImage?.classList.add("selected-editor-image");
    selectedTableElement?.classList.add("selected-editor-table");
    selectedCellElement?.classList.add("selected-editor-cell");
    const text = editor.innerText.replace(/\u00a0/g, " ");
    lastHtmlRef.current = html;
    onChange(text, html);
    saveSelection();
    updateActiveState();
  }

  function runCommand(command, commandValue = null) {
    restoreSelection();
    document.execCommand("styleWithCSS", false, true);
    document.execCommand(command, false, commandValue);
    emitChange();
    setTablePanelOpen(false);
  }

  function getSelectedEditorText() {
    const editor = editorRef.current;
    const selection = window.getSelection();

    if (editor && selection?.rangeCount && editor.contains(selection.anchorNode)) {
      return selection.toString().trim();
    }

    return savedRangeRef.current?.toString().trim() || "";
  }

  function getActiveListElement(kind = null) {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || !editor.contains(selection.anchorNode)) return null;

    let node = selection.anchorNode;
    if (node?.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!(node instanceof Element)) return null;

    const list = node.closest("ul, ol");
    if (!list || !editor.contains(list)) return null;
    if (kind && list.tagName.toLowerCase() !== kind) return null;
    return list;
  }

  function clearListClasses(list) {
    CUSTOM_BULLET_CLASSES.forEach((className) => list.classList.remove(className));
    CUSTOM_NUMBER_CLASSES.forEach((className) => list.classList.remove(className));
  }

  function applyListStyle(kind, style) {
    restoreSelection();
    const command = kind === "ul" ? "insertUnorderedList" : "insertOrderedList";
    let list = getActiveListElement(kind);

    if (!list) {
      document.execCommand(command, false, null);
      list = getActiveListElement(kind);
    }

    if (!list) {
      emitChange();
      return;
    }

    clearListClasses(list);
    list.style.listStyleType = "";

    if (kind === "ul") {
      if (CUSTOM_BULLET_CLASSES.includes(style)) {
        list.classList.add(style);
      } else {
        list.style.listStyleType = style;
      }
    } else if (style === "outline-numbered") {
      list.classList.add("outline-numbered");
      list.style.listStyleType = "none";
    } else {
      list.style.listStyleType = style;
    }

    emitChange();
  }

  async function handleGenerateImageFromSelection() {
    const prompt = getSelectedEditorText();
    if (!prompt) {
      window.alert("Select text in the editor first, then click Generate image.");
      return;
    }

    setGeneratingImage(true);
    try {
      const result = await generateImage(prompt);
      const imageData = result?.data || result?.imageData;
      const mimeType = result?.mimeType || result?.mime_type || "image/png";

      if (!imageData) {
        throw new Error("Gemini did not return an image.");
      }

      restoreSelection(true);
      document.execCommand(
        "insertHTML",
        false,
        `<figure class="generated-image-block"><img src="data:${escapeAttribute(mimeType)};base64,${escapeAttribute(imageData)}" alt="${escapeAttribute(prompt.slice(0, 120))}" style="width: 65%; max-width: 100%; height: auto;" /><figcaption>${escapeHtml(prompt.slice(0, 180))}</figcaption></figure><p><br></p>`,
      );
      emitChange();
    } catch (error) {
      window.alert(error?.message || "Gemini image generation failed.");
    } finally {
      setGeneratingImage(false);
    }
  }

  function insertTable() {
    const rows = clampNumber(tableConfig.rows, 1, 20);
    const columns = clampNumber(tableConfig.columns, 1, 12);
    if (!rows || !columns) return;

    const header = tableConfig.header
      ? `<thead><tr>${Array.from({ length: columns }, (_, index) => `<th>Header ${index + 1}</th>`).join("")}</tr></thead>`
      : "";
    const bodyRows = Array.from({ length: rows }, () => (
      `<tr>${Array.from({ length: columns }, () => "<td><br></td>").join("")}</tr>`
    )).join("");
    runCommand("insertHTML", `<table style="width: 100%;"><colgroup>${Array.from({ length: columns }, () => "<col>").join("")}</colgroup>${header}<tbody>${bodyRows}</tbody></table><p><br></p>`);
    setTablePanelOpen(false);
  }

  function insertLink() {
    if (!linkUrl?.trim()) return;
    runCommand("createLink", linkUrl.trim());
    setLinkPanelOpen(false);
    setLinkUrl("https://");
  }

  function handleImageFileChange(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.addEventListener("load", () => {
      restoreSelection();
      document.execCommand(
        "insertHTML",
        false,
        `<img src="${escapeAttribute(reader.result)}" alt="${escapeAttribute(file.name || "Inserted image")}" style="width: 65%; max-width: 100%; height: auto;" />`,
      );
      emitChange();
    });
    reader.readAsDataURL(file);
  }

  function handleEditorClick(event) {
    const image = event.target instanceof HTMLImageElement ? event.target : null;
    if (image) {
      clearTableSelection();
      selectImage(image);
      return;
    }

    const target = event.target instanceof HTMLElement ? event.target : null;
    const cell = target?.closest("td, th");
    const table = cell?.closest("table");
    if (table && editorRef.current?.contains(table)) {
      clearImageSelection();
      selectTable(table, cell);
      return;
    }

    clearImageSelection();
    clearTableSelection();
    saveSelection();
  }

  function selectImage(image) {
    if (selectedImageRef.current && selectedImageRef.current !== image) {
      selectedImageRef.current.classList.remove("selected-editor-image");
    }

    selectedImageRef.current = image;
    image.classList.add("selected-editor-image");
    const width = parseInt(image.style.width || "65", 10) || Math.round((image.clientWidth / image.parentElement.clientWidth) * 100) || 65;
    const align = image.dataset.align || (
      image.style.marginLeft === "auto" && image.style.marginRight === "auto" ? "center" : "left"
    );
    setSelectedImage({
      width: Math.min(100, Math.max(10, width)),
      alt: image.getAttribute("alt") || "",
      align,
    });
  }

  function clearImageSelection() {
    selectedImageRef.current?.classList.remove("selected-editor-image");
    selectedImageRef.current = null;
    setSelectedImage(null);
  }

  function updateSelectedImage(updates) {
    const image = selectedImageRef.current;
    if (!image) return;

    const next = { ...selectedImage, ...updates };
    if (updates.width != null) {
      const width = clampNumber(updates.width, 10, 100);
      image.style.width = `${width}%`;
      image.style.maxWidth = "100%";
      image.style.height = "auto";
      next.width = width;
    }

    if (updates.alt != null) {
      image.setAttribute("alt", updates.alt);
    }

    if (updates.align) {
      image.dataset.align = updates.align;
      image.style.marginLeft = updates.align === "right" || updates.align === "center" ? "auto" : "0";
      image.style.marginRight = updates.align === "left" || updates.align === "center" ? "auto" : "0";
    }

    setSelectedImage(next);
    emitChange();
  }

  function removeSelectedImage() {
    selectedImageRef.current?.remove();
    clearImageSelection();
    emitChange();
  }

  function selectTable(table, cell = null) {
    if (selectedTableRef.current && selectedTableRef.current !== table) {
      selectedTableRef.current.classList.remove("selected-editor-table");
    }

    if (selectedCellRef.current && selectedCellRef.current !== cell) {
      selectedCellRef.current.classList.remove("selected-editor-cell");
    }

    selectedTableRef.current = table;
    selectedCellRef.current = cell;
    table.classList.add("selected-editor-table");
    cell?.classList.add("selected-editor-cell");
    setSelectedTable(readTableState(table, cell));
  }

  function clearTableSelection() {
    selectedTableRef.current?.classList.remove("selected-editor-table");
    selectedCellRef.current?.classList.remove("selected-editor-cell");
    selectedTableRef.current = null;
    selectedCellRef.current = null;
    setSelectedTable(null);
  }

  function refreshSelectedTable(nextCell = selectedCellRef.current) {
    const table = selectedTableRef.current;
    if (!table) return;
    selectTable(table, nextCell);
  }

  function updateSelectedTable(updates) {
    const table = selectedTableRef.current;
    const cell = selectedCellRef.current;
    if (!table) return;

    if (updates.tableWidth != null) {
      table.style.width = `${clampNumber(updates.tableWidth, 30, 100)}%`;
    }

    if (updates.rowHeight != null && cell?.parentElement) {
      const rowHeight = clampNumber(updates.rowHeight, 24, 180);
      cell.parentElement.style.height = `${rowHeight}px`;
      Array.from(cell.parentElement.cells).forEach((rowCell) => {
        rowCell.style.height = `${rowHeight}px`;
      });
    }

    if (updates.columnWidth != null && cell) {
      ensureColGroup(table);
      const columnWidth = clampNumber(updates.columnWidth, 5, 100);
      const columnIndex = cell.cellIndex;
      const col = table.querySelectorAll("col")[columnIndex];
      if (col) col.style.width = `${columnWidth}%`;
      Array.from(table.rows).forEach((row) => {
        const rowCell = row.cells[columnIndex];
        if (rowCell) rowCell.style.width = `${columnWidth}%`;
      });
    }

    setSelectedTable((current) => ({ ...current, ...updates }));
    refreshSelectedTable(cell);
    emitChange();
  }

  function addTableRow(position) {
    const table = selectedTableRef.current;
    const cell = selectedCellRef.current;
    if (!table) return;

    const columnCount = getTableColumnCount(table);
    const tbody = table.tBodies[0] || table.createTBody();
    const selectedRow = cell?.parentElement;
    const referenceRow = selectedRow?.parentElement === tbody ? selectedRow : tbody.rows[0] || null;
    const insertIndex = referenceRow
      ? referenceRow.sectionRowIndex + (position === "after" ? 1 : 0)
      : 0;
    const row = tbody.insertRow(Math.max(0, insertIndex));
    Array.from({ length: columnCount }).forEach(() => {
      row.insertCell().innerHTML = "<br>";
    });
    refreshSelectedTable(row.cells[0]);
    emitChange();
  }

  function removeTableRow() {
    const table = selectedTableRef.current;
    const cell = selectedCellRef.current;
    const row = cell?.parentElement;
    if (!table || !row || table.rows.length <= 1) return;

    const nextRow = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    refreshSelectedTable(nextRow?.cells?.[0] || table.rows[0]?.cells?.[0] || null);
    emitChange();
  }

  function addTableColumn(position) {
    const table = selectedTableRef.current;
    const cell = selectedCellRef.current;
    if (!table) return;

    const columnIndex = cell ? cell.cellIndex + (position === "right" ? 1 : 0) : getTableColumnCount(table);
    ensureColGroup(table);
    const colGroup = table.querySelector("colgroup");
    const newCol = document.createElement("col");
    colGroup.insertBefore(newCol, colGroup.children[columnIndex] || null);

    Array.from(table.rows).forEach((row, rowIndex) => {
      const newCell = row.parentElement?.tagName === "THEAD"
        ? document.createElement("th")
        : document.createElement("td");
      newCell.innerHTML = row.parentElement?.tagName === "THEAD" ? `Header ${columnIndex + 1}` : "<br>";
      row.insertBefore(newCell, row.cells[columnIndex] || null);
      if (rowIndex === 0 && !cell) selectedCellRef.current = newCell;
    });

    const selectedRow = cell?.parentElement || table.rows[0];
    refreshSelectedTable(selectedRow?.cells[columnIndex] || null);
    emitChange();
  }

  function removeTableColumn() {
    const table = selectedTableRef.current;
    const cell = selectedCellRef.current;
    if (!table || !cell || getTableColumnCount(table) <= 1) return;

    const columnIndex = cell.cellIndex;
    Array.from(table.rows).forEach((row) => {
      if (row.cells[columnIndex]) row.deleteCell(columnIndex);
    });
    const col = table.querySelectorAll("col")[columnIndex];
    col?.remove();
    const nextColumnIndex = Math.min(columnIndex, getTableColumnCount(table) - 1);
    refreshSelectedTable(table.rows[0]?.cells[nextColumnIndex] || null);
    emitChange();
  }

  function removeSelectedTable() {
    selectedTableRef.current?.remove();
    clearTableSelection();
    emitChange();
  }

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

      <div className="rich-editor-toolbar" aria-label="Text formatting toolbar">
        <select className="rich-select" aria-label="Paragraph style" defaultValue="p" onChange={(event) => runCommand("formatBlock", event.target.value)}>
          <option value="p">Normal</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="blockquote">Quote</option>
        </select>
        <select className="rich-select" aria-label="Font family" defaultValue="inherit" onChange={(event) => runCommand("fontName", event.target.value)}>
          <option value="inherit">Font</option>
          <option value="Noto Sans Ethiopic">Noto Sans Ethiopic</option>
          <option value="Nyala">Nyala</option>
          <option value="Abyssinica SIL">Abyssinica SIL</option>
          <option value="Georgia">Georgia</option>
          <option value="Arial">Arial</option>
        </select>
        <select className="rich-select small" aria-label="Font size" defaultValue="3" onChange={(event) => runCommand("fontSize", event.target.value)}>
          <option value="2">Small</option>
          <option value="3">Normal</option>
          <option value="4">Large</option>
          <option value="5">XL</option>
          <option value="6">XXL</option>
        </select>

        <span className="toolbar-divider" />
        <RichButton title="Bold" icon={<Bold size={16} />} active={activeState.bold} onClick={() => runCommand("bold")} />
        <RichButton title="Italic" icon={<Italic size={16} />} active={activeState.italic} onClick={() => runCommand("italic")} />
        <RichButton title="Underline" icon={<Underline size={16} />} active={activeState.underline} onClick={() => runCommand("underline")} />
        <RichButton title="Strikethrough" icon={<Strikethrough size={16} />} active={activeState.strikeThrough} onClick={() => runCommand("strikeThrough")} />
        <ColorTool title="Text color" icon={<Type size={16} />} onChange={(color) => runCommand("foreColor", color)} />
        <ColorTool title="Highlight color" icon={<Highlighter size={16} />} onChange={(color) => runCommand("hiliteColor", color)} />

        <span className="toolbar-divider" />
        <RichButton title="Align left" icon={<AlignLeft size={16} />} active={activeState.justifyLeft} onClick={() => runCommand("justifyLeft")} />
        <RichButton title="Align center" icon={<AlignCenter size={16} />} active={activeState.justifyCenter} onClick={() => runCommand("justifyCenter")} />
        <RichButton title="Align right" icon={<AlignRight size={16} />} active={activeState.justifyRight} onClick={() => runCommand("justifyRight")} />
        <RichButton title="Justify" icon={<AlignJustify size={16} />} active={activeState.justifyFull} onClick={() => runCommand("justifyFull")} />
        <RichButton title="Bulleted list" icon={<List size={16} />} active={activeState.insertUnorderedList} onClick={() => runCommand("insertUnorderedList")} />
        <RichButton title="Numbered list" icon={<ListOrdered size={16} />} active={activeState.insertOrderedList} onClick={() => runCommand("insertOrderedList")} />
        <select className="rich-select list-style-select" aria-label="Bullet style" defaultValue="disc" onMouseDown={saveSelection} onChange={(event) => applyListStyle("ul", event.target.value)}>
          <option value="disc">• Bullet</option>
          <option value="circle">○ Circle</option>
          <option value="square">■ Square</option>
          <option value="bullet-dash">- Dash</option>
          <option value="bullet-check">✓ Check</option>
          <option value="bullet-diamond">◆ Diamond</option>
          <option value="bullet-square">▪ Small square</option>
        </select>
        <select className="rich-select list-style-select" aria-label="Number style" defaultValue="decimal" onMouseDown={saveSelection} onChange={(event) => applyListStyle("ol", event.target.value)}>
          <option value="decimal">1. 2. 3.</option>
          <option value="outline-numbered">1.1 Outline</option>
          <option value="lower-alpha">a. b. c.</option>
          <option value="upper-alpha">A. B. C.</option>
          <option value="lower-roman">i. ii. iii.</option>
          <option value="upper-roman">I. II. III.</option>
        </select>
        <RichButton title="Decrease indent" icon={<IndentDecrease size={16} />} onClick={() => runCommand("outdent")} />
        <RichButton title="Increase indent" icon={<IndentIncrease size={16} />} onClick={() => runCommand("indent")} />

        <span className="toolbar-divider" />
        <div className="rich-popover-anchor">
          <RichButton title="Insert link" icon={<Link size={16} />} active={linkPanelOpen} onClick={() => { setLinkPanelOpen((open) => !open); setTablePanelOpen(false); }} />
          {linkPanelOpen && (
            <div className="rich-popover compact-popover">
              <strong>Insert link</strong>
              <input className="mini-field" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} />
              <button className="primary-button compact" type="button" onClick={insertLink}>Apply</button>
            </div>
          )}
        </div>
        <div className="rich-popover-anchor">
          <RichButton title="Insert table" icon={<Table size={16} />} active={tablePanelOpen} onClick={() => { setTablePanelOpen((open) => !open); setLinkPanelOpen(false); }} />
          {tablePanelOpen && (
            <div className="rich-popover table-popover">
              <strong>Insert table</strong>
              <div className="table-size-grid">
                <label>Rows<input type="number" min="1" max="20" value={tableConfig.rows} onChange={(event) => setTableConfig((config) => ({ ...config, rows: event.target.value }))} /></label>
                <label>Columns<input type="number" min="1" max="12" value={tableConfig.columns} onChange={(event) => setTableConfig((config) => ({ ...config, columns: event.target.value }))} /></label>
              </div>
              <label className="table-checkbox"><input type="checkbox" checked={tableConfig.header} onChange={(event) => setTableConfig((config) => ({ ...config, header: event.target.checked }))} />Header row</label>
              <TablePreview rows={tableConfig.rows} columns={tableConfig.columns} />
              <button className="primary-button compact" type="button" onClick={insertTable}>Insert table</button>
            </div>
          )}
        </div>
        <RichButton title="Insert image" icon={<Image size={16} />} onClick={() => imageInputRef.current?.click()} />
        <button
          className="generate-image-button"
          type="button"
          title="Generate image from selected text"
          onMouseDown={(event) => {
            event.preventDefault();
            saveSelection();
          }}
          onClick={handleGenerateImageFromSelection}
          disabled={generatingImage}
        >
          <Sparkles size={15} />
          <span>{generatingImage ? "Generating..." : "Generate image"}</span>
        </button>
        <RichButton title="Remove formatting" icon={<Eraser size={16} />} onClick={() => runCommand("removeFormat")} />
        <RichButton title="Undo edit" icon={<Undo2 size={16} />} onClick={() => runCommand("undo")} />
        <RichButton title="Redo edit" icon={<Redo2 size={16} />} onClick={() => runCommand("redo")} />
      </div>

      <input ref={imageInputRef} className="hidden-file-input" type="file" accept="image/*" onChange={handleImageFileChange} />

      {selectedImage && (
        <div className="image-inspector">
          <strong>Image</strong>
          <label className="image-width-control">Width
            <input type="range" min="10" max="100" value={selectedImage.width} onChange={(event) => updateSelectedImage({ width: event.target.value })} />
            <span>{selectedImage.width}%</span>
          </label>
          <input className="mini-field image-alt-field" value={selectedImage.alt} placeholder="Alt text" onChange={(event) => updateSelectedImage({ alt: event.target.value })} />
          <div className="image-align-group">
            <button className={selectedImage.align === "left" ? "rich-tool-button active" : "rich-tool-button"} type="button" onClick={() => updateSelectedImage({ align: "left" })}><AlignLeft size={15} /></button>
            <button className={selectedImage.align === "center" ? "rich-tool-button active" : "rich-tool-button"} type="button" onClick={() => updateSelectedImage({ align: "center" })}><AlignCenter size={15} /></button>
            <button className={selectedImage.align === "right" ? "rich-tool-button active" : "rich-tool-button"} type="button" onClick={() => updateSelectedImage({ align: "right" })}><AlignRight size={15} /></button>
          </div>
          <button className="ghost-button compact" type="button" onClick={removeSelectedImage}>Remove</button>
        </div>
      )}

      {selectedTable && (
        <div className="table-inspector">
          <strong>Table</strong>
          <span className="inspector-count">{selectedTable.rows} rows × {selectedTable.columns} columns</span>
          <div className="table-action-group">
            <button className="ghost-button compact" type="button" onClick={() => addTableRow("before")}><Plus size={14} />Row above</button>
            <button className="ghost-button compact" type="button" onClick={() => addTableRow("after")}><Plus size={14} />Row below</button>
            <button className="ghost-button compact" type="button" onClick={removeTableRow}><Trash2 size={14} />Row</button>
          </div>
          <div className="table-action-group">
            <button className="ghost-button compact" type="button" onClick={() => addTableColumn("left")}><Plus size={14} />Column left</button>
            <button className="ghost-button compact" type="button" onClick={() => addTableColumn("right")}><Plus size={14} />Column right</button>
            <button className="ghost-button compact" type="button" onClick={removeTableColumn}><Trash2 size={14} />Column</button>
          </div>
          <label className="table-range-control">Table width
            <input type="range" min="30" max="100" value={selectedTable.tableWidth} onChange={(event) => updateSelectedTable({ tableWidth: event.target.value })} />
            <span>{selectedTable.tableWidth}%</span>
          </label>
          <label className="table-range-control">Column width
            <input type="range" min="5" max="100" value={selectedTable.columnWidth} onChange={(event) => updateSelectedTable({ columnWidth: event.target.value })} />
            <span>{selectedTable.columnWidth}%</span>
          </label>
          <label className="table-range-control">Row height
            <input type="range" min="24" max="180" value={selectedTable.rowHeight} onChange={(event) => updateSelectedTable({ rowHeight: event.target.value })} />
            <span>{selectedTable.rowHeight}px</span>
          </label>
          <button className="ghost-button compact" type="button" onClick={removeSelectedTable}><Trash2 size={14} />Remove table</button>
        </div>
      )}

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

      <div
        ref={editorRef}
        className="transcript-editor rich-editor-surface"
        contentEditable
        data-placeholder="Start recording, or type your Amharic text here..."
        spellCheck={false}
        suppressContentEditableWarning
        onInput={emitChange}
        onBlur={emitChange}
        onFocus={saveSelection}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        onClick={handleEditorClick}
        onPaste={(event) => {
          event.preventDefault();
          runCommand("insertText", event.clipboardData.getData("text/plain"));
        }}
      />
    </section>
  );
}

function RichButton({ title, icon, active = false, onClick }) {
  return (
    <button
      className={active ? "rich-tool-button active" : "rich-tool-button"}
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  );
}

function TablePreview({ rows, columns }) {
  const rowCount = clampNumber(rows, 1, 8) || 3;
  const columnCount = clampNumber(columns, 1, 8) || 3;

  return (
    <div
      className="table-preview-grid"
      style={{
        gridTemplateColumns: `repeat(${columnCount}, 1fr)`,
      }}
      aria-hidden="true"
    >
      {Array.from({ length: rowCount * columnCount }, (_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

function readTableState(table, cell) {
  const tableWidth = clampNumber(parseInt(table.style.width || "100", 10), 30, 100) || 100;
  const columns = getTableColumnCount(table);
  const row = cell?.parentElement;
  const rowHeight = clampNumber(parseInt(row?.style.height || cell?.style.height || "42", 10), 24, 180) || 42;
  let columnWidth = columns ? Math.round(100 / columns) : 25;

  if (cell) {
    const col = table.querySelectorAll("col")[cell.cellIndex];
    columnWidth = clampNumber(parseInt(col?.style.width || cell.style.width || `${columnWidth}`, 10), 5, 100) || columnWidth;
  }

  return {
    rows: table.rows.length,
    columns,
    tableWidth,
    columnWidth,
    rowHeight,
  };
}

function getTableColumnCount(table) {
  return Math.max(0, ...Array.from(table.rows).map((row) => row.cells.length));
}

function ensureColGroup(table) {
  const columnCount = getTableColumnCount(table);
  let colGroup = table.querySelector("colgroup");

  if (!colGroup) {
    colGroup = document.createElement("colgroup");
    table.insertBefore(colGroup, table.firstChild);
  }

  while (colGroup.children.length < columnCount) {
    colGroup.appendChild(document.createElement("col"));
  }

  while (colGroup.children.length > columnCount) {
    colGroup.lastElementChild?.remove();
  }

  return colGroup;
}

function ColorTool({ title, icon, onChange }) {
  return (
    <label className="rich-color-tool" title={title} aria-label={title}>
      {icon}
      <input type="color" defaultValue="#16211e" onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function countWords(value) {
  const cleaned = value.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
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

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function clampNumber(value, min, max) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return null;
  return Math.min(max, Math.max(min, number));
}
