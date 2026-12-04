// Tous les calculs du dashboard, faits une seule fois côté serveur.
// Règles validées avec Paul :
//  - CA = commissions « Débloquée » uniquement ; « En attente » affiché à part.
//  - Mois calendaire pour le CA et la rémunération ; minimum garanti appliqué par mois.
//  - Encaissement par quinzaine : 1–15 payé le 28 du mois, 16–fin payé le 13 du mois suivant.
//  - Objectif mensuel = 2 × objectif de quinzaine (Paramètres B4).
//  - Frais lus par libellé dans la section « FRAIS RÉCURRENTS (€ / mois) ».

const { readTabs, asDate, asNumber, asText } = require('./sources');

const BROKERS = ['Axi', 'PUPrime', 'RaiseFX'];
const TZ = 'Europe/Paris';

// ---------- Dates (chaînes AAAA-MM-JJ, sans fuseau) ----------
function todayIso() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); };
const parts = s => s.split('-').map(Number);
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function addDays(s, n) { const [y, m, d] = parts(s); return iso(y, m, d + n); }
function daysBetween(a, b) { const [y1, m1, d1] = parts(a), [y2, m2, d2] = parts(b); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000); }
const inRange = (d, a, b) => d >= a && d <= b;

function monthOf(s) { const [y, m] = parts(s); return { key: y + '-' + pad(m), start: iso(y, m, 1), end: iso(y, m, lastDay(y, m)), y, m }; }
function quinzaineOf(s) {
  const [y, m, d] = parts(s);
  if (d <= 15) return { key: y + '-' + pad(m) + '-P1', start: iso(y, m, 1), end: iso(y, m, 15), payout: iso(y, m, 28), half: 1 };
  return { key: y + '-' + pad(m) + '-P2', start: iso(y, m, 16), end: iso(y, m, lastDay(y, m)), payout: iso(y, m + 1, 13), half: 2 };
}
function prevMonth(s) { const [y, m] = parts(s); return monthOf(iso(y, m - 1, 1)); }

// ---------- Normalisation des libellés ----------
const norm = s => asText(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
function statusOf(v) {
  const s = norm(v);
  if (!s) return '';
  if (s.startsWith('debloq')) return 'debloquee';
  if (s.includes('attente')) return 'attente';
  if (s.startsWith('annul')) return 'annulee';
  return s;
}

// ---------- Paramètres ----------
function readParams(rows) {
  const byLabel = sub => { const r = rows.find(r => r && norm(r[0]).includes(sub)); return r ? r[1] : null; };
  const params = {
    rate: asNumber(byLabel('taux eur')) || 1.08,
    objectifQuinzaine: asNumber(byLabel('objectif ca')) || asNumber(byLabel('objectif periode')) || 0,
    pctPartner: asNumber(byLabel('sur benefice')) || 0.3,
    minMensuel: asNumber(byLabel('minimum garanti')) || 0,
    fixes: [],
    variables: []
  };
  if (params.pctPartner > 1) params.pctPartner /= 100;
  // Section frais : de « FRAIS RÉCURRENTS » jusqu'au prochain titre « ▎ ».
  const start = rows.findIndex(r => r && norm(r[0]).includes('frais recurrents'));
  if (start >= 0) {
    for (let i = start + 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !asText(r[0])) continue;
      if (asText(r[0]).startsWith('▎')) break;
      const label = asText(r[0]).replace(/\s*\((€|%)\)\s*$/, '');
      const val = asNumber(r[1]);
      if (norm(r[0]).includes('%')) params.variables.push({ label, pct: val > 1 ? val / 100 : val });
      else params.fixes.push({ label, eur: val, usd: Math.round(val * params.rate * 100) / 100 });
    }
  }
  return params;
}

// ---------- Dépôts ----------
function readDeposits(tabs) {
  const list = [];
  for (const broker of BROKERS) {
    const rows = tabs[broker] || [];
    rows.forEach((r, i) => {
      if (!r) return;
      const date = asDate(r[0]);
      const name = asText(r[1]);
      if (!date || !name) return;
      list.push({
        date, broker, row: i + 1,
        name, tg: asText(r[2]), clientId: asText(r[3]), setter: asText(r[4]),
        depot: asNumber(r[5]), mouvement: asNumber(r[6]), cumul: asNumber(r[7]),
        commission: asNumber(r[8]),
        statut: statusOf(r[9]), statutLabel: asText(r[9]),
        statutSetter: statusOf(r[10]), statutSetterLabel: asText(r[10]),
        paiement: asText(r[11])
      });
    });
  }
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return list;
}

// ---------- Funnel ----------
function readTelegram(rows) {
  const out = {};
  (rows || []).forEach(r => {
    const date = r && asDate(r[0]);
    if (!date) return;
    const membres = asNumber(r[2]), ajouts = asNumber(r[3]), departs = asNumber(r[4]), vues = asNumber(r[10]);
    if (!membres && !ajouts && !departs && !vues) return;
    out[date] = { membres, ajouts, departs, vues, live: asText(r[8]), notes: asText(r[11]) };
  });
  return out;
}
function readLives(rows) {
  const out = {};
  (rows || []).forEach(r => {
    const date = r && asDate(r[0]);
    if (!date) return;
    const heures = asNumber(r[2]) * 24; // durée stockée en fraction de jour
    const viewers = asNumber(r[3]);
    if (!heures && !viewers) return;
    const d = out[date] || (out[date] = { lives: 0, heures: 0, viewers: 0, pic: 0, followers: 0 });
    d.lives += 1; d.heures += heures; d.viewers += viewers;
    d.pic = Math.max(d.pic, asNumber(r[4])); d.followers += asNumber(r[5]);
  });
  return out;
}

// ---------- Rente (rebate) ----------
// Onglet « Rebate » du fichier Telegram Tracking : une ligne par relevé du portail broker
// (date, total affiché, gagné depuis le relevé précédent). La rente d'un mois = somme des gains datés dans ce mois.
// On vérifie le titre de l'onglet : la lecture publique renvoie le 1er onglet du fichier quand « Rebate » n'existe pas.
// PuPrime (100 % rebate, plus aucun CPA) : onglet « Rebate PuPrime » du fichier Finance, rempli depuis la Base dépôts
// (date, lots tradés, rebate = lots × 35 $). Les deux sources s'additionnent dans « Ta rente ».
const RENTE_PAR_LOT = 6; // $ par lot tradé chez Axi (rapport « Ton mois »)
const RENTE_PAR_LOT_PUPRIME = 35; // $ par lot tradé chez PuPrime
function readRebate(rows, broker) {
  rows = rows || [];
  if (!rows.length || !norm(rows[0] && rows[0][0]).startsWith('rebate')) return null;
  const head = rows.findIndex(r => r && norm(r[0]) === 'date');
  if (head < 0) return null;
  const parMois = {}, releves = [];
  let dernier = null;
  for (let i = head + 1; i < rows.length; i++) {
    const r = rows[i], d = r && asDate(r[0]);
    if (!d) continue;
    const gain = asNumber(r[2]);
    parMois[d.slice(0, 7)] = (parMois[d.slice(0, 7)] || 0) + gain;
    const rel = { date: d, gain: round(gain) };
    if (broker) { rel.broker = broker; rel.lots = round(asNumber(r[1])); }
    releves.push(rel);
    if (!dernier || d > dernier) dernier = d;
  }
  releves.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { parMois, releves, total: round(releves.reduce((s, x) => s + x.gain, 0)), dernierReleve: dernier };
}
// Rente totale = rebate Axi + rebate PuPrime. Sans relevé PuPrime, le résultat est identique à la rente Axi seule.
function mergeRebates(axi, pu) {
  if (!pu || !pu.releves.length) return axi;
  const base = axi || { parMois: {}, releves: [], total: 0, dernierReleve: null };
  const parMois = Object.assign({}, base.parMois);
  Object.keys(pu.parMois).forEach(k => { parMois[k] = (parMois[k] || 0) + pu.parMois[k]; });
  const releves = base.releves.concat(pu.releves).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const dernier = [base.dernierReleve, pu.dernierReleve].filter(Boolean).sort().pop() || null;
  return { parMois, releves, total: round(base.total + pu.total), dernierReleve: dernier, puprime: pu.parMois };
}

// ---------- Agrégats ----------
const short = n => String(n || '').replace(/\s*\(.*\)\s*/, '').trim() || n;
const round = n => Math.round(n * 100) / 100;
function sumIn(deps, a, b, statut) { return deps.filter(d => inRange(d.date, a, b) && (!statut || d.statut === statut)).reduce((s, d) => s + d.commission, 0); }
function countIn(deps, a, b, statut) { return deps.filter(d => inRange(d.date, a, b) && d.statut === statut).length; }

// Compta réelle (fichier COMPTA, importé dans l'onglet « Compta » de chaque fichier Finance).
// Modèle : à chaque paiement broker, on retire la mise en trésorerie puis on partage le reste
// (% partenaire, sans minimum). Les frais sont payés par la trésorerie : ils ne touchent pas au partage.
function readCompta(rows) {
  const out = {};
  (rows || []).forEach(r => {
    const d = r && asDate(r[0]);
    if (!d) return;
    // Colonnes COMPTA (bilan) : A mois, B partenaire, C CPA attendu, D reçu, E mis en trésorerie, F part partenaire,
    // G part agence, H Paul, I Matthéo, J attendu pas encore reçu, K part partenaire estimée, L %, M versé,
    // N reste à verser, O statut.
    out[d.slice(0, 7)] = {
      caAttendu: asNumber(r[2]), caRecu: asNumber(r[3]), tresorerie: asNumber(r[4]), part: asNumber(r[5]),
      attenduNonRecu: asNumber(r[9]), partEstimee: asNumber(r[10]), pct: asNumber(r[11]),
      verse: asNumber(r[12]), reste: asNumber(r[13]), statut: asText(r[14])
    };
  });
  return out;
}

function monthEconomics(deps, params, month) {
  const c = params.compta && params.compta[month.key];
  const rente = round((params.rebate && params.rebate.parMois[month.key]) || 0);
  if (c) {
    const pct = c.pct || params.pctPartner;
    // Le rebate déjà payé par le broker est dans « reçu » (surplus par rapport au CPA payé) : on n'ajoute à
    // l'estimation que la rente pas encore encaissée. Mois « Complet » : tout est reçu, rien à ajouter.
    const clos = norm(c.statut).startsWith('complet');
    const surplus = Math.max(0, c.caRecu - (c.caAttendu - c.attenduNonRecu));
    const renteAttendue = clos ? 0 : round(Math.max(0, rente - surplus));
    const benefice = c.caRecu - c.tresorerie + c.attenduNonRecu + renteAttendue; // base partagée (reçu net + attendu en estimation)
    const partner = c.partEstimee + pct * renteAttendue;
    return {
      ca: round(c.caAttendu + rente), cpa: round(c.caAttendu), rente, renteAttendue,
      caRecu: round(c.caRecu), tresorerie: round(c.tresorerie), attenduNonRecu: round(c.attenduNonRecu),
      statutCompta: c.statut, pct, verse: round(c.verse), reste: round(c.reste),
      frais: round(c.tresorerie), fraisFixes: round(c.tresorerie), fraisVariables: 0,
      benefice: round(benefice), partner: round(partner), minimumApplique: false,
      agence: round(benefice - partner), compta: true
    };
  }
  if (params.activeFrom && month.end < params.activeFrom) {
    return { ca: 0, frais: 0, fraisFixes: 0, fraisVariables: 0, benefice: 0, partner: 0, minimumApplique: false, agence: 0, inactif: true };
  }
  const ca = sumIn(deps, month.start, month.end, 'debloquee');
  const annulees = sumIn(deps, month.start, month.end, 'annulee');
  const fraisFixes = params.fixes.reduce((s, f) => s + f.usd, 0);
  const fraisVariables = params.variables.reduce((s, v) => s + v.pct * (ca + annulees), 0);
  const frais = fraisFixes + fraisVariables;
  const benefice = ca - frais;
  const partPct = Math.max(0, benefice) * params.pctPartner;
  const partner = Math.max(params.minMensuel, partPct);
  return {
    ca: round(ca), frais: round(frais), fraisFixes: round(fraisFixes), fraisVariables: round(fraisVariables),
    benefice: round(benefice), partner: round(partner), minimumApplique: partner > partPct,
    agence: round(benefice - partner)
  };
}

function statusVsPace(ca, objectif, elapsed, total) {
  if (!objectif) return { code: 'none', label: 'Objectif non défini', diff: 0 };
  const progress = ca / objectif * 100;
  const expected = elapsed / total * 100;
  const diff = progress - expected;
  const vsPace = expected > 0 ? (progress / expected - 1) * 100 : 0; // écart en % par rapport au rythme attendu
  if (progress >= 100) return { code: 'done', label: 'Objectif atteint', progress, expected, diff, vsPace };
  if (vsPace > 10) return { code: 'ahead', label: 'En avance', progress, expected, diff, vsPace };
  if (vsPace < -10) return { code: 'behind', label: 'En retard', progress, expected, diff, vsPace };
  return { code: 'ontrack', label: 'Dans les temps', progress, expected, diff, vsPace };
}

function dailySeries(deps, funnelTg, funnelLive, start, end) {
  const days = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const tg = funnelTg[d] || {}, lv = funnelLive[d] || {};
    days.push({
      date: d,
      ca: round(sumIn(deps, d, d, 'debloquee')),
      attente: round(sumIn(deps, d, d, 'attente')),
      depots: countIn(deps, d, d, 'debloquee'),
      ajouts: tg.ajouts || 0, membres: tg.membres || 0, vues: tg.vues || 0,
      lives: lv.lives || 0, heures: round(lv.heures || 0), viewers: lv.viewers || 0, followers: lv.followers || 0
    });
  }
  return days;
}

// ---------- Même client ? ----------
// Deux lignes = même client si TOUS les mots du nom le plus court se retrouvent dans l'autre
// (ordre et casse ignorés, une faute de frappe d'une lettre tolérée par mot, au moins 2 mots),
// ou si le pseudo Telegram, assez long pour être distinctif, est identique.
// Un simple prénom composé commun (« Jean Luc ») ne suffit donc plus.
const tokens = s => norm(s).replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(w => w.length >= 3);
function near(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 3) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}
function sameClient(a, b) {
  let ta = tokens(a.name), tb = tokens(b.name);
  if (ta.length > tb.length) [ta, tb] = [tb, ta];
  if (ta.length >= 2) {
    const pool = tb.slice();
    const all = ta.every(w => { const k = pool.findIndex(x => near(w, x)); if (k < 0) return false; pool.splice(k, 1); return true; });
    if (all) return true;
  }
  const ga = norm(a.tg).replace(/\s+/g, ''), gb = norm(b.tg).replace(/\s+/g, '');
  return ga.length >= 10 && ga === gb;
}
function groupClients(deps) {
  const groups = [], used = new Set();
  deps.forEach((a, i) => {
    if (used.has(i)) return;
    const g = [a];
    deps.forEach((b, j) => { if (j > i && !used.has(j) && sameClient(a, b)) { g.push(b); used.add(j); } });
    if (g.length > 1) groups.push(g);
  });
  return groups;
}

// ---------- Anomalies d'un partenaire ----------
// Seuls le cycle en cours et le cycle précédent comptent : avant, tout est déjà encaissé.
function anomaliesFor(deps, today, partnerName, cutoff) {
  const out = [];
  deps = deps.filter(d => d.date >= cutoff);
  deps.forEach(d => {
    if (d.statut === 'attente' && daysBetween(d.date, today) > 7)
      out.push({ type: 'attente', gravite: 2, partner: partnerName, date: d.date, name: d.name, broker: d.broker, montant: d.commission,
        texte: 'En attente depuis ' + daysBetween(d.date, today) + ' jours' });
    if (d.statut && d.statutSetter && d.statut !== d.statutSetter && d.statut !== 'annulee')
      out.push({ type: 'conflit', gravite: 2, partner: partnerName, date: d.date, name: d.name, broker: d.broker, montant: d.commission,
        texte: d.statut === 'annulee' ? 'Annulée par la règle de retrait, mais Felana l’indique « ' + d.statutSetterLabel + ' »' : 'Statut « ' + d.statutLabel + ' », Felana indique « ' + d.statutSetterLabel + ' »' });
  });
  groupClients(deps).forEach(g => {
    out.push({ type: 'doublon', gravite: 3, partner: partnerName, date: g[0].date, name: g[0].name, broker: g.map(x => x.broker).join(' + '),
      montant: g.reduce((s, x) => s + x.commission, 0),
      texte: 'Même client saisi ' + g.length + ' fois : ' + g.map(x => '« ' + x.name + ' » ' + x.date.slice(8, 10) + '/' + x.date.slice(5, 7) + ' ' + (x.statutLabel || '?')).join(', ') });
  });
  return out;
}

// ---------- Point d'entrée : un partenaire ----------
async function partnerMetrics(p) {
  const today = todayIso();
  const [fin, tg, reb, rebPu, live] = await Promise.all([
    readTabs(p.finance, ['Paramètres', ...BROKERS, 'Compta']),
    p.telegram ? readTabs(p.telegram, ['Saisie']).catch(e => ({ _err: String(e.message || e) })) : { _err: 'aucun fichier Telegram' },
    p.telegram ? readTabs(p.telegram, ['Rebate']).catch(() => ({})) : {},
    readTabs(p.finance, ['Rebate PuPrime']).catch(() => ({})),
    p.live ? readTabs(p.live, ['Saisie']).catch(e => ({ _err: String(e.message || e) })) : { _err: 'aucun fichier Live' }
  ]);
  const sourceIssues = { telegram: tg._err || ((tg.Saisie || []).length ? null : 'onglet Saisie vide'), live: live._err || ((live.Saisie || []).length ? null : 'onglet Saisie vide') };
  const params = readParams(fin['Paramètres'] || []);
  params.compta = readCompta(fin['Compta']);
  params.rebate = mergeRebates(readRebate(reb.Rebate), readRebate(rebPu['Rebate PuPrime'], 'PUPrime'));
  const raw = readDeposits(fin);
  // Un client ne compte qu'une fois : en cas de doublon, on garde la ligne au meilleur statut.
  const rank = { debloquee: 3, attente: 2, annulee: 1 };
  const drop = new Set();
  groupClients(raw).forEach(g => {
    const keep = g.slice().sort((a, b) => (rank[b.statut] || 0) - (rank[a.statut] || 0) || (a.date < b.date ? 1 : -1))[0];
    g.forEach(x => { if (x !== keep) drop.add(x); });
  });
  const deps = raw.filter(x => !drop.has(x));
  // Le partenaire est actif à partir du mois de son premier dépôt (sinon : mois en cours).
  const first = deps.length ? deps[deps.length - 1].date : todayIso();
  params.activeFrom = first.slice(0, 8) + '01';
  const funnelTg = readTelegram(tg.Saisie);
  const funnelLive = readLives(live.Saisie);

  const month = monthOf(today), q = quinzaineOf(today), pm = prevMonth(today);
  const objectifMois = params.objectifQuinzaine * 2;
  const monthDays = daysBetween(month.start, month.end) + 1;
  const monthElapsed = daysBetween(month.start, today) + 1;
  const qDays = daysBetween(q.start, q.end) + 1;
  const qElapsed = daysBetween(q.start, today) + 1;

  const eco = monthEconomics(deps, params, month);
  const ecoPrev = monthEconomics(deps, params, pm);
  const caQ = sumIn(deps, q.start, q.end, 'debloquee');

  // Historique : 6 derniers mois et 8 dernières quinzaines
  const historyMonths = [];
  let m = month;
  for (let i = 0; i < 6; i++) {
    const e = monthEconomics(deps, params, m);
    historyMonths.unshift({ key: m.key, start: m.start, end: m.end, ...e, depots: countIn(deps, m.start, m.end, 'debloquee'),
      attente: round(sumIn(deps, m.start, m.end, 'attente')) });
    m = prevMonth(m.start);
  }
  const historyQ = [];
  let qq = q;
  for (let i = 0; i < 8; i++) {
    historyQ.unshift({ key: qq.key, start: qq.start, end: qq.end, payout: qq.payout,
      ca: round(sumIn(deps, qq.start, qq.end, 'debloquee')), attente: round(sumIn(deps, qq.start, qq.end, 'attente')),
      depots: countIn(deps, qq.start, qq.end, 'debloquee') });
    qq = quinzaineOf(addDays(qq.start, -1));
  }

  // Encaissements : quinzaines dont la date de paiement n'est pas encore passée
  const payouts = historyQ.filter(x => x.payout >= today && (x.ca > 0 || x.attente > 0 || x.key === q.key))
    .map(x => ({ key: x.key, start: x.start, end: x.end, date: x.payout, montant: x.ca, attente: x.attente, enCours: x.end >= today }));

  // Prochain encaissement : la dernière quinzaine terminée et pas encore payée (sinon la quinzaine en cours).
  const pending = payouts.filter(x => !x.enCours);
  const next = pending.length ? pending[0] : payouts[0] || null;
  const cutoff = quinzaineOf(addDays(q.start, -1)).start;

  const days30 = dailySeries(deps, funnelTg, funnelLive, addDays(today, -29), today);
  const lastTg = Object.keys(funnelTg).sort().pop();
  const lastLive = Object.keys(funnelLive).sort().pop();

  return {
    partner: { slug: p.slug, name: p.name, archive: Boolean(p.archive) },
    today,
    params: { objectifQuinzaine: params.objectifQuinzaine, objectifMois, pctPartner: params.pctPartner, minMensuel: params.minMensuel,
      rate: params.rate, fixes: params.fixes, variables: params.variables },
    jour: {
      ca: round(sumIn(deps, today, today, 'debloquee')),
      attente: round(sumIn(deps, today, today, 'attente')),
      hier: round(sumIn(deps, addDays(today, -1), addDays(today, -1), 'debloquee')),
      depots: deps.filter(d => d.date === today).length
    },
    mois: {
      key: month.key, start: month.start, end: month.end, jours: monthDays, ecoules: monthElapsed,
      objectif: objectifMois, ...eco,
      attente: round(sumIn(deps, month.start, month.end, 'attente')),
      annulees: round(sumIn(deps, month.start, month.end, 'annulee')),
      depots: countIn(deps, month.start, month.end, 'debloquee'),
      // La rente relevée est comptée telle quelle : seule la partie CPA est extrapolée au rythme du mois.
      projection: round((eco.cpa !== undefined ? eco.cpa : eco.ca) / monthElapsed * monthDays + (eco.rente || 0)),
      rythmeNecessaire: round(Math.max(0, objectifMois - eco.ca) / Math.max(1, monthDays - monthElapsed + 1)),
      statut: statusVsPace(eco.ca, objectifMois, monthElapsed, monthDays),
      precedent: { key: pm.key, ...ecoPrev }
    },
    quinzaine: {
      key: q.key, start: q.start, end: q.end, jours: qDays, ecoules: qElapsed, encaissement: q.payout,
      objectif: params.objectifQuinzaine, ca: round(caQ),
      attente: round(sumIn(deps, q.start, q.end, 'attente')),
      depots: countIn(deps, q.start, q.end, 'debloquee'),
      projection: round(caQ / qElapsed * qDays),
      rythmeNecessaire: round(Math.max(0, params.objectifQuinzaine - caQ) / Math.max(1, qDays - qElapsed + 1)),
      statut: statusVsPace(caQ, params.objectifQuinzaine, qElapsed, qDays),
      jours_detail: dailySeries(deps, funnelTg, funnelLive, q.start, q.end)
    },
    // « Ta rente » : rebate récurrent généré par les clients actifs (déposants non annulés depuis le lancement).
    rente: params.rebate ? {
      mois: eco.rente || 0, precedent: ecoPrev.rente || 0, moisPrecedent: pm.key,
      dernierReleve: params.rebate.dernierReleve,
      clientsActifs: deps.filter(d => d.statut !== 'annulee').length,
      nouveauxClients: deps.filter(d => d.statut !== 'annulee' && inRange(d.date, month.start, month.end)).length,
      total: params.rebate.total, releves: params.rebate.releves.slice(0, 8),
      pct: eco.pct || params.pctPartner, part: round((eco.pct || params.pctPartner) * (eco.rente || 0)),
      parLot: RENTE_PAR_LOT,
      // Présent seulement dès le premier relevé PuPrime : la fiche détaille alors Axi / PuPrime.
      puprime: params.rebate.puprime ? { mois: round(params.rebate.puprime[month.key] || 0), parLot: RENTE_PAR_LOT_PUPRIME } : null
    } : null,
    funnel: {
      jours: days30,
      derniereSaisieTelegram: lastTg || null,
      derniereSaisieLive: lastLive || null,
      membres: lastTg ? funnelTg[lastTg].membres : 0
    },
    historique: { mois: historyMonths, quinzaines: historyQ },
    encaissements: payouts,
    prochainEncaissement: next,
    depots: deps.slice(0, 200).map(d => ({ date: d.date, name: d.name, tg: d.tg, broker: d.broker, setter: d.setter,
      depot: d.depot, commission: d.commission, statut: d.statut, statutLabel: d.statutLabel })),
    anomalies: anomaliesFor(raw, today, p.name, cutoff),
    cutoff,
    sources: sourceIssues,
    _deps: deps
  };
}

// Version vue partenaire : sans marge agence ni détail des frais.
function partnerView(m) {
  const out = JSON.parse(JSON.stringify(m));
  delete out._deps; delete out.cutoff;
  delete out.mois.agence; delete out.mois.precedent.agence;
  delete out.mois.fraisDetail; delete out.mois.precedent.fraisDetail;
  out.historique.mois.forEach(x => { delete x.agence; delete x.fraisDetail; });
  delete out.params.fixes; delete out.params.variables;
  delete out.anomalies;
  delete out.encaissements;
  return out;
}

// Vue agence : tous les partenaires actifs + total + anomalies croisées.
function agencyView(list) {
  const today = todayIso();
  const partners = list.map(m => {
    const v = JSON.parse(JSON.stringify(m)); delete v._deps; delete v.cutoff; return v;
  });
  const anomalies = [].concat(...partners.map(p => p.anomalies));
  // Même client chez deux partenaires
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    list[i]._deps.forEach(a => list[j]._deps.forEach(b => {
      if (!sameClient(a, b) || (a.date < list[i].cutoff && b.date < list[i].cutoff)) return;
      anomalies.push({ type: 'croise', gravite: 3, partner: list[i].partner.name + ' + ' + list[j].partner.name, date: b.date > a.date ? b.date : a.date,
        name: a.name, broker: a.broker + ' + ' + b.broker, montant: a.commission + b.commission,
        texte: 'Même client chez ' + short(list[i].partner.name) + ' (' + a.broker + ', ' + a.date.slice(8, 10) + '/' + a.date.slice(5, 7) + ') et ' +
          short(list[j].partner.name) + ' (' + b.broker + ', ' + b.date.slice(8, 10) + '/' + b.date.slice(5, 7) + ')' });
    }));
  }
  anomalies.sort((a, b) => b.gravite - a.gravite || (a.date < b.date ? 1 : -1));
  const sum = k => round(partners.reduce((s, p) => s + (p.mois[k] || 0), 0));
  // Un partenaire parti (« historique ») garde son CA dans les totaux, mais plus d'objectif.
  const actifs = partners.filter(p => !p.partner.archive);
  const payoutMap = {};
  partners.forEach(p => p.encaissements.forEach(e => {
    const x = payoutMap[e.key] || (payoutMap[e.key] = { key: e.key, date: e.date, start: e.start, end: e.end, enCours: e.enCours, montant: 0, attente: 0, detail: [] });
    x.montant = round(x.montant + e.montant); x.attente = round(x.attente + e.attente);
    x.detail.push({ partner: p.partner.name, montant: e.montant, attente: e.attente });
  }));
  return {
    today,
    total: {
      ca: sum('ca'), objectif: round(actifs.reduce((s, p) => s + (p.mois.objectif || 0), 0)), attente: sum('attente'), frais: sum('frais'), benefice: sum('benefice'),
      partenaires: sum('partner'), agence: sum('agence'), depots: sum('depots'),
      caJour: round(partners.reduce((s, p) => s + p.jour.ca, 0)),
      quinzaine: {
        ca: round(partners.reduce((s, p) => s + p.quinzaine.ca, 0)),
        objectif: round(actifs.reduce((s, p) => s + p.quinzaine.objectif, 0)),
        attente: round(partners.reduce((s, p) => s + p.quinzaine.attente, 0)),
        depots: partners.reduce((s, p) => s + p.quinzaine.depots, 0)
      }
    },
    encaissements: Object.values(payoutMap).sort((a, b) => (a.date < b.date ? -1 : 1)),
    prochainEncaissement: (() => { const all = Object.values(payoutMap).sort((a, b) => (a.date < b.date ? -1 : 1)); return all.find(x => !x.enCours) || all[0] || null; })(),
    anomalies,
    partners
  };
}

module.exports = { partnerMetrics, partnerView, agencyView, todayIso, readRebate, mergeRebates, readCompta, monthEconomics, monthOf };
