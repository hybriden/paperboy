import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useState } from "react";
import { DRAG_MIME } from "@paperboycms/preview/protocol";
import { type AiTask, api } from "../../lib/api.js";
import { isCaretEventFor, type PbCaret, takeCaret } from "../../lib/caret.js";
import { parseDragPayload } from "../../lib/drag-payload.js";
import { errorMessage, isRecord, isString } from "../../lib/narrow.js";
import { AI_OFF_HINT, useAiEnabled } from "../../lib/useAiStatus.js";
import { Icon } from "../../lib/icons.js";
import { MediaPicker } from "../MediaLibrary.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu.js";
import { useToast } from "../ui/toast.js";

const EMPTY = { type: "doc", content: [{ type: "paragraph" }] };

function docOf(value: unknown): Record<string, unknown> {
  return isRecord(value) && "type" in value ? value : EMPTY;
}

const AssetImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      "data-document-id": { default: null },
      width: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const m = /^(\d+(?:\.\d+)?)%$/.exec((el.style?.width || el.getAttribute("width") || "").trim());
          return m ? Math.round(Number(m[1])) : null;
        },
        renderHTML: (attrs: { width?: number | null }) => (attrs.width ? { style: `width: ${attrs.width}%` } : {}),
      },
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = document.createElement("div");
      dom.className = "pb-rt-img";
      const img = document.createElement("img");
      const handle = document.createElement("span");
      handle.className = "pb-rt-img-handle";
      handle.title = "Drag to resize";
      dom.append(img, handle);

      const apply = () => {
        img.src = String(current.attrs.src ?? "");
        img.alt = String(current.attrs.alt ?? "");
        dom.style.width = current.attrs.width ? `${current.attrs.width}%` : "";
      };
      apply();

      handle.addEventListener("pointerdown", (e: PointerEvent) => {
        if (!editor.isEditable) return;
        e.preventDefault();
        e.stopPropagation();
        const column = (dom.parentElement ?? editor.view.dom).getBoundingClientRect().width;
        const startX = e.clientX;
        const startWidth = dom.getBoundingClientRect().width;
        let pct: number | null = null;
        const move = (ev: PointerEvent) => {
          const next = Math.round(((startWidth + (ev.clientX - startX)) / column) * 100);
          pct = Math.min(100, Math.max(15, next));
          dom.style.width = `${pct}%`;
        };
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          const pos = typeof getPos === "function" ? getPos() : undefined;
          if (pct !== null && typeof pos === "number") {
            editor.view.dispatch(editor.view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, width: pct }));
          }
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      });

      return {
        dom,
        update(n) {
          if (n.type !== current.type) return false;
          current = n;
          apply();
          return true;
        },
        selectNode() {
          dom.classList.add("pb-rt-img-selected");
        },
        deselectNode() {
          dom.classList.remove("pb-rt-img-selected");
        },
        ignoreMutation: () => true,
      };
    };
  },
});

// Why: Defined inside the editor, the button got a new identity mid-click, was remounted, and its onClick never fired.
function Btn({
  on,
  active,
  label,
  children,
}: {
  on: () => void;
  active?: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={on}
      className={`grid h-7 w-7 place-items-center rounded ${active ? "bg-accent/15 text-accent-700" : "text-muted hover:bg-line/60 hover:text-fg"}`}
    >
      {children}
    </button>
  );
}

function AiMenu({ editor, hasSelection }: { editor: Editor; hasSelection: boolean }) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const aiEnabled = useAiEnabled();

  async function run(task: AiTask, label: string) {
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, "\n").trim();
    if (!text) return;
    setPending(true);
    try {
      const r = await api.aiAssist(task, text);
      if (task === "write") {
        const paragraphs = r.result
          .split(/\n{2,}/)
          .map((p) => p.replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] }));
        if (paragraphs.length) editor.chain().focus().insertContentAt(to, paragraphs).run();
      } else {
        editor.chain().focus().insertContentAt({ from, to }, r.result).run();
      }
      if (r.provider === "fallback") toast.success(`${label} (basic mode)`, AI_OFF_HINT);
    } catch (e) {
      toast.error(`${label} failed`, errorMessage(e));
    } finally {
      setPending(false);
    }
  }

  if (!aiEnabled) return null;
  return (
    <Menu>
      <MenuTrigger
        className={`flex h-7 items-center gap-1 rounded px-1.5 text-xs ${pending ? "text-accent-700" : "text-muted hover:bg-line/60 hover:text-fg"} disabled:opacity-50`}
        aria-label="Writing assistant (selection)"
        disabled={pending || !hasSelection}
        title={hasSelection ? "Writing assistant — works on the selection" : "Select some text first"}
        onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
      >
        {pending ? "Working…" : "Writing assistant"}
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => void run("improve", "Improve writing")}>Improve writing</MenuItem>
        <MenuItem onSelect={() => void run("summarize", "Summarize")}>Summarize selection</MenuItem>
        <MenuItem onSelect={() => void run("write", "Write about this")}>Write about this</MenuItem>
      </MenuContent>
    </Menu>
  );
}

export default function RichTextEditor({
  id,
  label,
  value,
  onChange,
  disabled = false,
}: {
  id: string;
  label: string;
  value: unknown;
  onChange: (doc: unknown) => void;
  disabled?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const toast = useToast();
  const editor = useEditor({
    extensions: [
      // Why: StarterKit bundles its own Link, which would register twice alongside the configured one.
      StarterKit.configure({ heading: { levels: [2, 3] }, link: false }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener" } }),
      AssetImage.configure({ allowBase64: false }),
    ],
    editable: !disabled,
    content: docOf(value),
    onUpdate: ({ editor }) => onChange(editor.getJSON()),
    editorProps: {
      attributes: {
        id,
        // Why: A label cannot name a div, and TipTap before 3.31 sets no role, so both are set here.
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        class:
          "prose-paperboy min-h-[120px] rounded-b-(--radius) border border-t-0 border-line bg-panel px-3 py-2.5 text-sm text-fg outline-hidden focus:border-accent",
      },
      handleDrop: (view, event) => {
        const insertAt = (pos: number, src: string, alt: string, documentId: string | null) => {
          const imageNode = view.state.schema.nodes.image;
          if (!imageNode) return;
          view.dispatch(
            view.state.tr.insert(
              pos,
              imageNode.create({ src, alt, "data-document-id": documentId, width: 100 }),
            ),
          );
        };
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.to;

        // Why: A native image drag also carries the image as a file, so checking files first would upload a duplicate of the asset.
        const raw = event.dataTransfer?.getData(DRAG_MIME);
        if (raw) {
          const p = parseDragPayload(raw);
          if (p?.kind !== "media" || !p.url) return false;
          event.preventDefault();
          event.stopPropagation();
          insertAt(pos, p.url, p.alt ?? "", p.documentId ?? null);
          return true;
        }

        // Why: preventDefault does not stop bubbling, so the surrounding content area would upload the same file again.
        const file = event.dataTransfer?.files?.[0];
        if (file) {
          if (!file.type.startsWith("image/")) return false;
          event.preventDefault();
          event.stopPropagation();
          void api.uploadAsset(file).then(
            (asset) => insertAt(Math.min(pos, view.state.doc.content.size), asset.url, asset.alt || file.name, asset.documentId),
            (err: unknown) => toast.error("Upload failed", errorMessage(err)),
          );
          return true;
        }
        return false;
      },
      // Why: Without preventDefault on dragover the browser refuses external drops.
      handleDOMEvents: {
        dragover: (_view, event) => {
          if (event.dataTransfer?.types.includes(DRAG_MIME) || event.dataTransfer?.types.includes("Files")) event.preventDefault();
          return false;
        },
      },
    },
  });

  // Why: TipTap reads content only at mount, so a re-seeded form kept the old text and the next keystroke saved it over the new version.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const next = docOf(value);
    if (JSON.stringify(next) !== JSON.stringify(editor.getJSON())) editor.commands.setContent(next, { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    if (!editor) return;
    const applyCaret = (caret: PbCaret) => {
      let pos: number | null = null;
      editor.state.doc.descendants((n, p) => {
        if (pos !== null) return false;
        if (n.isText && n.text) {
          const i = n.text.indexOf(caret.snippet);
          if (i >= 0) pos = p + i + Math.min(Math.max(caret.offset, 0), caret.snippet.length);
        }
        return pos === null;
      });
      if (pos === null) return;
      editor.chain().focus().setTextSelection(pos).run();
      editor.view.dispatch(editor.view.state.tr.scrollIntoView());
    };
    const queued = takeCaret(id);
    if (queued) requestAnimationFrame(() => applyCaret(queued));
    const onEvent = (e: Event) => {
      if (!isCaretEventFor(e, id)) return;
      const c = takeCaret(id);
      if (c) applyCaret(c);
    };
    window.addEventListener("pb:caret", onEvent);
    return () => window.removeEventListener("pb:caret", onEvent);
  }, [editor, id]);

  // Why: TipTap v3 does not re-render on transactions, so without this subscription the active states go stale.
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            h2: e.isActive("heading", { level: 2 }),
            h3: e.isActive("heading", { level: 3 }),
            bullet: e.isActive("bulletList"),
            quote: e.isActive("blockquote"),
            link: e.isActive("link"),
            hasSelection: !e.state.selection.empty,
          }
        : null,
  });

  if (!editor) return <div className="h-[150px] animate-pulse rounded-(--radius) bg-line/40" />;

  const setLink = () => {
    const prev: unknown = editor.getAttributes("link").href;
    const url = window.prompt("Link URL", isString(prev) ? prev : "https://");
    if (url === null) return;
    if (url === "") editor.chain().focus().unsetLink().run();
    else editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-0.5 rounded-t-(--radius) border border-line bg-panel px-1.5 py-1">
        <Btn label="Bold" active={active?.bold} on={() => editor.chain().focus().toggleBold().run()}><Icon.Bold width={14} height={14} /></Btn>
        <Btn label="Italic" active={active?.italic} on={() => editor.chain().focus().toggleItalic().run()}><Icon.Italic width={14} height={14} /></Btn>
        <span className="mx-1 h-4 w-px bg-line" />
        <Btn label="Heading 2, H2" active={active?.h2} on={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><span className="text-xs font-bold">H2</span></Btn>
        <Btn label="Heading 3, H3" active={active?.h3} on={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><span className="text-xs font-bold">H3</span></Btn>
        <span className="mx-1 h-4 w-px bg-line" />
        <Btn label="Bullet list" active={active?.bullet} on={() => editor.chain().focus().toggleBulletList().run()}><Icon.ListBullet width={14} height={14} /></Btn>
        <Btn label="Quote" active={active?.quote} on={() => editor.chain().focus().toggleBlockquote().run()}><Icon.Quote width={14} height={14} /></Btn>
        <Btn label="Link" active={active?.link} on={setLink}><Icon.Link width={14} height={14} /></Btn>
        <Btn label="Insert image" on={() => setPicking(true)}><Icon.Image width={14} height={14} /></Btn>
        <span className="mx-1 h-4 w-px bg-line" />
        <Btn label="Undo" on={() => editor.chain().focus().undo().run()}><Icon.Undo width={14} height={14} /></Btn>
        <Btn label="Redo" on={() => editor.chain().focus().redo().run()}><Icon.Redo width={14} height={14} /></Btn>
        <span className="mx-1 h-4 w-px bg-line" />
        <AiMenu editor={editor} hasSelection={active?.hasSelection ?? false} />
      </div>
      <EditorContent editor={editor} />
      {picking && (
        <MediaPicker
          onClose={() => setPicking(false)}
          onPick={(a) => {
            editor.chain().focus().insertContent({ type: "image", attrs: { src: a.url, alt: a.alt, "data-document-id": a.documentId, width: 100 } }).run();
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}
