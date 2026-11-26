/**
 * Libellé Windows affiché dans les tableaux et camemberts de tous les
 * inventaires.
 *
 * Copie front de `normalizeOs` (server/lib/inventoryNormalize.js) : le siège
 * est déjà normalisé par la synchro ESET/OCS, mais agences, province,
 * ABcroisière et stock portent encore le texte brut de l'import Excel
 * (« Microsoft Windows 11 Professionnel N »). Les deux sont tenus égaux par
 * src/test/windowsVersion.test.ts — modifier l'un sans l'autre fait échouer
 * le test.
 *
 * Seule distinction d'édition gardée : N (européenne, sans lecteur
 * multimédia), parce qu'elle se voit à l'usage.
 */

/** Un N majuscule isolé : « Professionnel N », « Pro N for Workstations ». */
export function isEditionN(raw: string | null | undefined): boolean {
  return /(^|\s)N(\s|$)/.test(String(raw ?? ""));
}

/** Libellé normalisé, ou null pour du vide. Un OS non reconnu est rendu tel quel. */
export function windowsLabel(raw: string | null | undefined): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const server = /windows\s+server\s+(\d{4})(\s*r2)?/i.exec(s);
  if (server) return `Windows Server ${server[1]}${server[2] ? " R2" : ""}`;
  const win = /windows\s+(11|10|8\.1|8|7|xp|vista)\b/i.exec(s);
  if (win) {
    const label = `Windows ${win[1].toUpperCase() === "XP" ? "XP" : win[1]}`;
    return isEditionN(s) ? `${label} N` : label;
  }
  if (/mac\s*os|macos|darwin/i.test(s)) return "macOS";
  if (/ubuntu|debian|centos|red\s*hat|fedora|rocky|alma|zorin|suse|mint|arch|linux/i.test(s)) return "Linux";
  return s;
}

/** Part de camembert : « Inconnu » plutôt qu'une part sans nom. */
export function windowsChartLabel(raw: string | null | undefined): string {
  return windowsLabel(raw) ?? "Inconnu";
}
