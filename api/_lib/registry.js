// Registre Partenaires : lu côté serveur, jamais exposé au navigateur.
const { readTabs, asText } = require('./sources');

const REGISTRY_ID = process.env.BENA_REGISTRY_ID || '1GYRZXUad1IGMf04IfeSteZl0cOEcTdwXOjb83Fi51bY';
const DEFAULT_SLUG = 'lenny'; // lien historique sans token

let cache = null; // { at, list }

async function partners() {
  if (cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.list;
  const tabs = await readTabs(REGISTRY_ID, ['Untitled']);
  const rows = tabs.Untitled || [];
  const list = rows
    .filter(r => r && asText(r[0]) && asText(r[0]).toLowerCase() !== 'slug')
    .map(r => ({
      slug: asText(r[0]).toLowerCase(), name: asText(r[1]), token: asText(r[2]),
      finance: asText(r[3]), live: asText(r[4]), statut: asText(r[5]).toLowerCase(), telegram: asText(r[6]),
      sharkbrain: asText(r[7]) // lien privé de son espace partenaire SharkBrain (facultatif)
    }))
    // « historique » = partenaire parti : ses dépôts restent comptés côté agence (quinzaine, encaissements,
    // Historique), mais il disparaît de l'Accueil et son lien personnel ne marche plus.
    .filter(p => p.finance && (p.statut === 'actif' || p.statut === 'historique'))
    .map(p => Object.assign(p, { archive: p.statut === 'historique' }));
  cache = { at: Date.now(), list };
  return list;
}

async function byToken(token) {
  const list = await partners();
  if (!token) return null; // plus d'accès sans lien personnel
  return list.find(p => p.token === token && !p.archive) || null;
}

module.exports = { partners, byToken };
