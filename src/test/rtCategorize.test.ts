import { describe, expect, it } from 'vitest';
import { categorize, cleanBody, extractCreateContent } from '../../server/lib/rtCategorize.js';
import { buildQueueOverview } from '../../server/lib/rtQueueOverview.js';

const cat = (subject: string, body = '') => categorize(subject, body).id;

describe('categorize', () => {
  it('reconnaît les cas du déménagement', () => {
    expect(cat('Pb accès wifi karacorp')).toBe('wifi');
    expect(cat('Wi-Fi ne fonctionne pas')).toBe('wifi');
    expect(cat('Pas de réseau sur la prise RJ45')).toBe('reseau');
    expect(cat('Mon téléphone ne sonne pas')).toBe('telephonie');
    expect(cat("L'imprimante du 3e n'imprime rien")).toBe('impression');
    expect(cat('Deuxième écran noir sur le dock')).toBe('ecran');
    expect(cat('Il me manque une souris')).toBe('materiel');
    expect(cat('Visio en salle Mistral')).toBe('salle');
    expect(cat('Mot de passe expiré')).toBe('acces');
  });

  it('cherche dans le corps quand le sujet ne dit rien', () => {
    expect(cat('Problème', "Bonjour, depuis ce matin pas d'internet sur mon poste")).toBe('reseau');
  });

  it('fait primer le sujet sur le corps', () => {
    expect(cat('Wifi', "pas d'internet, réseau absent")).toBe('wifi');
  });

  it('respecte les frontières de mot', () => {
    // « ip » dans « équipe », « tv » dans rien : pas de faux positif.
    expect(cat('Toute l’équipe est installée', '')).toBe('autre');
  });

  it('ignore signature et citations', () => {
    const body = 'Bonjour,\nmerci\n--\nJean Dupont\nTél : 01 23 45 67 89\n';
    expect(cleanBody(body)).toBe('Bonjour,\nmerci');
    expect(cat('Question', '> imprimante\nTél : 0102030405')).toBe('autre');
  });

  it('rend les mots qui ont désigné la catégorie', () => {
    expect(categorize('pb wifi karacorp', '').keywords).toEqual(['wifi', 'karacorp']);
  });

  it('range un ticket sans indice en « Autre »', () => {
    expect(categorize('test', '')).toEqual({ id: 'autre', label: 'Autre / non classé', keywords: [] });
  });
});

describe('extractCreateContent', () => {
  it('lit la transaction Create, pas l’accusé de réception', () => {
    const hist = [
      'RT/4.0.4 200 Ok', '', '# 2/2 (id/1/total)', '', 'id: 1', 'Type: Create',
      'Content: plus de wifi', '         depuis ce matin', 'Creator: maabid', '',
      '--', '', 'id: 2', 'Type: EmailRecord', 'Content: Nous venons d\'enregistrer votre demande imprimante',
      'Creator: RT_System',
    ].join('\n');
    expect(extractCreateContent(hist)).toBe('plus de wifi\ndepuis ce matin');
  });

  it('rend une chaîne vide sans transaction Create', () => {
    expect(extractCreateContent('RT/4.0.4 200 Ok\n')).toBe('');
  });
});

describe('ventilation dans la vue d’ensemble', () => {
  const row = (id: string, Subject: string, Status = 'new') => ({
    id, Subject, Status, Owner: 'Nobody', Priority: '3', Requestors: '',
    Created: '2026-11-23 09:00', Resolved: Status === 'resolved' ? '2026-11-23 10:00' : 'Not set', LastUpdated: '',
  });
  const o = buildQueueOverview(
    [row('1', 'wifi HS', 'resolved'), row('2', 'wifi lent'), row('3', 'imprimante'), row('4', 'test'), row('5', 'spam wifi', 'rejected')],
    new Date(2026, 10, 23, 12),
    (t) => categorize(t.subject, ''),
  );

  it('compte par type, rejets exclus, « Autre » en dernier', () => {
    expect(o.byCategory?.map((c) => [c.id, c.total, c.open, c.resolved])).toEqual([
      ['wifi', 2, 1, 1], ['impression', 1, 1, 0], ['autre', 1, 1, 0],
    ]);
  });

  it('pose la catégorie sur chaque ticket', () => {
    expect(o.tickets.find((t) => t.id === '3')?.category).toBe('impression');
  });
});
