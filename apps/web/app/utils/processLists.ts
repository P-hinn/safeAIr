// Leere Kategorien dürfen keine Zuordnung vortäuschen und doppelte
// Verweise kein zweites Bedienelement erzeugen.
export function normalizeStringList(value: string[] = []): string[] {
  return [...new Set(value.map(item => item.trim()).filter(Boolean))]
}
