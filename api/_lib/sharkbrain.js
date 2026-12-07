// Ventes SharkBrain d'un partenaire : lues sur sharkbrain.io avec son lien privé (colonne « sharkbrain »
// du Registre Partenaires). La commission y est calculée sur ce que ses abonnés ont réellement payé.
// Renvoie null si le partenaire n'a pas de code SharkBrain, { indisponible: true } si le site ne répond pas :
// on n'affiche jamais 0 à la place d'un chiffre qu'on n'a pas pu lire.
const BASE = process.env.SHARKBRAIN_URL || 'https://www.sharkbrain.io';
const memo = new Map(); // token -> { at, body }

async function sharkbrain(token) {
  token = String(token || '').trim().split('/').pop(); // accepte le lien complet de l'espace partenaire
  if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
  const hit = memo.get(token);
  if (hit && Date.now() - hit.at < 2 * 60 * 1000) return hit.body;
  let body;
  try {
    const res = await fetch(BASE + '/api/partner/' + token, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error('sharkbrain ' + res.status);
    const j = await res.json();
    body = {
      code: String(j.code || ''), pct: Number(j.pct) || 0, inscrits: Number(j.signups) || 0,
      abonnes: Number(j.subscribers && j.subscribers.active) || 0,
      mois: { key: j.month.month, ventes: Number(j.month.sales) || 0, gain: Number(j.month.commission) || 0, nombre: Number(j.month.count) || 0 },
      total: { ventes: Number(j.total.sales) || 0, gain: Number(j.total.commission) || 0, nombre: Number(j.total.count) || 0 },
      parMois: (j.months || []).map(m => ({ key: m.month, ventes: Number(m.sales) || 0, gain: Number(m.commission) || 0, nombre: Number(m.count) || 0 })),
      ventes: (j.sales || []).slice(0, 60).map(s => ({ date: String(s.at || ''), montant: Number(s.amount) || 0, rembourse: Number(s.refunded) || 0, gain: Number(s.commission) || 0, formule: s.plan === 'yearly' ? 'annuel' : s.plan === 'monthly' ? 'mensuel' : 'autre' })),
      majLe: String(j.updatedAt || '')
    };
    memo.set(token, { at: Date.now(), body });
  } catch (e) {
    // Un chiffre lu il y a moins d'une heure vaut mieux qu'une carte vide.
    if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.body;
    body = { indisponible: true };
  }
  return body;
}

module.exports = { sharkbrain };
