/** A node label fits on the canvas. The inspector keeps the original text. */
export function compactTitle(text: string, max = 32) {
  const trimmed = text.trim()
  const line = trimmed.split(/\r?\n/, 1)[0] ?? ""
  const characters = Array.from(line.slice(0, max * 2 + 2))

  if (characters.length <= max) return line

  return (
    characters
      .slice(0, max - 1)
      .join("")
      .trimEnd() + "…"
  )
}
