// Paragraphe « Remarque » des mails RH de création de compte, affiché dans
// l'onglet Arrivées. Testé dans src/test/arriveeRemarque.test.ts.
//
// Le mail RH finit par :
//     Remarque:
//
//     Villeneuve La Garenne en agence de reference
//     Sera formee a lagence de Velizy
// La remarque court jusqu'à la fin du corps : c'est le dernier paragraphe du
// mail, et il peut tenir sur plusieurs lignes (agence de rattachement, matériel,
// consignes du manager…). On lit le corps de la transaction Create, jamais
// l'accusé de réception de RT, qui le recopie suivi de sa signature.

const { extractCreateContent } = require('./rtCategorize');

const MAX_LEN = 1000;

function extractRemarque(createContent) {
  const text = String(createContent || '').replace(/\r/g, '');
  const m = /^[ \t]*Remarques?[ \t]*:[ \t]*(.*)$/im.exec(text);
  if (!m) return null;
  const rest = (m[1] + '\n' + text.slice(m.index + m[0].length))
    .split('\n')
    .map(l => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!rest) return null;
  return rest.length > MAX_LEN ? rest.slice(0, MAX_LEN).trimEnd() + '…' : rest;
}

function remarqueFromHistory(historyText) {
  return extractRemarque(extractCreateContent(historyText));
}

module.exports = { extractRemarque, remarqueFromHistory };
