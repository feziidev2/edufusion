"use client";

import { useEffect, useRef } from "react";
import {
  Bold,
  Eraser,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Underline,
} from "lucide-react";
import styles from "./lms-courses-view.module.css";

/**
 * A small document editor for Text lessons.
 *
 * The lesson content is authored like a document — headings, emphasis and
 * lists — and stored as clean HTML. The toolbar acts on the browser's own
 * editing commands so the caret and the undo history stay intact.
 */

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
};

const COMMANDS: { key: string; label: string; icon: typeof Bold; command: string; argument?: string }[] = [
  { key: "bold", label: "Bold", icon: Bold, command: "bold" },
  { key: "italic", label: "Italic", icon: Italic, command: "italic" },
  { key: "underline", label: "Underline", icon: Underline, command: "underline" },
  { key: "heading", label: "Heading", icon: Heading2, command: "formatBlock", argument: "h3" },
  { key: "bullet", label: "Bulleted list", icon: List, command: "insertUnorderedList" },
  { key: "number", label: "Numbered list", icon: ListOrdered, command: "insertOrderedList" },
];

export default function LmsRichTextEditor({ value, onChange, placeholder }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const lastHtml = useRef("");

  // Sync the document into the editor only when the value changed outside it.
  useEffect(() => {
    if (!area.current) return;
    if (value === lastHtml.current) return;
    lastHtml.current = value;
    area.current.innerHTML = value || "";
  }, [value]);

  const run = (command: string, argument?: string) => {
    area.current?.focus();
    document.execCommand(command, false, argument);
    const html = area.current?.innerHTML ?? "";
    lastHtml.current = html;
    onChange(html);
  };

  const clear = () => {
    if (!area.current) return;
    area.current.innerHTML = "";
    lastHtml.current = "";
    onChange("");
    area.current.focus();
  };

  return (
    <div className={styles.editor}>
      <div className={styles.editorToolbar} role="toolbar" aria-label="Text formatting">
        {COMMANDS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              aria-label={item.label}
              className={styles.editorBtn}
              key={item.key}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(item.command, item.argument)}
              title={item.label}
              type="button"
            >
              <Icon size={14} />
            </button>
          );
        })}
        <span className={styles.editorDivider} />
        <button
          aria-label="Clear formatting"
          className={styles.editorBtn}
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
          title="Clear formatting"
          type="button"
        >
          <Eraser size={14} />
        </button>
        <span className={styles.editorHint}>Bold, italic, underline, heading and lists are stored with the lesson</span>
      </div>
      <div
        aria-label="Lesson content"
        className={styles.editorArea}
        contentEditable
        data-placeholder={placeholder ?? "Write the lesson like a document…"}
        onInput={(event) => {
          const html = (event.target as HTMLDivElement).innerHTML;
          lastHtml.current = html;
          onChange(html);
        }}
        ref={area}
        role="textbox"
        suppressContentEditableWarning
      />
    </div>
  );
}
