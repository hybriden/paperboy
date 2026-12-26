import { generateHTML } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import StarterKit from "@tiptap/starter-kit";

export function richTextHtml(doc: unknown): string | null {
  if (!doc || typeof doc !== "object") return null;
  try {
    return generateHTML(doc, [
      StarterKit.configure({ heading: { levels: [2, 3] }, link: false }),
      Link,
      Image,
    ]);
  } catch {
    return null;
  }
}
