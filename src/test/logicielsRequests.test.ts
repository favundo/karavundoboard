import { describe, expect, it } from 'vitest';
import {
  byId, existingQuery, linksUpdated, missingFields, parseCreated, rtCreateForm, ticketText,
} from '../../server/lib/logicielsRequests.js';

const venteboo = byId('venteboo');
const person = { uid: 'epagnoux', pseudo: 'roberto', nom: 'PAGNOUX', prenom: 'Elise' };

describe('demande de flag venteboo', () => {
  it('va dans Paradox avec l’objet demandé', () => {
    expect(venteboo).toMatchObject({ queue: 'Paradox', subject: 'Demande de création de flag' });
  });

  it('rédige le corps avec UID, pseudo, nom et prénom', () => {
    expect(ticketText(venteboo, person)).toBe([
      'Bonjour,',
      '',
      'Merci de créer le flag venteboo pour :',
      'UID : epagnoux',
      'Pseudo : roberto',
      'Nom : PAGNOUX',
      'Prénom : Elise',
      '',
      'Merci par avance à vous.',
    ].join('\n'));
  });

  it('refuse sans pseudo (LDAP pas encore complété)', () => {
    expect(missingFields(venteboo, { ...person, pseudo: null })).toEqual(['pseudo']);
    expect(missingFields(venteboo, { ...person, pseudo: '  ' })).toEqual(['pseudo']);
    expect(missingFields(venteboo, person)).toEqual([]);
  });

  it('catalogue produit est proposé mais pas encore actif', () => {
    expect(byId('catalogue')).toMatchObject({ pending: true });
  });
});

describe('formulaire REST 1.0 de RT', () => {
  it('indente les lignes du corps, lignes vides comprises', () => {
    const form = rtCreateForm({ queue: 'Paradox', requestor: 'nehad@karavel.com', subject: 'Objet', text: 'a\n\nb' });
    expect(form).toBe('id: ticket/new\nQueue: Paradox\nRequestor: nehad@karavel.com\nSubject: Objet\nText: a\n \n b');
  });

  it("un saut de ligne dans l'objet ne peut pas ouvrir un autre champ", () => {
    const form = rtCreateForm({ queue: 'Paradox', requestor: 'x@karavel.com', subject: 'Objet\nQueue: General', text: 't' });
    expect(form.split('\n').filter(l => l.startsWith('Queue:'))).toEqual(['Queue: Paradox']);
  });

  it('lit le numéro du ticket créé', () => {
    expect(parseCreated('RT/4.0.4 200 Ok\n\n# Ticket 391300 created.\n')).toBe('391300');
    expect(parseCreated('RT/4.0.4 200 Ok\n\n# Could not create ticket.\n# No permission to create tickets in the queue \'Paradox\'')).toBeNull();
    expect(parseCreated('RT/4.0.4 401 Credentials required')).toBeNull();
  });

  it('lit la mise à jour des liens', () => {
    expect(linksUpdated('RT/4.0.4 200 Ok\n\n# Links for ticket 391300 updated.\n')).toBe(true);
    expect(linksUpdated('RT/4.0.4 200 Ok\n\n# Couldn\'t resolve 0 into a URI.\n')).toBe(false);
  });

  it('cherche la demande déjà faite par le lien vers l’arrivée', () => {
    expect(existingQuery(venteboo, '391161'))
      .toBe("Queue = 'Paradox' AND Subject = 'Demande de création de flag' AND RefersTo = '391161'");
  });
});
