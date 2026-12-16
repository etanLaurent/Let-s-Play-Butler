#!/usr/bin/env node
// Modération Hermes : lit les messages de tout le serveur avec le bot Hermes et envoie un
// signalement dans #hermes-interface dès qu'un mot interdit (moderation.json) apparaît.
// Ne supprime rien, ne sanctionne personne : il signale seulement. Aucun appel au LLM.
//
//   pm2 start ~/ddev/Butler/hermes-moderation.js --name hermes-moderation
//   node hermes-moderation.js --test "t'es qu'un f.d.p"     -> teste la détection, sans Discord
//
// Variables d'environnement (toutes facultatives) :
//   DISCORD_BOT_TOKEN       token du bot Hermes ; sinon lu dans HERMES_ENV_FILE (défaut ~/.hermes/.env)
//   MOD_GUILD_ID            serveur surveillé (défaut : Let's Play)
//   MOD_REPORT_CHANNEL_ID   salon des signalements (défaut : #hermes-interface)
//   MOD_PING_USER_ID        personne mentionnée dans le signalement (défaut : 1er ID de DISCORD_ALLOWED_USERS),
//                           "off" pour ne mentionner personne
//   MOD_WORDS_FILE          liste des mots (défaut : moderation.json à côté de ce fichier)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const HERMES_ENV_FILE = process.env.HERMES_ENV_FILE || path.join(os.homedir(), '.hermes', '.env');
const WORDS_FILE = process.env.MOD_WORDS_FILE || path.join(__dirname, 'moderation.json');
const GUILD_ID = process.env.MOD_GUILD_ID || '1362175508766527790';
const REPORT_CHANNEL_ID = process.env.MOD_REPORT_CHANNEL_ID || '1579456457487687730';

// ---------- détection ----------

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
const SUFFIXES = ['', 's', 'e', 'es', 'x'];

function tokenize(text) {
	const cleaned = String(text || '')
		.replace(/<a?:\w+:\d+>/g, ' ') // émojis personnalisés
		.replace(/<(@[!&]?|#)\d+>/g, ' ') // mentions
		.replace(/https?:\/\/\S+/g, ' ') // liens
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase();
	return cleaned
		.split(/[^a-z0-9@$]+/)
		.filter(Boolean)
		.map((tok) => (/[a-z]/.test(tok) ? tok.replace(/[013457@$]/g, (c) => LEET[c]) : tok))
		.map((tok) => tok.replace(/(.)\1+/g, '$1')); // saloooope -> salope
}

// "f d p" / "f.d.p" -> "fdp" : les suites de lettres isolées sont recollées
function mergeSingles(tokens) {
	const out = [];
	const runs = [];
	let run = '';
	const flush = () => {
		if (run.length > 1) runs.push(run);
		if (run) out.push(run);
		run = '';
	};
	for (const tok of tokens) {
		if (/^[a-z]$/.test(tok)) run += tok;
		else {
			flush();
			out.push(tok);
		}
	}
	flush();
	return { merged: out, runs };
}

function tokenMatches(textTok, entryTok) {
	if (!textTok.startsWith(entryTok)) return false;
	return SUFFIXES.includes(textTok.slice(entryTok.length));
}

function findInSequence(tokens, entry, allowed) {
	for (let i = 0; i + entry.length <= tokens.length; i++) {
		let ok = true;
		for (let j = 0; j < entry.length && ok; j++) {
			ok = !allowed.has(tokens[i + j]) && tokenMatches(tokens[i + j], entry[j]);
		}
		if (ok) return true;
	}
	return false;
}

function compileList(list) {
	return { forbidden: list.interdit.map((label) => ({ label, tokens: tokenize(label) })).filter((e) => e.tokens.length), allowed: new Set(list.autorise.flatMap(tokenize)) };
}

function detect(text, compiled) {
	const tokens = tokenize(text);
	const { merged, runs } = mergeSingles(tokens);
	const hits = [];
	for (const entry of compiled.forbidden) {
		const found =
			findInSequence(tokens, entry.tokens, compiled.allowed) ||
			findInSequence(merged, entry.tokens, compiled.allowed) ||
			(entry.tokens.length === 1 && runs.some((r) => r.length >= 3 && r.includes(entry.tokens[0])));
		if (found) hits.push(entry.label);
	}
	return hits;
}

// Liste rechargée automatiquement quand moderation.json change
let cache = { mtime: 0, compiled: compileList({ interdit: [], autorise: [] }) };
function getList() {
	try {
		const { mtimeMs } = fs.statSync(WORDS_FILE);
		if (mtimeMs !== cache.mtime) {
			const data = JSON.parse(fs.readFileSync(WORDS_FILE, 'utf8'));
			cache = { mtime: mtimeMs, compiled: compileList({ interdit: data.interdit || [], autorise: data.autorise || [] }) };
			console.log(`[moderation] liste chargée : ${cache.compiled.forbidden.length} mots/expressions interdits`);
		}
	} catch (err) {
		console.error(`[moderation] lecture de ${WORDS_FILE} impossible (ancienne liste gardée) :`, err.message);
	}
	return cache.compiled;
}

// ---------- mode test (sans Discord) ----------

const testIdx = process.argv.indexOf('--test');
if (testIdx !== -1) {
	const text = process.argv.slice(testIdx + 1).join(' ');
	const hits = detect(text, getList());
	console.log(hits.length ? `SIGNALÉ (${hits.join(', ')}) : ${text}` : `ok : ${text}`);
	process.exit(0);
}

// ---------- Discord ----------

function readEnvVar(name) {
	if (process.env[name]) return process.env[name].trim();
	try {
		const line = fs.readFileSync(HERMES_ENV_FILE, 'utf8').split(/\r?\n/).find((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
		if (line) return line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '');
	} catch {
		// fichier absent
	}
	return '';
}

const TOKEN = readEnvVar('DISCORD_BOT_TOKEN');
if (!TOKEN) {
	console.error(`[moderation] token du bot Hermes introuvable (DISCORD_BOT_TOKEN dans ${HERMES_ENV_FILE}).`);
	process.exit(1);
}
const pingSetting = (process.env.MOD_PING_USER_ID || '').trim();
const PING_USER_ID = pingSetting.toLowerCase() === 'off' ? '' : pingSetting || readEnvVar('DISCORD_ALLOWED_USERS').split(',')[0].trim();

const { Client, GatewayIntentBits, Partials, EmbedBuilder } = require('discord.js');

const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
	partials: [Partials.Message, Partials.Channel],
});

const reported = new Set(); // messages déjà signalés (évite les doublons si le message est modifié)

function excerpt(text) {
	const t = String(text).replace(/```/g, "'''");
	return t.length > 900 ? `${t.slice(0, 900)}…` : t;
}

async function check(message, edited) {
	if (!message.guild || message.guild.id !== GUILD_ID) return;
	if (!message.author || message.author.bot || message.webhookId) return;
	if (message.channelId === REPORT_CHANNEL_ID) return;
	if (reported.has(message.id)) return;

	const hits = detect(message.content, getList());
	if (!hits.length) return;

	reported.add(message.id);
	if (reported.size > 5000) reported.delete(reported.values().next().value);

	console.log(`[moderation] ${message.author.tag} dans #${message.channel?.name} : ${hits.join(', ')}`);
	const embed = new EmbedBuilder()
		.setColor(0xe02b2b)
		.setTitle(`🚨 Message interdit${edited ? ' (après modification)' : ''}`)
		.setURL(message.url)
		.setDescription(`[Aller au message](${message.url})`)
		.addFields(
			{ name: 'Auteur', value: `<@${message.author.id}> (${message.author.tag})`, inline: true },
			{ name: 'Salon', value: `<#${message.channelId}>`, inline: true },
			{ name: 'Mot(s) détecté(s)', value: hits.map((h) => `\`${h}\``).join(', ') },
			{ name: 'Message', value: `\`\`\`\n${excerpt(message.content)}\n\`\`\`` }
		)
		.setTimestamp(message.editedTimestamp || message.createdTimestamp);

	try {
		const channel = await client.channels.fetch(REPORT_CHANNEL_ID);
		await channel.send({
			content: PING_USER_ID ? `<@${PING_USER_ID}> signalement :` : 'Signalement :',
			embeds: [embed],
			allowedMentions: { users: PING_USER_ID ? [PING_USER_ID] : [] },
		});
	} catch (err) {
		console.error('[moderation] envoi du signalement impossible :', err.message);
	}
}

client.on('messageCreate', (message) => check(message, false).catch((err) => console.error('[moderation]', err)));
client.on('messageUpdate', async (_old, message) => {
	try {
		if (message.partial) message = await message.fetch();
		await check(message, true);
	} catch (err) {
		console.error('[moderation]', err.message);
	}
});

client.once('ready', () => {
	getList();
	console.log(`[moderation] connecté en tant que ${client.user.tag}, signalements -> salon ${REPORT_CHANNEL_ID}`);
});

process.on('unhandledRejection', (err) => console.error('[moderation] unhandledRejection :', err));
client.login(TOKEN).catch((err) => {
	console.error('[moderation] échec de connexion Discord :', err.message);
	process.exit(1);
});
