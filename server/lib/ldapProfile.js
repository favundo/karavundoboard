// Application d'un « profil LDAP » à un compte créé par la RH (onglet Arrivées).
//
// Un profil est un COMPTE MODÈLE tenu dans ldapadm par les techniciens (inactif,
// jamais utilisé) : on recopie ses groupes Unix, mailgroups et rôles. Les alias
// et le renvoi ne peuvent pas vivre dans un compte — « {pseudo}@promovacances.com »
// n'est pas une adresse — ils sont donc écrits ici, dans RULES.
//
// Ce module ne parle pas au LDAP : il calcule le plan (ce qui sera ajouté) à
// partir de fiches déjà lues, pour être testé sans réseau
// (src/test/ldapProfile.test.ts). La lecture et l'écriture sont dans index.js.
//
// Principe : on AJOUTE, on ne retire ni ne remplace rien de ce que la RH a mis.
// Une valeur déjà présente et différente (un autre renvoi) est gardée et
// signalée. Seule exception : un pseudo saisi différent de celui de la fiche le
// remplace, et les alias tirés de l'ancien partent avec lui (correction d'une
// erreur de saisie — le compte est encore inactif). Le compte n'est ni activé, ni doté d'un mot de passe :
// c'est au technicien, ensuite, dans ldapadm.

// ─── Règles e-mail, par compte modèle ────────────────────────────────────────
// Source : « regles profil.xlsx » fourni le 02/12/2026. Variables : {pseudo}
// {login} {prenom} {nom} — en minuscules, sans accents, espaces et apostrophes
// en tirets (« Jean Pierre » → « jean-pierre »). L'alias prenom.nom est posé
// par la RH à la création : il n'est pas dans les règles et il est gardé.
//
// Un modèle sans règle ici reste applicable (groupes, mailgroups, rôles), mais
// alias et renvoi ne sont pas touchés, et la fenêtre le dit : mieux vaut un
// champ vide qu'une adresse devinée.
const FORWARD_O365 = '{login}@karavel.onmicrosoft.com';
const RULES = {
  kvendeurpmvc: {
    aliases: ['{pseudo}@karavel.com', '{pseudo}@promovacances.com'],
    forward: FORWARD_O365, forwardOnly: true, pseudoRequired: true,
  },
  kvendeurfbk: {
    aliases: ['{pseudo}@agence.fram.fr', '{login}@agence.fram.fr'],
    forward: FORWARD_O365, forwardOnly: true, pseudoRequired: true,
  },
  // kvendeurintelcia : règles e-mail à venir.
};
const NO_RULE = { aliases: [], forward: null, forwardOnly: false, pseudoRequired: false, missing: true };

function ruleFor(modelUid) {
  return RULES[String(modelUid || '').toLowerCase()] || NO_RULE;
}

// ─── Poste : vendeur ou responsable d'agence ─────────────────────────────────
// Les modèles sont des vendeurs. Un responsable (règles du 02/12/2026) :
//  - garde vendeurs-agence et reçoit EN PLUS responsables-agences ;
//  - voit le rôle vendeur REMPLACÉ par responsable_agence, quand le modèle l'a.
//    Sans rôle vendeur (FBK), responsable_agence s'ajoute aux rôles du modèle.
const POSTES = {
  vendeur: { label: 'Vendeur', add: {}, replace: {} },
  responsable: {
    label: "Responsable d'agence",
    add:     { unix: ['responsables-agences'], roles: ['responsable_agence'] },
    replace: { roles: [['vendeur', 'responsable_agence']] },
  },
};

/** Devine le poste d'après la fonction saisie par la RH ; modifiable ensuite. */
function guessPoste(fonction) {
  return /responsable|directeur|directrice|chef d.agence|manager/i.test(String(fonction || '')) ? 'responsable' : 'vendeur';
}

/**
 * Applique le poste aux adhésions du modèle : retire ce qui est propre au
 * vendeur et rend les noms (cn) à ajouter à la place, que l'appelant résout
 * en DN dans le LDAP.
 */
function adjustForPoste(memberships, poste) {
  const def = POSTES[poste] || POSTES.vendeur;
  const out = { unix: [...(memberships.unix || [])], mailgroups: [...(memberships.mailgroups || [])], roles: [...(memberships.roles || [])] };
  const toResolve = { unix: [], mailgroups: [], roles: [] };
  for (const [kind, pairs] of Object.entries(def.replace)) {
    for (const [from] of pairs) out[kind] = out[kind].filter(g => lc(g.cn) !== lc(from));
  }
  for (const [kind, names] of Object.entries(def.add)) {
    for (const to of names) {
      if (!out[kind].some(g => lc(g.cn) === lc(to)) && !toResolve[kind].includes(to)) toResolve[kind].push(to);
    }
  }
  return { memberships: out, toResolve };
}

// ─── Gabarits ────────────────────────────────────────────────────────────────

function slug(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().trim()
    .replace(/[\s'’_]+/g, '-')
    .replace(/[^a-z0-9.-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Rend un gabarit, ou null si une variable qu'il emploie est vide. */
function renderTemplate(tpl, vars) {
  let missing = false;
  const out = String(tpl).replace(/\{(\w+)\}/g, (_, k) => {
    const v = slug(vars[k]);
    if (!v) missing = true;
    return v;
  });
  return missing ? null : out;
}

const PSEUDO_RE = /^[a-z0-9][a-z0-9.-]{0,30}$/;

// ─── Plan ────────────────────────────────────────────────────────────────────

const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
const first = (v) => asList(v)[0] || null;
const lc = (s) => String(s).toLowerCase();

const KINDS = [
  { key: 'unix',       label: 'Groupes Unix', memberAttr: 'memberUid' },
  { key: 'mailgroups', label: 'Mailgroups',   memberAttr: 'uniqueMember' },
  { key: 'roles',      label: 'Rôles',        memberAttr: 'uniqueMember' },
];

/**
 * Le groupe Unix personnel d'un compte (même nom que lui, ou son gidNumber)
 * ne se recopie pas : celui du modèle n'a rien à faire sur l'arrivée.
 */
function isPersonalGroup(group, account) {
  return lc(group.cn) === lc(account.uid)
    || (group.gidNumber != null && String(group.gidNumber) === String(account.gidNumber));
}

/**
 * @param target   fiche LDAP de l'arrivée (dn, uid, givenName, sn, nickName,
 *                 mailAlternateAddress, mailForwardingAddress, deliveryMode, gidNumber)
 * @param model    fiche du compte modèle (dn, uid, gidNumber)
 * @param modelMemberships / targetMemberships  { unix, mailgroups, roles } :
 *                 listes de { dn, cn, gidNumber? }
 * @param pseudo   saisi dans la fenêtre (vide = on garde celui de la fiche)
 * @param takenAliases  { 'adresse': 'uid du propriétaire' } — alias déjà portés
 *                 par un AUTRE compte (recherche faite par l'appelant)
 * @param pseudoHolders  fiches des comptes qui portent déjà ce pseudo
 *                 (uid, displayName/cn, physicalDeliveryOfficeName, accountStatus)
 *
 * Un pseudo n'est PAS unique : AB Croisière, entité à part, partage des pseudos
 * avec les agences Karavel (deux « ines » au 03/12/2026, 27 pseudos partagés
 * sur 824 comptes actifs). Ce qui ne se partage pas, ce sont les alias qui en
 * découlent — ils sont vérifiés plus haut. Les homonymes sont donc seulement
 * montrés, avec leur établissement, jamais bloquants.
 */
function buildPlan({ target, model, modelMemberships, targetMemberships, pseudo, takenAliases = {}, pseudoHolders = [], rule }) {
  rule = rule || ruleFor(model.uid);
  const errors = [];
  const warnings = [];
  if (rule.missing) warnings.push(`Pas de règle e-mail pour ${model.uid} : alias et renvoi ne sont pas touchés.`);
  const attributes = [];

  // Pseudo
  const currentPseudo = first(target.nickName);
  const wanted = slug(pseudo) || null;
  let effectivePseudo = currentPseudo;
  if (wanted && !PSEUDO_RE.test(wanted)) {
    errors.push(`Pseudo « ${pseudo} » invalide (lettres, chiffres, point ou tiret).`);
  } else if (wanted && currentPseudo && lc(currentPseudo) !== wanted) {
    // Correction d'un pseudo mal saisi (demandé le 23/12/2026). Seule exception
    // au « on ajoute, on ne retire rien » : le compte est encore inactif (vérifié
    // par l'appelant), et seuls les alias TIRÉS de l'ancien pseudo partent.
    effectivePseudo = wanted;
    attributes.push({ attr: 'nickName', label: 'Pseudo', op: 'replace', before: [currentPseudo], add: [wanted], remove: [] });
    warnings.push(`Pseudo changé : « ${currentPseudo} » → « ${wanted} ». Les alias tirés de « ${currentPseudo} » sont retirés.`);
  } else if (wanted && !currentPseudo) {
    effectivePseudo = wanted;
    attributes.push({ attr: 'nickName', label: 'Pseudo', op: 'replace', before: [], add: [wanted], remove: [] });
  }
  if (rule.pseudoRequired && !effectivePseudo) {
    errors.push('Ce profil demande un pseudo.');
  }

  const vars = { pseudo: effectivePseudo, login: target.uid, prenom: first(target.givenName), nom: first(target.sn) };

  // Alias
  const currentAliases = asList(target.mailAlternateAddress);
  // Alias de l'ancien pseudo : ceux qu'une règle, n'importe laquelle (le modèle
  // a pu changer aussi), aurait tirés de lui. Jamais l'alias prenom.nom de la
  // RH ni une adresse saisie à la main, qui ne dépendent pas du pseudo.
  const oldAliases = new Set();
  if (currentPseudo && effectivePseudo && lc(currentPseudo) !== lc(effectivePseudo)) {
    for (const r of Object.values(RULES)) {
      for (const tpl of r.aliases.filter(t => t.includes('{pseudo}'))) {
        const a = renderTemplate(tpl, { ...vars, pseudo: currentPseudo });
        if (a) oldAliases.add(lc(a));
      }
    }
  }
  const removedAliases = currentAliases.filter(a => oldAliases.has(lc(a)));
  const have = new Set(currentAliases.filter(a => !oldAliases.has(lc(a))).map(lc));
  const newAliases = [];
  for (const tpl of rule.aliases) {
    const a = renderTemplate(tpl, vars);
    if (!a || have.has(lc(a))) continue;
    const owner = takenAliases[lc(a)];
    if (owner && lc(owner) !== lc(target.uid)) {
      errors.push(`L'alias ${a} est déjà porté par ${owner}.`);
      continue;
    }
    have.add(lc(a));
    newAliases.push(a);
  }
  if (newAliases.length || removedAliases.length) {
    attributes.push({ attr: 'mailAlternateAddress', label: 'Aliases e-mail', op: 'add', before: currentAliases, add: newAliases, remove: removedAliases });
  }

  // Renvoi
  const currentForward = first(target.mailForwardingAddress);
  const forward = rule.forward ? renderTemplate(rule.forward, vars) : null;
  if (forward && !currentForward) {
    attributes.push({ attr: 'mailForwardingAddress', label: 'Renvoi e-mail', op: 'replace', before: [], add: [forward], remove: [] });
  } else if (forward && lc(currentForward) !== lc(forward)) {
    warnings.push(`Renvoi déjà posé vers ${currentForward} : il est gardé (le profil voudrait ${forward}).`);
  }

  // Renvoi uniquement
  const currentMode = first(target.deliveryMode);
  if (rule.forwardOnly && currentMode !== 'forwardOnly') {
    attributes.push({ attr: 'deliveryMode', label: 'Renvoi uniquement', op: 'replace', before: currentMode ? [currentMode] : [], add: ['forwardOnly'], remove: [] });
  }

  // Groupes, mailgroups, rôles
  const groups = {};
  for (const k of KINDS) {
    const mine = new Set((targetMemberships[k.key] || []).map(g => lc(g.dn)));
    const fromModel = (modelMemberships[k.key] || [])
      .filter(g => !(k.key === 'unix' && isPersonalGroup(g, model)));
    groups[k.key] = {
      label: k.label,
      memberAttr: k.memberAttr,
      keep: (targetMemberships[k.key] || []).map(g => g.cn).sort((a, b) => a.localeCompare(b)),
      add: fromModel.filter(g => !mine.has(lc(g.dn)))
        .sort((a, b) => String(a.cn).localeCompare(String(b.cn))),
    };
  }

  const count = attributes.reduce((n, a) => n + a.add.length + a.remove.length, 0)
    + KINDS.reduce((n, k) => n + groups[k.key].add.length, 0);

  const homonyms = effectivePseudo ? pseudoHolders
    .filter(h => lc(first(h.uid) || '') !== lc(target.uid))
    .filter(h => asList(h.nickName).some(n => lc(n) === lc(effectivePseudo)))
    .map(h => ({
      uid: first(h.uid),
      name: first(h.cn) || first(h.displayName) || first(h.uid),
      etablissement: first(h.physicalDeliveryOfficeName),
      active: lc(first(h.accountStatus) || '') === 'active',
    }))
    .sort((a, b) => String(a.uid).localeCompare(String(b.uid))) : [];

  return { model: model.uid, pseudo: effectivePseudo, attributes, groups, count, errors, warnings, homonyms };
}

/** Valeur d'adhésion à écrire dans un groupe, selon son type. */
function memberValue(kindKey, target) {
  return kindKey === 'unix' ? target.uid : target.dn;
}

module.exports = { buildPlan, renderTemplate, slug, ruleFor, memberValue, isPersonalGroup, adjustForPoste, guessPoste, POSTES, RULES, KINDS };
