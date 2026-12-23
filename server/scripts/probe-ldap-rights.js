#!/usr/bin/env node
/**
 * Sonde en LECTURE SEULE : ce que le compte d'écriture LDAP a le droit de
 * modifier, attribut par attribut, sur une fiche et sur les groupes que
 * l'outil « Compléter le compte LDAP » (onglet Arrivées) touche.
 *
 * POURQUOI : le 389 DS ne nomme qu'UN attribut refusé par modification, et la
 * fiche s'écrit en une seule modification atomique. Le premier essai réel
 * (epagnoux, 23/12/2026) a tout refusé pour le seul `deliveryMode`, sans dire
 * si pseudo, alias et renvoi seraient passés. Ce script répond sans rien
 * écrire, grâce au contrôle GetEffectiveRights du 389 DS : à relancer après
 * chaque changement d'ACL côté DSI, avant de réessayer depuis l'interface.
 *
 * Constat du 23/12/2026 (cs-usr-manager) : écriture sur nickName,
 * mailAlternateAddress, mailForwardingAddress ; PAS sur deliveryMode.
 *
 * Piège de l'encodage : la valeur du contrôle est la chaîne brute
 * « dn:<DN> » en OCTET STRING, PAS une séquence BER comme le laisse croire la
 * spécification — sinon « subject is not dnAuthzId ».
 *
 * Lettres rendues par attribut : r lecture, s recherche, c comparaison,
 * w écriture (ajout/remplacement), o suppression de valeur, W/O self-write.
 *
 * Il n'écrit rien et peut tourner en prod sans risque.
 *
 * Usage (lit LDAP_WRITE_DN ou LDAP_WRITE_UID, et LDAP_WRITE_PASS, dans .env) :
 *   cd /opt/karavundoboard/server && node scripts/probe-ldap-rights.js [uid]
 * uid : la fiche à examiner (défaut ttest). Code de sortie 1 si un droit manque.
 */
require('dotenv').config();
const { Client, Control } = require('ldapts');

const URL  = process.env.LDAP_SERVER_URL || 'ldaps://ldap.in.karavel.com:636';
const BASE = process.env.LDAP_BASE || 'dc=karavel,dc=com';
const uid  = process.argv[2] || 'ttest';

// Ce que /api/ldap/apply écrit (server/index.js). À tenir égal au code.
const ACCOUNT_ATTRS = ['nickName', 'mailAlternateAddress', 'mailForwardingAddress', 'deliveryMode'];
// Un groupe représentatif par type : l'ACL se pose par branche, pas par groupe.
const GROUPS = [
  { ou: 'Groups',     cn: 'vendeurs-agence', attr: 'memberUid' },
  { ou: 'mailgroups', cn: 'salarie-karavel', attr: 'uniqueMember' },
  { ou: 'roles',      cn: 'vendeur_agence',  attr: 'uniqueMember' },
];

class GetEffectiveRights extends Control {
  constructor(dn) { super('1.3.6.1.4.1.42.2.27.9.5.2', { critical: true }); this.dn = dn; }
  writeControl(writer) { writer.writeString(`dn:${this.dn}`); }
}

const esc = (v) => String(v).replace(/[\\*()\0]/g, c => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const parseRights = (v) => Object.fromEntries(String(v || '').split(/,\s*/).filter(Boolean)
  .map(s => { const i = s.indexOf(':'); return [s.slice(0, i).toLowerCase(), s.slice(i + 1)]; }));

async function main() {
  const pass = process.env.LDAP_WRITE_PASS;
  if (!pass || !(process.env.LDAP_WRITE_DN || process.env.LDAP_WRITE_UID)) {
    throw new Error('LDAP_WRITE_DN (ou LDAP_WRITE_UID) et LDAP_WRITE_PASS requis dans .env');
  }
  const c = new Client({ url: URL, timeout: 15000, connectTimeout: 10000 });
  try {
    let dn = process.env.LDAP_WRITE_DN;
    if (!dn) {
      const { searchEntries } = await c.search(BASE, { filter: `(uid=${esc(process.env.LDAP_WRITE_UID)})`, attributes: ['1.1'] });
      if (!searchEntries[0]) throw new Error(`Compte ${process.env.LDAP_WRITE_UID} introuvable`);
      dn = searchEntries[0].dn;
    }
    await c.bind(dn, pass);
    console.log(`Compte d'écriture : ${dn}\nServeur : ${URL}\n`);

    const rights = async (base, filter, attrs) => {
      const { searchEntries } = await c.search(base, {
        filter, attributes: [...attrs, 'attributeLevelRights'],
      }, new GetEffectiveRights(dn));
      return searchEntries[0] ? { dn: searchEntries[0].dn, r: parseRights(searchEntries[0].attributeLevelRights) } : null;
    };

    let missing = 0;
    const line = (label, attr, r) => {
      const v = r[attr.toLowerCase()] || 'none';
      const ok = v.includes('w');
      if (!ok) missing++;
      console.log(`  ${ok ? 'OK  ' : 'NON '} ${label.padEnd(28)} ${v}`);
    };

    const acc = await rights(`ou=People,${BASE}`, `(uid=${esc(uid)})`, ACCOUNT_ATTRS);
    if (!acc) throw new Error(`Fiche ${uid} introuvable`);
    console.log(`Fiche ${uid} (${acc.dn}) :`);
    for (const a of ACCOUNT_ATTRS) line(a, a, acc.r);

    console.log('\nGroupes :');
    for (const g of GROUPS) {
      const res = await rights(`ou=${g.ou},${BASE}`, `(cn=${esc(g.cn)})`, [g.attr]);
      if (!res) { console.log(`  ??   ${g.ou}/${g.cn} introuvable`); continue; }
      line(`${g.ou}/${g.cn} · ${g.attr}`, g.attr, res.r);
    }

    console.log(missing ? `\n${missing} droit(s) d'écriture manquant(s).` : '\nTous les droits nécessaires sont accordés.');
    process.exitCode = missing ? 1 : 0;
  } finally {
    await c.unbind().catch(() => {});
  }
}

main().catch(err => { console.error('Erreur :', err.message); process.exit(2); });
