import { describe, expect, it } from 'vitest';
import { isEditionN, windowsLabel, windowsChartLabel } from '@/lib/windowsVersion';
import { normalizeOs } from '../../server/lib/inventoryNormalize.js';

// Libellés réels : relevé OCS du 26/11/2026, plus des formes d'import Excel.
const SAMPLES = [
  'Microsoft Windows 11 Professionnel',
  'Microsoft Windows 11 Professionnel N',
  'Microsoft Windows 10 Professionnel N',
  'Microsoft Windows 11 Pro N',
  'Windows 11 Pro N for Workstations',
  'Windows 11 N',
  'Windows 10',
  'Microsoft Windows Server 2019 Standard',
  'Windows Server 2012 R2',
  'Microsoft Windows 7 Entreprise',
  'Ubuntu 22.04.4 LTS',
  'macOS 14.5 Sonoma',
  'FreeBSD 14',
  '',
];

describe('windowsLabel', () => {
  it('rend exactement ce que la synchro écrit en base', () => {
    for (const s of SAMPLES) expect(windowsLabel(s), s).toBe(normalizeOs(s));
  });

  it("signale l'édition N", () => {
    expect(windowsLabel('Microsoft Windows 10 Professionnel N')).toBe('Windows 10 N');
    expect(isEditionN('Windows 11 N')).toBe(true);
    expect(isEditionN('Windows 11')).toBe(false);
    expect(isEditionN(null)).toBe(false);
  });

  it('range le vide en « Inconnu » pour les camemberts', () => {
    expect(windowsChartLabel('  ')).toBe('Inconnu');
    expect(windowsChartLabel(undefined)).toBe('Inconnu');
  });
});
