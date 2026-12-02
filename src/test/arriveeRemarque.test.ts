import { describe, expect, it } from 'vitest';
import { extractRemarque, remarqueFromHistory } from '../../server/lib/arriveeRemarque.js';

// Historique RT réel (format=l), ticket 388896, raccourci.
const HISTORY = `RT/4.0.4 200 Ok

# 7/7 (id/4183847/total)

id: 4183847
Ticket: 388896
Type: Create
Description: Ticket créé(e) par rh@karavel.com

Content: Bonjour,
         Le compte suivant a ete cree:
           Prenom: Ines
           Nom: ELAIBA
           Login: ielaiba
           Date d'arrivee: 2026/12/07

         Remarque:

         Villeneuve La Garenne en agence de reference
         Sera formee a lagence de Velizy


Creator: rh@karavel.com
Created: 2026-12-02 13:21:41

--

# 7/7 (id/4183848/total)

id: 4183848
Ticket: 388896
Type: EmailRecord
Description: Courriel sortant enregistré par RT_System

Content: Contenu de votre demande :

         Remarque:

         Villeneuve La Garenne en agence de reference
         Sera formee a lagence de Velizy

         sos@karavel.com
         http://sos.in.karavel.com

Creator: RT_System
`;

describe('remarqueFromHistory', () => {
  it('lit la remarque du Create, pas la signature de l\'accusé RT', () => {
    expect(remarqueFromHistory(HISTORY)).toBe(
      'Villeneuve La Garenne en agence de reference\nSera formee a lagence de Velizy',
    );
  });

  it('rend null sans transaction Create', () => {
    expect(remarqueFromHistory('RT/4.0.4 200 Ok\n')).toBeNull();
  });
});

describe('extractRemarque', () => {
  it('rend null quand le paragraphe est absent ou vide', () => {
    expect(extractRemarque('Bonjour,\nLogin: x')).toBeNull();
    expect(extractRemarque('Login: x\n\nRemarque:\n\n  \n')).toBeNull();
  });

  it('garde les paragraphes mais resserre les lignes vides', () => {
    expect(extractRemarque('Remarque:\n\nIl lui faut un portable.\n\n\n\nMerci !\n'))
      .toBe('Il lui faut un portable.\n\nMerci !');
  });

  it('accepte une remarque sur la même ligne', () => {
    expect(extractRemarque('Remarques : SIEGE')).toBe('SIEGE');
  });

  it('tronque une remarque démesurée', () => {
    const r = extractRemarque('Remarque:\n' + 'a'.repeat(2000));
    expect(r!.length).toBe(1001);
    expect(r!.endsWith('…')).toBe(true);
  });
});
