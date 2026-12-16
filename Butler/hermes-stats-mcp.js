#!/usr/bin/env node
// Serveur MCP (stdio) en LECTURE SEULE : statistiques du serveur Let's Play pour Hermes.
// Croise le portefeuille de Butler (data/wallet.json) avec les infos Discord (membres, rôles, salons).
//
//   node hermes-stats-mcp.js --mode public   -> #hermes : infos utiles, rien de sensible (pas d'ID, pas de données brutes)
//   node hermes-stats-mcp.js --mode admin    -> #hermes-interface : tout
//
// Variables d'environnement :
//   STATS_GUILD_ID     ID du serveur Discord (obligatoire pour la partie Discord)
//   DISCORD_BOT_TOKEN  token du bot qui lit le serveur ; sinon lu dans HERMES_ENV_FILE (défaut ~/.hermes/.env)
//   BUTLER_WALLET      chemin de wallet.json (défaut : data/wallet.json à côté de ce fichier)
//
// Ce serveur n'écrit jamais rien : ni dans wallet.json, ni sur Discord.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const argMode = process.argv.indexOf('--mode');
const MODE = argMode !== -1 && process.argv[argMode + 1] === 'admin' ? 'admin' : 'public';
const ADMIN = MODE === 'admin';
const GUILD_ID = (process.env.STATS_GUILD_ID || '').trim();
const WALLET_PATH = process.env.BUTLER_WALLET || path.join(__dirname, 'data', 'wallet.json');
const HERMES_ENV_FILE = process.env.HERMES_ENV_FILE || path.join(os.homedir(), '.hermes', '.env');
const API = 'https://discord.com/api/v10';
const TZ = 'Europe/Paris';
const LUCKY_ROLE = 'chanceux';
const CACHE_MS = 5 * 60 * 1000;

// ---------- utilitaires ----------

function log(...args) {
	process.stderr.write(`[stats-mcp] ${args.join(' ')}\n`);
}

function loadToken() {
	if (process.env.DISCORD_BOT_TOKEN) return process.env.DISCORD_BOT_TOKEN.trim();
	try {
		const line = fs.readFileSync(HERMES_ENV_FILE, 'utf8').split(/\r?\n/).find((l) => /^\s*DISCORD_BOT_TOKEN\s*=/.test(l));
		if (line) return line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '');
	} catch {
		// fichier absent : la partie Discord sera indisponible
	}
	return '';
}
const TOKEN = loadToken();

function fmtDate(ms) {
	if (!ms) return null;
	return new Date(ms).toLocaleString('fr-FR', { timeZone: TZ, dateStyle: 'long', timeStyle: 'short' });
}
function fmtDay(ms) {
	if (!ms) return null;
	return new Date(ms).toLocaleDateString('fr-FR', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' });
}
function snowflakeMs(id) {
	try {
		return Number((BigInt(id) >> 22n) + 1420070400000n);
	} catch {
		return null;
	}
}
function norm(s) {
	return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}
function num(v) {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
}

// ---------- données Butler ----------

function readWallet() {
	try {
		const data = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
		return data && typeof data.users === 'object' && data.users ? data.users : {};
	} catch (err) {
		log('lecture wallet impossible :', err.message);
		return {};
	}
}

function walletRows() {
	return Object.entries(readWallet()).map(([id, e]) => ({
		id,
		balance: num(e && e.balance),
		rawBalance: e && e.balance,
		cooldownUntil: num(e && e.fortuneCooldownUntilMs),
		multiplier: num(e && e.pendingMultiplier) || 1,
	}));
}

// ---------- données Discord (avec cache) ----------

const cache = {};
async function discord(route) {
	if (!TOKEN) throw new Error('Token Discord introuvable : partie Discord indisponible.');
	if (!GUILD_ID) throw new Error('STATS_GUILD_ID manquant : partie Discord indisponible.');
	for (let attempt = 0; attempt < 3; attempt++) {
		const res = await fetch(`${API}${route}`, {
			headers: { Authorization: `Bot ${TOKEN}`, 'User-Agent': 'DiscordBot (lets-play-hermes-stats, 1.0)' },
		});
		if (res.status === 429) {
			const body = await res.json().catch(() => ({}));
			await new Promise((r) => setTimeout(r, Math.ceil((body.retry_after || 1) * 1000)));
			continue;
		}
		if (!res.ok) throw new Error(`Discord ${res.status} sur ${route.split('?')[0]}`);
		return res.json();
	}
	throw new Error('Discord : trop de requêtes, réessaie dans un instant.');
}
async function cached(key, loader) {
	const hit = cache[key];
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
	const value = await loader();
	cache[key] = { at: Date.now(), value };
	return value;
}
const getGuild = () => cached('guild', () => discord(`/guilds/${GUILD_ID}?with_counts=true`));
const getRoles = () => cached('roles', () => discord(`/guilds/${GUILD_ID}/roles`));
const getChannels = () => cached('channels', () => discord(`/guilds/${GUILD_ID}/channels`));
const getMembers = () =>
	cached('members', async () => {
		const all = [];
		let after = '0';
		for (;;) {
			const page = await discord(`/guilds/${GUILD_ID}/members?limit=1000&after=${after}`);
			all.push(...page);
			if (page.length < 1000) break;
			after = page[page.length - 1].user.id;
		}
		return all;
	});

async function safe(loader, fallback) {
	try {
		return await loader();
	} catch (err) {
		log(err.message);
		return fallback;
	}
}

function displayName(m) {
	return (m && (m.nick || m.user.global_name || m.user.username)) || null;
}

// Index : ID -> { name, member }
async function memberIndex() {
	const members = await safe(getMembers, []);
	const roles = await safe(getRoles, []);
	const roleById = new Map(roles.map((r) => [r.id, r]));
	const byId = new Map();
	for (const m of members) byId.set(m.user.id, m);
	// Sans liste de membres (Discord indisponible), on ne peut pas dire qu'un joueur est parti
	const unknown = members.length ? 'ancien membre' : 'nom indisponible';
	return { members, byId, roleById, unknown };
}

function roleNames(m, roleById) {
	return (m.roles || [])
		.map((id) => roleById.get(id))
		.filter(Boolean)
		.sort((a, b) => b.position - a.position)
		.map((r) => r.name);
}

// Trouve un membre à partir d'une mention <@id>, d'un ID ou d'un nom (insensible aux accents/majuscules)
function resolve(query, idx) {
	const q = String(query || '').trim();
	const idMatch = q.match(/^<@!?(\d{15,25})>$/) || q.match(/^(\d{15,25})$/);
	if (idMatch) {
		const m = idx.byId.get(idMatch[1]);
		return m ? { member: m } : { id: idMatch[1], notInGuild: true };
	}
	const nq = norm(q.replace(/^@/, ''));
	if (!nq) return { candidates: [] };
	const humans = idx.members.filter((m) => !m.user.bot);
	const names = (m) => [m.nick, m.user.global_name, m.user.username].filter(Boolean).map(norm);
	const exact = humans.filter((m) => names(m).includes(nq));
	if (exact.length === 1) return { member: exact[0] };
	const partial = exact.length ? exact : humans.filter((m) => names(m).some((n) => n.startsWith(nq) || n.includes(nq)));
	if (partial.length === 1) return { member: partial[0] };
	return { candidates: partial.slice(0, 10) };
}

// ---------- calculs économie ----------

function economy(rows) {
	const balances = rows.map((r) => r.balance).sort((a, b) => a - b);
	const total = balances.reduce((s, b) => s + b, 0);
	const n = balances.length;
	const median = n ? (n % 2 ? balances[(n - 1) / 2] : (balances[n / 2 - 1] + balances[n / 2]) / 2) : 0;
	const now = Date.now();
	return {
		joueurs: n,
		joueurs_avec_solde: balances.filter((b) => b > 0).length,
		monnaie_totale: total,
		solde_moyen: n ? Math.round(total / n) : 0,
		solde_median: median,
		plus_gros_solde: n ? balances[n - 1] : 0,
		roue_disponible_maintenant: rows.filter((r) => r.cooldownUntil <= now).length,
		bonus_multiplicateur_en_attente: rows.filter((r) => r.multiplier > 1).length,
	};
}

function ranked(rows) {
	return [...rows].sort((a, b) => b.balance - a.balance).map((r, i) => ({ ...r, rank: i + 1 }));
}

// ---------- outils ----------

const tools = [];
function tool(name, description, properties, handler, adminOnly = false) {
	if (adminOnly && !ADMIN) return;
	tools.push({
		name,
		description,
		inputSchema: { type: 'object', properties, additionalProperties: false },
		annotations: { readOnlyHint: true, openWorldHint: false },
		handler,
	});
}

tool(
	'server_overview',
	"[Discord server stats, member count, online, economy] Vue d'ensemble du serveur Discord Let's Play : membres, membres en ligne, ancienneté, boosts, et résumé de l'économie de Butler (monnaie totale, joueurs, moyenne, médiane, roues disponibles).",
	{},
	async () => {
		const guild = await safe(getGuild, null);
		const out = {
			serveur: guild && {
				nom: guild.name,
				membres: guild.approximate_member_count,
				en_ligne: guild.approximate_presence_count,
				cree_le: fmtDay(snowflakeMs(guild.id)),
				niveau_boost: guild.premium_tier,
				boosts: guild.premium_subscription_count,
				...(ADMIN ? { id: guild.id, description: guild.description } : {}),
			},
			economie_butler: economy(walletRows()),
		};
		if (!guild) out.note = 'Infos Discord indisponibles pour le moment (seule la partie Butler est fournie).';
		return out;
	}
);

tool(
	'economy_leaderboard',
	ADMIN
		? '[Butler economy leaderboard, richest] Classement des soldes Butler (argent virtuel), du plus riche au moins riche. limit jusqu\'à 200, order "top" ou "bottom".'
		: '[Butler economy leaderboard, richest] Classement des joueurs les plus riches en argent virtuel Butler (top 10 maximum).',
	ADMIN
		? {
			limit: { type: 'integer', minimum: 1, maximum: 200, default: 10 },
			order: { type: 'string', enum: ['top', 'bottom'], default: 'top' },
		}
		: { limit: { type: 'integer', minimum: 1, maximum: 10, default: 10 } },
	async ({ limit = 10, order = 'top' } = {}) => {
		const idx = await memberIndex();
		let rows = ranked(walletRows());
		if (ADMIN && order === 'bottom') rows = rows.reverse();
		const max = ADMIN ? Math.min(limit, 200) : Math.min(limit, 10);
		return rows.slice(0, max).map((r) => {
			const m = idx.byId.get(r.id);
			const base = { rang: r.rank, joueur: displayName(m) || idx.unknown, solde: r.balance };
			return ADMIN ? { ...base, user_id: r.id, encore_sur_le_serveur: Boolean(m) } : base;
		});
	}
);

tool(
	'player_profile',
	"[Discord user/member profile, balance, roles] Profil d'un joueur du serveur : solde Butler, rang au classement, disponibilité de la roue de la fortune, bonus en attente, date d'arrivée, rôles (dont le rôle de niveau). Accepte un pseudo (même partiel), une @mention <@id>" +
		(ADMIN ? ' ou un ID.' : '.'),
	{ player: { type: 'string', description: 'Pseudo, surnom, ou mention <@123...> telle qu\'écrite dans le message.' } },
	async ({ player } = {}) => {
		const idx = await memberIndex();
		const found = resolve(player, idx);
		if (found.candidates) {
			return found.candidates.length
				? { ambigu: true, message: 'Plusieurs membres correspondent, précise lequel.', candidats: found.candidates.map(displayName) }
				: { introuvable: true, message: `Aucun membre ne correspond à « ${player} ».` };
		}
		const m = found.member || null;
		const id = m ? m.user.id : found.id;
		const rows = ranked(walletRows());
		const row = rows.find((r) => r.id === id);
		const now = Date.now();
		const roles = m ? roleNames(m, idx.roleById) : [];
		const profile = {
			joueur: m ? displayName(m) : idx.members.length ? 'ancien membre (a quitté le serveur)' : 'nom indisponible (Discord injoignable)',
			arrive_sur_le_serveur: m ? fmtDay(Date.parse(m.joined_at)) : null,
			roles,
			chanceux: roles.some((r) => norm(r) === LUCKY_ROLE),
			butler: row
				? {
					solde: row.balance,
					rang: `${row.rank} / ${rows.length}`,
					roue_de_la_fortune: row.cooldownUntil <= now ? 'disponible maintenant' : `disponible le ${fmtDate(row.cooldownUntil)}`,
					bonus_en_attente: row.multiplier > 1 ? `x${row.multiplier} sur la prochaine roue` : 'aucun',
				}
				: { message: "N'a encore jamais utilisé les jeux de Butler (solde 0)." },
		};
		if (ADMIN) {
			Object.assign(profile, {
				user_id: id,
				username: m ? m.user.username : null,
				nom_global: m ? m.user.global_name : null,
				surnom_serveur: m ? m.nick : null,
				compte_discord_cree_le: fmtDay(snowflakeMs(id)),
				est_un_bot: m ? Boolean(m.user.bot) : null,
				exclu_temporairement_jusqu_au: m && m.communication_disabled_until ? fmtDate(Date.parse(m.communication_disabled_until)) : null,
				boost_depuis: m && m.premium_since ? fmtDay(Date.parse(m.premium_since)) : null,
				wallet_brut: row ? { balance: row.rawBalance, fortuneCooldownUntilMs: row.cooldownUntil, pendingMultiplier: row.multiplier } : null,
			});
		}
		return profile;
	}
);

tool(
	'find_players',
	'[find Discord member/user by name] Cherche des membres du serveur par pseudo (partiel, sans accents) : utile pour savoir de qui on parle.',
	{ query: { type: 'string' } },
	async ({ query } = {}) => {
		const idx = await memberIndex();
		const nq = norm(query);
		const hits = idx.members
			.filter((m) => !m.user.bot)
			.filter((m) => [m.nick, m.user.global_name, m.user.username].filter(Boolean).some((n) => norm(n).includes(nq)))
			.slice(0, ADMIN ? 50 : 10);
		return hits.map((m) => (ADMIN ? { joueur: displayName(m), username: m.user.username, user_id: m.user.id } : displayName(m)));
	}
);

tool(
	'role_stats',
	'[Discord roles list, member count per role] Liste des rôles du serveur avec le nombre de membres qui les ont (rôles de niveau, de jeu, cosmétiques…).',
	{},
	async () => {
		const idx = await memberIndex();
		const counts = new Map();
		for (const m of idx.members) for (const r of m.roles || []) counts.set(r, (counts.get(r) || 0) + 1);
		return [...idx.roleById.values()]
			.filter((r) => r.name !== '@everyone' && (ADMIN || !r.managed))
			.sort((a, b) => b.position - a.position)
			.map((r) => {
				const base = { role: r.name, membres: counts.get(r.id) || 0 };
				return ADMIN ? { ...base, role_id: r.id, gere_par_un_bot: r.managed, permissions: r.permissions, couleur: r.color } : base;
			});
	}
);

tool(
	'economy_anomalies',
	'Contrôle de santé de l\'économie : soldes négatifs ou invalides, soldes anormalement élevés, joueurs partis du serveur qui ont encore un solde, multiplicateurs inhabituels.',
	{},
	async () => {
		const idx = await memberIndex();
		const rows = walletRows();
		const bal = rows.map((r) => r.balance);
		const mean = bal.reduce((s, b) => s + b, 0) / (bal.length || 1);
		const sd = Math.sqrt(bal.reduce((s, b) => s + (b - mean) ** 2, 0) / (bal.length || 1));
		const label = (r) => ({ user_id: r.id, joueur: displayName(idx.byId.get(r.id)) || idx.unknown, solde: r.rawBalance });
		return {
			soldes_negatifs_ou_invalides: rows.filter((r) => typeof r.rawBalance !== 'number' || !Number.isFinite(r.rawBalance) || r.rawBalance < 0).map(label),
			soldes_anormalement_eleves: rows.filter((r) => sd > 0 && r.balance > mean + 3 * sd).map(label),
			partis_avec_un_solde: idx.members.length ? rows.filter((r) => r.balance > 0 && !idx.byId.has(r.id)).map(label) : 'liste des membres indisponible',
			multiplicateurs_inhabituels: rows.filter((r) => r.multiplier !== 1 && r.multiplier !== 2).map((r) => ({ ...label(r), multiplicateur: r.multiplier })),
		};
	},
	true
);

tool(
	'list_members',
	'Liste complète des membres (ID, pseudo, arrivée, création du compte, rôles, solde Butler). Filtre optionnel par nom de rôle.',
	{ role: { type: 'string', description: 'Nom de rôle (optionnel)' }, limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } },
	async ({ role, limit = 200 } = {}) => {
		const idx = await memberIndex();
		const wallet = new Map(walletRows().map((r) => [r.id, r.balance]));
		return idx.members
			.filter((m) => !role || roleNames(m, idx.roleById).some((n) => norm(n) === norm(role)))
			.slice(0, limit)
			.map((m) => ({
				user_id: m.user.id,
				joueur: displayName(m),
				username: m.user.username,
				bot: Boolean(m.user.bot),
				arrive_le: fmtDay(Date.parse(m.joined_at)),
				compte_cree_le: fmtDay(snowflakeMs(m.user.id)),
				roles: roleNames(m, idx.roleById),
				solde_butler: wallet.get(m.user.id) || 0,
			}));
	},
	true
);

tool(
	'list_channels',
	'Liste des salons du serveur (catégorie, type, ID).',
	{},
	async () => {
		const channels = await getChannels();
		const byId = new Map(channels.map((c) => [c.id, c]));
		const types = { 0: 'texte', 2: 'vocal', 4: 'catégorie', 5: 'annonces', 13: 'conférence', 15: 'forum', 16: 'média' };
		return channels
			.sort((a, b) => a.position - b.position)
			.map((c) => ({ salon: c.name, type: types[c.type] || c.type, categorie: c.parent_id ? (byId.get(c.parent_id) || {}).name : null, channel_id: c.id }));
	},
	true
);

// ---------- salons, événements et anciens messages ----------

const PERM = {
	VIEW: 1n << 10n,
	ADMIN: 1n << 3n,
	KICK: 1n << 1n,
	BAN: 1n << 2n,
	MANAGE_CHANNELS: 1n << 4n,
	MANAGE_GUILD: 1n << 5n,
	MANAGE_MESSAGES: 1n << 13n,
	MANAGE_ROLES: 1n << 28n,
	MODERATE: 1n << 40n,
};
const STAFF_PERMS = PERM.ADMIN | PERM.KICK | PERM.BAN | PERM.MANAGE_CHANNELS | PERM.MANAGE_GUILD | PERM.MANAGE_MESSAGES | PERM.MANAGE_ROLES | PERM.MODERATE;
const TEXT_TYPES = new Set([0, 5]); // texte, annonces
const TYPE_NAMES = { 0: 'texte', 2: 'vocal', 4: 'catégorie', 5: 'annonces', 13: 'conférence', 15: 'forum', 16: 'média' };
const big = (v) => {
	try {
		return BigInt(v || 0);
	} catch {
		return 0n;
	}
};

// Qui peut voir un salon ? -> { public: true } (tout le monde), { roles: [...] } (salon de jeu avec rôle), ou null (privé / staff)
function channelAccess(channel, roleById) {
	const everyone = roleById.get(GUILD_ID);
	let everyoneView = everyone ? (big(everyone.permissions) & PERM.VIEW) !== 0n : true;
	const ows = channel.permission_overwrites || [];
	const ev = ows.find((o) => o.id === GUILD_ID);
	if (ev) {
		if (big(ev.deny) & PERM.VIEW) everyoneView = false;
		if (big(ev.allow) & PERM.VIEW) everyoneView = true;
	}
	if (everyoneView) return { public: true };
	// Réservé à certains rôles : on ne garde que les rôles « normaux » (pas staff, pas bots)
	const allowed = ows
		.filter((o) => o.type === 0 && o.id !== GUILD_ID && big(o.allow) & PERM.VIEW)
		.map((o) => roleById.get(o.id))
		.filter(Boolean);
	if (!allowed.length || allowed.some((r) => r.managed || big(r.permissions) & STAFF_PERMS)) return null;
	return { roles: allowed.map((r) => r.name) };
}

async function readableChannels() {
	const [channels, roles] = await Promise.all([getChannels(), safe(getRoles, [])]);
	const roleById = new Map(roles.map((r) => [r.id, r]));
	const byId = new Map(channels.map((c) => [c.id, c]));
	return channels
		.filter((c) => c.type !== 4)
		.map((c) => ({ c, access: ADMIN ? channelAccess(c, roleById) || { prive: true } : channelAccess(c, roleById), categorie: c.parent_id ? (byId.get(c.parent_id) || {}).name : null }))
		.filter((x) => x.access)
		.sort((a, b) => a.c.position - b.c.position);
}

function cleanName(s) {
	return norm(s).replace(/[^a-z0-9]+/g, '');
}

async function findChannel(query) {
	const list = (await readableChannels()).filter((x) => TEXT_TYPES.has(x.c.type));
	const q = String(query || '').trim();
	const idm = q.match(/^<#(\d+)>$/) || q.match(/^(\d{15,25})$/);
	if (idm) return list.find((x) => x.c.id === idm[1]) || null;
	const nq = cleanName(q);
	if (!nq) return null;
	return list.find((x) => cleanName(x.c.name) === nq) || list.find((x) => cleanName(x.c.name).includes(nq)) || null;
}

function dateToSnowflake(dateStr) {
	const ms = Date.parse(dateStr);
	if (!Number.isFinite(ms)) return null;
	return String((BigInt(ms) - 1420070400000n) << 22n);
}

async function fetchMessages(channelId, { limit = 50, before = null } = {}) {
	const out = [];
	let cursor = before;
	while (out.length < limit) {
		const n = Math.min(100, limit - out.length);
		const page = await discord(`/channels/${channelId}/messages?limit=${n}${cursor ? `&before=${cursor}` : ''}`);
		out.push(...page);
		if (page.length < n) break;
		cursor = page[page.length - 1].id;
	}
	return out;
}

function formatMessage(msg, idx, channelName) {
	const m = idx.byId.get(msg.author.id);
	const author = displayName(m) || msg.author.global_name || msg.author.username;
	// Remplace les mentions <@id> par @pseudo (jamais d'ID côté public)
	let content = String(msg.content || '').replace(/<@!?(\d+)>/g, (all, id) => {
		const mm = idx.byId.get(id);
		return mm ? `@${displayName(mm)}` : ADMIN ? all : '@quelqu\'un';
	});
	if (!content && msg.embeds && msg.embeds.length) {
		const e = msg.embeds[0];
		content = [e.title, e.description].filter(Boolean).join(' — ');
	}
	const out = {
		date: fmtDate(Date.parse(msg.timestamp)),
		auteur: author + (msg.author.bot ? ' (bot)' : ''),
		message: content.length > 600 ? `${content.slice(0, 600)}…` : content,
	};
	if (msg.attachments && msg.attachments.length) out.pieces_jointes = msg.attachments.length;
	if (channelName) out.salon = channelName;
	if (ADMIN) {
		out.message_id = msg.id;
		out.author_id = msg.author.id;
		out.lien = `https://discord.com/channels/${GUILD_ID}/${msg.channel_id}/${msg.id}`;
	}
	return out;
}

tool(
	'server_channels',
	ADMIN
		? '[Discord channel list, list guild channels] Tous les salons du serveur avec leur catégorie, description (topic) et qui peut y accéder.'
		: '[Discord channel list, list guild channels] Les salons du serveur que les membres peuvent voir : catégorie, description, et rôle à prendre pour les salons de jeu réservés.',
	{},
	async () =>
		(await readableChannels()).map(({ c, access, categorie }) => ({
			salon: c.name,
			type: TYPE_NAMES[c.type] || c.type,
			categorie,
			description: c.topic || null,
			acces: access.public ? 'tout le monde' : access.roles ? `avec le rôle ${access.roles.join(' ou ')}` : 'privé',
			...(ADMIN ? { channel_id: c.id } : {}),
		}))
);

tool(
	'server_events',
	'[Discord scheduled events] Événements Discord prévus sur le serveur (nom, description, début, fin, lieu, nombre d\'intéressés).',
	{},
	async () => {
		const events = await discord(`/guilds/${GUILD_ID}/scheduled-events?with_user_count=true`);
		const channels = await safe(getChannels, []);
		const chName = (id) => (channels.find((c) => c.id === id) || {}).name || null;
		if (!events.length) return { message: 'Aucun événement prévu pour le moment.' };
		return events
			.sort((a, b) => Date.parse(a.scheduled_start_time) - Date.parse(b.scheduled_start_time))
			.map((e) => ({
				evenement: e.name,
				description: e.description || null,
				debut: fmtDate(Date.parse(e.scheduled_start_time)),
				fin: e.scheduled_end_time ? fmtDate(Date.parse(e.scheduled_end_time)) : null,
				lieu: (e.entity_metadata && e.entity_metadata.location) || chName(e.channel_id),
				en_cours: e.status === 2,
				interesses: e.user_count || 0,
			}));
	}
);

tool(
	'server_info',
	'[Discord server/guild info, description, rules, welcome screen] Présentation du serveur : description, écran d\'accueil (salons conseillés aux nouveaux), salon des règles, niveau de vérification.',
	{},
	async () => {
		const guild = await getGuild();
		const channels = await safe(getChannels, []);
		const chName = (id) => (channels.find((c) => c.id === id) || {}).name || null;
		const welcome = await safe(() => discord(`/guilds/${GUILD_ID}/welcome-screen`), null);
		return {
			nom: guild.name,
			description: guild.description || null,
			salon_des_regles: chName(guild.rules_channel_id),
			salon_systeme: chName(guild.system_channel_id),
			niveau_de_verification: ['aucun', 'faible', 'moyen', 'élevé', 'très élevé'][guild.verification_level] || guild.verification_level,
			accueil: welcome
				? {
					description: welcome.description || null,
					salons_conseilles: (welcome.welcome_channels || []).map((w) => ({ salon: chName(w.channel_id), description: w.description })),
				}
				: null,
		};
	}
);

tool(
	'read_channel_messages',
	'[Discord channel message history, read old/past messages] ' +
	(ADMIN ? 'Lit les anciens messages de n\'importe quel salon' : 'Lit les anciens messages d\'un salon public du serveur') +
		' (du plus récent au plus ancien). Optionnel : before = date ISO (ex. 2026-12-01) pour remonter plus loin.',
	{
		channel: { type: 'string', description: 'Nom du salon (même partiel, sans emoji) ou mention <#id>.' },
		limit: { type: 'integer', minimum: 1, maximum: ADMIN ? 300 : 50, default: 20 },
		before: { type: 'string', description: 'Date ISO : messages envoyés avant cette date.' },
	},
	async ({ channel, limit = 20, before } = {}) => {
		const ch = await findChannel(channel);
		if (!ch) return { introuvable: true, message: `Aucun salon ${ADMIN ? '' : 'public '}ne correspond à « ${channel} ».` };
		const idx = await memberIndex();
		const max = Math.min(limit, ADMIN ? 300 : 50);
		let msgs;
		try {
			msgs = await fetchMessages(ch.c.id, { limit: max, before: before ? dateToSnowflake(before) : null });
		} catch (err) {
			return { erreur: `Impossible de lire #${ch.c.name} (Hermes n'a peut-être pas la permission « Lire l'historique »).` };
		}
		return { salon: ch.c.name, messages: msgs.map((m) => formatMessage(m, idx)) };
	}
);

tool(
	'search_messages',
	'[search Discord message history, find old messages] ' +
	(ADMIN ? 'Cherche un mot ou une phrase dans les anciens messages de tous les salons' : 'Cherche un mot ou une phrase dans les anciens messages des salons publics') +
		'. Optionnel : un salon précis, un auteur, une période en jours.',
	{
		query: { type: 'string', description: 'Mot ou phrase à chercher (sans accents ni majuscules nécessaires).' },
		channel: { type: 'string', description: 'Salon où chercher (facultatif : sinon tous les salons lisibles).' },
		author: { type: 'string', description: 'Pseudo de l\'auteur (facultatif).' },
		days: { type: 'integer', minimum: 1, maximum: 365, description: 'Ne chercher que dans les N derniers jours (facultatif).' },
	},
	async ({ query, channel, author, days } = {}) => {
		const nq = norm(query);
		if (!nq) return { erreur: 'Donne un mot à chercher.' };
		const idx = await memberIndex();
		let targets;
		if (channel) {
			const ch = await findChannel(channel);
			if (!ch) return { introuvable: true, message: `Aucun salon ne correspond à « ${channel} ».` };
			targets = [ch];
		} else {
			targets = (await readableChannels()).filter((x) => TEXT_TYPES.has(x.c.type)).slice(0, 40);
		}
		const perChannel = channel ? (ADMIN ? 1000 : 500) : 100;
		const minMs = days ? Date.now() - days * 86400000 : 0;
		const na = author ? norm(author.replace(/^@/, '')) : null;
		const hits = [];
		let scanned = 0;
		for (const t of targets) {
			let msgs;
			try {
				msgs = await fetchMessages(t.c.id, { limit: perChannel });
			} catch {
				continue;
			}
			scanned += msgs.length;
			for (const m of msgs) {
				if (minMs && Date.parse(m.timestamp) < minMs) continue;
				const f = formatMessage(m, idx, t.c.name);
				if (na && !norm(f.auteur).includes(na)) continue;
				if (norm(f.message).includes(nq)) hits.push(f);
			}
		}
		return {
			recherche: query,
			messages_parcourus: scanned,
			resultats: hits.slice(0, ADMIN ? 50 : 20),
			note: channel ? null : 'Recherche dans les 100 derniers messages de chaque salon ; précise un salon pour remonter plus loin.',
		};
	}
);

// ---------- protocole MCP (JSON-RPC sur stdio, une ligne par message) ----------

function send(msg) {
	process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handle(msg) {
	const { id, method, params } = msg;
	if (id === undefined || id === null) return; // notification
	try {
		if (method === 'initialize') {
			return send({
				jsonrpc: '2.0',
				id,
				result: {
					protocolVersion: (params && params.protocolVersion) || '2025-06-18',
					capabilities: { tools: {} },
					serverInfo: { name: `lets-play-stats-${MODE}`, version: '1.0.0' },
				},
			});
		}
		if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
		if (method === 'tools/list') {
			return send({ jsonrpc: '2.0', id, result: { tools: tools.map(({ handler, ...t }) => t) } });
		}
		if (method === 'tools/call') {
			const t = tools.find((x) => x.name === (params && params.name));
			if (!t) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Outil inconnu : ${params && params.name}` } });
			try {
				const data = await t.handler((params && params.arguments) || {});
				return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data, null, 1) }] } });
			} catch (err) {
				return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: `Erreur : ${err.message}` }] } });
			}
		}
		return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Méthode non gérée : ${method}` } });
	} catch (err) {
		return send({ jsonrpc: '2.0', id, error: { code: -32603, message: err.message } });
	}
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
	if (!line.trim()) return;
	let msg;
	try {
		msg = JSON.parse(line);
	} catch {
		return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } });
	}
	handle(msg);
});

log(`démarré en mode ${MODE} (discord ${TOKEN && GUILD_ID ? 'ok' : 'indisponible'}, wallet ${WALLET_PATH})`);
