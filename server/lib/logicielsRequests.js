// Demandes d'une arrivée (boutons « Logiciels » et « Téléphone » de l'onglet
// Arrivées, distingués par `group`) : chaque logiciel coché ouvre un ticket RT dans la file de l'équipe
// qui le gère, lié au ticket d'arrivée (RefersTo) — ou, pour ceux qui n'ont pas
// de file RT (`mail`), envoie un mail à la personne qui le gère.
//
// Ce module ne parle ni à RT ni au LDAP : il dit quoi demander, rédige le
// ticket et lit les réponses RT, pour être testé sans réseau
// (src/test/logicielsRequests.test.ts). La lecture et l'envoi sont dans index.js.
//
// Le lien RefersTo vers le ticket d'arrivée n'est pas décoratif : c'est lui qui
// permet de retrouver une demande déjà envoyée, et donc de ne pas la doubler.
// Pas de table à tenir — RT est la seule source. Un mail ne se retrouve pas : sa
// date d'envoi est gardée dans arrivees_workflow, colonne `mail.sentColumn`.

// Ce que le ticket peut porter. Le pseudo vient du LDAP (posé par l'outil
// « Compléter le compte LDAP ») ; nom, prénom et login viennent du ticket RH.
const FIELD_LABELS = { uid: 'UID', pseudo: 'Pseudo', nom: 'Nom', prenom: 'Prénom', service: 'Service' };

// Services attendus par l'équipe Téléphonie (liste fournie le 24/12/2026). Le
// service écrit par la RH ne suit pas cette liste : le technicien choisit.
const SERVICES_TEL = [
  'Administration et finance', 'Agence', 'Backoffice', 'CE', 'Call center AB',
  'Communication et Design', 'Data Client', 'Design', 'Direction Produit',
  "Direction d'exploitation", 'Groupes', 'Informatique', 'Juridique', 'Marketing',
  'Presidence', 'Production', 'Qualite', 'Relation Client', 'Ressources Humaines',
];

const LOGICIELS = [
  {
    id: 'venteboo',
    label: 'Flag venteboo',
    queue: process.env.RT_PARADOX_QUEUE || 'Paradox',
    subject: 'Demande de création de flag',
    fields: ['uid', 'pseudo', 'nom', 'prenom'],
    intro: 'Merci de créer le flag venteboo pour :',
  },
  {
    // Pas de file RT : un mail au responsable du catalogue (24/12/2026).
    id: 'catalogue',
    label: 'Catalogue produit',
    subject: "Demande d'accès au catalogue produit",
    fields: ['nom', 'prenom', 'uid'],
    mail: {
      to: process.env.CATALOGUE_MAIL_TO || 'sgal@karavel.com',
      toName: 'Stéphane',
      sentColumn: 'catalogue_mail_at',
      // Le mail l'affirme : la fenêtre le rappelle avant l'envoi.
      precondition: "Le mail dit « User déjà ajouté à sql prod » : vérifie que c'est fait avant d'envoyer.",
      body: (v) => [
        'Bonjour Stephane,', '',
        'Besoin d’accès au cat produit pour :', '',
        v.nom, v.prenom, v.uid, '',
        'User déjà ajouté à sql prod.', '',
        'Merci par avance à toi et bonne journée.',
      ],
    },
  },
  {
    // Facultatif : seulement pour les arrivées avec un portable Karavel.
    id: 'vpn',
    label: 'VPN',
    queue: process.env.RT_SYSADMIN_QUEUE || 'Sysadmin',
    subject: 'Demande de creation de certifs vpn',
    fields: ['uid'],
    body: (v) => [
      'Bonjour,', '',
      `Merci de créer les certificats VPN en full access pour : ${v.uid}`,
      'Pour installation sur pc portable Karavel.', '',
      'Merci par avance à vous et bonne journée.',
    ],
  },
  {
    // Bouton « Téléphone ». La file RT s'appelle « Telephonie », sans accents.
    id: 'telephone',
    group: 'telephone',
    label: 'Log téléphonique',
    queue: process.env.RT_TELEPHONIE_QUEUE || 'Telephonie',
    subject: 'Demande de creation de log tel',
    fields: ['uid', 'nom', 'prenom', 'pseudo', 'service'],
    optional: ['pseudo'],
    choices: { service: SERVICES_TEL },
    intro: 'Merci de créer les Logs téléphoniques pour :',
    closing: 'Merci par avance à vous et bonne journée.',
  },
];

/** Les demandes d'un bouton : « logiciels » (par défaut) ou « telephone ». */
const byGroup = (group) => LOGICIELS.filter(l => (l.group || 'logiciels') === group);

const byId = (id) => LOGICIELS.find(l => l.id === id) || null;

const emptyFields = (logiciel, person) =>
  (logiciel.fields || []).filter(f => !String(person[f] ?? '').trim());

/** Champs requis absents de la personne (pseudo pas encore posé, login manquant…). */
function missingFields(logiciel, person) {
  return emptyFields(logiciel, person)
    .filter(f => !(logiciel.optional || []).includes(f) && !logiciel.choices?.[f]);
}

/**
 * Les champs choisis par le technicien dans une liste fermée. Ce qui n'est pas
 * dans la liste est refusé, jamais remplacé par la valeur du ticket RH.
 */
function resolveChoices(logiciel, given) {
  const values = {};
  const invalid = [];
  for (const [field, options] of Object.entries(logiciel.choices || {})) {
    if (options.includes(given?.[field])) values[field] = given[field];
    else invalid.push(field);
  }
  return { values, invalid };
}

/** Champs facultatifs absents : la demande part sans eux. */
function missingOptional(logiciel, person) {
  return emptyFields(logiciel, person).filter(f => (logiciel.optional || []).includes(f));
}

const fieldValues = (logiciel, person) =>
  Object.fromEntries(logiciel.fields.map(f => [f, oneLine(person[f])]));

/** Corps du ticket, texte brut : le texte propre au logiciel, sinon la liste des champs. */
function ticketText(logiciel, person) {
  if (logiciel.body) return logiciel.body(fieldValues(logiciel, person)).join('\n');
  const skipped = missingOptional(logiciel, person);
  const lines = (logiciel.fields || []).filter(f => !skipped.includes(f)).map(f => `${FIELD_LABELS[f]} : ${String(person[f] ?? '').trim()}`);
  return ['Bonjour,', '', logiciel.intro, ...lines, '', logiciel.closing || 'Merci par avance à vous.'].join('\n');
}

/** Corps du mail, texte brut. */
function mailText(logiciel, person) {
  return logiciel.mail.body(fieldValues(logiciel, person)).join('\n');
}

// Une valeur du formulaire REST 1.0 de RT tient sur une ligne : les suivantes
// sont des continuations, préfixées d'une espace (une ligne vide devient « »).
// Un retour chariot ou un saut de ligne dans un champ d'une ligne ouvrirait un
// nouveau champ : on les écrase.
const oneLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();

function rtCreateForm({ queue, requestor, subject, text }) {
  const body = String(text).replace(/\r/g, '').split('\n').map((l, i) => (i === 0 ? l : ` ${l}`)).join('\n');
  return [
    'id: ticket/new',
    `Queue: ${oneLine(queue)}`,
    `Requestor: ${oneLine(requestor)}`,
    `Subject: ${oneLine(subject)}`,
    `Text: ${body}`,
  ].join('\n');
}

/** Numéro du ticket créé, ou null si RT a refusé (le corps dit pourquoi). */
function parseCreated(response) {
  const s = String(response || '');
  if (!/^RT\/[\d.]+ 200/.test(s)) return null;
  const m = s.match(/# Ticket (\d+) created/);
  return m ? m[1] : null;
}

/** La réponse RT d'une modification de liens. */
function linksUpdated(response) {
  const s = String(response || '');
  return /^RT\/[\d.]+ 200/.test(s) && /# Links for ticket \d+ updated/i.test(s);
}

// Requête TicketSQL : les demandes déjà faites pour une arrivée.
function existingQuery(logiciel, arriveeId) {
  const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `Queue = '${esc(logiciel.queue)}' AND Subject = '${esc(logiciel.subject)}' AND RefersTo = '${Number(arriveeId)}'`;
}

module.exports = { LOGICIELS, byId, byGroup, missingFields, missingOptional, resolveChoices, ticketText, mailText, rtCreateForm, parseCreated, linksUpdated, existingQuery };
