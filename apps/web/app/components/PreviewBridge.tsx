"use client";
import { useEffect } from "react";
import { initPreviewBridge } from "@paperboycms/preview";

export function PreviewBridge({ parentOrigins }: { parentOrigins: string[] }) {
  // Why: Keyed on the joined string because a fresh array on every render would start the bridge again.
  const key = parentOrigins.join(",");
  useEffect(() => initPreviewBridge({ accent: "#c8362f", parentOrigin: key ? key.split(",") : undefined }), [key]);
  return null;
}
