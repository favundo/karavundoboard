#!/usr/bin/env node
/**
 * Export CSV des cartes wifi de tous les portables du parc, d'après OCS.
 * LECTURE SEULE.
 *
 * Une ligne par carte wifi : machine ; utilisateur ; fabricant ; modèle ;
 * châssis ; OS ; build ; carte wifi ; MAC ; dernier inventaire. Un portable sans carte
 * relevée a quand même sa ligne — un oubli ne doit pas passer pour « pas de
 * wifi ». Règles de tri portable / wifi : lib/ocsWifi.js.
 *
 * Parcours complet de /computers (≈ 1200 machines, une vingtaine de secondes).
 * Si la liste ne porte pas les sections bios / networks, le détail de chaque
 * machine est lu en plus, ce qui allonge la passe de quelques minutes.
 *
 * Usage (sur le serveur, qui a les identifiants OCS) :
 *   cd /opt/karavundoboard/server
 *   node scripts/export-ocs-wifi.js > wifi.csv
 *   node scripts/export-ocs-wifi.js --all > wifi.csv   # toutes les machines, pas que les portables
 */
require('dotenv').config();
const http = require('http');
const https = require('https');
const { classifyMachine, wifiCards } = require('../lib/ocsWifi');
const { normalizeOs } = require('../lib/inventoryNormalize');

const BASE = process.env.OCS_URL || 'http://gestion-desktop.in.karavel.com';
const PAGE = 200;
const MAX_PAGES = 30;   // garde-fou : 6000 machines au plus
const ALL = process.argv.includes('--all');

if (!process.env.OCS_USER || !process.env.OCS_PASS) {
  console.error('OCS_USER / OCS_PASS absents du .env — rien à exporter.');
  process.exit(1);
}

function ocsFetch(path) {
  const auth = Buffer.from(`${process.env.OCS_USER}:${process.env.OCS_PASS}`).toString('base64');
  const url = new URL(path, BASE);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
      rejectUnauthorized: false,
    }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, data: null }); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** OCS 2.x rend tantôt un tableau, tantôt un objet indexé par ID. */
const entries = (data) => {
  if (!data || typeof data !== 'object') return [];
  return Array.isArray(data) ? data : Object.values(data);
};
const shortUser = (v) => String(v ?? '').trim().split(/[\\/]/).pop().split('@')[0].toLowerCase();
const frDate = (s) => {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};
// Point-virgule : séparateur attendu par Excel en paramètres régionaux français.
const cell = (v) => {
  const s = String(v ?? '');
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function detail(id) {
  const r = await ocsFetch(`/ocsapi/v1/computer/${id}`);
  if (r.status !== 200) throw new Error(`détail OCS ${id} : HTTP ${r.status}`);
  return entries(r.data)[0] ?? null;
}

(async () => {
  // ── 1. Parcours du parc
  const fleet = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await ocsFetch(`/ocsapi/v1/computers?start=${page * PAGE}&limit=${PAGE}`);
    // Une panne OCS ne doit pas produire un fichier qui a l'air complet.
    if (r.status !== 200) { console.error(`liste OCS : HTTP ${r.status} — export interrompu`); process.exit(1); }
    const batch = entries(r.data);
    fleet.push(...batch);
    process.stderr.write(`\r${fleet.length} machines lues…`);
    if (batch.length < PAGE) break;
  }
  process.stderr.write('\n');
  if (!fleet.length) { console.error('OCS a rendu 0 machine — panne probable, export interrompu.'); process.exit(1); }

  // ── 2. Compléter par le détail si la liste n'a pas les sections utiles
  let details = 0;
  for (const [i, e] of fleet.entries()) {
    if (e?.bios && e?.networks) continue;
    const id = e?.hardware?.ID ?? e?.ID;
    if (id == null) continue;
    fleet[i] = (await detail(id)) ?? e;
    details++;
    if (details % 50 === 0) process.stderr.write(`\r${details} détails lus…`);
  }
  if (details) process.stderr.write(`\r${details} détails lus.\n`);

  // ── 3. Tri et lignes
  const rows = [['machine', 'utilisateur', 'fabricant', 'modèle', 'châssis', 'OS', 'build', 'carte wifi', 'MAC', 'dernier inventaire']];
  let laptops = 0, cards = 0;
  const withoutWifi = [];
  for (const e of fleet) {
    const hw = e?.hardware ?? {};
    const m = classifyMachine(e);
    if (!ALL && !m.laptop) continue;
    laptops++;
    // Même libellé que le camembert Versions Windows ; la build (10.0.22631) dit la version exacte.
    const base = [hw.NAME ?? '', shortUser(hw.USERID), m.manufacturer, m.model, m.chassis, normalizeOs(hw.OSNAME) ?? hw.OSNAME ?? '', hw.OSVERSION ?? ''];
    const date = frDate(hw.LASTDATE ?? hw.LASTCOME);
    const found = wifiCards(e.networks);
    if (!found.length) {
      rows.push([...base, 'aucune carte wifi relevée', '', date]);
      withoutWifi.push(e);
      continue;
    }
    for (const c of found) { rows.push([...base, c.description, c.mac, date]); cards++; }
  }
  rows.splice(1, rows.length - 1, ...rows.slice(1).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

  // BOM : sans lui, Excel lit l'UTF-8 comme du Latin-1 et casse les accents.
  process.stdout.write('﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n');

  console.error(`\n${fleet.length} machines dans OCS, ${laptops} ${ALL ? 'retenues' : 'portables'}, ${cards} carte(s) wifi.`);
  if (withoutWifi.length) {
    // Si ce nombre est élevé, la règle de lib/ocsWifi.js rate un libellé :
    // ces exemples montrent ce que l'agent remonte réellement.
    console.error(`${withoutWifi.length} sans carte wifi relevée. Exemples de cartes réseau vues sur ces postes :`);
    for (const e of withoutWifi.slice(0, 5)) {
      const nets = (Array.isArray(e.networks) ? e.networks : []).map(n => `${n.DESCRIPTION} [${n.TYPE ?? ''}/${n.TYPEMIB ?? ''}]`);
      console.error(`  ${e.hardware?.NAME} : ${nets.join(' | ') || '(aucune)'}`);
    }
  }
})().catch(err => { console.error(err.message); process.exit(1); });
