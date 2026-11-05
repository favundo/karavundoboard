import { describe, expect, it } from 'vitest';
import { classifyMachine, wifiCards } from '../../server/lib/ocsWifi.js';

describe('classifyMachine', () => {
  it('reconnaît un portable par son châssis', () => {
    for (const TYPE of ['Notebook', 'Laptop', 'Portable', 'Convertible']) {
      expect(classifyMachine({ bios: [{ TYPE, SMODEL: 'X' }] }).laptop).toBe(true);
    }
  });

  it('reconnaît un portable par son modèle quand le châssis est vide', () => {
    expect(classifyMachine({ bios: [{ TYPE: '', SMODEL: 'Latitude 5440' }] }).laptop).toBe(true);
  });

  it('écarte une tour ou un tout-en-un', () => {
    expect(classifyMachine({ bios: [{ TYPE: 'Desktop', SMODEL: 'OptiPlex 7010' }] }).laptop).toBe(false);
    expect(classifyMachine({ bios: [{ TYPE: 'All in One', SMODEL: 'OptiPlex AIO' }] }).laptop).toBe(false);
    expect(classifyMachine({}).laptop).toBe(false);
  });
});

describe('wifiCards', () => {
  const AX211 = { DESCRIPTION: 'Intel(R) Wi-Fi 6E AX211 160MHz', TYPE: 'Wifi', MACADDR: 'a0:b1:c2:d3:e4:f5', STATUS: 'Up' };

  it('garde la carte wifi, quel que soit le champ qui le dit', () => {
    expect(wifiCards([AX211])).toEqual([{ description: AX211.DESCRIPTION, mac: 'A0:B1:C2:D3:E4:F5', status: 'Up' }]);
    expect(wifiCards([{ DESCRIPTION: 'Carte X', TYPE: 'Ethernet', TYPEMIB: 'ieee80211' }])).toHaveLength(1);
    expect(wifiCards([{ DESCRIPTION: 'Intel(R) Wireless-AC 9560 160MHz', TYPE: 'Ethernet' }])).toHaveLength(1);
  });

  it('écarte l’Ethernet et les adaptateurs virtuels', () => {
    expect(wifiCards([
      { DESCRIPTION: 'Intel(R) Ethernet Connection (16) I219-LM', TYPE: 'Ethernet' },
      { DESCRIPTION: 'Microsoft Wi-Fi Direct Virtual Adapter #2', TYPE: 'Wifi' },
      { DESCRIPTION: 'Bluetooth Device (Personal Area Network)', TYPE: 'Ethernet' },
    ])).toEqual([]);
  });

  it('compte une seule fois une carte remontée deux fois', () => {
    expect(wifiCards([AX211, { ...AX211 }])).toHaveLength(1);
  });
});
