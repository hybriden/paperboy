import { Icon as IconifyIcon, addCollection } from "@iconify/react";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "./api.js";

let phosphorNames: ReadonlyArray<string> = [];
let phosphorSet: ReadonlySet<string> = new Set();
let loaded = false;
const listeners = new Set<() => void>();

void import("./ph-duotone.json").then((mod) => {
  const collection = mod.default;
  addCollection(collection);
  phosphorNames = Object.keys(collection.icons)
    .filter((n) => n.endsWith("-duotone"))
    .map((n) => n.slice(0, -"-duotone".length))
    .sort();
  phosphorSet = new Set(phosphorNames);
  loaded = true;
  for (const l of listeners) l();
});

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function useIconsReady(): boolean {
  return useSyncExternalStore(subscribe, () => loaded, () => false);
}

export function usePhosphorIconNames(): ReadonlyArray<string> {
  useIconsReady();
  return phosphorNames;
}

const LEGACY: Record<string, string> = {
  file: "file", "file-text": "file-text", files: "files", newspaper: "newspaper",
  "book-open": "book-open", library: "books", "layout-template": "layout",
  "layout-grid": "squares-four", "layout-list": "rows", "layout-dashboard": "gauge",
  layers: "stack", square: "square", blocks: "stack", component: "puzzle-piece",
  puzzle: "puzzle-piece", box: "cube", boxes: "stack", package: "package",
  image: "image", images: "images", camera: "camera", video: "video-camera", music: "music-notes",
  globe: "globe", map: "map-trifold", "map-pin": "map-pin", compass: "compass", home: "house",
  "building-2": "buildings", landmark: "bank", store: "storefront",
  "shopping-cart": "shopping-cart", tag: "tag", tags: "tag",
  settings: "gear", wrench: "wrench", "sliders-horizontal": "sliders-horizontal",
  database: "database", server: "hard-drives", code: "code", terminal: "terminal",
  user: "user", users: "users", mail: "envelope", "message-square": "chat-text", phone: "phone",
  calendar: "calendar", clock: "clock",
  star: "star", heart: "heart", award: "medal", target: "target", flag: "flag",
  bookmark: "bookmark", bell: "bell", megaphone: "megaphone", rss: "rss", link: "link",
  search: "magnifying-glass", lightbulb: "lightbulb", rocket: "rocket", zap: "lightning", flame: "fire",
  leaf: "leaf", coffee: "coffee", car: "car", plane: "airplane", briefcase: "briefcase",
  "graduation-cap": "graduation-cap", shield: "shield", lock: "lock", key: "key",
  folder: "folder", "folder-open": "folder-open", archive: "archive", inbox: "tray",
  list: "list", table: "table", quote: "quotes", type: "text-aa", pencil: "pencil",
  palette: "palette", sparkles: "sparkle", block: "stack", dashboard: "gauge",
};

export function resolveIconBase(name: string | undefined | null, fallback = "file"): string {
  const raw = (name?.trim() || fallback).replace(/^ph:/, "").replace(/-duotone$/, "");
  const base = LEGACY[raw] ?? raw;
  if (!loaded || phosphorSet.has(base)) return base;
  const fb = LEGACY[fallback] ?? fallback;
  return phosphorSet.has(fb) ? fb : "file";
}

export function TypeIcon({
  name,
  fallback,
  width = 16,
  height = 16,
  className,
}: {
  name: string | undefined | null;
  fallback?: string;
  width?: number | string;
  height?: number | string;
  className?: string;
}) {
  const ready = useIconsReady();
  if (!ready) return <span style={{ width, height }} className={`inline-block shrink-0 ${className ?? ""}`} aria-hidden />;
  return <IconifyIcon icon={`ph:${resolveIconBase(name, fallback)}-duotone`} width={width} height={height} className={className} />;
}

export function useTypeIconName(typeName: string): string | undefined {
  const q = useQuery({
    queryKey: ["content-types"],
    queryFn: ({ signal }) => api.contentTypes(signal),
    staleTime: 60_000,
  });
  return q.data?.find((t) => t.name === typeName)?.icon;
}
