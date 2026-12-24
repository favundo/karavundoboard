import { describe, expect, it } from 'vitest';
import {
  byGroup, byId, existingQuery, linksUpdated, mailText, missingFields, missingOptional, parseCreated, resolveChoices, rtCreateForm, ticketText,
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
});

describe('demande d’accès au catalogue produit', () => {
  const catalogue = byId('catalogue');

  it('part par mail au responsable, sans file RT', () => {
    expect(catalogue.queue).toBeUndefined();
    expect(catalogue).toMatchObject({
      subject: "Demande d'accès au catalogue produit",
      mail: { to: 'sgal@karavel.com', sentColumn: 'catalogue_mail_at' },
    });
  });

  it('rédige le mail type avec nom, prénom et UID', () => {
    expect(mailText(catalogue, person)).toBe([
      'Bonjour Stephane,',
      '',
      'Besoin d’accès au cat produit pour :',
      '',
      'PAGNOUX',
      'Elise',
      'epagnoux',
      '',
      'User déjà ajouté à sql prod.',
      '',
      'Merci par avance à toi et bonne journée.',
    ].join('\n'));
  });

  it('n’attend pas le pseudo, mais exige le login', () => {
    expect(missingFields(catalogue, { ...person, pseudo: null })).toEqual([]);
    expect(missingFields(catalogue, { ...person, uid: null })).toEqual(['uid']);
  });
});

describe('demande de certificats VPN', () => {
  const vpn = byId('vpn');

  it('va dans Sysadmin avec l’objet demandé', () => {
    expect(vpn).toMatchObject({ queue: 'Sysadmin', subject: 'Demande de creation de certifs vpn' });
  });

  it('rédige le ticket type avec l’UID', () => {
    expect(ticketText(vpn, person)).toBe([
      'Bonjour,',
      '',
      'Merci de créer les certificats VPN en full access pour : epagnoux',
      'Pour installation sur pc portable Karavel.',
      '',
      'Merci par avance à vous et bonne journée.',
    ].join('\n'));
  });

  it('n’exige que le login', () => {
    expect(missingFields(vpn, { uid: 'epagnoux', pseudo: null, nom: null, prenom: null })).toEqual([]);
    expect(missingFields(vpn, { ...person, uid: null })).toEqual(['uid']);
  });
});

describe('demande de log téléphonique', () => {
  const tel = byId('telephone');
  const full = { ...person, service: 'Agence' };

  it('a son propre bouton et va dans Telephonie', () => {
    expect(tel).toMatchObject({ queue: 'Telephonie', subject: 'Demande de creation de log tel' });
    expect(byGroup('telephone').map(l => l.id)).toEqual(['telephone']);
    expect(byGroup('logiciels').map(l => l.id)).toEqual(['venteboo', 'catalogue', 'vpn']);
  });

  it('rédige le ticket type', () => {
    expect(ticketText(tel, full)).toBe([
      'Bonjour,',
      '',
      'Merci de créer les Logs téléphoniques pour :',
      'UID : epagnoux',
      'Nom : PAGNOUX',
      'Prénom : Elise',
      'Pseudo : roberto',
      'Service : Agence',
      '',
      'Merci par avance à vous et bonne journée.',
    ].join('\n'));
  });

  it('part sans pseudo, mais pas sans les autres champs', () => {
    const sans = { ...full, pseudo: null };
    expect(missingFields(tel, sans)).toEqual([]);
    expect(missingOptional(tel, sans)).toEqual(['pseudo']);
    expect(ticketText(tel, sans)).not.toContain('Pseudo');
    expect(missingFields(tel, { ...full, uid: null })).toEqual(['uid']);
  });

  it('exige un service de la liste, sans reprendre celui de la RH', () => {
    expect(tel.choices.service).toHaveLength(19);
    expect(resolveChoices(tel, { service: 'Agence' })).toEqual({ values: { service: 'Agence' }, invalid: [] });
    expect(resolveChoices(tel, { service: 'Agence PARINOR' }).invalid).toEqual(['service']);
    expect(resolveChoices(tel, undefined).invalid).toEqual(['service']);
    expect(missingFields(tel, { ...full, service: null })).toEqual([]);
    expect(resolveChoices(venteboo, undefined)).toEqual({ values: {}, invalid: [] });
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
