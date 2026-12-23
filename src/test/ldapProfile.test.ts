import { describe, expect, it } from 'vitest';
import { adjustForPoste, buildPlan, guessPoste, renderTemplate, slug } from '../../server/lib/ldapProfile.js';

const P = 'ou=People,dc=karavel,dc=com';
const G = 'ou=Groups,dc=karavel,dc=com';
const M = 'ou=mailgroups,dc=karavel,dc=com';
const R = 'ou=roles,dc=karavel,dc=com';

// Fiche telle que la RH la crée (relevée sur ielaiba le 02/12/2026).
const target = {
  dn: `uniqueIdentifier=49082,${P}`, uid: 'ielaiba', givenName: 'Ines', sn: 'ELAIBA',
  gidNumber: '32395', mailAlternateAddress: 'ines.elaiba@karavel.com',
};
const targetMemberships = { unix: [{ dn: `uniqueIdentifier=49083,${G}`, cn: 'ielaiba', gidNumber: '32395' }], mailgroups: [], roles: [] };

const model = { dn: `uniqueIdentifier=1,${P}`, uid: 'kvendeurpmvc', gidNumber: '9000' };
const modelMemberships = {
  unix: [
    { dn: `cn=kvendeurpmvc,${G}`, cn: 'kvendeurpmvc', gidNumber: '9000' },
    { dn: `cn=vendeurs-agence,${G}`, cn: 'vendeurs-agence', gidNumber: '5000' },
    { dn: `cn=noSmtpAuth,${G}`, cn: 'noSmtpAuth', gidNumber: '5001' },
  ],
  mailgroups: [{ dn: `cn=salarie-karavel,${M}`, cn: 'salarie-karavel' }],
  roles: [{ dn: `uniqueIdentifier=7,${R}`, cn: 'vendeur' }],
};

const plan = (over: Record<string, unknown> = {}) =>
  buildPlan({ target, model, modelMemberships, targetMemberships, pseudo: 'ines', ...over });

describe('slug / renderTemplate', () => {
  it('normalise accents, espaces et casse', () => {
    expect(slug('  Jean Pierre ')).toBe('jean-pierre');
    expect(slug("D'Hélène")).toBe('d-helene');
    expect(slug('ÉLAÏBA')).toBe('elaiba');
  });
  it('rend null si une variable manque', () => {
    expect(renderTemplate('{pseudo}@karavel.com', { pseudo: '' })).toBeNull();
    expect(renderTemplate('{prenom}.{nom}@karavel.com', { prenom: 'Ines', nom: 'ELAIBA' })).toBe('ines.elaiba@karavel.com');
  });
});

describe('règles par modèle', () => {
  it('FBK : alias agence.fram.fr, pseudo et login', () => {
    const p = plan({ model: { ...model, uid: 'kvendeurfbk' } });
    const al = p.attributes.find((a: { attr: string }) => a.attr === 'mailAlternateAddress');
    expect(al.add).toEqual(['ines@agence.fram.fr', 'ielaiba@agence.fram.fr']);
  });

  it("un modèle sans règle ne touche ni alias ni renvoi, et le dit", () => {
    const p = plan({ model: { ...model, uid: 'kvendeurintelcia' }, pseudo: '' });
    expect(p.errors).toEqual([]);
    expect(p.attributes).toEqual([]);
    expect(p.warnings[0]).toMatch(/Pas de règle e-mail/);
  });
});

describe('poste', () => {
  it("devine le responsable d'après la fonction", () => {
    expect(guessPoste('Agent de vente')).toBe('vendeur');
    expect(guessPoste("Responsable d'agence")).toBe('responsable');
    expect(guessPoste(null)).toBe('vendeur');
  });

  it('responsable : garde vendeurs-agence, remplace le rôle vendeur', () => {
    const m = {
      unix: [{ dn: 'a', cn: 'vendeurs-agence' }, { dn: 'b', cn: 'noSmtpAuth' }],
      mailgroups: [],
      roles: [{ dn: 'c', cn: 'vendeur' }, { dn: 'd', cn: 'agent_reservation' }],
    };
    const r = adjustForPoste(m, 'responsable');
    expect(r.memberships.unix.map((g: { cn: string }) => g.cn)).toEqual(['vendeurs-agence', 'noSmtpAuth']);
    expect(r.memberships.roles.map((g: { cn: string }) => g.cn)).toEqual(['agent_reservation']);
    expect(r.toResolve).toEqual({ unix: ['responsables-agences'], mailgroups: [], roles: ['responsable_agence'] });
    expect(adjustForPoste(m, 'vendeur').toResolve).toEqual({ unix: [], mailgroups: [], roles: [] });
  });

  it('responsable FBK (sans rôle vendeur) : responsable_agence s\'ajoute', () => {
    const fbk = { unix: [], mailgroups: [], roles: [{ dn: 'e', cn: 'vendeur_agence' }, { dn: 'f', cn: 'vendeur_fbk' }] };
    const r = adjustForPoste(fbk, 'responsable');
    expect(r.memberships.roles.map((g: { cn: string }) => g.cn)).toEqual(['vendeur_agence', 'vendeur_fbk']);
    expect(r.toResolve.roles).toEqual(['responsable_agence']);
  });
});

describe('buildPlan', () => {
  it("complète la fiche RH d'Ines ELAIBA (règles PMVC)", () => {
    const p = plan();
    expect(p.errors).toEqual([]);
    const byAttr = Object.fromEntries(p.attributes.map((a: { attr: string; add: string[] }) => [a.attr, a.add]));
    expect(byAttr.nickName).toEqual(['ines']);
    // l'alias prenom.nom posé par la RH n'est pas réécrit
    expect(byAttr.mailAlternateAddress).toEqual(['ines@karavel.com', 'ines@promovacances.com']);
    expect(byAttr.mailForwardingAddress).toEqual(['ielaiba@karavel.onmicrosoft.com']);
    expect(byAttr.deliveryMode).toEqual(['forwardOnly']);
  });

  it('ne recopie pas le groupe personnel du modèle', () => {
    const names = plan().groups.unix.add.map((g: { cn: string }) => g.cn);
    expect(names).toEqual(['noSmtpAuth', 'vendeurs-agence']);
  });

  it("n'ajoute pas ce que le compte a déjà", () => {
    const p = plan({ targetMemberships: { ...targetMemberships, roles: [{ dn: `UNIQUEIDENTIFIER=7,${R}`, cn: 'vendeur' }] } });
    expect(p.groups.roles.add).toEqual([]);
    expect(p.groups.roles.keep).toEqual(['vendeur']);
  });

  it('compte chaque valeur ajoutée', () => {
    // pseudo 1 + alias 2 + renvoi 1 + mode 1 + unix 2 + mailgroup 1 + rôle 1
    expect(plan().count).toBe(9);
  });

  it('exige un pseudo', () => {
    expect(plan({ pseudo: '' }).errors).toContain('Ce profil demande un pseudo.');
  });

  it("bloque sur un alias porté par quelqu'un d'autre", () => {
    const p = plan({ takenAliases: { 'ines@karavel.com': 'iberrada' } });
    expect(p.errors[0]).toMatch(/ines@karavel\.com.*iberrada/);
    expect(p.attributes.find((a: { attr: string }) => a.attr === 'mailAlternateAddress').add).toEqual(['ines@promovacances.com']);
  });

  it('montre les homonymes du pseudo sans bloquer (AB Croisière / agences)', () => {
    const p = plan({
      model: { ...model, uid: 'kvendeurfbk' },
      pseudoHolders: [
        { uid: 'melouahidi', cn: 'Myriam ELOUAHIDI', displayName: 'ines', nickName: 'ines', physicalDeliveryOfficeName: 'KARAVEL sas - AG.PMV Orleans', accountStatus: 'active' },
        { uid: 'ibenhenia', cn: 'Ines BENHENIA', nickName: 'ines', physicalDeliveryOfficeName: [], accountStatus: 'inactive' },
        { uid: 'ielaiba', nickName: 'ines' },
      ],
    });
    expect(p.errors).toEqual([]);
    expect(p.homonyms).toEqual([
      { uid: 'ibenhenia', name: 'Ines BENHENIA', etablissement: null, active: false },
      { uid: 'melouahidi', name: 'Myriam ELOUAHIDI', etablissement: 'KARAVEL sas - AG.PMV Orleans', active: true },
    ]);
  });

  it("n'a pas d'homonyme sans pseudo", () => {
    expect(plan({ pseudo: '', pseudoHolders: [{ uid: 'x', nickName: 'ines' }] }).homonyms).toEqual([]);
  });

  it('garde un renvoi existant et le signale', () => {
    const p = plan({ target: { ...target, mailForwardingAddress: 'autre@karavel.com' } });
    expect(p.attributes.some((a: { attr: string }) => a.attr === 'mailForwardingAddress')).toBe(false);
    expect(p.warnings).toHaveLength(1);
  });

  it('garde le pseudo de la fiche quand le champ est vide', () => {
    const p = plan({ target: { ...target, nickName: 'nina' }, pseudo: '' });
    expect(p.pseudo).toBe('nina');
    expect(p.attributes.some((a: { attr: string }) => a.attr === 'nickName')).toBe(false);
  });

  // Erreur de saisie corrigée sur un compte déjà complété (23/12/2026).
  const corrected = {
    ...target, nickName: 'laure', deliveryMode: 'forwardOnly',
    mailForwardingAddress: 'ielaiba@karavel.onmicrosoft.com',
    mailAlternateAddress: ['ines.elaiba@karavel.com', 'laure@karavel.com', 'laure@promovacances.com', 'contact.agence@karavel.com'],
  };
  type Attr = { attr: string; op: string; before: string[]; add: string[]; remove: string[] };
  const attr = (p: { attributes: Attr[] }, name: string) => p.attributes.find(a => a.attr === name);

  it('change le pseudo et ne retire que les alias tirés de l\'ancien', () => {
    const p = plan({ target: corrected, pseudo: 'roberto' });
    expect(p.pseudo).toBe('roberto');
    expect(attr(p, 'nickName')).toMatchObject({ op: 'replace', before: ['laure'], add: ['roberto'] });
    const a = attr(p, 'mailAlternateAddress')!;
    expect(a.remove).toEqual(['laure@karavel.com', 'laure@promovacances.com']);
    expect(a.add).toEqual(['roberto@karavel.com', 'roberto@promovacances.com']);
    expect(p.errors).toEqual([]);
    expect(p.warnings.some((w: string) => w.includes('laure'))).toBe(true);
  });

  it("retire aussi les alias de l'ancien pseudo posés sous un autre modèle", () => {
    const p = plan({ target: { ...corrected, mailAlternateAddress: ['ines.elaiba@karavel.com', 'laure@agence.fram.fr', 'ielaiba@agence.fram.fr'] }, pseudo: 'roberto' });
    // laure@agence.fram.fr vient de la règle FBK ; ielaiba@agence.fram.fr dépend du login, il reste.
    expect(attr(p, 'mailAlternateAddress')!.remove).toEqual(['laure@agence.fram.fr']);
  });

  it('le même pseudo, autrement écrit, ne change rien', () => {
    const p = plan({ target: corrected, pseudo: 'Laure' });
    expect(attr(p, 'nickName')).toBeUndefined();
    expect(attr(p, 'mailAlternateAddress')).toBeUndefined();
  });

  it('ne fait rien sur un compte déjà complet', () => {
    const done = buildPlan({
      target: { ...target, nickName: 'ines', deliveryMode: 'forwardOnly',
        mailForwardingAddress: 'ielaiba@karavel.onmicrosoft.com',
        mailAlternateAddress: ['ines.elaiba@karavel.com', 'ines@karavel.com', 'ines@promovacances.com'] },
      model, modelMemberships, pseudo: '',
      targetMemberships: { unix: modelMemberships.unix.slice(1), mailgroups: modelMemberships.mailgroups, roles: modelMemberships.roles },
    });
    expect(done.count).toBe(0);
    expect(done.errors).toEqual([]);
  });
});
