import type { IconName } from "./types"

let sources: Partial<Record<IconName, () => Promise<string>>> | undefined

export function fileIconLoader(name: IconName) {
  // The fallbacks are bundled, so they never load lazily.
  sources ??= Object.fromEntries(
    Object.entries(
      import.meta.glob<string>(
        [
          "../../assets/icons/file-types/*.svg",
          "!../../assets/icons/file-types/document.svg",
          "!../../assets/icons/file-types/folder.svg",
          "!../../assets/icons/file-types/folder-open.svg",
        ],
        { query: "?raw", import: "default" },
      ),
    ).map(([path, load]) => [toIconName(path), load]),
  )
  return sources[name]
}

export function fallbackFileIcons() {
  return Object.entries(
    import.meta.glob<string>(
      [
        "../../assets/icons/file-types/document.svg",
        "../../assets/icons/file-types/folder.svg",
        "../../assets/icons/file-types/folder-open.svg",
      ],
      { query: "?raw", import: "default", eager: true },
    ),
  ).map(([path, text]) => [toIconName(path), text] as const)
}

// Mirrors the file name to icon name rule of the spritesheet generator that writes `file-icons/types.ts`.
function toIconName(path: string) {
  return path
    .slice(path.lastIndexOf("/") + 1, -".svg".length)
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")
}
