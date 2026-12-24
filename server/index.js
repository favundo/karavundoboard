require('dotenv').config();
const express = require('express');
const nodemailer = require('nodemailer');
const cron = require('node-cron');
const http = require('http');
const https = require('https');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(express.json());

// ─── Identité de l'utilisateur connecté ───────────────────
//
// Un SPA ne peut pas lire les en-têtes de sa propre page : il lui faut un
// aller-retour pour savoir qui il est. Authelia renseigne Remote-User,
// Remote-Groups, Remote-Name et Remote-Email, et Nginx les RÉÉCRIT vers ce
// serveur (voir authelia-authrequest.conf).
//
// Ces en-têtes ne sont dignes de confiance que parce que DEUX conditions sont
// réunies. Si l'une saute, n'importe qui peut se faire passer pour n'importe
// quel technicien :
//   1. Nginx écrase tout Remote-* venu du client, il ne se contente pas d'ajouter
//   2. ce serveur n'écoute que sur 127.0.0.1 (voir app.listen en fin de fichier)

const GROUP_TECH  = process.env.AUTH_GROUP_TECH  || 'karinventaire-tech';
const GROUP_ADMIN = process.env.AUTH_GROUP_ADMIN || 'karinventaire-admin';

app.get('/api/me', (req, res) => {
  const uid = req.get('Remote-User');

  // En développement il n'y a pas d'Authelia devant. DEV_USER doit être posé
  // explicitement dans server/.env — absent en production, la bascule ne peut
  // donc pas s'y déclencher par accident.
  if (!uid && process.env.DEV_USER) {
    const groups = (process.env.DEV_GROUPS || `${GROUP_TECH},${GROUP_ADMIN}`)
      .split(',').map(g => g.trim()).filter(Boolean);
    return res.json({
      authenticated: true,
      dev: true,
      uid: process.env.DEV_USER,
      displayName: process.env.DEV_USER,
      email: null,
      groups,
      isTech: groups.includes(GROUP_TECH),
      isAdmin: groups.includes(GROUP_ADMIN),
    });
  }

  if (!uid) {
    return res.status(401).json({ authenticated: false });
  }

  const groups = (req.get('Remote-Groups') || '')
    .split(',').map(g => g.trim()).filter(Boolean);

  res.json({
    authenticated: true,
    dev: false,
    uid,
    displayName: req.get('Remote-Name') || uid,
    email: req.get('Remote-Email') || null,
    groups,
    isTech: groups.includes(GROUP_TECH),
    isAdmin: groups.includes(GROUP_ADMIN),
  });
});

// ─── ESET Proxy ───────────────────────────────────────────

let _esetToken = null;
let _esetTokenExpiry = 0;

async function esetGetToken() {
  if (_esetToken && Date.now() < _esetTokenExpiry) return _esetToken;
  const base = process.env.ESET_URL || 'https://antivirus03.in.karavel.com:9443';
  const body = JSON.stringify({ username: process.env.ESET_USER, password: process.env.ESET_PASS });
  const token = await new Promise((resolve, reject) => {
    const url = new URL('/GetTokens', base);
    const req = https.request({
      hostname: url.hostname, port: url.port || 443,
      path: '/GetTokens', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      rejectUnauthorized: false,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {

        try {
          const json = JSON.parse(data);
          const t = json.token ?? json.access_token ?? json.Token ?? json.accessToken;
          if (!t) return reject(new Error(`No token in response: ${data.slice(0, 200)}`));
          resolve(t);
        } catch (e) { reject(new Error(`Token parse error: ${data.slice(0, 200)}`)); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
  _esetToken = token;
  _esetTokenExpiry = Date.now() + 50 * 60 * 1000;
  return token;
}

async function esetFetch(path) {
  const token = await esetGetToken();
  const base = process.env.ESET_URL || 'https://antivirus03.in.karavel.com:9443';
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: url.hostname, port: url.port || 443,
      path: url.pathname + url.search,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      rejectUnauthorized: false,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, data: null, raw: data.slice(0, 300) }); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// Cache devices 5 min pour éviter de spammer l'API à chaque FichePoste
let _esetDeviceCache = null;
let _esetDeviceCacheExpiry = 0;

async function esetGetAllDevices() {
  if (_esetDeviceCache && Date.now() < _esetDeviceCacheExpiry) return _esetDeviceCache;
  // /v1/devices rend l'objet COMPLET — operatingSystem, statut, IP — là où
  // /v1/device_groups/{racine}/devices ne rend que displayName, groupUuid et
  // uuid, obligeant à un aller-retour de détail par poste. Les deux rendent
  // exactement le même parc : 904 devices en une page, mesuré le 16/09/2026 par
  // scripts/probe-eset-fields.js. (L'ancienne version passait par le groupe
  // racine « Tous » en récursif ; itérer les 4 groupes conteneurs ratait ~111
  // postes rangés ailleurs, ce piège-là reste d'actualité si on y revient.)
  const allDevices = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ pageSize: '1000' });
    if (pageToken) params.set('pageToken', pageToken);
    const { data: devData } = await esetFetch(`/v1/devices?${params}`);
    const devices = devData?.devices ?? devData?.items ?? [];
    allDevices.push(...devices);
    pageToken = devData?.nextPageToken ?? '';
  } while (pageToken);
  _esetDeviceCache = allDevices;
  _esetDeviceCacheExpiry = Date.now() + 5 * 60 * 1000;
  return allDevices;
}

const ESET_STATUS = {
  DEVICE_FUNCTIONALITY_STATUS_OK:      { label: 'Protégé',       color: 'green'  },
  DEVICE_FUNCTIONALITY_STATUS_WARNING: { label: 'Avertissement', color: 'yellow' },
  DEVICE_FUNCTIONALITY_STATUS_ERROR:   { label: 'Non protégé',   color: 'red'    },
};


app.get('/api/eset/computer', async (req, res) => {
  const { dns } = req.query;
  if (!dns) return res.status(400).json({ error: 'Paramètre dns requis' });
  if (!process.env.ESET_USER || !process.env.ESET_PASS) {
    return res.status(503).json({ error: 'ESET_USER / ESET_PASS non configurés' });
  }
  try {
    const devices = await esetGetAllDevices();
    const shortName = dns.split('.')[0].toLowerCase();
    const match = devices.find(d => {
      const n = (d.displayName ?? '').toLowerCase();
      return n === dns.toLowerCase() || n === shortName || n.startsWith(shortName + '.');
    });
    if (!match) return res.status(404).json({ error: 'Ordinateur non trouvé dans ESET' });

    // Fetch détails complets du device
    const { data: detailData } = await esetFetch(`/v1/devices/${match.uuid}`);
    const c = detailData?.device ?? detailData;
    if (!c) return res.status(404).json({ error: 'Détails device ESET introuvables' });

    const status = c.functionalityStatus ?? null;
    const esetUrl = process.env.ESET_URL || 'https://antivirus03.in.karavel.com:9443';
    const avProduct = (c.activeProducts ?? [])[0];

    res.json({
      uuid:              c.uuid,
      name:              c.displayName,
      ip:                c.primaryLocalIpAddress ?? null,
      protectionStatus:  status,
      statusLabel:       ESET_STATUS[status]?.label ?? String(status ?? '?'),
      statusColor:       ESET_STATUS[status]?.color ?? 'gray',
      problemCount:      c.functionalityProblemCount ?? 0,
      antivirusVersion:  avProduct?.version ?? null,
      lastConnectedTime: c.lastSyncTime ?? null,
      operatingSystem:   c.operatingSystem?.displayName ?? null,
      loggedInUsers:     null,
      consoleUrl: `${esetUrl}/protect/computers/detail/${c.uuid}`,
    });
  } catch (err) {
    console.error('[eset]', err.message);
    res.status(500).json({ error: 'Erreur connexion ESET' });
  }
});

// ─── OCS Inventory Proxy ──────────────────────────────────

const { parseMonitors } = require('./lib/ocsMonitors');

async function ocsFetch(path) {
  const base = process.env.OCS_URL || 'http://gestion-desktop.in.karavel.com';
  const auth = Buffer.from(`${process.env.OCS_USER}:${process.env.OCS_PASS}`).toString('base64');
  const url = new URL(path, base);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      rejectUnauthorized: false,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, data: null, raw: data.slice(0, 600) }); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// Endpoint de diagnostic — accès interne uniquement
app.get('/api/ocs/debug', async (req, res) => {
  if (!process.env.OCS_USER || !process.env.OCS_PASS) {
    return res.json({ error: 'OCS_USER / OCS_PASS non configurés' });
  }
  const { dns } = req.query;
  const shortName = dns ? dns.split('.')[0] : 'TEST';
  try {
    const results = {};

    // 1. Ping : liste les 2 premiers ordinateurs pour vérifier accès + format
    const ping = await ocsFetch('/ocsapi/v1/computers?limit=2');
    results.ping = { status: ping.status, raw: ping.raw ?? null, dataKeys: ping.data ? Object.keys(ping.data) : null, sample: ping.data };

    // 2. Recherche par nom via l'endpoint /search (renvoie une liste d'IDs)
    const qs1 = new URLSearchParams({ start: '0', limit: '20', NAME: shortName.toUpperCase() });
    const r1 = await ocsFetch(`/ocsapi/v1/computers/search?${qs1}`);
    results.searchUpper = { status: r1.status, raw: r1.raw ?? null, ids: ocsExtractIds(r1.data), data: r1.data };

    const qs2 = new URLSearchParams({ start: '0', limit: '20', NAME: shortName.toLowerCase() });
    const r2 = await ocsFetch(`/ocsapi/v1/computers/search?${qs2}`);
    results.searchLower = { status: r2.status, raw: r2.raw ?? null, ids: ocsExtractIds(r2.data), data: r2.data };

    // 3. Détail du premier ID trouvé
    const firstId = ocsExtractIds(r1.data)[0] ?? ocsExtractIds(r2.data)[0] ?? null;
    if (firstId != null) {
      const r3 = await ocsFetch(`/ocsapi/v1/computer/${firstId}`);
      results.detail = { id: firstId, status: r3.status, raw: r3.raw ?? null, data: r3.data };
    }

    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// OCS 2.x retourne { "ID": { hardware: {...}, bios: [], drives: [], ... } }
function ocsExtractEntry(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const keys = Object.keys(data);
  if (!keys.length) return null;
  return data[keys[0]] ?? null;
}

// /computers/search renvoie uniquement une liste d'IDs : [ { "ID": 16 }, ... ]
function ocsExtractIds(data) {
  if (!Array.isArray(data)) return [];
  return data.map(x => x?.ID).filter(v => v != null);
}

function ocsParseComputer(entry) {
  const hw = entry?.hardware ?? {};
  const bios = (entry?.bios ?? [])[0] ?? {};
  // Disque système : on cherche la lettre C: (LETTER vaut "C:/" dans OCS)
  const drives = entry?.drives ?? [];
  const sysDrive = drives.find(d => (d.LETTER ?? '').toUpperCase().startsWith('C:')) ?? null;

  return {
    id:            hw.ID         ?? null,
    name:          hw.NAME       ?? null,
    lastInventory: hw.LASTDATE   ?? hw.LASTCOME ?? null,
    osName:        hw.OSNAME     ?? null,
    ipAddress:     hw.IPADDR     ?? hw.IPSRC    ?? null,
    totalRam:      hw.MEMORY     ? parseInt(hw.MEMORY, 10) : null,
    cpuName:       hw.PROCESSORT ?? null,
    userId:        hw.USERID     ?? null,
    manufacturer:  bios.SMANUFACTURER ?? null,
    model:         bios.SMODEL        ?? null,
    diskTotal:     sysDrive?.TOTAL != null ? parseInt(sysDrive.TOTAL, 10) : null,
    diskFree:      sysDrive?.FREE  != null ? parseInt(sysDrive.FREE, 10)  : null,
  };
}

app.get('/api/ocs/computer', async (req, res) => {
  const { dns } = req.query;
  if (!dns) return res.status(400).json({ error: 'Paramètre dns requis' });
  if (!process.env.OCS_USER || !process.env.OCS_PASS) {
    return res.status(503).json({ error: 'OCS_USER / OCS_PASS non configurés' });
  }
  try {
    const shortName = dns.split('.')[0];
    const base = process.env.OCS_URL || 'http://gestion-desktop.in.karavel.com';

    // 1) Recherche par nom — l'endpoint /search ne renvoie QUE des IDs (LIKE sur la table hardware)
    let ids = [];
    for (const name of [shortName.toUpperCase(), shortName.toLowerCase(), shortName]) {
      const qs = new URLSearchParams({ start: '0', limit: '20', NAME: name });
      const { data } = await ocsFetch(`/ocsapi/v1/computers/search?${qs}`);
      ids = ocsExtractIds(data);
      if (ids.length) break;
    }

    if (!ids.length) {
      console.warn(`[ocs] Poste non trouvé : ${shortName}`);
      return res.status(404).json({ error: 'Ordinateur non trouvé dans OCS' });
    }

    // 2) Détails de chaque candidat : on privilégie la correspondance exacte du nom
    //    (la recherche OCS est un LIKE, elle peut renvoyer plusieurs machines proches)
    const sl = shortName.toLowerCase();
    let found = null;
    let first = null;
    for (const id of ids.slice(0, 10)) {
      const { data } = await ocsFetch(`/ocsapi/v1/computer/${id}`);
      const entry = ocsExtractEntry(data);
      if (!entry) continue;
      if (!first) first = entry;
      if ((entry?.hardware?.NAME ?? '').toLowerCase() === sl) { found = entry; break; }
    }
    found = found ?? first;

    if (!found) {
      console.warn(`[ocs] Détails introuvables : ${shortName}`);
      return res.status(404).json({ error: 'Ordinateur non trouvé dans OCS' });
    }

    const hw = ocsParseComputer(found);
    res.json({
      ...hw,
      consoleUrl: hw.id
        ? `${base}/ocsreports/index.php?function=computer&head=1&val_id=${hw.id}`
        : `${base}/ocsreports/`,
    });
  } catch (err) {
    console.error('[ocs]', err.message);
    res.status(500).json({ error: 'Erreur connexion OCS' });
  }
});

// ─── Localiser un poste par son IP ────────────────────────
//
// L'agence trouvée est TOUJOURS rendue avec le sous-réseau qui l'a désignée :
// un rapprochement faux doit se voir, pas se deviner. L'arithmétique est dans
// lib/agencySubnet.js, avec ses tests.

const { buildSubnets, matchSubnet } = require('./lib/agencySubnet');

const AGENCY_SUBNET_TTL = 10 * 60 * 1000;
let _agencySubnets = null;
let _agencySubnetsAt = 0;

/**
 * Sous-réseaux des agences, lus une fois pour dix minutes.
 *
 * Le parc d'agences bouge à l'échelle du mois : relire la table à chaque
 * recherche du support n'apporterait rien. En cas d'erreur on garde le cache
 * précédent plutôt que de perdre la localisation pour une lecture ratée.
 */
async function agencySubnets() {
  if (_agencySubnets && Date.now() - _agencySubnetsAt < AGENCY_SUBNET_TTL) return _agencySubnets;
  const { data, error } = await supabase
    .from('agency_inventory')
    .select('agence, sous_reseau, masque');
  if (error) { console.error('[ocs-user] sous-réseaux agences :', error.message); return _agencySubnets ?? []; }
  _agencySubnets = buildSubnets(data);
  _agencySubnetsAt = Date.now();
  return _agencySubnets;
}

/** Agence dont le sous-réseau contient cette IP, ou null. */
const agencyForIp = async (ip) => matchSubnet(ip, await agencySubnets());

/**
 * GET /api/ocs/user/:uid — les machines d'un collaborateur, vues par OCS.
 *
 * POURQUOI, ALORS QUE LA RECHERCHE GLOBALE EXISTE DÉJÀ : elle interroge les
 * tables d'inventaire, et les collaborateurs du réseau agences n'y sont
 * VOLONTAIREMENT pas saisis — ils n'ont pas de poste attribué et changent
 * d'agence régulièrement, une ligne d'inventaire serait fausse le mois suivant.
 * Leur uid ne dit donc rien de leur localisation. OCS, lui, connaît la dernière
 * machine sur laquelle ils ont ouvert une session, et son IP donne l'agence par
 * son sous-réseau. C'est le repli du bloc « Aucun résultat ».
 *
 * ESET ne peut pas rendre ce service : il est centré machine et n'expose aucun
 * utilisateur connecté (d'où `loggedInUsers: null` dans /api/eset/computer).
 *
 * CE QUE LA RÉPONSE VAUT : USERID est la session ouverte AU DERNIER INVENTAIRE
 * de l'agent, pas une connexion en direct, et l'IP est celle de la machine à cet
 * instant — en DHCP elle a pu changer. `lastInventory` accompagne donc toujours
 * l'adresse, et l'interface l'affiche : sans la date, cette donnée se lit comme
 * du temps réel et induit en erreur.
 *
 * Coût : une recherche + un détail par machine trouvée (une ou deux en
 * pratique). Le critère USERID est bien accepté par /computers/search — vérifié
 * le 16/09/2026 sur un parc de 1177 machines, USERID renseigné sur 1048. Le
 * parcours complet du parc, lui, prend 21 s : à ne pas faire ici.
 */
app.get('/api/ocs/user/:uid', async (req, res) => {
  const uid = String(req.params.uid || '').trim();
  if (!uid) return res.status(400).json({ error: 'uid requis' });
  if (!process.env.OCS_USER || !process.env.OCS_PASS) {
    return res.status(503).json({ error: 'OCS_USER / OCS_PASS non configurés' });
  }

  // « KARAVEL\dlelong », « dlelong@in.karavel.com » → « dlelong ».
  const shortUser = (v) => String(v ?? '').trim().split(/[\\/]/).pop().split('@')[0].toLowerCase();
  const target = shortUser(uid);

  try {
    const base = process.env.OCS_URL || 'http://gestion-desktop.in.karavel.com';

    let ids = [];
    for (const value of [uid, uid.toUpperCase(), uid.toLowerCase()]) {
      const qs = new URLSearchParams({ start: '0', limit: '20', USERID: value });
      const { data } = await ocsFetch(`/ocsapi/v1/computers/search?${qs}`);
      ids = ocsExtractIds(data);
      if (ids.length) break;
    }
    if (!ids.length) return res.status(404).json({ error: 'Aucune machine pour cet utilisateur dans OCS' });

    const machines = [];
    for (const id of ids.slice(0, 10)) {
      const { data } = await ocsFetch(`/ocsapi/v1/computer/${id}`);
      const entry = ocsExtractEntry(data);
      if (!entry) continue;
      const hw = ocsParseComputer(entry);
      // La recherche OCS est un LIKE : « dlelong » ramènerait « dlelong2 ». On
      // exige la correspondance exacte, sinon on désigne le mauvais poste — et
      // ici le résultat sert à localiser quelqu'un.
      if (shortUser(hw.userId) !== target) continue;
      const { external, builtIn, allInOne } = parseMonitors(entry.monitors);
      machines.push({
        ...hw,
        // Écrans branchés au dernier inventaire — lib/ocsMonitors.js dit ce
        // que ça vaut.
        monitors: external,
        builtInPanel: builtIn,
        allInOne,
        // Le réseau agences n'a pas de postes attribués : l'IP est le seul
        // indice de l'endroit où la personne se trouvait.
        agence: await agencyForIp(hw.ipAddress),
        consoleUrl: hw.id
          ? `${base}/ocsreports/index.php?function=computer&head=1&val_id=${hw.id}`
          : `${base}/ocsreports/`,
      });
    }

    if (!machines.length) return res.status(404).json({ error: 'Aucune machine pour cet utilisateur dans OCS' });

    // La plus récemment inventoriée d'abord : c'est celle dont l'IP a le plus de
    // chances d'être encore valable.
    machines.sort((a, b) =>
      new Date(b.lastInventory ?? 0) - new Date(a.lastInventory ?? 0));

    res.json({ uid: target, machines });
  } catch (err) {
    console.error('[ocs-user]', err.message);
    res.status(500).json({ error: 'Erreur connexion OCS' });
  }
});

// ─── RT Proxy ─────────────────────────────────────────────

function rtFetch(ticketId) {
  return new Promise((resolve, reject) => {
    const base = process.env.RT_URL || 'http://rt.in.karavel.com';
    const params = new URLSearchParams({ user: process.env.RT_USER, pass: process.env.RT_PASS });
    const url = new URL(`/REST/1.0/ticket/${ticketId}/show`, base);
    const lib = url.protocol === 'https:' ? https : http;

    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}?${params}`,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseRTTicket(text) {
  if (!text.match(/^RT\/[\d.]+ 200/)) return null;
  const fields = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Za-z][^:]+):\s*(.+)$/);
    if (m) fields[m[1].trim()] = m[2].trim();
  }
  return {
    id:          (fields['id'] || '').replace('ticket/', ''),
    subject:     fields['Subject']     || '',
    status:      fields['Status']      || '',
    owner:       fields['Owner']       || '',
    queue:       fields['Queue']       || '',
    created:     fields['Created']     || '',
    lastUpdated: fields['LastUpdated'] || '',
  };
}

app.get('/api/rt/ticket/:id', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  try {
    const text = await rtFetch(req.params.id);
    const ticket = parseRTTicket(text);
    if (!ticket) return res.status(404).json({ error: 'Ticket non trouvé' });
    res.json(ticket);
  } catch (err) {
    console.error('[rt]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

function rtSearch(query) {
  return new Promise((resolve, reject) => {
    const base = process.env.RT_URL || 'http://rt.in.karavel.com';
    const params = new URLSearchParams({ user: process.env.RT_USER, pass: process.env.RT_PASS, query, orderby: '-Created', rows: '5', format: 'l' });
    const url = new URL(`/REST/1.0/search/ticket`, base);
    const lib = url.protocol === 'https:' ? https : http;

    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}?${params}`,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseRTSearch(text) {
  if (!text.match(/^RT\/[\d.]+ 200/)) return [];
  const tickets = [];
  for (const block of text.split(/\n--\n/)) {
    if (!block.includes('id: ticket/')) continue;
    const fields = {};
    for (const line of block.split('\n')) {
      const m = line.match(/^([A-Za-z][^:]+):\s*(.+)$/);
      if (m) fields[m[1].trim()] = m[2].trim();
    }
    if (!fields['id']) continue;
    tickets.push({
      id:          fields['id'].replace('ticket/', ''),
      subject:     fields['Subject']     || '',
      status:      fields['Status']      || '',
      owner:       fields['Owner']       || '',
      queue:       fields['Queue']       || '',
      requestors:  fields['Requestors']  || '',
      cc:          fields['Cc']          || '',
      created:     fields['Created']     || '',
      lastUpdated: fields['LastUpdated'] || '',
    });
  }
  return tickets;
}

app.get('/api/rt/search', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const { asset, uid, nom } = req.query;
  if (!asset && !uid && !nom) return res.status(400).json({ error: 'asset, uid ou nom requis' });

  const parts = [];
  if (asset) parts.push(`Subject LIKE '%${asset}%'`);
  if (uid)   parts.push(`Requestor LIKE '%${uid}%'`);
  if (nom) {
    // "Fabien Vundo" → "fabien.vundo" (sans accents)
    const normalized = nom.trim()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase();
    const spaceIdx = normalized.indexOf(' ');
    if (spaceIdx > 0) {
      const requestorLogin = normalized.slice(0, spaceIdx) + '.' + normalized.slice(spaceIdx + 1).replace(/\s+/g, '');
      parts.push(`Requestor LIKE '%${requestorLogin}%'`);
    }
  }

  try {
    const text = await rtSearch(parts.join(' OR '));
    res.json(parseRTSearch(text));
  } catch (err) {
    console.error('[rt-search]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── RT Tickets prioritaires (bandeau défilant Support) ──────────────────────
// RT filtre et trie côté serveur : la requête reste sous la seconde même si la
// file contient des centaines de tickets ouverts.

const PRIORITY_MIN    = parseInt(process.env.RT_PRIORITY_MIN || '5', 10);
const PRIORITY_QUEUES = (process.env.RT_PRIORITY_QUEUES || 'sos').split(',').map(q => q.trim()).filter(Boolean);
// RT 4.0.4 n'honore pas `rows` sur /search/ticket : on l'envoie quand même et on
// tronque côté serveur, sinon un seuil bas ferait défiler des centaines d'entrées.
const PRIORITY_ROWS   = parseInt(process.env.RT_PRIORITY_ROWS || '20', 10);

/**
 * Files demandées par le client. Les noms partent dans une requête RT : on ne
 * garde que ce qui ressemble à un nom de file, et on retombe sur la valeur par
 * défaut si la liste est vide.
 */
function parseQueues(raw, fallback) {
  const asked = String(raw || '')
    .split(',')
    .map(q => q.trim())
    .filter(q => /^[\w \-.éèêàçÉÈÊÀÇ]{1,64}$/.test(q));
  return asked.length ? [...new Set(asked)] : fallback;
}

function rtPrioritySearch(min, queues) {
  const queueClause = queues.map(q => `Queue = '${q.replace(/'/g, "\\'")}'`).join(' OR ');
  const query = `(${queueClause}) AND (Status = 'new' OR Status = 'open') AND Priority >= ${min}`;
  const params = new URLSearchParams({
    user: process.env.RT_USER,
    pass: process.env.RT_PASS,
    query,
    orderby: '-Priority',
    rows: String(PRIORITY_ROWS),
    format: 'l',
  });
  return rtGet(`/REST/1.0/search/ticket?${params}`);
}

/**
 * Tronque à `rows` en servant les files à tour de rôle, le plus prioritaire
 * d'abord dans chacune. Une troncature globale coupait tout `sos-agences` : RT
 * rend `sos` en premier et le plafond tombait avant.
 */
function capPerQueue(tickets, queues, rows) {
  if (tickets.length <= rows || queues.length < 2) return tickets.slice(0, rows);

  const piles = new Map(queues.map(q => [q, []]));
  // Une file inconnue (ticket déplacé entre-temps) garde sa propre pile.
  for (const t of tickets) (piles.get(t.queue) ?? piles.set(t.queue, []).get(t.queue)).push(t);

  const out = [];
  for (let i = 0; out.length < rows; i++) {
    const before = out.length;
    for (const pile of piles.values()) {
      if (pile[i] && out.length < rows) out.push(pile[i]);
    }
    if (out.length === before) break;   // toutes les piles sont épuisées
  }
  return out.sort((a, b) => b.priority - a.priority);
}

app.get('/api/rt/priority', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const min = parseInt(req.query.min, 10);
  const queues = parseQueues(req.query.queue, PRIORITY_QUEUES);
  try {
    const text = await rtPrioritySearch(Number.isNaN(min) ? PRIORITY_MIN : min, queues);
    // parseRTSearch ne remonte pas Priority : on la relit par ticket depuis le bloc brut.
    const priorities = {};
    for (const block of text.split(/\n--\n/)) {
      const id = block.match(/^id:\s*ticket\/(\d+)/m);
      const p  = block.match(/^Priority:\s*(\d+)/m);
      if (id && p) priorities[id[1]] = parseInt(p[1], 10);
    }
    const tickets = parseRTSearch(text)
      .map(t => ({ id: t.id, subject: t.subject, status: t.status, owner: t.owner, queue: t.queue, created: t.created, priority: priorities[t.id] ?? 0 }))
      .sort((a, b) => b.priority - a.priority);
    res.json(capPerQueue(tickets, queues, PRIORITY_ROWS));
  } catch (err) {
    console.error('[rt-priority]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── RT : tickets ouverts par technicien ─────────────────────────────────────
// UNE seule requête RT pour toute l'équipe, puis regroupement ici. RT 4.0.4 est
// lent (Perl) : sept requêtes, une par technicien, coûteraient sept fois plus
// pour le même résultat.

const OWNER_QUEUES = (process.env.RT_OWNER_QUEUES || PRIORITY_QUEUES.join(','))
  .split(',').map(q => q.trim()).filter(Boolean);
const OWNER_TTL = parseInt(process.env.RT_OWNER_TTL_SEC || '120', 10) * 1000;

// Le cache est indexé par jeu de files : sinon un passage « Siège » → « les deux »
// resservirait la liste de l'autre périmètre pendant deux minutes.
const _ownerCache = new Map();   // 'sos,sos-agences' → { at, data }

async function buildTicketsByOwner(queues) {
  const queueClause = queues.map(q => `Queue = '${q.replace(/'/g, "\\'")}'`).join(' OR ');
  const text = await rtFieldSearch(
    `(${queueClause}) AND (Status = 'new' OR Status = 'open')`,
    'id,Subject,Status,Owner,Queue,Created,Priority',
  );

  const now = Date.now();
  const tickets = parseRTTsv(text).map(t => {
    const created = parseRTDate(t.Created);
    return {
      id: t.id,
      subject: t.Subject || '(sans objet)',
      status: t.Status || '',
      owner: t.Owner || 'Nobody',
      queue: t.Queue || '',
      created: t.Created || null,
      priority: parseInt(t.Priority, 10) || 0,
      // Ancienneté en jours : c'est ce qui saute aux yeux dans une liste, plus
      // qu'une date brute.
      ageDays: created ? Math.floor((now - created.getTime()) / 86400000) : null,
    };
  });

  // Les plus prioritaires d'abord, puis les plus anciens.
  tickets.sort((a, b) => b.priority - a.priority || (b.ageDays ?? 0) - (a.ageDays ?? 0));

  const byOwner = {};
  for (const t of tickets) (byOwner[t.owner] ||= []).push(t);

  return { generatedAt: new Date().toISOString(), queues, total: tickets.length, byOwner };
}

app.get('/api/rt/by-owner', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const queues = parseQueues(req.query.queue, OWNER_QUEUES);
  const key = queues.join(',');

  const cached = _ownerCache.get(key);
  if (cached && Date.now() - cached.at < OWNER_TTL && !req.query.refresh) {
    return res.json({ ...cached.data, cached: true });
  }
  try {
    const data = await buildTicketsByOwner(queues);
    _ownerCache.set(key, { at: Date.now(), data });
    res.json({ ...data, cached: false });
  } catch (err) {
    console.error('[rt-by-owner]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── RT : file ponctuelle (page /RDM) ────────────────────────────────────────
// File provisoire ouverte pour les suites du déménagement du 23/11/2026. Petite
// et récente : tous ses tickets en UNE requête, calcul dans lib/rtQueueOverview.
// Le nom est surchargeable — si une autre file ponctuelle suit, seule la
// variable change.

const { buildQueueOverview } = require('./lib/rtQueueOverview');
const { categorize, extractCreateContent } = require('./lib/rtCategorize');
// id → texte de création. Jamais renvoyé au navigateur : il porte des noms et
// parfois des numéros ; seule la catégorie et ses mots-clés en sortent.
const _rdmBodies = new Map();
const RDM_QUEUE = process.env.RT_RDM_QUEUE || 'RDM';
const RDM_TTL = parseInt(process.env.RT_RDM_TTL_SEC || '60', 10) * 1000;
let _rdmCache = null;   // { at, data }

app.get('/api/rt/rdm', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  if (_rdmCache && Date.now() - _rdmCache.at < RDM_TTL && !req.query.refresh) {
    return res.json({ ..._rdmCache.data, cached: true });
  }
  try {
    const q = RDM_QUEUE.replace(/'/g, "\\'");
    const text = await rtFieldSearch(
      `Queue = '${q}'`,
      'id,Subject,Status,Owner,Requestors,Priority,Created,Resolved,LastUpdated',
    );
    // Une file vide rend « No matching results », qui n'est pas une panne ;
    // tout autre statut que 200 en est une, et ne doit pas s'afficher en zéro.
    if (!/^RT\/[\d.]+ 200/.test(text)) throw new Error(text.split('\n')[0] || 'réponse RT vide');
    const rows = parseRTTsv(text);

    // Corps des tickets pour le classement par type de problème. Le texte de
    // création ne change plus : lu une fois par ticket, puis gardé. Seuls les
    // nouveaux coûtent un aller-retour, trois à la fois pour ménager RT. Un
    // historique illisible n'est pas mis en cache : il sera retenté.
    const missing = rows.filter(r => !_rdmBodies.has(r.id));
    await mapLimit(missing, 3, async (r) => {
      try {
        const hist = await rtTicketHistory(r.id);
        if (/^RT\/[\d.]+ 200/.test(hist)) _rdmBodies.set(r.id, extractCreateContent(hist));
      } catch (e) { console.error(`[rt-rdm] history ${r.id}:`, e.message); }
    });
    const classify = (t) => categorize(t.subject, _rdmBodies.get(t.id) || '');

    const data = {
      queue: RDM_QUEUE,
      generatedAt: new Date().toISOString(),
      ...buildQueueOverview(rows, new Date(), classify),
    };
    _rdmCache = { at: Date.now(), data };
    res.json({ ...data, cached: false });
  } catch (err) {
    console.error('[rt-rdm]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── RT Stats support (onglet Stats) ─────────────────────────────────────────
// RT 4.0.4 accepte `fields=` sur /search/ticket : la réponse est un TSV, ce qui
// permet de récupérer l'année entière (≈3 000 tickets) en 2 requêtes au lieu
// d'un /show par ticket. Chaque requête coûte ~9 s côté RT (Perl) → cache.

const STATS_QUEUE  = process.env.RT_STATS_QUEUE || 'sos';
// Nom exact vérifié contre RT le 27/08/2026 : pas d'espace avant l'accolade,
// contrairement à son voisin `CF.{Lieu }`. Surchargeable, il a déjà été renommé.
const DIFFICULTY_CF = process.env.RT_DIFFICULTY_CF || 'CF.{Difficulté}';
const DIFFICULTY_LEVELS = [1, 2, 3, 4, 5];
// Bonus de priorité : 4 = urgent (+1), 5 = bloquant (+2). Des seuils et non des
// égalités — quelques tickets portent 9 ou 10, hérités de l'échelle 0-100 de RT,
// et les ignorer reviendrait à ne pas récompenser les plus urgents de tous.
const PRIORITY_BONUS = [{ min: 5, points: 2 }, { min: 4, points: 1 }];
const priorityBonus = (p) => PRIORITY_BONUS.find(b => p >= b.min)?.points || 0;
const STATS_TTL    = parseInt(process.env.RT_STATS_TTL_MIN || '1440', 10) * 60000;  // 24 h : le cron du matin fait l'actualisation
const _statsCache  = new Map();   // `${queue}:${year}` → { at, data }
const _statsInFlight = new Map(); // même clé → Promise, évite 2 calculs concurrents

// Score personnel du dashboard. Les deux files où le champ Difficulté existe.
const SCORE_QUEUES = (process.env.RT_SCORE_QUEUES || 'sos,sos-agences')
  .split(',').map(q => q.trim()).filter(Boolean);
// 5 min et non 24 h : « aujourd'hui » doit bouger dans la journée.
const SCORE_TTL = parseInt(process.env.RT_SCORE_TTL_MIN || '5', 10) * 60000;
const _scoreCache    = new Map();
const _scoreInFlight = new Map();

// RT choisit lui-même l'ordre des colonnes de `fields` (pas celui demandé) :
// toujours parser via la ligne d'en-tête, jamais par position.
function parseRTTsv(text) {
  if (!/^RT\/[\d.]+ 200/.test(text)) return [];
  const lines = text.split('\n').filter(l => l.trim() !== '');
  const head = lines.findIndex(l => l.startsWith('id\t'));
  if (head === -1) return [];
  const cols = lines[head].split('\t');
  return lines.slice(head + 1)
    .filter(l => /^\d+\t/.test(l))
    .map(l => {
      const cells = l.split('\t');
      return Object.fromEntries(cols.map((c, i) => [c, (cells[i] || '').trim()]));
    });
}

function rtFieldSearch(query, fields) {
  const params = new URLSearchParams({
    user: process.env.RT_USER,
    pass: process.env.RT_PASS,
    query,
    format: 's',
    fields,
  });
  // 60 s : ces requêtes balaient l'année, elles dépassent le timeout par défaut.
  return rtGet(`/REST/1.0/search/ticket?${params}`, 60000);
}

// "2026-08-06 08:52" (heure locale RT). "Not set" / vide → null.
function parseRTDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function quantile(nums, q) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
}

async function buildRTStats(queue, year) {
  const from = `${year}-01-01`;
  const to   = `${year + 1}-01-01`;
  const q    = queue.replace(/'/g, "\\'");

  // 2 requêtes séquentielles : RT 4.0.4 encaisse mal le parallélisme sur des
  // recherches aussi larges.
  const closedText = await rtFieldSearch(
    `Queue = '${q}' AND (Status = 'resolved' OR Status = 'rejected') AND Resolved > '${from}' AND Resolved < '${to}'`,
    'id,Owner,Status,Created,Resolved,Priority',
  );
  const createdText = await rtFieldSearch(
    `Queue = '${q}' AND Created > '${from}' AND Created < '${to}'`,
    'id,Owner,Status,Created',
  );

  const closed  = parseRTTsv(closedText);
  const created = parseRTTsv(createdText);

  const owners = new Map();   // login → agrégat
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: `${year}-${String(i + 1).padStart(2, '0')}`,
    // created = tout ce qui entre ; rejectedCreated = la part de ces entrées qui
    // a fini rejetée (spam, ticket mal aiguillé). La demande réelle est la
    // différence des deux — c'est elle qui sert de dénominateur à l'absorption.
    created: 0, rejected: 0, rejectedCreated: 0, resolved: 0,
  }));
  const heat    = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const perDay  = new Map();  // 'YYYY-MM-DD' → { total, byOwner }
  const delays  = [];         // heures Created→Resolved, tous techs confondus
  let marathon  = null;       // le ticket resté ouvert le plus longtemps

  const owner = (login) => {
    const key = login || 'Nobody';
    if (!owners.has(key)) {
      owners.set(key, {
        owner: key, resolved: 0, rejected: 0, sameDay: 0,
        months: new Array(12).fill(0), delays: [], bestDay: null,
        difficultyScore: 0, scored: 0, difficulty: new Array(DIFFICULTY_LEVELS.length).fill(0),
        bonus: 0, urgent: 0,
      });
    }
    return owners.get(key);
  };

  for (const t of closed) {
    const res = parseRTDate(t.Resolved);
    if (!res || res.getFullYear() !== year) continue;
    const o = owner(t.Owner);
    const m = res.getMonth();

    if (t.Status === 'rejected') { o.rejected++; months[m].rejected++; continue; }

    o.resolved++;
    o.months[m]++;
    months[m].resolved++;

    // Le bonus récompense la prise en charge d'un ticket urgent, indépendamment
    // de sa note de difficulté : un bloquant traité vite peut être simple.
    const bonus = priorityBonus(parseInt(t.Priority, 10) || 0);
    if (bonus) { o.bonus += bonus; o.urgent++; }
    heat[(res.getDay() + 6) % 7][res.getHours()]++;   // lundi = 0

    const day = t.Resolved.slice(0, 10);
    if (!perDay.has(day)) perDay.set(day, { total: 0, byOwner: {} });
    const d = perDay.get(day);
    d.total++;
    d.byOwner[o.owner] = (d.byOwner[o.owner] || 0) + 1;

    const cre = parseRTDate(t.Created);
    if (cre) {
      const hours = (res - cre) / 3600000;
      if (hours >= 0) {
        o.delays.push(hours);
        delays.push(hours);
        if (cre.toDateString() === res.toDateString()) o.sameDay++;
        if (!marathon || hours > marathon.hours) {
          marathon = { id: t.id, owner: o.owner, created: t.Created, resolved: t.Resolved, hours: Math.round(hours) };
        }
      }
    }
  }

  // Les rejets sont comptés ici par mois de *création*, pas de clôture : mélanger
  // les deux cohortes fausserait « créés - rejetés ». La recherche `created`
  // remonte déjà Status, donc ça ne coûte aucune requête RT supplémentaire.
  for (const t of created) {
    const cre = parseRTDate(t.Created);
    if (!cre || cre.getFullYear() !== year) continue;
    const m = months[cre.getMonth()];
    m.created++;
    if (t.Status === 'rejected') m.rejectedCreated++;
  }

  // Score de difficulté : une requête par note, pas une par ticket. RT 4.0.4
  // refuse les champs personnalisés dans `fields=` (400) mais les accepte dans
  // `query=`, et Owner est un champ natif — cinq requêtes couvrent donc toute
  // l'équipe et toute l'année.
  //
  // Les tickets sans note sont hors score, décision explicite : le champ date du
  // 26/08/2026, les compter comme des 1 ferait du score une copie du nombre de
  // tickets. Les rejets en sont exclus aussi — un rejet n'est pas du travail.
  for (const level of DIFFICULTY_LEVELS) {
    const text = await rtFieldSearch(
      `Queue = '${q}' AND Status = 'resolved' AND Resolved > '${from}' AND Resolved < '${to}' `
      + `AND '${DIFFICULTY_CF}' = '${level}'`,
      'id,Owner',
    );
    for (const t of parseRTTsv(text)) {
      const o = owner(t.Owner);
      o.difficulty[level - 1]++;
      o.scored++;
      o.difficultyScore += level;
    }
  }

  // Meilleure journée de chaque technicien + de l'équipe
  let teamBestDay = null;
  for (const [date, d] of perDay) {
    if (!teamBestDay || d.total > teamBestDay.count) teamBestDay = { date, count: d.total };
    for (const [login, n] of Object.entries(d.byOwner)) {
      const o = owners.get(login);
      if (!o.bestDay || n > o.bestDay.count) o.bestDay = { date, count: n };
    }
  }

  // Mois où chacun a fini n°1 (Nobody exclu : ce n'est pas un technicien)
  const crowns = {};
  months.forEach((_, i) => {
    let top = null;
    for (const o of owners.values()) {
      if (o.owner === 'Nobody') continue;
      if (o.months[i] > 0 && (!top || o.months[i] > top.n)) top = { login: o.owner, n: o.months[i] };
    }
    if (top) crowns[top.login] = (crowns[top.login] || 0) + 1;
  });

  const totalResolved = [...owners.values()].reduce((s, o) => s + o.resolved, 0);

  // « Nobody » n'est pas un technicien : ses résolutions sortent du dénominateur
  // des parts. Les y laisser diluait la part de tout le monde (157 tickets non
  // assignés en 2026, soit 6 % retirés à chacun). Sa propre part vaut null —
  // « part de rien » n'a pas de sens, l'affichage met un tiret.
  const assignedResolved = [...owners.values()]
    .reduce((s, o) => (o.owner === 'Nobody' ? s : s + o.resolved), 0);

  const ownerList = [...owners.values()]
    .map(o => ({
      owner:       o.owner,
      resolved:    o.resolved,
      rejected:    o.rejected,
      share:       o.owner === 'Nobody' || !assignedResolved ? null : o.resolved / assignedResolved,
      score:       o.difficultyScore + o.bonus,
      difficultyScore: o.difficultyScore,
      bonus:       o.bonus,         // points de priorité, hors notes de difficulté
      urgent:      o.urgent,        // tickets résolus en priorité >= 4
      scored:      o.scored,        // tickets notés — le reste du volume n'entre pas dans le score
      difficulty:  o.difficulty,    // répartition des notes, index 0 = note 1
      avgDifficulty: o.scored ? o.difficultyScore / o.scored : null,
      months:      o.months,
      medianHours: median(o.delays),
      p90Hours:    quantile(o.delays, 0.9),
      sameDayPct:  o.resolved ? o.sameDay / o.resolved : 0,
      bestDay:     o.bestDay,
      crowns:      crowns[o.owner] || 0,
    }))
    .sort((a, b) => b.resolved - a.resolved);

  // Jours ouvrés écoulés dans l'année (pour la cadence)
  const start   = new Date(year, 0, 1);
  const end     = new Date(Math.min(Date.now(), new Date(year + 1, 0, 1).getTime()));
  let workdays  = 0;
  for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) workdays++;
  }

  const backlog = created.filter(t => t.Status === 'new' || t.Status === 'open');

  return {
    year,
    queue,
    generatedAt: new Date().toISOString(),
    totals: {
      resolved:   totalResolved,
      rejected:   [...owners.values()].reduce((s, o) => s + o.rejected, 0),
      created:    months.reduce((s, m) => s + m.created, 0),
      rejectedCreated: months.reduce((s, m) => s + m.rejectedCreated, 0),
      openFromYear: backlog.length,
      unassigned: owners.get('Nobody')?.resolved || 0,
      perWorkday: workdays ? totalResolved / workdays : 0,
      workdays,
      score:      [...owners.values()].reduce((s, o) => s + o.difficultyScore + o.bonus, 0),
      scored:     [...owners.values()].reduce((s, o) => s + o.scored, 0),
      bonus:      [...owners.values()].reduce((s, o) => s + o.bonus, 0),
      urgent:     [...owners.values()].reduce((s, o) => s + o.urgent, 0),
    },
    team: {
      medianHours: median(delays),
      p90Hours:    quantile(delays, 0.9),
      sameDayPct:  totalResolved ? [...owners.values()].reduce((s, o) => s + o.sameDay, 0) / totalResolved : 0,
      bestDay:     teamBestDay,
      marathon,
    },
    owners: ownerList,
    months,
    heat,
  };
}

app.get('/api/rt/stats', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const queue = String(req.query.queue || STATS_QUEUE);
  const year  = parseInt(req.query.year, 10) || new Date().getFullYear();
  if (year < 2000 || year > 2100) return res.status(400).json({ error: 'Année invalide' });

  const key    = `${queue}:${year}`;
  const force  = req.query.refresh === '1';
  const cached = _statsCache.get(key);
  const fresh  = cached && Date.now() - cached.at < STATS_TTL;

  // Cache expiré mais données présentes : on sert le périmé immédiatement et on
  // recalcule en fond — 18 s d'attente RT, ça ne se met pas sur le chemin critique.
  // Le bouton « Actualiser » (refresh=1), lui, attend le vrai recalcul.
  if (cached && !force) {
    if (!fresh) refreshRTStats(key, queue, year).catch(() => {});
    return res.json({ ...cached.data, cachedAt: new Date(cached.at).toISOString(), stale: !fresh });
  }

  try {
    const data = await refreshRTStats(key, queue, year);
    res.json({ ...data, cachedAt: data.generatedAt, stale: false });
  } catch (err) {
    console.error('[rt-stats]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

/**
 * Score par technicien sur l'année, plus la part faite aujourd'hui. Six requêtes
 * sélectives suffisent : cinq pour les notes de difficulté, une pour les tickets
 * urgents. Pas besoin de balayer toute la file comme le fait /api/rt/stats — on
 * ne demande que les tickets qui rapportent des points. `Resolved` étant un
 * champ natif, la ventilation par jour se fait sans requête de plus.
 */
async function buildRTScore(queues, year) {
  const from = `${year}-01-01`;
  const to   = `${year + 1}-01-01`;
  const queueClause = queues.map(q => `Queue = '${q.replace(/'/g, "\\'")}'`).join(' OR ');
  const window = `(${queueClause}) AND Status = 'resolved' `
    + `AND Resolved > '${from}' AND Resolved < '${to}'`;
  const today = new Date().toDateString();

  const owners = new Map();
  const get = (login) => {
    const key = login || 'Nobody';
    if (!owners.has(key)) {
      owners.set(key, {
        owner: key, difficultyScore: 0, scored: 0, bonus: 0, urgent: 0,
        today: 0, todayIds: new Set(),
      });
    }
    return owners.get(key);
  };
  const isToday = (t) => {
    const d = parseRTDate(t.Resolved);
    return d && d.toDateString() === today;
  };

  for (const level of DIFFICULTY_LEVELS) {
    const text = await rtFieldSearch(`${window} AND '${DIFFICULTY_CF}' = '${level}'`, 'id,Owner,Resolved');
    for (const t of parseRTTsv(text)) {
      const o = get(t.Owner);
      o.difficultyScore += level;
      o.scored++;
      if (isToday(t)) { o.today += level; o.todayIds.add(t.id); }
    }
  }

  const urgentText = await rtFieldSearch(`${window} AND Priority >= ${PRIORITY_BONUS[PRIORITY_BONUS.length - 1].min}`,
    'id,Owner,Resolved,Priority');
  for (const t of parseRTTsv(urgentText)) {
    const points = priorityBonus(parseInt(t.Priority, 10) || 0);
    if (!points) continue;
    const o = get(t.Owner);
    o.bonus += points;
    o.urgent++;
    if (isToday(t)) { o.today += points; o.todayIds.add(t.id); }
  }

  const list = [...owners.values()].map(o => ({
    owner:  o.owner,
    score:  o.difficultyScore + o.bonus,
    today:  o.today,
    todayTickets: o.todayIds.size,
    difficultyScore: o.difficultyScore,
    bonus:  o.bonus,
    urgent: o.urgent,
    scored: o.scored,
  })).sort((a, b) => b.score - a.score);

  const sum = (f) => list.reduce((s, o) => s + f(o), 0);
  return {
    year,
    queues,
    generatedAt: new Date().toISOString(),
    owners: list,
    team: {
      score: sum(o => o.score),
      today: sum(o => o.today),
      todayTickets: sum(o => o.todayTickets),
      difficultyScore: sum(o => o.difficultyScore),
      bonus: sum(o => o.bonus),
      urgent: sum(o => o.urgent),
      scored: sum(o => o.scored),
    },
  };
}

function refreshRTScore(key, queues, year) {
  if (_scoreInFlight.has(key)) return _scoreInFlight.get(key);
  const p = buildRTScore(queues, year)
    .then((data) => { _scoreCache.set(key, { at: Date.now(), data }); return data; })
    .finally(() => _scoreInFlight.delete(key));
  _scoreInFlight.set(key, p);
  return p;
}

app.get('/api/rt/score', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const queues = parseQueues(req.query.queue, SCORE_QUEUES);
  const year   = parseInt(req.query.year, 10) || new Date().getFullYear();
  if (year < 2000 || year > 2100) return res.status(400).json({ error: 'Année invalide' });

  const key    = `${queues.join(',')}:${year}`;
  const cached = _scoreCache.get(key);
  const fresh  = cached && Date.now() - cached.at < SCORE_TTL;

  // Même politique que /api/rt/stats : le périmé part tout de suite, le
  // recalcul se fait derrière. Un dashboard ne doit jamais attendre RT.
  if (cached) {
    if (!fresh) refreshRTScore(key, queues, year).catch(() => {});
    return res.json({ ...cached.data, cachedAt: new Date(cached.at).toISOString(), stale: !fresh });
  }

  try {
    const data = await refreshRTScore(key, queues, year);
    res.json({ ...data, cachedAt: data.generatedAt, stale: false });
  } catch (err) {
    console.error('[rt-score]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

function refreshRTStats(key, queue, year) {
  if (_statsInFlight.has(key)) return _statsInFlight.get(key);
  const p = buildRTStats(queue, year)
    .then((data) => { _statsCache.set(key, { at: Date.now(), data }); return data; })
    .finally(() => _statsInFlight.delete(key));
  _statsInFlight.set(key, p);
  return p;
}

// Actualisation quotidienne : le cache est reconstruit tous les matins avant
// l'arrivée de l'équipe, pour que personne ne tombe sur les ~18 s de calcul RT.
// Avec un TTL de 24 h, c'est ce cron qui rythme les données de la journée.
const STATS_CRON = process.env.RT_STATS_CRON || '0 8 * * *';
const STATS_TZ   = process.env.RT_STATS_TZ   || 'Europe/Paris';

if (cron.validate(STATS_CRON)) {
  cron.schedule(STATS_CRON, async () => {
    if (!process.env.RT_USER || !process.env.RT_PASS) return;
    const year = new Date().getFullYear();
    for (const queue of STATS_QUEUE.split(',').map(q => q.trim()).filter(Boolean)) {
      try {
        const started = Date.now();
        const data = await refreshRTStats(`${queue}:${year}`, queue, year);
        console.log(`[rt-stats-cron] ${queue} ${year} — ${data.totals.resolved} résolus en ${Date.now() - started} ms`);
      } catch (err) {
        // Le cache précédent reste servi : une panne RT ne vide jamais la page.
        console.error(`[rt-stats-cron] ${queue} ${year} —`, err.message);
      }
    }
  }, { timezone: STATS_TZ });
  console.log(`[rt-stats] actualisation planifiée « ${STATS_CRON} » (${STATS_TZ})`);
} else {
  console.error(`[rt-stats] RT_STATS_CRON invalide : « ${STATS_CRON} » — actualisation automatique désactivée`);
}

// ─── RT Arrivées (créations de compte / nouveaux collaborateurs) ──────────────
// Les mails RH « [LDAP][RH] Creation de compte: … » créent un ticket dans la
// file « Arrivées … ». Le corps du mail contient des champs structurés qu'on
// reparse pour alimenter l'onglet Arrivées.

function rtGet(pathWithQuery, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const base = process.env.RT_URL || 'http://rt.in.karavel.com';
    const url = new URL(pathWithQuery, base);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    // RT 4.0.4 (Perl) peut être lent : on coupe à 15 s plutôt que d'empiler les connexions.
    req.setTimeout(timeoutMs, () => req.destroy(new Error('RT timeout')));
    req.end();
  });
}

// Exécute fn sur items avec au plus `limit` appels simultanés — évite de noyer
// RT sous des dizaines de requêtes d'historique en parallèle.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

// Ne recherche que les arrivées récentes (fenêtre glissante) pour garder la
// requête RT légère ; tout est surchargeable par variables d'env.
function buildArriveeQuery() {
  if (process.env.RT_ARRIVEE_QUERY) return process.env.RT_ARRIVEE_QUERY;
  const days = parseInt(process.env.RT_ARRIVEE_DAYS || '120', 10);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  return `Subject LIKE 'Creation de compte' AND Created > '${cutoff}' AND Status != 'deleted'`;
}

function rtArriveeSearch() {
  const params = new URLSearchParams({
    user: process.env.RT_USER,
    pass: process.env.RT_PASS,
    query: buildArriveeQuery(),
    orderby: '-Created',
    rows: process.env.RT_ARRIVEE_ROWS || '30',
    format: 'l',
  });
  return rtGet(`/REST/1.0/search/ticket?${params}`);
}

function rtTicketHistory(id) {
  const params = new URLSearchParams({ user: process.env.RT_USER, pass: process.env.RT_PASS, format: 'l' });
  return rtGet(`/REST/1.0/ticket/${id}/history?${params}`);
}

// Les champs sont sur une ligne dans le corps du mail ; en sortie RT REST les
// lignes de continuation sont indentées → on tolère un préfixe d'espaces (^\s*).
function rtField(text, re) {
  const m = text.match(re);
  return m ? m[1].replace(/\r/g, '').trim() : null;
}

// Email du responsable : on prend la 1re adresse @karavel du Cc qui n'est ni le
// robot de notification, ni l'expéditeur RH.
function extractResponsableEmail(cc) {
  if (!cc) return null;
  const emails = cc.match(/[\w.+-]+@[\w.-]+\.\w+/g) || [];
  const ignore = /^(notification-creation-compte|rh)@/i;
  return emails.find(e => !ignore.test(e)) || null;
}

function parseArriveeBody(text) {
  return {
    prenom:      rtField(text, /^\s*Pr[ée]?nom\s*:\s*(.+)$/im),
    nom:         rtField(text, /^\s*Nom\s*:\s*(.+)$/im),
    login:       rtField(text, /^\s*Login\s*:\s*(.+)$/im),
    service:     rtField(text, /^\s*Service\s*:\s*(.+)$/im),
    responsable: rtField(text, /^\s*Responsable\s*:\s*(.+)$/im),
    fonction:    rtField(text, /^\s*Fonction\s*:\s*(.+)$/im),
    societe:     rtField(text, /^\s*Soci[ée]t[ée]\s*:\s*(.+)$/im),
    dateArrivee: rtField(text, /^\s*Date d['’]arriv[ée]e\s*:\s*(.+)$/im),
  };
}

const { remarqueFromHistory } = require('./lib/arriveeRemarque');

app.get('/api/rt/arrivees', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  try {
    const tickets = parseRTSearch(await rtArriveeSearch());
    // Historiques récupérés 3 par 3 pour ne pas saturer RT.
    const arrivals = await mapLimit(tickets, 3, async (t) => {
      let body = {};
      try {
        const history = await rtTicketHistory(t.id);
        body = { ...parseArriveeBody(history), remarque: remarqueFromHistory(history) };
      }
      catch (e) { console.error(`[rt-arrivees] history ${t.id}:`, e.message); }
      return { ...t, ...body, responsableEmail: extractResponsableEmail(t.cc) };
    });
    res.json(arrivals);
  } catch (err) {
    console.error('[rt-arrivees]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── Profils LDAP (comptes modèles) — onglet Arrivées ─────────────────────────
// Un profil est un compte modèle tenu dans ldapadm (inactif) : on recopie ses
// groupes Unix, mailgroups et rôles sur le compte créé par la RH, et on complète
// pseudo, alias et renvoi d'après les règles de server/lib/ldapProfile.js.
// Lecture en bind anonyme ; écriture sous LDAP_WRITE_DN (ou LDAP_WRITE_UID,
// retrouvé par son login) et LDAP_WRITE_PASS. Un compte personnel, même celui
// d'un technicien qui gère ldapadm, n'a PAS les droits d'écriture du 389 DS :
// « Insufficient 'write' privilege » sur tout (02/12/2026). On écrit sous le
// compte de service cs-usr-manager, aux droits limités par ACI (23/12/2026) ;
// scripts/probe-ldap-rights.js dit ce qu'il peut écrire, sans rien écrire.
// Ouvert aux techniciens, VÉRIFIÉ ICI sur Remote-Groups (vraie barrière, comme
// /api/inventory/sync). Le plan est recalculé côté serveur avant d'écrire :
// ce que le navigateur a affiché n'est jamais repris tel quel.

const { Client: LdapClient, Change: LdapChange, Attribute: LdapAttribute } = require('ldapts');
const ldapProfile = require('./lib/ldapProfile');

const LDAP_SERVER_URL   = process.env.LDAP_SERVER_URL   || 'ldaps://ldap.in.karavel.com:636';
const LDAP_BASE         = process.env.LDAP_BASE         || 'dc=karavel,dc=com';
// Ce qui désigne un compte modèle. Un compte qui n'y répond pas n'est pas
// proposé, et ne peut pas être appliqué même en forgeant la requête.
// Les comptes de référence s'appellent kvendeurpmvc, kvendeurfbk… (02/12/2026) ;
// un autre type de collaborateur s'ajoutera ici, ou par la variable.
const LDAP_MODEL_FILTER = process.env.LDAP_MODEL_FILTER || '(uid=kvendeur*)';
const LDAP_ACCOUNT_ATTRS = ['uid', 'cn', 'displayName', 'description', 'givenName', 'sn', 'nickName',
  'mailAlternateAddress', 'mailForwardingAddress', 'deliveryMode', 'gidNumber', 'accountStatus', 'title', 'service'];

function requestIdentity(req) {
  const uid = req.get('Remote-User');
  if (!uid && process.env.DEV_USER) {
    return { uid: process.env.DEV_USER, groups: (process.env.DEV_GROUPS || `${GROUP_TECH},${GROUP_ADMIN}`).split(',').map(g => g.trim()) };
  }
  return { uid: uid || null, groups: (req.get('Remote-Groups') || '').split(',').map(g => g.trim()).filter(Boolean) };
}
const isTechOrAdmin = (req) => {
  const { groups } = requestIdentity(req);
  return groups.includes(GROUP_TECH) || groups.includes(GROUP_ADMIN);
};

// RFC 4515 : une valeur insérée dans un filtre.
const ldapEsc = (v) => String(v).replace(/[\\*()\0]/g, c => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

async function withLdap(fn, bind) {
  const c = new LdapClient({ url: LDAP_SERVER_URL, timeout: 15000, connectTimeout: 10000 });
  try {
    if (bind) await c.bind(bind.dn, bind.pass);
    return await fn(c);
  } finally {
    await c.unbind().catch(() => {});
  }
}

async function ldapFindAccount(c, uid, extraFilter = '') {
  const { searchEntries } = await c.search(LDAP_BASE, {
    filter: `(&(objectClass=posixAccount)(uid=${ldapEsc(uid)})${extraFilter})`,
    attributes: LDAP_ACCOUNT_ATTRS,
  });
  return searchEntries[0] || null;
}

async function ldapMemberships(c, account) {
  const q = (ou, filter, attributes) => c.search(`ou=${ou},${LDAP_BASE}`, { filter, attributes })
    .then(r => r.searchEntries.map(e => ({ dn: e.dn, cn: String(e.cn), gidNumber: e.gidNumber ?? null, description: e.description ?? null })));
  // Toujours en séquence : deux recherches simultanées sur une même connexion
  // bloquent le serveur LDAP, sans que le délai d'expiration de ldapts se
  // déclenche (constaté le 02/12/2026).
  const unix       = await q('Groups', `(memberUid=${ldapEsc(account.uid)})`, ['cn', 'gidNumber']);
  const mailgroups = await q('mailgroups', `(uniqueMember=${ldapEsc(account.dn)})`, ['cn', 'description']);
  const roles      = await q('roles', `(uniqueMember=${ldapEsc(account.dn)})`, ['cn', 'description']);
  return { unix, mailgroups, roles };
}

/** Lit l'arrivée et le modèle, calcule le plan, vérifie les alias. */
async function ldapComputePlan(c, uid, modelUid, pseudo, poste) {
  if (!LOGIN_RE.test(uid || '') || !LOGIN_RE.test(modelUid || '')) {
    const e = new Error('Login ou modèle invalide'); e.status = 400; throw e;
  }
  const target = await ldapFindAccount(c, uid);
  const model  = await ldapFindAccount(c, modelUid, LDAP_MODEL_FILTER);
  if (!target) { const e = new Error(`Compte ${uid} introuvable dans le LDAP`); e.status = 404; throw e; }
  if (!model)  { const e = new Error(`${modelUid} n'est pas un compte modèle`); e.status = 404; throw e; }

  const targetMemberships = await ldapMemberships(c, target);
  poste = ldapProfile.POSTES[poste] ? poste : ldapProfile.guessPoste(target.title);
  const adjusted = ldapProfile.adjustForPoste(await ldapMemberships(c, model), poste);
  const modelMemberships = adjusted.memberships;
  const missingGroups = [];
  for (const [kind, ou] of [['unix', 'Groups'], ['mailgroups', 'mailgroups'], ['roles', 'roles']]) {
    for (const cn of adjusted.toResolve[kind]) {
      const { searchEntries } = await c.search(`ou=${ou},${LDAP_BASE}`, { filter: `(cn=${ldapEsc(cn)})`, attributes: ['cn', 'gidNumber'] });
      if (searchEntries[0]) modelMemberships[kind].push({ dn: searchEntries[0].dn, cn: String(searchEntries[0].cn), gidNumber: searchEntries[0].gidNumber ?? null });
      else missingGroups.push(cn);
    }
  }
  const input = { target, model, targetMemberships, modelMemberships, pseudo };
  let plan = ldapProfile.buildPlan(input);

  // Homonymes du pseudo : montrés avec leur établissement, jamais bloquants
  // (AB Croisière partage des pseudos avec les agences, voir buildPlan).
  if (plan.pseudo) {
    const { searchEntries } = await c.search(`ou=People,${LDAP_BASE}`, {
      filter: `(nickName=${ldapEsc(plan.pseudo)})`, sizeLimit: 20,
      attributes: ['uid', 'cn', 'displayName', 'nickName', 'physicalDeliveryOfficeName', 'accountStatus'],
    }).catch(() => ({ searchEntries: [] }));
    input.pseudoHolders = searchEntries;
    plan = ldapProfile.buildPlan(input);
  }

  // Alias déjà portés ailleurs (un compte ou une liste) : une collision ferait
  // arriver le courrier d'une autre personne chez le nouveau vendeur.
  const aliases = plan.attributes.find(a => a.attr === 'mailAlternateAddress')?.add || [];
  if (aliases.length) {
    const filter = `(|${aliases.map(a => `(mail=${ldapEsc(a)})(mailAlternateAddress=${ldapEsc(a)})`).join('')})`;
    const { searchEntries } = await c.search(LDAP_BASE, { filter, attributes: ['uid', 'cn', 'mail', 'mailAlternateAddress'] });
    const taken = {};
    for (const e of searchEntries) {
      if (e.dn.toLowerCase() === target.dn.toLowerCase()) continue;
      for (const v of [].concat(e.mail || [], e.mailAlternateAddress || [])) taken[String(v).toLowerCase()] = String(e.uid || e.cn);
    }
    if (Object.keys(taken).length) plan = ldapProfile.buildPlan({ ...input, takenAliases: taken });
  }

  // Les modèles et les comptes déjà en service ne se retouchent pas d'ici :
  // l'outil complète une arrivée, il ne sert pas à distribuer des droits.
  if (await ldapFindAccount(c, target.uid, LDAP_MODEL_FILTER)) {
    plan.errors.push(`${target.uid} est lui-même un compte modèle.`);
  }
  for (const cn of missingGroups) plan.errors.push(`Le groupe ${cn} du poste n'existe pas dans le LDAP.`);
  plan.poste = poste;
  if (String(target.accountStatus || '').toLowerCase() === 'active') {
    plan.errors.push(`${target.uid} est déjà actif : un profil ne s'applique qu'à un compte que la RH vient de créer.`);
  }

  const summary = {
    uid: target.uid, dn: target.dn,
    name: String(target.displayName || target.cn || target.uid),
    accountStatus: target.accountStatus || null,
    pseudo: [].concat(target.nickName || [])[0] || null,
    service: target.service || null, title: target.title || null,
  };
  return { target, model, summary, plan };
}

const ldapSend = (res, err, tag) => {
  console.error(`[${tag}]`, err.message);
  res.status(err.status || 500).json({ error: err.status ? err.message : `Erreur LDAP : ${err.message}` });
};

// GET /api/ldap/models — les comptes modèles, pour la liste déroulante.
app.get('/api/ldap/models', async (req, res) => {
  if (!isTechOrAdmin(req)) return res.status(403).json({ error: 'Réservé aux techniciens' });
  try {
    const models = await withLdap(async (c) => {
      const { searchEntries } = await c.search(LDAP_BASE, {
        filter: `(&(objectClass=posixAccount)${LDAP_MODEL_FILTER})`, attributes: LDAP_ACCOUNT_ATTRS,
      });
      return mapLimit(searchEntries, 1, async (m) => {
        const g = await ldapMemberships(c, m);
        return {
          uid: m.uid,
          label: String(m.displayName || m.cn || m.uid),
          description: m.description || m.title || null,
          hasEmailRule: !ldapProfile.ruleFor(m.uid).missing,
          counts: {
            unix: g.unix.filter(x => !ldapProfile.isPersonalGroup(x, m)).length,
            mailgroups: g.mailgroups.length, roles: g.roles.length,
          },
        };
      });
    });
    models.sort((a, b) => a.label.localeCompare(b.label));
    const postes = Object.entries(ldapProfile.POSTES).map(([id, p]) => ({ id, label: p.label }));
    res.json({ models, postes, filter: LDAP_MODEL_FILTER, canWrite: !!((process.env.LDAP_WRITE_DN || process.env.LDAP_WRITE_UID) && process.env.LDAP_WRITE_PASS) });
  } catch (err) { ldapSend(res, err, 'ldap-models'); }
});

// GET /api/ldap/plan?uid=&model=&pseudo= — l'aperçu, sans rien écrire.
app.get('/api/ldap/plan', async (req, res) => {
  if (!isTechOrAdmin(req)) return res.status(403).json({ error: 'Réservé aux techniciens' });
  try {
    const { summary, plan } = await withLdap(c => ldapComputePlan(c, req.query.uid, req.query.model, req.query.pseudo || '', req.query.poste));
    res.json({ account: summary, plan });
  } catch (err) { ldapSend(res, err, 'ldap-plan'); }
});

// POST /api/ldap/apply { uid, model, pseudo } — écrit le plan recalculé.
app.post('/api/ldap/apply', async (req, res) => {
  if (!isTechOrAdmin(req)) return res.status(403).json({ error: 'Réservé aux techniciens' });
  const writeUid = process.env.LDAP_WRITE_UID;
  const writePass = process.env.LDAP_WRITE_PASS;
  if (!(writeUid || process.env.LDAP_WRITE_DN) || !writePass) {
    return res.status(503).json({ error: 'LDAP_WRITE_DN (ou LDAP_WRITE_UID) / LDAP_WRITE_PASS non configurés sur le serveur' });
  }
  const { uid, model, pseudo, poste } = req.body || {};
  const tech = requestIdentity(req).uid || '?';
  try {
    // Le compte d'écriture est retrouvé par son login, en anonyme.
    const writeDn = process.env.LDAP_WRITE_DN
      || (await withLdap(c => ldapFindAccount(c, writeUid)))?.dn;
    if (!writeDn) return res.status(503).json({ error: `Compte d'écriture ${writeUid} introuvable` });

    const out = await withLdap(async (c) => {
      const { target, summary, plan } = await ldapComputePlan(c, uid, model, pseudo || '', poste);
      if (plan.errors.length) { const e = new Error(plan.errors.join(' ')); e.status = 409; throw e; }
      const results = [];
      // Les messages du 389 DS portent un saut de ligne et le DN complet : on
      // les ramène à une ligne lisible dans la fenêtre et le journal.
      const ldapMsg = (err) => String(err.message || err).replace(/\s+/g, ' ').replace(/ of entry '[^']*'/, '').replace(/ Code: 0x\w+/, '').trim();
      const tolerate = (err) => /TYPE_OR_VALUE_EXISTS|already exists|code 20\b/i.test(`${err.name} ${err.message} ${err.code}`);

      // La fiche elle-même : une seule modification, atomique côté serveur LDAP.
      if (plan.attributes.length) {
        // Retraits d'abord (alias de l'ancien pseudo), ajouts ensuite : le
        // tout dans la même modification, donc rien ou tout.
        const changes = plan.attributes.flatMap(a => [
          ...(a.remove?.length ? [new LdapChange({ operation: 'delete', modification: new LdapAttribute({ type: a.attr, values: a.remove }) })] : []),
          ...(a.add.length ? [new LdapChange({ operation: a.op, modification: new LdapAttribute({ type: a.attr, values: a.add }) })] : []),
        ]);
        try { await c.modify(target.dn, changes); results.push({ what: 'Fiche', ok: true, detail: plan.attributes.map(a => a.label).join(', ') }); }
        catch (err) { results.push({ what: 'Fiche', ok: false, error: ldapMsg(err) }); }
      }
      // Les groupes, un par un : un refus sur l'un n'empêche pas les autres.
      for (const kind of ldapProfile.KINDS) {
        for (const g of plan.groups[kind.key].add) {
          try {
            await c.modify(g.dn, [new LdapChange({
              operation: 'add',
              modification: new LdapAttribute({ type: kind.memberAttr, values: [ldapProfile.memberValue(kind.key, target)] }),
            })]);
            results.push({ what: `${kind.label} · ${g.cn}`, ok: true });
          } catch (err) {
            results.push(tolerate(err) ? { what: `${kind.label} · ${g.cn}`, ok: true, detail: 'déjà membre' }
                                       : { what: `${kind.label} · ${g.cn}`, ok: false, error: ldapMsg(err) });
          }
        }
      }
      return { account: summary, plan, results };
    }, { dn: writeDn, pass: writePass });

    const ko = out.results.filter(r => !r.ok);
    console.log(`[ldap-profile] ${tech} a appliqué ${model} (${out.plan.poste}) à ${uid} (pseudo ${out.plan.pseudo || '—'}) : `
      + `${out.results.length - ko.length} ok, ${ko.length} en échec${ko.length ? ' — ' + ko.map(r => `${r.what} : ${r.error}`).join(' · ') : ''}`);
    res.status(ko.length ? 207 : 200).json(out);
  } catch (err) {
    if (/invalid credentials|code 49\b/i.test(`${err.message} ${err.code}`)) {
      return res.status(503).json({ error: `Le compte d'écriture ${process.env.LDAP_WRITE_DN || writeUid} est refusé par le LDAP (mot de passe ?)` });
    }
    ldapSend(res, err, 'ldap-apply');
  }
});

// Envoi du mot de passe au responsable. Le mdp transite par la requête mais
// n'est jamais journalisé ni stocké côté serveur.
app.post('/api/rt/send-mdp', async (req, res) => {
  const { email, prenom, nom, login, mdp } = req.body || {};
  if (!email || !mdp) return res.status(400).json({ error: 'email et mdp requis' });
  if (!/@karavel\.com$/i.test(email)) return res.status(400).json({ error: 'Adresse destinataire invalide' });
  try {
    const fullName = [prenom, nom].filter(Boolean).join(' ') || login || 'le nouveau collaborateur';
    await transporter.sendMail({
      from: 'noreply@karavel.com',
      to: email,
      subject: `Création de compte — identifiants de ${fullName}`,
      text: `Bonjour,

Le compte du nouveau collaborateur a été créé :

  Collaborateur : ${fullName}
  Identifiant   : ${login || '—'}
  Mot de passe  : ${mdp}

Merci de transmettre ces identifiants à l'intéressé(e) et de l'inviter à changer son mot de passe à la première connexion.

Cordialement,
Le support informatique Karavel`,
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[rt-send-mdp]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// Clôture du ticket RT (Status: resolved). Nécessite que RT_USER ait les droits.
function rtSetStatus(id, status) {
  return new Promise((resolve, reject) => {
    const base = process.env.RT_URL || 'http://rt.in.karavel.com';
    const body = new URLSearchParams({
      user: process.env.RT_USER,
      pass: process.env.RT_PASS,
      content: `Status: ${status}`,
    }).toString();
    const url = new URL(`/REST/1.0/ticket/${id}/edit`, base);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

app.post('/api/rt/close', async (req, res) => {
  if (!process.env.RT_USER || !process.env.RT_PASS) {
    return res.status(503).json({ error: 'RT_USER / RT_PASS non configurés' });
  }
  const { ticketId } = req.body || {};
  if (!ticketId) return res.status(400).json({ error: 'ticketId requis' });
  try {
    const out = await rtSetStatus(ticketId, 'resolved');
    if (!out.match(/^RT\/[\d.]+ 200/) || /Permission Denied|does not exist|Unable/i.test(out)) {
      console.error('[rt-close]', out.slice(0, 200));
      return res.status(502).json({ error: 'RT a refusé la clôture' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[rt-close]', err.message);
    res.status(500).json({ error: 'Erreur connexion RT' });
  }
});

// ─── Demandes de logiciels d'une arrivée (onglet Arrivées) ────────────────────
// Un ticket RT par logiciel, dans la file de l'équipe qui le gère, lié au
// ticket d'arrivée (RefersTo) : c'est ce lien qui retrouve une demande déjà
// faite, et empêche de la doubler. Le catalogue produit n'a pas de file : un
// mail part à son responsable, daté dans arrivees_workflow.
// Voir server/lib/logicielsRequests.js.
// Ouvert aux techniciens, vérifié ici. Rien ne vient du navigateur que le
// numéro d'arrivée, les logiciels cochés et les choix en liste fermée : login, nom et prénom sont relus
// dans le ticket RH, le pseudo dans le LDAP, le demandeur (technicien de
// l'arrivée, pas celui qui clique) dans arrivees_workflow.

const logiciels = require('./lib/logicielsRequests');

function rtPostForm(path, content) {
  return new Promise((resolve, reject) => {
    const base = process.env.RT_URL || 'http://rt.in.karavel.com';
    const body = new URLSearchParams({ user: process.env.RT_USER, pass: process.env.RT_PASS, content }).toString();
    const url = new URL(path, base);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('RT timeout')));
    req.write(body);
    req.end();
  });
}

// La personne d'une arrivée, relue à la source.
async function arriveePerson(id) {
  if (!/^\d+$/.test(String(id))) { const e = new Error('Numéro de ticket invalide'); e.status = 400; throw e; }
  const show = await rtGet(`/REST/1.0/ticket/${id}/show?${new URLSearchParams({ user: process.env.RT_USER, pass: process.env.RT_PASS })}`);
  const subject = (show.match(/^Subject:\s*(.*)$/m) || [])[1] || '';
  if (!/^RT\/[\d.]+ 200/.test(show) || !/creation de compte/i.test(subject)) {
    const e = new Error(`Le ticket #${id} n'est pas une arrivée`); e.status = 404; throw e;
  }
  const { prenom, nom, login, service } = parseArriveeBody(await rtTicketHistory(id));
  let pseudo = null;
  if (login && LOGIN_RE.test(login)) {
    const account = await withLdap(c => ldapFindAccount(c, login)).catch(() => null);
    pseudo = account ? ([].concat(account.nickName || [])[0] || null) : null;
  }
  return { uid: login || null, nom: nom || null, prenom: prenom || null, service: service || null, pseudo };
}

// La ligne de suivi de l'arrivée : technicien choisi, dates d'envoi des mails.
async function arriveeWorkflow(id) {
  const { data, error } = await supabase.from('arrivees_workflow').select('*').eq('ticket_rt', String(id)).maybeSingle();
  if (error) { const e = new Error(`Suivi de l'arrivée illisible (Supabase) : ${error.message}`); e.status = 503; throw e; }
  return data;
}

// Le technicien qui suit l'arrivée (liste « Technicien » de la carte) : c'est
// lui le demandeur, pour que les réponses des équipes lui arrivent.
function workflowTechnician(workflow) {
  const uid = workflow?.technicien || null;
  if (!uid) return null;
  return { uid, label: TECHNICIANS[uid]?.label || uid, email: TECHNICIANS[uid]?.email || `${uid}@karavel.com` };
}

async function logicielExisting(logiciel, arriveeId) {
  const params = new URLSearchParams({
    user: process.env.RT_USER, pass: process.env.RT_PASS,
    query: logiciels.existingQuery(logiciel, arriveeId), orderby: '-Created', format: 'l',
  });
  const out = await rtGet(`/REST/1.0/search/ticket?${params}`);
  if (!/^RT\/[\d.]+ 200/.test(out)) throw new Error('RT a refusé la recherche des demandes');
  const t = parseRTSearch(out)[0];
  return t ? { id: t.id, status: t.status, created: t.created } : null;
}

async function logicielsState(arriveeId, wanted) {
  const [person, workflow] = await Promise.all([arriveePerson(arriveeId), arriveeWorkflow(arriveeId)]);
  const items = await Promise.all(wanted.map(async l => ({
    id: l.id, label: l.label, pending: !!l.pending, queue: l.queue || null,
    missing: l.pending ? [] : logiciels.missingFields(l, person),
    choices: l.choices || {},
    missingOptional: l.pending ? [] : logiciels.missingOptional(l, person),
    existing: l.pending || l.mail ? null : await logicielExisting(l, arriveeId),
    mail: l.mail ? {
      to: l.mail.to, toName: l.mail.toName, subject: l.subject, text: logiciels.mailText(l, person),
      precondition: l.mail.precondition || null,
      sentAt: workflow?.[l.mail.sentColumn] || null,
      // Sans la colonne, rien n'empêcherait un second envoi : on bloque.
      unavailable: !!workflow && !(l.mail.sentColumn in workflow),
    } : null,
  })));
  return { person, technician: workflowTechnician(workflow), items };
}

// Envoie le mail d'une demande sans file RT. La date est posée AVANT l'envoi, et
// seulement si elle est vide : deux clics simultanés ne font partir qu'un mail.
// Un envoi raté la retire.
async function sendLogicielMail(l, state, arriveeId, technician) {
  const col = l.mail.sentColumn;
  if (state.mail.unavailable) return { ok: false, error: `Colonne ${col} absente en base : migration à appliquer` };
  if (state.mail.sentAt) return { ok: true, detail: 'mail déjà envoyé' };
  const { data, error } = await supabase.from('arrivees_workflow')
    .update({ [col]: new Date().toISOString() })
    .eq('ticket_rt', String(arriveeId)).is(col, null).select('ticket_rt');
  if (error) return { ok: false, error: `Suivi non enregistré, mail non envoyé : ${error.message}` };
  if (!data.length) return { ok: true, detail: 'mail déjà envoyé' };
  try {
    await transporter.sendMail({
      from: { name: technician.label, address: 'noreply@karavel.com' },
      replyTo: technician.email,
      to: l.mail.to,
      cc: technician.email,
      subject: l.subject,
      text: state.mail.text,
    });
    return { ok: true, detail: `mail envoyé à ${l.mail.to}` };
  } catch (err) {
    const { error: undo } = await supabase.from('arrivees_workflow').update({ [col]: null }).eq('ticket_rt', String(arriveeId));
    return { ok: false, error: `Mail non envoyé : ${err.message}${undo ? ' (et la demande reste marquée envoyée en base)' : ''}` };
  }
}

// GET /api/arrivees/:id/logiciels?group=logiciels|telephone — ce qui peut être demandé, et ce qui l'a déjà été.
app.get('/api/arrivees/:id/logiciels', async (req, res) => {
  if (!isTechOrAdmin(req)) return res.status(403).json({ error: 'Réservé aux techniciens' });
  const wanted = logiciels.byGroup(String(req.query.group || 'logiciels'));
  if (!wanted.length) return res.status(400).json({ error: 'Type de demande inconnu' });
  try { res.json(await logicielsState(req.params.id, wanted)); }
  catch (err) {
    console.error('[logiciels]', err.message);
    res.status(err.status || 502).json({ error: err.status ? err.message : 'Erreur de lecture RT' });
  }
});

// POST /api/arrivees/:id/logiciels { items: ['venteboo'], choices: { telephone: { service } } } — crée les tickets, envoie les mails.
app.post('/api/arrivees/:id/logiciels', async (req, res) => {
  if (!isTechOrAdmin(req)) return res.status(403).json({ error: 'Réservé aux techniciens' });
  const ids = [...new Set([].concat(req.body?.items || []).map(String))];
  if (!ids.length) return res.status(400).json({ error: 'Aucun logiciel choisi' });
  const tech = requestIdentity(req).uid || '?';
  const arriveeId = req.params.id;
  try {
    const { person, technician, items } = await logicielsState(arriveeId, ids.map(logiciels.byId).filter(Boolean));
    if (!technician) return res.status(409).json({ error: "Choisis d'abord le technicien de l'arrivée : c'est lui le demandeur." });
    const requestor = technician.email;
    const results = [];
    for (const id of ids) {
      const l = logiciels.byId(id);
      const state = items.find(i => i.id === id);
      if (!l || l.pending) { results.push({ id, ok: false, error: 'Logiciel inconnu ou pas encore disponible' }); continue; }
      if (state.existing) { results.push({ id, ok: true, ticket: state.existing.id, detail: 'déjà demandé' }); continue; }
      if (state.missing.length) { results.push({ id, ok: false, error: `Manque : ${state.missing.join(', ')}` }); continue; }
      const chosen = logiciels.resolveChoices(l, req.body?.choices?.[id]);
      if (chosen.invalid.length) { results.push({ id, ok: false, error: `À choisir dans la liste : ${chosen.invalid.join(', ')}` }); continue; }
      if (l.mail) { results.push({ id, ...await sendLogicielMail(l, state, arriveeId, technician) }); continue; }

      const created = logiciels.parseCreated(await rtPostForm('/REST/1.0/ticket/new', logiciels.rtCreateForm({
        queue: l.queue, requestor, subject: l.subject, text: logiciels.ticketText(l, { ...person, ...chosen.values }),
      })));
      if (!created) { results.push({ id, ok: false, error: `RT a refusé la création dans ${l.queue}` }); continue; }
      const linked = logiciels.linksUpdated(await rtPostForm(`/REST/1.0/ticket/${created}/links`, `RefersTo: ${arriveeId}`).catch(() => ''));
      results.push({ id, ok: true, ticket: created, ...(linked ? {} : { warning: `Ticket #${created} créé mais pas lié à #${arriveeId} : lie-le à la main, sinon il pourrait être redemandé.` }) });
    }
    const ko = results.filter(r => !r.ok);
    console.log(`[logiciels] ${tech} pour #${arriveeId} (${person.uid}, demandeur ${requestor}) : `
      + results.map(r => `${r.id} ${r.ok ? [r.ticket && `#${r.ticket}`, r.detail && `(${r.detail})`].filter(Boolean).join(' ') : `échec — ${r.error}`}`).join(' · '));
    res.status(ko.length ? 207 : 200).json({ results });
  } catch (err) {
    console.error('[logiciels]', err.message);
    res.status(err.status || 502).json({ error: err.status ? err.message : 'Erreur RT' });
  }
});

// ─── Config ───────────────────────────────────────────────
const PORT = process.env.PORT || 3001;

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.in.karavel.com',
  port: parseInt(process.env.SMTP_PORT || '25'),
  secure: false,
  ignoreTLS: true,
  tls: { rejectUnauthorized: false },
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY,
);

// ─── Technicians ─────────────────────────────────────────
// Table `technicians`, gérée depuis /gestion. L'objet ci-dessous est mis à jour
// EN PLACE au démarrage et après chaque écriture : le reste du fichier le lit
// de façon synchrone (invitations, rapport mensuel). Les valeurs codées en dur
// ne servent que de repli si la table est injoignable au démarrage.
//
// `axialys` : le nom sous lequel la personne apparaît dans Axialys (op_name,
// « Abdelrahim TSI »), seul lien entre un login RT et un agent téléphonie —
// l'API ne donne pas d'annuaire. Correspondance donnée par le responsable du
// support le 05/10/2026. Sans ce champ, le rapport mensuel n'a pas de partie
// téléphonie.
const TECHNICIANS = {
  nehad:         { label: 'Nehad',          email: 'nehad@karavel.com', firstName: 'Nehad', axialys: 'Abdelrahim', bgColor: '#3b82f6', monthlyReport: true, active: true },
  zkarroum:      { label: 'Z. Karroum',     email: 'zkarroum@karavel.com', firstName: 'Zahra', bgColor: '#10b981', monthlyReport: true, active: true },
  maabid:        { label: 'M. Abid',        email: 'maabid@karavel.com', firstName: 'Mahran', axialys: 'Mahran', bgColor: '#f59e0b', monthlyReport: true, active: true },
  cananthakumar: { label: 'C. Ananthakumar', email: 'cananthakumar@karavel.com', firstName: 'Christy', axialys: 'Christy', bgColor: '#8b5cf6', monthlyReport: true, active: true },
  rrinville:     { label: 'R. Rinville',    email: 'rrinville@karavel.com', firstName: 'Rémy', axialys: 'Remy', bgColor: '#ef4444', monthlyReport: true, active: true },
  'ext-favundo': { label: 'F. Avundo',      email: 'ext-favundo@karavel.com', firstName: 'Frédéric', bgColor: '#ec4899', monthlyReport: true, active: true },
  blouis:        { label: 'B. Louis',       email: 'blouis@karavel.com', bgColor: '#06b6d4', monthlyReport: false, active: true },
};

const techFromRow = (r) => ({
  label: r.label, email: r.email, bgColor: r.bg_color,
  firstName: r.first_name || undefined, axialys: r.axialys || undefined,
  monthlyReport: r.monthly_report, active: r.active,
});

async function loadTechnicians() {
  const { data, error } = await supabase.from('technicians').select('*').order('created_at');
  if (error) throw new Error(`technicians : ${error.message}`);
  // Une table vide est une migration non passée, pas une équipe dissoute.
  if (!data.length) throw new Error('technicians : table vide');
  for (const id of Object.keys(TECHNICIANS)) delete TECHNICIANS[id];
  for (const r of data) TECHNICIANS[r.id] = techFromRow(r);
  return data;
}
loadTechnicians()
  .then(rows => console.log(`[technicians] ${rows.length} chargés depuis la base`))
  .catch(err => console.error(`[technicians] ${err.message} — repli sur la liste codée en dur`));

const techList = () => Object.entries(TECHNICIANS).map(([id, t]) => ({ id, ...t }));

/** Liste complète, archivés compris : l'historique a besoin de leurs libellés. */
app.get('/api/technicians', (_req, res) => res.json(techList()));

// sAMAccountName : lettres, chiffres, point, tiret, souligné.
const TECH_ID_RE = /^[a-z0-9][a-z0-9._-]{1,30}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;

/**
 * POST /api/technicians — crée, ou réactive un technicien archivé portant le
 * même uid. Admin, vérifié ici.
 */
app.post('/api/technicians', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  const b = req.body || {};
  const id = String(b.id || '').trim().toLowerCase();
  const label = String(b.label || '').trim();
  const email = String(b.email || '').trim().toLowerCase() || `${id}@karavel.com`;
  if (!TECH_ID_RE.test(id)) return res.status(400).json({ error: 'Identifiant AD invalide (sAMAccountName attendu)' });
  if (!label) return res.status(400).json({ error: 'Libellé obligatoire' });
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Adresse mail invalide' });
  if (b.bgColor && !HEX_RE.test(b.bgColor)) return res.status(400).json({ error: 'Couleur attendue au format #rrggbb' });
  if (TECHNICIANS[id]?.active) return res.status(409).json({ error: `${id} existe déjà` });

  const row = {
    id, label, email,
    bg_color: b.bgColor || '#64748b',
    first_name: String(b.firstName || '').trim() || null,
    axialys: String(b.axialys || '').trim() || null,
    monthly_report: !!b.monthlyReport,
    active: true,
  };
  const { error } = await supabase.from('technicians').upsert(row, { onConflict: 'id' });
  if (error) return res.status(500).json({ error: error.message });
  await loadTechnicians().catch(err => console.error('[technicians]', err.message));
  console.log(`[technicians] ${id} ajouté par ${req.get('Remote-User') || '?'}`);
  res.status(201).json({ id, ...TECHNICIANS[id] });
});

/**
 * DELETE /api/technicians/:id — archive (active = false). Les rendez-vous et
 * les stats passés gardent libellé et couleur. Admin, vérifié ici.
 */
app.delete('/api/technicians/:id', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  const id = req.params.id;
  if (!TECHNICIANS[id]) return res.status(404).json({ error: `${id} inconnu` });
  const { error } = await supabase.from('technicians').update({ active: false }).eq('id', id);
  if (error) return res.status(500).json({ error: error.message });
  await loadTechnicians().catch(err => console.error('[technicians]', err.message));
  console.log(`[technicians] ${id} archivé par ${req.get('Remote-User') || '?'}`);
  res.json({ id, ...TECHNICIANS[id] });
});

const TYPE_LABELS = {
  changement_machine: 'Changement de machine',
  remasterisation:    'Remasterisation',
  demenagement:       'Déménagement',
  installation:       'Installation',
};

// ─── ICS Generator ───────────────────────────────────────
const fmt = (d) => d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

const generateIcs = (appt, method = 'REQUEST') => {
  const start = new Date(appt.date_rdv);
  const end = new Date(start.getTime() + appt.duree_minutes * 60 * 1000);
  const tech = TECHNICIANS[appt.uid_technicien] || { label: appt.uid_technicien, email: '' };
  const typeLabel = TYPE_LABELS[appt.type_intervention] || appt.type_intervention;
  const status = method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED';

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KaravelSupport//FR',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${appt.id}@karavel.com`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:Support IT - ${typeLabel} - ${appt.uid_user}`,
    `DESCRIPTION:Intervention : ${typeLabel}\\nUtilisateur : ${appt.uid_user}\\nTechnicien : ${tech.label}\\nMachine : ${appt.asset}\\nService : ${appt.service}${appt.notes ? '\\nNotes : ' + appt.notes : ''}`,
    'ORGANIZER;CN=Support Informatique:mailto:noreply@karavel.com',
    `ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT;CN=${appt.uid_user}:mailto:${appt.email_user}`,
    `ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT;CN=${tech.label}:mailto:${tech.email}`,
    `STATUS:${status}`,
    'CLASS:PUBLIC',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
};

// ─── Email builders ───────────────────────────────────────
const buildAppointmentBody = (appt) => {
  const start = new Date(appt.date_rdv);
  const end = new Date(start.getTime() + appt.duree_minutes * 60 * 1000);
  const tech = TECHNICIANS[appt.uid_technicien] || { label: appt.uid_technicien };
  const typeLabel = TYPE_LABELS[appt.type_intervention] || appt.type_intervention;

  const dateStr = start.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
  const timeStr = `${start.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} – ${end.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;

  return `Bonjour,

Votre rendez-vous avec le support informatique a bien été enregistré.

Détails de l'intervention :
  Type         : ${typeLabel}
  Date         : ${dateStr}
  Horaire      : ${timeStr}
  Technicien   : ${tech.label}
  Machine      : ${appt.asset}
  Service      : ${appt.service}
${appt.notes ? `  Notes        : ${appt.notes}\n` : ''}
Vous trouverez en pièce jointe une invitation calendrier (.ics).
Pour l'ajouter à Outlook, double-cliquez sur le fichier joint et acceptez l'invitation.

Cordialement,
L'équipe du support informatique Karavel`;
};

const sendEmail = async (appt, type) => {
  const tech = TECHNICIANS[appt.uid_technicien] || { email: '' };
  const typeLabel = TYPE_LABELS[appt.type_intervention] || appt.type_intervention;

  if (type === 'delete') {
    await transporter.sendMail({
      from: 'noreply@karavel.com',
      to: appt.email_user,
      subject: 'Prise de rendez vous avec le support informatique annulé',
      text: `Votre rendez vous avec le support informatique a bien été annulé.\n\nCordialement,\nL'équipe du support informatique.`,
    });
    return;
  }

  if (type === 'close') {
    await transporter.sendMail({
      from: 'noreply@karavel.com',
      to: appt.email_user,
      subject: 'Prise de rendez-vous avec le support informatique : Clôturée',
      text: `Bonjour,

Nous pensons être correctement intervenus sur votre poste (${typeLabel} — ${appt.asset}).
Si vous rencontrez néanmoins un problème, écrivez-nous à sos@karavel.com.

Bonne journée.
L'équipe du support`,
    });
    return;
  }

  const icsMethod = 'REQUEST';
  const icsContent = generateIcs(appt, icsMethod);
  const subject = type === 'update'
    ? 'Prise de rendez-vous avec le support informatique. (Modification)'
    : 'Prise de rendez-vous avec le support informatique.';

  await transporter.sendMail({
    from: 'noreply@karavel.com',
    to: appt.email_user,
    cc: tech.email,
    subject,
    text: buildAppointmentBody(appt),
    attachments: [
      {
        filename: 'rendez-vous-support.ics',
        content: icsContent,
        contentType: 'text/calendar; method=REQUEST; charset=utf-8',
      },
    ],
  });
};

// ─── Route POST /send-email ───────────────────────────────
app.post('/api/send-email', async (req, res) => {
  const { type, appointment } = req.body;
  if (!type || !appointment) {
    return res.status(400).json({ error: 'Missing type or appointment' });
  }
  try {
    await sendEmail(appointment, type);
    res.json({ ok: true });
  } catch (err) {
    console.error('[send-email]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Axialys — téléphonie du support IT ──────────────────────────────────────
//
// Contrairement à RT, on ne peut PAS interroger Axialys à la demande :
// /vm/calls/in et /vm/calls/out ignorent dt / dt_end. Vérifié le 07/09/2026 —
// six fenêtres de mars à septembre ont rendu exactement les mêmes appels.
//
// CE QUE REND L'API, EXACTEMENT : le jour courant depuis minuit (Europe/Paris),
// et rien d'autre. Sondé le 11/09/2026 à 11h16 — 3398 appels rendus, tous du
// 11/09, le plus ancien à 00h36, pas une ligne de la veille. Ce n'est donc pas
// une fenêtre glissante de 24-48 h comme on l'a d'abord cru : elle repart de
// zéro à minuit. Voir scripts/probe-axialys-window.js pour rejouer la mesure.
//
// LA CONSÉQUENCE, qui a coûté trois jours de statistiques (08 au 10/09/2026) :
// une ingestion nocturne ne capture rien. Le job de 04h05 ne voyait que les
// deux ou trois appels de la nuit et repartait, l'air d'avoir travaillé. Il
// faut ingérer PENDANT la journée, et repasser assez souvent pour que la
// dernière passe précède minuit — après quoi la journée est hors d'atteinte.
//
// D'où le renversement : un job récurrent écrit dans axialys_calls, et les
// statistiques se calculent sur la table. Pas de cache mémoire ici — là où RT
// met 18 s à balayer l'année, quelques milliers de lignes Postgres se lisent en
// millisecondes.
//
// Le token voit TOUTE la téléphonie Karavel, y compris la relation client
// sous-traitée chez Intelcia. Le filtre sur le groupe est appliqué À
// L'INGESTION : rien d'autre que le support IT n'entre jamais en base.

const AX_BASE  = process.env.AXIALYS_URL   || 'https://api.axialys.com';
const AX_TOKEN = process.env.AXIALYS_TOKEN;
const AX_GROUP = process.env.AXIALYS_GROUP || 'Support IT KVL';
const AX_TZ    = process.env.AXIALYS_TZ    || 'Europe/Paris';
// Toutes les heures : l'upsert sur id_appel est idempotent, donc repasser sur
// des appels déjà en base ne duplique rien — et c'est même l'intérêt, puisque
// Axialys ne renseigne op_name que ~2 h après l'appel. Une passe ultérieure du
// même jour vient donc compléter l'agent sur les lignes déjà écrites.
const AX_CRON = process.env.AXIALYS_CRON || '5 * * * *';
// La passe de clôture est la plus importante du lot : à minuit la journée
// disparaît de l'API, et tout ce qui n'a pas été pris entre 23h00 et 23h58 le
// serait trop tard. Reste un angle mort assumé — un appel passé après 23h58, et
// l'agent des appels de la dernière heure, que le délai de ~2 h sur op_name met
// hors de portée. Le support ne travaille pas à ces heures-là.
const AX_CRON_CLOSE = process.env.AXIALYS_CRON_CLOSE || '58 23 * * *';

/** POST JSON authentifié. Le schéma est « APIKey », pas « Bearer » — non standard. */
function axialysPost(path, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const url  = new URL(path, AX_BASE);
    const lib  = url.protocol === 'https:' ? https : http;

    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: `APIKey ${AX_TOKEN}`,
      },
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} — ${data.slice(0, 200)}`));
        }
        try {
          const json = JSON.parse(data);
          resolve(Array.isArray(json) ? json : (json.data || []));
        } catch (e) { reject(new Error(`Réponse illisible : ${data.slice(0, 120)}`)); }
      });
    });
    req.on('error', reject);
    // 3 min : la réponse couvre toute la téléphonie Karavel, pas seulement la nôtre.
    req.setTimeout(180000, () => req.destroy(new Error('timeout Axialys')));
    req.write(body);
    req.end();
  });
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * Un enregistrement Axialys → une ligne de axialys_calls.
 *
 * Les champs des sortants n'ont pas la même richesse que ceux des entrants (pas
 * d'attente en file sur un appel qu'on passe soi-même) : tout est donc lu en
 * optionnel plutôt que supposé présent. Une colonne absente vaut null, et les
 * moyennes l'écartent — ce qui est juste. La supposer à 0 fausserait tout.
 */
function normalizeAxialysCall(c, direction) {
  return {
    id_appel:         num(c.id_appel),
    direction,
    call_date:        c.date || null,
    status:           c.status || null,
    service_number:   c.service_number ? String(c.service_number) : null,
    caller_number:    c.caller_number ? String(c.caller_number) : null,
    called_number:    c.called_number ? String(c.called_number) : null,
    group_name:       c.group_name || null,
    first_group_name: c.first_group_name || null,
    rub_name:         c.rub_name || null,
    op_name:          c.op_name || null,
    id_op:            num(c.id_op),
    tags:             c.id_tags ? String(c.id_tags) : null,
    duration:         num(c.duration),
    duration_ring:    num(c.duration_ring),
    duration_svi:     num(c.duration_svi),
    duration_wait:    num(c.duration_wait),
    duration_comm:    num(c.duration_comm),
    duration_hold:    num(c.duration_hold),
    post_appel:       num(c.post_appel),
    source:           'api',
  };
}

const inSupportGroup = (c) =>
  c.group_name === AX_GROUP || c.first_group_name === AX_GROUP;

/**
 * Une passe d'ingestion : les deux sens, filtrés sur le groupe support, écrits
 * en upsert sur id_appel. Idempotent par construction — le job recouvre
 * forcément la veille, et rejouer une journée ne duplique rien.
 */
async function ingestAxialys() {
  if (!AX_TOKEN) throw new Error('AXIALYS_TOKEN non configuré');

  // dt / dt_end ne servent à rien — l'API rend le jour courant quoi qu'on
  // demande — mais restent obligatoires : sans eux elle répond 400 INVALID_VARS
  // « check: dt,dt_end ». On les garde donc, sans leur prêter d'effet.
  const today     = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  const window    = { dt: yesterday.toISOString().slice(0, 10), dt_end: today.toISOString().slice(0, 10) };

  const rows = [];
  const seen = new Set();
  let fetched = 0;   // tous groupes Karavel confondus, avant filtre
  for (const [path, direction] of [['/vm/calls/in', 'in'], ['/vm/calls/out', 'out']]) {
    let raw;
    try {
      raw = await axialysPost(path, window);
    } catch (err) {
      // Un sens qui tombe ne doit pas emporter l'autre : mieux vaut la moitié
      // des appels de la nuit que rien du tout.
      console.error(`[axialys] ${path} :`, err.message);
      continue;
    }
    fetched += raw.length;
    for (const c of raw.filter(inSupportGroup)) {
      const row = normalizeAxialysCall(c, direction);
      // id_appel est la clé primaire : sans lui la ligne n'est pas déduplicable,
      // et l'ingérer créerait un doublon à chaque passe.
      if (row.id_appel === null || seen.has(row.id_appel)) continue;
      seen.add(row.id_appel);
      rows.push(row);
    }
  }

  let written = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    const { error } = await supabase
      .from('axialys_calls')
      .upsert(batch, { onConflict: 'id_appel' });
    if (error) throw new Error(error.message);
    written += batch.length;
  }
  // Le total avant filtre est dans la ligne de log à dessein : c'est lui qui
  // distingue « le support n'a pas appelé » de « l'API ne rend plus rien »,
  // deux pannes qui affichent le même zéro. Un 0 sur 3000 accuse le filtre de
  // groupe ; un 0 sur 0 accuse la fenêtre ou le token.
  console.log(`[axialys] ${written} appels ingérés sur ${fetched} rendus (${AX_GROUP})`);
  return { ingested: written, fetched };
}

// ─── Statistiques téléphonie ─────────────────────────────────────────────────

/** Découpage local d'une date ISO : Axialys horodate en UTC, on compte en Paris. */
const _axDay  = new Intl.DateTimeFormat('en-CA', { timeZone: AX_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const _axHour = new Intl.DateTimeFormat('en-GB', { timeZone: AX_TZ, hour: '2-digit', hour12: false });
const _axWday = new Intl.DateTimeFormat('en-US', { timeZone: AX_TZ, weekday: 'short' });

function axLocal(iso) {
  const d = new Date(iso);
  return {
    day:  _axDay.format(d),                       // 2026-09-07
    hour: parseInt(_axHour.format(d), 10),        // 0-23, heure de Paris
    wday: _axWday.format(d),                      // Mon…Sun
  };
}

const axNums   = (xs) => xs.filter(v => typeof v === 'number' && Number.isFinite(v));
const axAvg    = (xs) => { const a = axNums(xs); return a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length) : null; };
const axMedian = (xs) => { const a = axNums(xs).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };

/**
 * Rattrapage des appels manqués : un entrant non décroché a-t-il été suivi d'un
 * sortant vers le même numéro ?
 *
 * Fenêtre de 24 h délibérée. Sans borne, un appel sans rapport passé cinq jours
 * plus tard au même collaborateur serait compté comme un rappel — sur les
 * données d'août, cela gonflait le taux de 10 % à 25 %. La borne ne rend pas la
 * mesure exacte, mais elle la rend honnête.
 */
function axialysCallbacks(calls) {
  const WINDOW = 24 * 3600 * 1000;
  const outs = new Map();
  for (const c of calls) {
    if (c.direction !== 'out' || !c.caller_number) continue;
    if (!outs.has(c.caller_number)) outs.set(c.caller_number, []);
    outs.get(c.caller_number).push(new Date(c.call_date).getTime());
  }
  for (const v of outs.values()) v.sort((a, b) => a - b);

  const missed = calls.filter(c => c.direction === 'in' && c.status !== 'ANSWER');
  const delays = [];
  for (const m of missed) {
    const t = new Date(m.call_date).getTime();
    const hit = (outs.get(m.caller_number) || []).find(o => o > t && o - t <= WINDOW);
    if (hit) delays.push(Math.round((hit - t) / 60000));   // minutes
  }
  return {
    missed:       missed.length,
    calledBack:   delays.length,
    rate:         missed.length ? delays.length / missed.length : null,
    medianDelayMin: axMedian(delays),
    windowHours:  24,
  };
}

function computeAxialysStats(calls) {
  const ins  = calls.filter(c => c.direction === 'in');
  const outs = calls.filter(c => c.direction === 'out');
  const answered = ins.filter(c => c.status === 'ANSWER');
  const missed   = ins.filter(c => c.status !== 'ANSWER');

  const byStatus = {};
  for (const c of ins) byStatus[c.status || 'INCONNU'] = (byStatus[c.status || 'INCONNU'] || 0) + 1;

  // Par agent : id_op est la seule clé stable, op_name n'est qu'un prénom suivi
  // de l'équipe. Les agents téléphonie ne sont PAS ceux de technicians.ts —
  // deux des quatre observés n'y figurent pas.
  //
  // Mais les lignes rattrapées depuis un export CSV n'ont QUE le nom : le
  // portail n'exporte pas id_op. Grouper sur id_op seul les rendrait invisibles,
  // et grouper sur le nom seul dédoublerait un agent renommé. On reconstruit
  // donc la correspondance nom → id_op à partir des lignes qui portent les deux,
  // et on s'en sert pour rattacher les autres. Un agent jamais vu par l'API
  // reste groupé sous son nom, ce qui vaut mieux que de le perdre.
  const nameToId = new Map();
  for (const c of calls) {
    if (c.id_op !== null && c.id_op !== undefined && c.op_name) nameToId.set(c.op_name, c.id_op);
  }
  const agentKey = (c) => {
    const id = c.id_op ?? (c.op_name ? nameToId.get(c.op_name) : undefined);
    if (id !== null && id !== undefined) return `op:${id}`;
    return c.op_name ? `name:${c.op_name}` : null;
  };

  const agents = new Map();
  for (const c of calls) {
    const key = agentKey(c);
    if (!key) continue;                     // appel manqué : aucun agent ne l'a pris
    if (!agents.has(key)) {
      agents.set(key, {
        idOp: c.id_op ?? nameToId.get(c.op_name) ?? null,
        name: c.op_name || `#${c.id_op}`,
        in: 0, out: 0, commSec: 0, comms: [], posts: [],
      });
    }
    const a = agents.get(key);
    if (c.op_name) a.name = c.op_name;
    if (a.idOp === null && c.id_op !== null && c.id_op !== undefined) a.idOp = c.id_op;
    if (c.direction === 'in') a.in++; else a.out++;
    if (typeof c.duration_comm === 'number') { a.commSec += c.duration_comm; a.comms.push(c.duration_comm); }
    if (typeof c.post_appel === 'number') a.posts.push(c.post_appel);
  }

  // `order` explicite plutôt qu'un tri par défaut : en texte, « 9 » passe après
  // « 17 » et lundi après vendredi. Une courbe de charge horaire dans le
  // désordre est fausse sans en avoir l'air.
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const bucket = (list, keyFn, order) => {
    const m = new Map();
    for (const c of list) {
      const k = keyFn(c);
      if (!m.has(k)) m.set(k, { key: k, total: 0, answered: 0 });
      const b = m.get(k);
      b.total++;
      if (c.status === 'ANSWER') b.answered++;
    }
    const rank = order
      ? (k) => order.indexOf(k)
      : (k) => (typeof k === 'number' ? k : String(k));
    return [...m.values()].sort((a, b) => {
      const ra = rank(a.key), rb = rank(b.key);
      return typeof ra === 'string' ? ra.localeCompare(rb) : ra - rb;
    });
  };

  return {
    period: {
      from: calls.length ? calls.reduce((m, c) => c.call_date < m ? c.call_date : m, calls[0].call_date) : null,
      to:   calls.length ? calls.reduce((m, c) => c.call_date > m ? c.call_date : m, calls[0].call_date) : null,
      timezone: AX_TZ,
    },
    inbound: {
      total:      ins.length,
      answered:   answered.length,
      missed:     missed.length,
      answerRate: ins.length ? answered.length / ins.length : null,
      byStatus,
      // duration_wait n'existe que sur les lignes issues de l'API : les
      // rattrapages CSV ne le portent pas. axNums les écarte, plutôt que de
      // les compter comme des attentes nulles.
      waitMedianSec: axMedian(answered.map(c => c.duration_wait)),
      waitAvgSec:    axAvg(answered.map(c => c.duration_wait)),
      commMedianSec: axMedian(answered.map(c => c.duration_comm)),
      commAvgSec:    axAvg(answered.map(c => c.duration_comm)),
      // null et non 0 quand aucune ligne ne porte de temps d'attente : sur une
      // période rattrapée depuis un CSV, l'information n'existe pas. Un « 0
      // abandon rapide » se lirait comme une bonne nouvelle alors qu'il ne
      // veut rien dire.
      abandonUnder15: missed.some(c => typeof c.duration_wait === 'number')
        ? missed.filter(c => typeof c.duration_wait === 'number' && c.duration_wait < 15).length
        : null,
    },
    outbound: {
      total:      outs.length,
      answered:   outs.filter(c => c.status === 'ANSWER').length,
      commAvgSec: axAvg(outs.map(c => c.duration_comm)),
    },
    agents: [...agents.values()]
      .map(a => ({
        idOp: a.idOp, name: a.name, in: a.in, out: a.out, total: a.in + a.out,
        commTotalSec: a.commSec, commAvgSec: axAvg(a.comms), postAvgSec: axAvg(a.posts),
      }))
      .sort((x, y) => y.total - x.total),
    byDay:     bucket(ins, c => axLocal(c.call_date).day),
    byHour:    bucket(ins, c => axLocal(c.call_date).hour),
    byWeekday: bucket(ins, c => axLocal(c.call_date).wday, WEEKDAYS),
    // Réservé aux administrateurs côté interface : le taux de rappel met
    // l'équipe en cause et n'a pas sa place sur un tableau de bord partagé.
    callbacks: axialysCallbacks(calls),
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Effectif TSI planifié par jour, lu depuis `planning_tsi`.
 *
 * Sert à répondre, en regardant le graphique, à la question qu'on ne peut pas
 * trancher autrement : un jour creux, est-ce que personne n'a appelé, ou est-ce
 * que personne n'était là ?
 *
 * Trois particularités du planning qu'il faut absorber ici, toutes constatées
 * sur les données réelles le 08/09/2026 :
 *
 *   1. Les dates sont stockées en « JJ/MM », SANS année. On les résout contre
 *      la période demandée : une date qui n'y tombe pas est simplement ignorée.
 *      C'est aussi ce qui borne le travail au strict nécessaire.
 *   2. Le planning contient des SEMAINES EN DOUBLE — les semaines 23 à 26
 *      portent les mêmes dates que 28 à 31. Sans déduplication par (jour,
 *      technicien), l'effectif de ces journées serait compté deux fois.
 *   3. Une cellule travaillée porte son horaire en clair (« 9h00 - 17h30 ») ;
 *      les autres valeurs sont des absences (OFF, CP, Repos hebdo, Récup,
 *      Férié, RTT, ou vide). Seules les premières comptent.
 */
const SHIFT_RE = /(\d{1,2})h(\d{2})\s*-\s*(\d{1,2})h(\d{2})/;

async function axialysCoverage(from, to) {
  const { data, error } = await supabase
    .from('planning_tsi')
    .select('data')
    .eq('id', 'current')
    .maybeSingle();

  // Absence de planning n'est pas un effectif nul : on le dit, et l'interface
  // masque la bande plutôt que d'afficher des zéros qui passeraient pour réels.
  if (error || !data?.data?.weeks) return { available: false, days: [], shifts: [], plannedDays: [] };

  // « JJ/MM » → date pleine, résolue contre la période. Une seule année possible
  // tant que la période fait moins d'un an, ce qui est le cas des vues proposées.
  const index = new Map();
  const cursor = new Date(`${from}T00:00:00Z`);
  const last = new Date(`${to}T00:00:00Z`);
  while (cursor <= last) {
    const iso = cursor.toISOString().slice(0, 10);
    index.set(`${iso.slice(8, 10)}/${iso.slice(5, 7)}`, iso);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const seen = new Map();   // `${jour}|${technicien}` → durée en heures
  const shifts = [];        // { day, start, end } en heures locales, pour la vue horaire
  const plannedDays = new Set();
  for (const week of data.data.weeks) {
    const dates = week?.dates || [];
    for (const d of dates) if (index.has(d)) plannedDays.add(index.get(d));
    for (const tech of week?.technicians || []) {
      (tech.schedule || []).forEach((cell, i) => {
        const day = index.get(dates[i]);
        if (!day) return;                       // hors période
        const m = SHIFT_RE.exec(String(cell?.value || ''));
        if (!m) return;                         // absence, ou cellule vide
        const key = `${day}|${tech.name}`;
        if (seen.has(key)) return;              // semaine dupliquée
        const start = +m[1] + +m[2] / 60;
        const end   = +m[3] + +m[4] / 60;
        if (end > start) {
          seen.set(key, end - start);
          shifts.push({ day, start, end });
        }
      });
    }
  }

  const byDay = new Map();
  for (const [key, hours] of seen) {
    const day = key.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, { day, techs: 0, techHours: 0 });
    const d = byDay.get(day);
    d.techs += 1;
    d.techHours += hours;
  }

  const days = [...byDay.values()]
    .map(d => ({ ...d, techHours: Math.round(d.techHours * 10) / 10 }))
    .sort((a, b) => a.day.localeCompare(b.day));

  // Un planning chargé mais sans aucune date dans la période vaut « pas de
  // donnée », pas « zéro technicien » — la distinction se voit à l'écran.
  return { available: days.length > 0, days, shifts, plannedDays: [...plannedDays] };
}

/**
 * GET /api/axialys/stats?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Lit axialys_calls, jamais Axialys : l'API ne sait pas rendre l'historique.
 */
app.get('/api/axialys/stats', async (req, res) => {
  const to   = String(req.query.to   || new Date().toISOString().slice(0, 10));
  const from = String(req.query.from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return res.status(400).json({ error: 'Dates attendues au format YYYY-MM-DD' });
  }

  try {
    // `to` inclus : on borne au lendemain 00:00 plutôt qu'à `to` 00:00, sans
    // quoi la journée demandée disparaît du résultat.
    const toExclusive = new Date(`${to}T00:00:00Z`);
    toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);

    const { data, error } = await supabase
      .from('axialys_calls')
      .select('*')
      .gte('call_date', `${from}T00:00:00Z`)
      .lt('call_date', toExclusive.toISOString())
      .order('call_date', { ascending: true });

    if (error) throw new Error(error.message);
    const { shifts, plannedDays, ...coverage } = await axialysCoverage(from, to);
    const availability = await axialysAvailability(from, to, shifts, plannedDays);
    res.json({ ...computeAxialysStats(data || []), coverage, availability });
  } catch (err) {
    console.error('[axialys-stats]', err.message);
    res.status(500).json({ error: 'Erreur lecture des appels' });
  }
});

/** Déclenchement manuel de l'ingestion, pour ne pas attendre la nuit. */
app.post('/api/axialys/ingest', async (req, res) => {
  try {
    res.json(await ingestAxialys());
  } catch (err) {
    console.error('[axialys-ingest]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// L'API ne rendant que le jour courant, ces crons ne sont pas une optimisation :
// ils sont le seul moyen d'avoir un historique. Une journée pendant laquelle ils
// n'ont pas tourné est perdue sans retour — seul un export CSV du portail peut
// la rattraper, et sans les temps d'attente.
if (AX_TOKEN) {
  for (const [expr, label] of [[AX_CRON, 'ingestion'], [AX_CRON_CLOSE, 'clôture du jour']]) {
    cron.schedule(expr, () => {
      ingestAxialys().catch(err => console.error('[axialys-cron]', err.message));
    }, { timezone: AX_TZ });
    console.log(`[axialys] ${label} planifiée « ${expr} » (${AX_TZ})`);
  }
} else {
  // En error, pas en log : sans token l'onglet Téléphonie continue de répondre
  // avec les données déjà en base, et la panne ne se voit nulle part ailleurs.
  console.error('[axialys] AXIALYS_TOKEN absent — ingestion désactivée, aucune journée ne sera capturée');
}

// ─── Axialys — états des agents (sessions et pauses) ──────────────────────────
//
// Sert une seule question : combien d'agents la ligne pouvait-elle réellement
// faire sonner, heure par heure ? Le planning dit qui était prévu ; un agent
// connecté mais en pause n'est jamais sollicité par la file.
//
// À L'INVERSE DES APPELS, cet historique se rejoue : /vm/calls/status respecte
// la période demandée (sondé le 05/10/2026, scripts/probe-axialys-status.js).
// Mais une session n'apparaît qu'à la DÉCONNEXION — le jour en cours rend
// « connecté 0 h 00 ». D'où une passe de nuit sur la veille, et pas d'ingestion
// horaire : ce serait capturer des journées incomplètes.
//
// La forme des paramètres est encore une autre que celle des appels : `dt` ET
// `date` sont exigés ensemble (J, J+1). L'un sans l'autre → 400 « check: date ».
//
// Calcul dans lib/axialysAvailability.js. Le motif de pause est stocké mais
// n'entre pas dans le calcul, et rien n'est affiché par personne.

const {
  normalizeStatusRow, hourlyAvailability,
} = require('./lib/axialysAvailability');

const AX_STATUS_CRON = process.env.AXIALYS_STATUS_CRON || '20 3 * * *';
// Jours rattrapés automatiquement par la passe de nuit, si l'une a manqué.
const AX_STATUS_LOOKBACK = Number(process.env.AXIALYS_STATUS_LOOKBACK) || 7;

const _axIsoDay = (d) => _axDay.format(d);
const _axNextDay = (day) => {
  const x = new Date(`${day}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
};

/**
 * Les id_op du support, faute d'annuaire : /vm/operators répond 401 avec notre
 * token. On les lit dans axialys_calls, que l'ingestion des appels filtre déjà
 * sur le groupe. Un agent qui n'a pris aucun appel en 120 jours n'y figure
 * pas — il n'est alors pas non plus une capacité réelle de la ligne.
 */
async function axialysSupportOps() {
  const since = new Date(Date.now() - 120 * 86400000).toISOString();
  const { data, error } = await supabase
    .from('axialys_calls')
    .select('id_op')
    .not('id_op', 'is', null)
    .gte('call_date', since)
    .order('call_date', { ascending: false })
    .limit(1000);   // les plus récents suffisent à voir passer chaque agent
  if (error) throw new Error(`axialys_calls : ${error.message}`);
  return new Set((data || []).map(r => Number(r.id_op)));
}

/**
 * Relève une journée close et la réécrit entièrement. Idempotent : rejouer un
 * jour remplace ses lignes, il ne les double pas.
 */
async function ingestAxialysStatus(day, ops) {
  if (!AX_TOKEN) throw new Error('AXIALYS_TOKEN non configuré');
  const support = ops || await axialysSupportOps();
  if (!support.size) throw new Error('aucun agent du support connu dans axialys_calls');

  const end = _axNextDay(day);
  const raw = await axialysPost('/vm/calls/status', { dt: day, dt_end: end, date: day, date_end: end });
  const rows = [];
  const seen = new Set();
  for (const r of raw) {
    if (!support.has(Number(r.id_op))) continue;
    const row = normalizeStatusRow(r, day);
    if (!row) continue;
    const key = `${row.id_op}|${row.type}|${row.started_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }

  // 0 rendu, c'est l'API qui n'a rien dit : on n'efface pas ce qu'on a, et le
  // journal le garde à 0 pour que la passe suivante réessaie.
  if (raw.length > 0) {
    const { error: delErr } = await supabase.from('axialys_agent_status').delete().eq('day', day);
    if (delErr) throw new Error(delErr.message);
    if (rows.length) {
      const { error } = await supabase.from('axialys_agent_status').insert(rows);
      if (error) throw new Error(error.message);
    }
  }
  const { error: logErr } = await supabase
    .from('axialys_status_days')
    .upsert({ day, fetched: raw.length, kept: rows.length, ingested_at: new Date().toISOString() });
  if (logErr) throw new Error(logErr.message);

  // Même règle que les appels : le total avant filtre dans la ligne de log,
  // pour qu'une journée vide ne se confonde pas avec une API muette.
  console.log(`[axialys-status] ${day} : ${rows.length} états du support sur ${raw.length} rendus`);
  return { day, fetched: raw.length, kept: rows.length };
}

/**
 * Passe de nuit : la veille, plus tout jour des AX_STATUS_LOOKBACK derniers qui
 * n'a pas été relevé (ou relevé à vide) — une nuit ratée se rattrape seule.
 */
async function ingestAxialysStatusPending() {
  const days = [];
  for (let i = AX_STATUS_LOOKBACK; i >= 1; i--) days.push(_axIsoDay(new Date(Date.now() - i * 86400000)));
  const { data, error } = await supabase
    .from('axialys_status_days')
    .select('day')
    .in('day', days)
    .gt('fetched', 0);
  if (error) throw new Error(error.message);
  const done = new Set((data || []).map(r => String(r.day)));
  const ops = await axialysSupportOps();
  const results = [];
  for (const day of days.filter(d => !done.has(d))) {
    try {
      results.push(await ingestAxialysStatus(day, ops));
    } catch (err) {
      console.error(`[axialys-status] ${day} :`, err.message);
      results.push({ day, error: err.message });
    }
  }
  return results;
}

/** Lecture paginée : PostgREST plafonne à 1000 lignes par requête. */
async function selectAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

/** Disponibilité horaire moyenne sur les jours relevés de la période. */
async function axialysAvailability(from, to, shifts, plannedDays) {
  try {
    const statusDays = await selectAll(() => supabase
      .from('axialys_status_days').select('day')
      .gte('day', from).lte('day', to).gt('fetched', 0).order('day'));
    if (!statusDays.length) return { available: false, days: 0, plannedDays: 0, firstDay: null, byHour: [] };
    const rows = await selectAll(() => supabase
      .from('axialys_agent_status').select('type,started_at,duration')
      .gte('day', from).lte('day', to).order('started_at'));
    const days = statusDays.map(r => String(r.day));
    return {
      available: true,
      firstDay: days[0],
      ...hourlyAvailability({ rows, statusDays: days, shifts, plannedDays, tz: AX_TZ }),
    };
  } catch (err) {
    // Table absente (migration pas encore passée) ou lecture en échec : la page
    // téléphonie doit continuer de répondre, sans la bande.
    console.error('[axialys-availability]', err.message);
    return { available: false, days: 0, plannedDays: 0, firstDay: null, byHour: [] };
  }
}

/**
 * POST /api/axialys/status/ingest  { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }
 * Rattrapage d'une période, jour par jour. Admin, vérifié côté serveur.
 * Sans corps : la passe de nuit (jours manquants de la semaine écoulée).
 */
app.post('/api/axialys/status/ingest', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  const { from, to } = req.body || {};
  try {
    if (!from && !to) return res.json({ results: await ingestAxialysStatusPending() });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '') || from > to) {
      return res.status(400).json({ error: 'from et to attendus au format YYYY-MM-DD, from ≤ to' });
    }
    const today = _axIsoDay(new Date());
    const ops = await axialysSupportOps();
    const results = [];
    for (let day = from; day <= to; day = _axNextDay(day)) {
      // Le jour en cours n'est pas clos : ses sessions ouvertes n'existent pas encore.
      if (day >= today) break;
      try {
        results.push(await ingestAxialysStatus(day, ops));
      } catch (err) {
        results.push({ day, error: err.message });
      }
    }
    res.json({ results });
  } catch (err) {
    console.error('[axialys-status-ingest]', err.message);
    res.status(500).json({ error: err.message });
  }
});

if (AX_TOKEN) {
  cron.schedule(AX_STATUS_CRON, () => {
    ingestAxialysStatusPending().catch(err => console.error('[axialys-status-cron]', err.message));
  }, { timezone: AX_TZ });
  console.log(`[axialys-status] relevé des états de la veille planifié « ${AX_STATUS_CRON} » (${AX_TZ})`);
}

// ─── Synchronisation de l'inventaire depuis ESET et OCS ───
//
// PÉRIMÈTRE : windows_version, et elle seule.
//
// eset_app reste à la saisie manuelle (import Excel) : ESET ne sait pas dire
// quel produit est installé sur ses propres machines — activeProducts et
// deployedComponents vides sur les 904 devices, et 404 sur toutes les autres
// ressources REST, sondé le 16/09/2026. La colonne « Application de sécurité »
// de l'export de console vient de son moteur de rapports, sans équivalent REST.
// Décision du 16/09/2026 : on n'y revient pas, la solution antivirus doit
// changer.
//
// ORDRE DES SOURCES : ESET d'abord, OCS en repli. Une requête paginée sur
// /v1/devices ramène tout le parc avec son OS ; OCS n'a pas d'équivalent de
// masse et coûte deux requêtes par poste, il ne sert donc qu'à rattraper les
// machines sans agent ESET — et sous un plafond, sinon une passe de nuit part
// en plusieurs milliers d'appels.
//
// CE QUI N'EST JAMAIS ÉCRIT : une valeur nulle. Un poste éteint depuis un mois
// disparaît des outils ; effacer sa version au motif qu'on ne l'a pas vue
// remplacerait une donnée vieillie par une case vide, ce qui est pire. La
// fraîcheur se lit sur synced_at, pas sur le contenu de la colonne.

const SYNC_CRON    = process.env.INVENTORY_SYNC_CRON || '30 2 * * *';
const SYNC_TZ      = process.env.INVENTORY_SYNC_TZ   || 'Europe/Paris';
// Plafond du repli OCS, en postes. Au-delà, la passe s'arrête et le dit : un
// parc soudain absent d'ESET est une panne d'ESET, pas une invitation à lancer
// 700 recherches OCS.
const SYNC_OCS_MAX = parseInt(process.env.INVENTORY_SYNC_OCS_MAX || '150', 10);

const {
  esetDeviceOs, ocsHardwareOs, latestOcsEntry, inventoryMatchKeys,
} = require('./lib/inventoryNormalize');

/** Recherche un poste dans OCS par son nom court. Null si introuvable. */
async function ocsLookupByName(shortName) {
  let ids = [];
  for (const name of [shortName.toUpperCase(), shortName.toLowerCase()]) {
    const qs = new URLSearchParams({ start: '0', limit: '10', NAME: name });
    const { data } = await ocsFetch(`/ocsapi/v1/computers/search?${qs}`);
    ids = ocsExtractIds(data);
    if (ids.length) break;
  }
  if (!ids.length) return null;

  // Toutes les fiches sont lues avant de choisir : le nom exact peut revenir
  // deux fois (machine réinstallée), et la première n'est pas la bonne.
  const entries = [];
  for (const id of ids.slice(0, 5)) {
    const { data } = await ocsFetch(`/ocsapi/v1/computer/${id}`);
    entries.push(ocsExtractEntry(data));
  }
  return latestOcsEntry(entries, shortName);
}

/**
 * Une passe complète sur inventory_items.
 *
 * @param {'cron'|'manual'} trigger
 * @param {string|null} uid  sAMAccountName du déclencheur (passes manuelles)
 */
async function syncInventory(trigger = 'cron', uid = null) {
  const startedAt = new Date().toISOString();
  const run = {
    table_name: 'inventory_items', trigger, uid_declencheur: uid,
    eset_devices: 0, ocs_lookups: 0, matched: 0, updated: 0, unmatched: 0,
  };

  try {
    const { data: rows, error } = await supabase
      .from('inventory_items')
      .select('id, dns, asset, windows_version');
    if (error) throw new Error(`Lecture inventaire : ${error.message}`);

    // ── 1. ESET, en une passe sur tout le parc
    const byName = new Map();
    if (process.env.ESET_USER && process.env.ESET_PASS) {
      const devices = await esetGetAllDevices();
      run.eset_devices = devices.length;
      for (const d of devices) {
        const name = String(d.displayName ?? '').trim().toLowerCase();
        if (name) byName.set(name.split('.')[0], d);
      }
    } else {
      console.error('[inv-sync] ESET_USER / ESET_PASS absents — source principale ignorée');
    }

    const resolved = new Map();   // id → { windows_version, sync_source }
    const needDetail = [];        // devices matchés dont la liste ne dit pas tout
    const missing = [];           // lignes absentes d'ESET

    for (const row of rows) {
      const device = inventoryMatchKeys(row).map(k => byName.get(k)).find(Boolean);
      if (!device) { missing.push(row); continue; }
      const os = esetDeviceOs(device);
      // Seul un OS manquant justifie un appel de détail — 2 devices sur 904 au
      // dernier relevé, contre 700 si on interrogeait chaque poste.
      if (!os) needDetail.push({ row, device });
      else resolved.set(row.id, { windows_version: os, sync_source: 'eset' });
    }

    if (needDetail.length) {
      await mapLimit(needDetail, 6, async ({ row, device }) => {
        try {
          const { data } = await esetFetch(`/v1/devices/${device.uuid}`);
          const os = esetDeviceOs(data?.device ?? data);
          if (os) resolved.set(row.id, { windows_version: os, sync_source: 'eset' });
          else missing.push(row);
        } catch (e) {
          console.error(`[inv-sync] détail ESET ${device.uuid} : ${e.message}`);
          missing.push(row);
        }
      });
    }

    // ── 2. OCS, en repli, sous plafond
    if (missing.length && process.env.OCS_USER && process.env.OCS_PASS) {
      const candidates = missing.filter(r => inventoryMatchKeys(r).length);
      const batch = candidates.slice(0, SYNC_OCS_MAX);
      if (candidates.length > SYNC_OCS_MAX) {
        console.warn(`[inv-sync] repli OCS plafonné : ${candidates.length} postes absents d'ESET, ${SYNC_OCS_MAX} interrogés`);
      }
      await mapLimit(batch, 4, async (row) => {
        for (const key of inventoryMatchKeys(row)) {
          try {
            run.ocs_lookups += 1;
            const entry = await ocsLookupByName(key);
            const os = ocsHardwareOs(entry?.hardware);
            if (os) { resolved.set(row.id, { windows_version: os, sync_source: 'ocs' }); return; }
          } catch (e) {
            console.error(`[inv-sync] OCS ${key} : ${e.message}`);
          }
        }
      });
    }

    // ── 3. Écriture, groupée par valeurs identiques
    //
    // Un update par poste ferait ~700 requêtes PostgREST par nuit pour une
    // poignée de changements réels. Les postes partagent en pratique moins de
    // dix combinaisons (OS, produit, source) : on écrit une fois par
    // combinaison, avec un `in` sur les identifiants.
    const byId = new Map(rows.map(r => [r.id, r]));
    const groups = new Map();
    for (const [id, vals] of resolved) {
      const before = byId.get(id);
      const changed = vals.windows_version !== (before.windows_version || null);
      if (changed) run.updated += 1;
      // synced_at est rafraîchi même sans changement : c'est la preuve que le
      // poste a bien été revu cette nuit, et la seule façon de repérer ensuite
      // ceux qui ne répondent plus.
      const key = JSON.stringify(vals);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    }

    for (const [key, ids] of groups) {
      const vals = { ...JSON.parse(key), synced_at: startedAt };
      for (let i = 0; i < ids.length; i += 200) {
        const { error: upErr } = await supabase
          .from('inventory_items').update(vals).in('id', ids.slice(i, i + 200));
        if (upErr) throw new Error(`Écriture inventaire : ${upErr.message}`);
      }
    }

    run.matched = resolved.size;
    run.unmatched = rows.length - resolved.size;

    // Une passe en panne et un parc stable rendent tous les deux « 0 mis à
    // jour ». Les volumes rendus par les sources, eux, les séparent — c'est la
    // leçon des trois journées Axialys perdues.
    console.log(
      `[inv-sync] ${rows.length} postes : ${run.matched} retrouvés, ${run.updated} mis à jour, ` +
      `${run.unmatched} introuvables — ESET a rendu ${run.eset_devices} devices, ${run.ocs_lookups} recherches OCS`
    );
  } catch (err) {
    run.error_message = err.message;
    console.error('[inv-sync]', err.message);
  }

  const { data: saved } = await supabase
    .from('inventory_sync_runs')
    .insert({ ...run, started_at: startedAt, finished_at: new Date().toISOString() })
    .select().single();

  if (run.error_message) throw new Error(run.error_message);
  return saved ?? run;
}

/**
 * POST /api/inventory/sync — bouton « Maj » du dashboard.
 *
 * Contrairement aux autres actions de masse, celle-ci passe par l'API Express :
 * le contrôle du groupe se fait donc côté serveur, sur l'en-tête que Nginx
 * réécrit, et c'est une vraie barrière — pas seulement le garde-fou d'interface
 * qu'est <AdminOnly>. Voir CLAUDE.md, « Authentication and Sensitive Actions ».
 */
app.post('/api/inventory/sync', async (req, res) => {
  const groups = (req.get('Remote-Groups') || '').split(',').map(g => g.trim()).filter(Boolean);
  if (!groups.includes(GROUP_ADMIN)) {
    return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  }
  try {
    res.json(await syncInventory('manual', req.get('Remote-User') || null));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/** GET /api/inventory/sync/last — dernière passe, pour dater l'affichage. */
app.get('/api/inventory/sync/last', async (req, res) => {
  const { data, error } = await supabase
    .from('inventory_sync_runs')
    .select('*')
    .eq('table_name', 'inventory_items')
    .order('started_at', { ascending: false })
    .limit(1).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  res.json(data ?? null);
});

// La passe de nuit : les postes sont éteints, mais ESET et OCS répondent sur
// leur dernier état connu — aucune des deux sources n'exige que la machine soit
// allumée, contrairement à Axialys dont la fenêtre repart à minuit.
if (process.env.ESET_USER || process.env.OCS_USER) {
  cron.schedule(SYNC_CRON, () => {
    syncInventory('cron').catch(err => console.error('[inv-sync-cron]', err.message));
  }, { timezone: SYNC_TZ });
  console.log(`[inv-sync] passe de nuit planifiée « ${SYNC_CRON} » (${SYNC_TZ})`);
} else {
  console.error('[inv-sync] ni ESET ni OCS configurés — synchronisation désactivée');
}

// ─── Rapport mensuel des techniciens ─────────────────────────────────────────
// Le premier jour ouvré du mois, chaque technicien reçoit ses chiffres du mois
// précédent — tickets RT et téléphonie — et le responsable reçoit chaque mail en
// copie cachée. Le calcul et la mise en forme sont dans lib/monthlyReport.js.
//
// La règle qui gouverne tout ce bloc : AUCUN MAIL PLUTÔT QU'UN MAIL FAUX. Un
// rapport « 0 ticket résolu » parti parce que RT ne répondait pas serait lu
// comme un mois vide par la personne concernée. Une source muette arrête donc
// l'envoi entier ; la passe se rejoue à la main (POST /api/reports/monthly/send).

const report = require('./lib/monthlyReport');

const REPORT_TZ   = process.env.MONTHLY_REPORT_TZ   || 'Europe/Paris';
// Tous les matins des trois premiers jours ; le code n'envoie que le premier
// jour ouvré (le 1er novembre 2026 est un dimanche).
const REPORT_CRON = process.env.MONTHLY_REPORT_CRON || '0 8 1-3 * *';
// Les techniciens réguliers du support, seuls destinataires ET seuls comptés
// dans la moyenne d'équipe (décision du 05/10/2026) : TECHNICIANS sert aussi au
// planning et contient des renforts ponctuels qui fausseraient la moyenne.
// Case « rapport mensuel » de /gestion ; MONTHLY_REPORT_TECHS la remplace s'il
// est posé. Fonction et non constante : la liste change sans redémarrage.
const reportTechs = () => process.env.MONTHLY_REPORT_TECHS
  ? process.env.MONTHLY_REPORT_TECHS.split(',').map(t => t.trim()).filter(id => TECHNICIANS[id])
  : Object.keys(TECHNICIANS).filter(id => TECHNICIANS[id].active && TECHNICIANS[id].monthlyReport);
// Premier mois couvert : septembre 2026, lancement de la notation de difficulté
// et première capture téléphonie complète. Rien d'antérieur ne s'envoie, et le
// rapport de ce mois-là ne se compare pas au précédent.
const REPORT_FIRST_MONTH = process.env.MONTHLY_REPORT_FIRST_MONTH || '2026-09';
// Destinataire de la copie cachée de chaque rapport. Vide = pas de copie.
const REPORT_BCC  = process.env.MONTHLY_REPORT_BCC ?? 'ext-favundo@karavel.com';

const _reportCache = new Map();   // mois → { at, reports } — l'aperçu ne relance pas RT à chaque clic

/** Tickets clos de `month` et du mois précédent, notes de difficulté comprises. */
async function fetchReportTickets(month) {
  const prev = report.shiftMonth(month, -1);
  // Une marge d'un jour de chaque côté : le filtre exact se fait sur le préfixe
  // de Resolved dans aggregateTickets, sans dépendre de l'interprétation des
  // bornes par RT.
  const from = new Date(`${prev}-01T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 1);
  const to = `${report.shiftMonth(month, 1)}-02`;
  const queueClause = SCORE_QUEUES.map(q => `Queue = '${q.replace(/'/g, "\\'")}'`).join(' OR ');
  const window = `(${queueClause}) AND Resolved > '${from.toISOString().slice(0, 10)}' AND Resolved < '${to}'`;

  // parseRTTsv rend [] sur une réponse en erreur : sans ce contrôle, une panne
  // RT produirait des rapports à zéro ticket.
  const search = async (query, fields) => {
    const text = await rtFieldSearch(query, fields);
    if (!/^RT\/[\d.]+ 200/.test(text)) throw new Error(`RT a répondu : ${text.split('\n')[0].slice(0, 80)}`);
    return parseRTTsv(text);
  };

  const rows = await search(`${window} AND (Status = 'resolved' OR Status = 'rejected')`,
    'id,Owner,Queue,Status,Created,Resolved,Priority');
  const difficulty = new Map();
  for (const level of DIFFICULTY_LEVELS) {
    // 'id,Owner' et pas 'id' seul : avec une colonne unique, l'en-tête RT vaut
    // « id » sans tabulation, parseRTTsv ne le trouve pas et rend [] — toutes
    // les notes disparaissaient sans la moindre erreur.
    for (const t of await search(`${window} AND Status = 'resolved' AND '${DIFFICULTY_CF}' = '${level}'`, 'id,Owner')) {
      difficulty.set(String(t.id), level);
    }
  }
  return {
    current:  report.aggregateTickets(rows, difficulty, month, priorityBonus),
    previous: report.aggregateTickets(rows, difficulty, prev, priorityBonus),
    rows:     rows.filter(t => (t.Resolved || '').startsWith(month)).length,
  };
}

/** Appels du support sur `month` et le mois précédent, lus dans axialys_calls. */
async function fetchReportCalls(month) {
  const prev = report.shiftMonth(month, -1);
  const from = `${prev}-01`;
  const to   = `${report.shiftMonth(month, 1)}-02`;   // marge : on découpe en heure de Paris ensuite
  const all = [];
  // PostgREST plafonne à 1 000 lignes, et deux mois de ligne support s'en
  // approchent : on pagine plutôt que de perdre la fin du mois sans le savoir.
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from('axialys_calls')
      .select('id_appel,direction,call_date,status,op_name,duration_comm,post_appel,source')
      .gte('call_date', `${from}T00:00:00Z`)
      .lt('call_date', `${to}T00:00:00Z`)
      .order('id_appel', { ascending: true })
      .range(offset, offset + 999);
    if (error) throw new Error(`axialys_calls : ${error.message}`);
    all.push(...data);
    if (data.length < 1000) break;
  }
  return {
    current:  report.aggregateCalls(all, month, REPORT_TZ),
    previous: report.aggregateCalls(all, prev, REPORT_TZ),
  };
}

async function buildMonthlyReports(month, { force = false } = {}) {
  if (month < REPORT_FIRST_MONTH) throw new Error(`Pas de rapport avant ${REPORT_FIRST_MONTH}`);
  const cached = _reportCache.get(month);
  if (cached && !force && Date.now() - cached.at < 10 * 60000) return cached.reports;

  const tickets = await fetchReportTickets(month);
  // Aucun ticket clos sur deux files en un mois n'arrive pas : c'est la requête
  // ou RT qui a lâché.
  if (!tickets.rows) throw new Error(`RT ne rend aucun ticket clos pour ${month} — envoi annulé`);
  const calls = await fetchReportCalls(month);

  const technicians = reportTechs().map(id => ({ id, ...TECHNICIANS[id] }));
  const reports = report.buildReports({
    month, technicians,
    tickets: tickets.current, prevTickets: tickets.previous,
    phone: calls.current, prevPhone: calls.previous,
    firstMonth: REPORT_FIRST_MONTH,
  });
  _reportCache.set(month, { at: Date.now(), reports });
  return reports;
}

/**
 * Envoie les rapports de `month`. `only` restreint à un technicien ;
 * `redirectTo` détourne tous les mails vers une seule adresse, sans copie
 * cachée — pour relire les rapports avant de les laisser partir.
 */
async function sendMonthlyReports(month, { only = null, redirectTo = null, force = false } = {}) {
  const reports = await buildMonthlyReports(month, { force });
  const label = report.monthLabel(month);
  const results = [];
  for (const r of reports) {
    if (only && r.tech.id !== only) continue;
    if (r.empty) { results.push({ tech: r.tech.id, status: 'skipped', reason: 'aucune activité' }); continue; }
    const to = redirectTo || r.tech.email;
    // Pas de copie à soi-même : le responsable a aussi son propre rapport.
    const bcc = !redirectTo && REPORT_BCC && REPORT_BCC !== to ? REPORT_BCC : undefined;
    try {
      await transporter.sendMail({
        from: 'noreply@karavel.com',
        to,
        bcc,
        subject: `${redirectTo ? `[TEST ${r.tech.id}] ` : ''}Votre mois de ${label} au support IT`,
        text: report.renderReportText(r),
        html: report.renderReportHtml(r),
      });
      results.push({ tech: r.tech.id, status: 'sent', to, bcc: bcc || null });
    } catch (err) {
      results.push({ tech: r.tech.id, status: 'error', error: err.message });
    }
  }
  const count = (s) => results.filter(x => x.status === s).length;
  console.log(`[monthly-report] ${label}${redirectTo ? ` (test → ${redirectTo})` : ''} — `
    + `${count('sent')} envoyés, ${count('skipped')} sans activité, ${count('error')} en erreur`
    + results.filter(x => x.status === 'error').map(x => ` · ${x.tech} : ${x.error}`).join(''));
  return { month, results };
}

const isAdminRequest = (req) =>
  (req.get('Remote-Groups') || '').split(',').map(g => g.trim()).includes(GROUP_ADMIN);
const parseMonth = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : null);
const lastMonth = () => report.shiftMonth(report.localDate(new Date(), REPORT_TZ).day.slice(0, 7), -1);

/**
 * GET /api/reports/monthly/preview?month=YYYY-MM&tech=<uid>
 * Le mail tel qu'il partirait, dans le navigateur. Réservé aux admins : il
 * montre les chiffres d'un collègue.
 */
app.get('/api/reports/monthly/preview', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  const month = req.query.month ? parseMonth(req.query.month) : lastMonth();
  if (!month) return res.status(400).json({ error: 'Mois attendu au format YYYY-MM' });
  try {
    const reports = await buildMonthlyReports(month, { force: req.query.refresh === '1' });
    const r = reports.find(x => x.tech.id === req.query.tech);
    if (!r) {
      // Sans technicien : le sommaire, pour choisir lequel regarder.
      return res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Rapports ${month}</title>
        <body style="font-family:Arial;padding:20px"><h1>Rapports de ${report.monthLabel(month)}</h1><ul>
        ${reports.map(x => `<li><a href="?month=${month}&tech=${encodeURIComponent(x.tech.id)}">${x.tech.label}</a>`
          + `${x.empty ? ' — aucune activité, ne sera pas envoyé' : ''}</li>`).join('')}</ul></body>`);
    }
    res.type('html').send(report.renderReportHtml(r));
  } catch (err) {
    console.error('[monthly-report]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/reports/monthly/send  { month?, tech?, redirectTo? }
 * Rejoue l'envoi : après une panne du cron, ou pour s'envoyer tous les rapports
 * à soi (`redirectTo`) avant de laisser partir les vrais.
 */
app.post('/api/reports/monthly/send', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(403).json({ error: `Réservé au groupe ${GROUP_ADMIN}` });
  const { month: m, tech = null, redirectTo = null } = req.body || {};
  const month = m ? parseMonth(m) : lastMonth();
  if (!month) return res.status(400).json({ error: 'Mois attendu au format YYYY-MM' });
  if (tech && !reportTechs().includes(tech)) return res.status(400).json({ error: `Pas de rapport pour : ${tech}` });
  if (redirectTo && !/^[\w.+-]+@karavel\.com$/i.test(redirectTo)) {
    return res.status(400).json({ error: 'redirectTo doit être une adresse @karavel.com' });
  }
  try {
    res.json(await sendMonthlyReports(month, { only: tech, redirectTo, force: true }));
  } catch (err) {
    console.error('[monthly-report]', err.message);
    res.status(500).json({ error: err.message });
  }
});

if (process.env.MONTHLY_REPORT_DISABLED === '1') {
  console.log('[monthly-report] désactivé (MONTHLY_REPORT_DISABLED=1)');
} else if (!cron.validate(REPORT_CRON)) {
  console.error(`[monthly-report] MONTHLY_REPORT_CRON invalide : « ${REPORT_CRON} » — envoi automatique désactivé`);
} else {
  cron.schedule(REPORT_CRON, async () => {
    const today = report.localDate(new Date(), REPORT_TZ).day;
    if (!report.isFirstWorkdayOfMonth(today)) return;
    const month = report.shiftMonth(today.slice(0, 7), -1);
    try {
      await sendMonthlyReports(month, { force: true });
    } catch (err) {
      // Rien n'est parti : on le dit fort, l'envoi se rejoue à la main.
      console.error(`[monthly-report] ${month} — AUCUN RAPPORT ENVOYÉ : ${err.message}`);
    }
  }, { timezone: REPORT_TZ });
  console.log(`[monthly-report] planifié « ${REPORT_CRON} » (${REPORT_TZ}), premier jour ouvré uniquement`
    + `${REPORT_BCC ? `, copie cachée à ${REPORT_BCC}` : ', sans copie cachée'}`);
}

// ─── Cron : rappel 24h avant ─────────────────────────────
// Runs every hour — finds appointments starting in 23–25h that haven't been reminded yet
cron.schedule('0 * * * *', async () => {
  try {
    const now = new Date();
    const from = new Date(now.getTime() + 23 * 60 * 60 * 1000).toISOString();
    const to   = new Date(now.getTime() + 25 * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from('support_appointments')
      .select('*')
      .eq('statut', 'planifie')
      .eq('rappel_envoye', false)
      .gte('date_rdv', from)
      .lte('date_rdv', to);

    if (error) { console.error('[cron]', error.message); return; }
    if (!data || data.length === 0) return;

    for (const appt of data) {
      try {
        const tech = TECHNICIANS[appt.uid_technicien] || { label: appt.uid_technicien, email: '' };
        const start = new Date(appt.date_rdv);
        const typeLabel = TYPE_LABELS[appt.type_intervention] || appt.type_intervention;
        const dateStr = start.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
        const timeStr = start.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

        await transporter.sendMail({
          from: 'noreply@karavel.com',
          to: tech.email,
          subject: `[Rappel] Intervention demain — ${typeLabel} — ${appt.uid_user}`,
          text: `Bonjour ${tech.label},

Rappel : vous avez une intervention planifiée demain.

  Type       : ${typeLabel}
  Utilisateur: ${appt.uid_user}
  Date       : ${dateStr} à ${timeStr}
  Machine    : ${appt.asset}
  Service    : ${appt.service}
${appt.notes ? `  Notes      : ${appt.notes}\n` : ''}
Cordialement,
Le système de planning Karavel`,
        });

        await supabase
          .from('support_appointments')
          .update({ rappel_envoye: true })
          .eq('id', appt.id);

        console.log(`[cron] Rappel envoyé pour ${appt.id}`);
      } catch (e) {
        console.error(`[cron] Erreur rappel ${appt.id}:`, e.message);
      }
    }
  } catch (err) {
    console.error('[cron]', err.message);
  }
});

// ─── Start ────────────────────────────────────────────────
// Écoute UNIQUEMENT sur la boucle locale : Nginx est le seul point d'entrée.
// Sans cela, on joint l'API directement depuis le réseau en contournant
// l'authentification — et surtout on peut forger l'en-tête Remote-User
// qu'Authelia est censé être seul à produire.
app.listen(PORT, '127.0.0.1', () => {
  console.log(`[api] Serveur email démarré sur le port ${PORT}`);
});
