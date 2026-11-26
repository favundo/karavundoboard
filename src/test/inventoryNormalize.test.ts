import { describe, expect, it } from 'vitest';
import {
  normalizeOs, esetDeviceOs, ocsHardwareOs, latestOcsEntry, inventoryMatchKeys,
} from '../../server/lib/inventoryNormalize.js';

describe('normalizeOs', () => {
  it('ramène les trois orthographes du parc au même libellé', () => {
    // ESET, OCS français, OCS anglais : même machine, trois chaînes.
    expect(normalizeOs('Microsoft Windows 11 Pro')).toBe('Windows 11');
    expect(normalizeOs('Microsoft Windows 11 Professionnel')).toBe('Windows 11');
    expect(normalizeOs('Windows 11 Enterprise (64-bit)')).toBe('Windows 11');
    expect(normalizeOs('Microsoft Windows 10 Entreprise')).toBe('Windows 10');
  });

  it("garde l'édition N, seule distinction d'édition conservée", () => {
    // Relevé OCS du 26/11/2026 : ~590 postes N sur 1248, que le camembert confondait.
    expect(normalizeOs('Microsoft Windows 11 Professionnel N')).toBe('Windows 11 N');
    expect(normalizeOs('Microsoft Windows 10 Professionnel N')).toBe('Windows 10 N');
    expect(normalizeOs('Windows 11 Pro N for Workstations')).toBe('Windows 11 N');
    expect(normalizeOs('Microsoft Windows 11 Pro N')).toBe('Windows 11 N');
    // Déjà normalisé : relire la base ne doit pas perdre le N.
    expect(normalizeOs('Windows 11 N')).toBe('Windows 11 N');
  });

  it("ne prend pas un n minuscule ou un mot en N pour l'édition", () => {
    expect(normalizeOs('Microsoft Windows 11 Professionnel')).toBe('Windows 11');
    expect(normalizeOs('Windows 10 Enterprise n')).toBe('Windows 10');
    expect(normalizeOs('Windows 11 Home Single Language')).toBe('Windows 11');
  });

  it('distingue les serveurs des postes', () => {
    expect(normalizeOs('Microsoft Windows Server 2019 Standard')).toBe('Windows Server 2019');
    expect(normalizeOs('Windows Server 2012 R2')).toBe('Windows Server 2012 R2');
  });

  it('regroupe le hors-Windows plutôt que de le détailler', () => {
    expect(normalizeOs('macOS 14.5 Sonoma')).toBe('macOS');
    expect(normalizeOs('Ubuntu 22.04.4 LTS')).toBe('Linux');
    // Vus sur le parc le 16/09/2026, un poste chacun : sans eux, deux parts
    // d'un équipement dans le camembert.
    expect(normalizeOs('Zorin')).toBe('Linux');
    expect(normalizeOs('Rocky')).toBe('Linux');
  });

  it('garde un OS inconnu tel quel, et ne rend rien pour du vide', () => {
    // Une part exotique visible vaut mieux qu'une machine rangée en « Inconnu ».
    expect(normalizeOs('FreeBSD 14')).toBe('FreeBSD 14');
    expect(normalizeOs('')).toBeNull();
    expect(normalizeOs(null)).toBeNull();
  });
});

describe('esetDeviceOs', () => {
  it("lit l'OS quelle que soit la clé de la réponse", () => {
    expect(esetDeviceOs({ operatingSystem: { displayName: 'Microsoft Windows 11 Professionnel' } }))
      .toBe('Windows 11');
    expect(esetDeviceOs({ osName: 'Microsoft Windows 10 Entreprise' })).toBe('Windows 10');
  });

  it('rend null sur un device sans OS plutôt qu\'une chaîne vide', () => {
    // 2 devices sur 904 dans ce cas : ils déclenchent un appel de détail, et
    // s'ils restent muets leur windows_version n'est pas touchée.
    expect(esetDeviceOs({ displayName: 'port13559' })).toBeNull();
  });
});

describe('inventoryMatchKeys', () => {
  it('réduit le DNS à son nom court', () => {
    expect(inventoryMatchKeys({ dns: 'Port13559.in.karavel.com', asset: '13559' }))
      .toEqual(['port13559', 'uc13559']);
  });

  it("reconstruit les deux formes du parc quand le DNS n'a jamais été saisi", () => {
    expect(inventoryMatchKeys({ dns: '', asset: '17510' }))
      .toEqual(['port17510', 'uc17510']);
  });

  it("ne devine rien d'un asset non numérique : pas de clé, donc pas de faux rapprochement", () => {
    expect(inventoryMatchKeys({ dns: '', asset: 'EMPTY-3f2a' })).toEqual([]);
  });
});

describe('ocsHardwareOs', () => {
  it('normalise le libellé OCS', () => {
    expect(ocsHardwareOs({ OSNAME: 'Microsoft Windows 11 Professionnel N', OSVERSION: '10.0.26200' })).toBe('Windows 11 N');
  });

  it('écarte le faux Vista 6.2.9200 plutôt que de l\'écrire', () => {
    // PORT30468, relevé le 12/11/2026 : poste Windows 11, seule fiche OCS.
    expect(ocsHardwareOs({ OSNAME: 'Microsoft Windows Vista', OSVERSION: '6.2.9200' })).toBeNull();
  });

  it('garde un vrai Vista', () => {
    expect(ocsHardwareOs({ OSNAME: 'Microsoft Windows Vista', OSVERSION: '6.0.6002' })).toBe('Windows Vista');
  });

  it('rend null sans fiche', () => {
    expect(ocsHardwareOs(null)).toBeNull();
    expect(ocsHardwareOs({})).toBeNull();
  });
});

describe('latestOcsEntry', () => {
  const fiche = (NAME: string, LASTCOME: string, OSNAME = 'Microsoft Windows 11 Professionnel') =>
    ({ hardware: { NAME, LASTCOME, OSNAME } });

  it('prend la fiche la plus récente quand une machine réinstallée en a deux', () => {
    // PORT13974 : une ancienne fiche « Vista » de septembre, et la vraie.
    const old = fiche('PORT13974', '2026-09-01 14:18:00', 'Microsoft Windows Vista');
    const cur = fiche('port13974', '2026-11-12 07:46:28');
    expect(latestOcsEntry([old, cur], 'port13974')).toBe(cur);
    expect(latestOcsEntry([cur, old], 'port13974')).toBe(cur);
  });

  it('exige le nom exact, la recherche OCS étant un LIKE', () => {
    expect(latestOcsEntry([fiche('PORT1370', '2026-11-12 08:00:00')], 'port137')).toBeNull();
  });

  it('ignore les fiches illisibles', () => {
    expect(latestOcsEntry([null, {}, fiche('UC1', '2026-01-01')], 'uc1')?.hardware.NAME).toBe('UC1');
    expect(latestOcsEntry([], 'uc1')).toBeNull();
  });
});
