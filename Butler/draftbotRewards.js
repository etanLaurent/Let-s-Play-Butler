// Récompenses Draftbot (XP / niveaux) gagnées dans les jeux de Butler.
// Discord ne permet pas à un bot de lancer la commande slash d'un autre bot : Butler ne peut donc pas
// donner l'XP lui-même. À la place, il poste dans #hermes-interface la commande exacte à lancer par un admin.
//
// Variables d'environnement (facultatives) :
//   HERMES_ADMIN_CHANNEL_ID  salon où poster (défaut : #hermes-interface)
//   DRAFTBOT_NOTIFY_USER_ID  ID Discord de la personne à mentionner (ex. le fondateur), pour être notifié
'use strict';

const DEFAULT_ADMIN_CHANNEL_ID = '1579456457487687730'; // #hermes-interface

const NUMBER_WORDS = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10 };

function toNumber(raw) {
	const s = String(raw || '').toLowerCase().trim();
	if (/^\d+$/.test(s)) return Number(s);
	return NUMBER_WORDS[s] || 0;
}

// Extrait l'XP et les niveaux Draftbot d'un texte de récompense.
// Ex. « Vous obtenez 2000 points d'expérience Draftbot » -> { xp: 2000, levels: 0 }
//     « Jackpot 5000 € et 3 niveaux Draftbot 🏆 »       -> { xp: 0, levels: 3 }
function parseDraftbotReward(text) {
	const t = String(text || '');
	if (!/draftbot/i.test(t)) return null;
	const xpMatch = t.match(/(\d[\d\s.]*)\s*points?\s+d['’]exp[ée]rience\s+draftbot/i);
	const lvlMatch = t.match(/(\d+|un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix)\s+niveaux?\s+draftbot/i);
	const xp = xpMatch ? Number(xpMatch[1].replace(/[\s.]/g, '')) : 0;
	const levels = lvlMatch ? toNumber(lvlMatch[1]) : 0;
	return xp || levels ? { xp, levels } : null;
}

// Additionne les récompenses Draftbot d'une liste de textes
function sumDraftbotRewards(texts) {
	const total = { xp: 0, levels: 0, details: [] };
	for (const text of texts || []) {
		const r = parseDraftbotReward(text);
		if (!r) continue;
		total.xp += r.xp;
		total.levels += r.levels;
		total.details.push(String(text));
	}
	return total.xp || total.levels ? total : null;
}

async function resolveAdminChannel(guild) {
	const id = (process.env.HERMES_ADMIN_CHANNEL_ID || DEFAULT_ADMIN_CHANNEL_ID).trim();
	if (!guild || !id) return null;
	try {
		const ch = await guild.channels.fetch(id);
		return ch && ch.isTextBased && ch.isTextBased() ? ch : null;
	} catch {
		return null;
	}
}

// Poste la commande à lancer dans #hermes-interface. Ne lève jamais d'erreur (ne doit pas casser un jeu).
async function notifyDraftbotRewards({ guild, user, source, texts }) {
	const total = sumDraftbotRewards(texts);
	if (!total) return false;
	try {
		const channel = await resolveAdminChannel(guild);
		if (!channel) {
			console.error('Récompense Draftbot : salon #hermes-interface introuvable ou inaccessible (HERMES_ADMIN_CHANNEL_ID / permissions de Butler).');
			return false;
		}
		const member = await guild.members.fetch(user.id).catch(() => null);
		const name = (member && member.displayName) || user.globalName || user.username;
		const notifyId = (process.env.DRAFTBOT_NOTIFY_USER_ID || '').trim();

		const lines = [
			`## 🎁 Récompense Draftbot à donner`,
			`**Joueur :** ${user} (${name}) · ID \`${user.id}\``,
			`**Jeu :** ${source}`,
		];
		for (const d of total.details) lines.push(`> ${d}`);
		lines.push('');
		if (total.xp) {
			lines.push(`### +${total.xp} XP`);
			lines.push(`\`/adminxp ajouter membre\` → membre : **${name}**, expérience : **${total.xp}**`);
		}
		if (total.levels) {
			lines.push(`### +${total.levels} niveau${total.levels > 1 ? 'x' : ''}`);
			lines.push(`1. \`/niveau\` sur **${name}** pour voir son niveau actuel`);
			lines.push(`2. \`/adminxp définir\` → membre : **${name}**, niveau : **actuel + ${total.levels}**`);
		}
		lines.push('');
		lines.push(`-# Clique ✅ quand c'est fait.${notifyId ? ` <@${notifyId}>` : ''}`);

		const msg = await channel.send({
			content: lines.join('\n'),
			// Mentionne seulement l'admin à prévenir, jamais le joueur (il ne voit pas ce salon)
			allowedMentions: { users: notifyId ? [notifyId] : [], parse: [] },
		});
		await msg.react('✅').catch(() => {});
		return true;
	} catch (err) {
		console.error('Erreur notification récompense Draftbot:', err);
		return false;
	}
}

module.exports = { parseDraftbotReward, sumDraftbotRewards, notifyDraftbotRewards };
