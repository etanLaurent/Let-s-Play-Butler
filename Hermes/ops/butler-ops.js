#!/usr/bin/env node
// Exploitation de Butler sur le VPS : état, logs, redémarrage, déploiement, sauvegardes, surveillance.
// Installé par install.sh dans ~/.hermes/scripts/ et appelé via butler-ops.sh (qui règle le PATH).
//
//   butler-ops.sh status                 état de Butler, du wallet et des sauvegardes
//   butler-ops.sh logs [N]               N dernières lignes des logs (défaut 30)
//   butler-ops.sh restart                redémarre Butler et vérifie qu'il se reconnecte
//   butler-ops.sh deploy                 applique les fichiers envoyés avec FileZilla (vérif, npm ci, register, restart)
//   butler-ops.sh rollback [--oui]       revient au code du dernier déploiement réussi
//   butler-ops.sh backup                 sauvegarde le dossier data/ (wallet) tout de suite
//   butler-ops.sh backups                liste les sauvegardes
//   butler-ops.sh restore <quand> [--oui] restaure data/ (quand = derniere | hier | AAAA-MM-JJ | nom du fichier)
//   butler-ops.sh pause [minutes]        suspend la surveillance (maintenance), 0 = reprendre
//   butler-ops.sh watch                  surveillance (tâche planifiée) : n'affiche rien si tout va bien
//   butler-ops.sh backup --cron          sauvegarde planifiée : n'affiche rien si tout va bien
//
// Option --post <ID salon> : envoie la sortie sur Discord avec le bot Hermes au lieu de l'afficher
// (secours si les tâches planifiées de Hermes ne sont pas disponibles).
//
// Ce script ne modifie jamais le contenu de wallet.json : il le copie, le vérifie, et ne le
// remplace que sur restore --oui (avec sauvegarde de l'état actuel juste avant).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const HOME = os.homedir();
const BUTLER_DIR = path.resolve(process.env.BUTLER_DIR || path.join(HOME, 'ddev', 'Butler'));
const DATA_DIR = path.join(BUTLER_DIR, 'data');
const WALLET = path.join(DATA_DIR, 'wallet.json');
const BACKUP_DIR = path.resolve(process.env.BUTLER_BACKUP_DIR || path.join(HOME, 'backups', 'butler'));
const CODE_DIR = path.join(BACKUP_DIR, 'code');
const STATE_FILE = path.join(HOME, '.butler-ops', 'state.json');
const HERMES_ENV = path.join(process.env.HERMES_HOME || path.join(HOME, '.hermes'), '.env');

const APP = 'butler';
const MOD_APP = 'hermes-moderation';
const KEEP_DAYS = 14; // sauvegardes de data/ gardées 14 jours (au moins les 3 dernières toujours)
const KEEP_CODE = 5; // instantanés de code gardés
const ALERT_REPEAT_MS = 6 * 3600e3; // une même erreur n'est re-signalée qu'après 6 h
const DAY_MS = 24 * 3600e3;

const DEPS_FILES = ['package.json', 'package-lock.json'];
const REGISTER_FILES = ['register-commands.js', 'helpTopics.js'];
const MOD_FILES = ['hermes-moderation.js'];

// ---------- utilitaires ----------

function run(cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 20 * 1024 * 1024, ...opts });
	return { code: r.error ? -1 : r.status, out: r.stdout || '', err: (r.stderr || '') + (r.error ? r.error.message : '') };
}
function sleep(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function paris(d = new Date()) {
	return d.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }); // "2026-12-16 14:30:05"
}
function fileStamp() {
	return paris().slice(0, 16).replace(' ', '_').replace(':', 'h'); // 2026-12-16_14h30
}
function ago(ms) {
	const m = Math.round((Date.now() - ms) / 60000);
	if (m < 1) return "à l'instant";
	if (m < 60) return `il y a ${m} min`;
	const h = Math.floor(m / 60);
	if (h < 48) return `il y a ${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
	return `il y a ${Math.floor(h / 24)} jours`;
}
function duration(ms) {
	const m = Math.floor(ms / 60000);
	const d = Math.floor(m / 1440);
	const h = Math.floor((m % 1440) / 60);
	return d ? `${d} j ${h} h` : h ? `${h} h ${m % 60} min` : `${m} min`;
}
function size(bytes) {
	return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} Mo` : `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}
function money(n) {
	return `${Math.round(n).toLocaleString('fr-FR')} €`;
}
function mask(s) {
	return String(s)
		.replace(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/g, '[token masqué]')
		.replace(/\b(token|key|secret|password|authorization)(\s*[=:]\s*)\S+/gi, '$1$2[masqué]');
}
function codeBlock(lines, max = 1700) {
	let t = mask(lines.join('\n')).replace(/```/g, "'''");
	if (t.length > max) t = `…${t.slice(-max)}`;
	return `\`\`\`\n${t || '(vide)'}\n\`\`\``;
}
function fileSize(f) {
	try {
		return fs.statSync(f).size;
	} catch {
		return 0;
	}
}
function readFrom(file, offset) {
	try {
		const total = fs.statSync(file).size;
		if (offset > total) offset = 0; // log vidé (pm2 flush)
		const start = Math.max(offset, total - 200000);
		const buf = Buffer.alloc(total - start);
		const fd = fs.openSync(file, 'r');
		fs.readSync(fd, buf, 0, buf.length, start);
		fs.closeSync(fd);
		return { text: buf.toString('utf8'), size: total };
	} catch {
		return { text: '', size: offset };
	}
}
function tail(file, n) {
	return readFrom(file, Math.max(0, fileSize(file) - 100000))
		.text.split(/\r?\n/)
		.filter((l) => l.trim())
		.slice(-n);
}
function hashFiles(files) {
	const h = crypto.createHash('sha256');
	for (const f of files) {
		h.update(`${f}\0`);
		try {
			h.update(fs.readFileSync(path.join(BUTLER_DIR, f)));
		} catch {
			h.update('absent');
		}
	}
	return h.digest('hex').slice(0, 16);
}
function loadState() {
	try {
		return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
	} catch {
		return {};
	}
}
function saveState(st) {
	fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true, mode: 0o700 });
	fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2));
}
function readHermesEnv(name) {
	if (process.env[name]) return process.env[name].trim();
	try {
		const line = fs.readFileSync(HERMES_ENV, 'utf8').split(/\r?\n/).find((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
		if (line) return line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '');
	} catch {
		// absent
	}
	return '';
}
function ownerMention() {
	const id = readHermesEnv('DISCORD_ALLOWED_USERS').split(',')[0].trim();
	return /^\d+$/.test(id) ? `<@${id}> ` : '';
}

// ---------- pm2 ----------

function pm2Info(name) {
	const r = run('pm2', ['jlist'], { timeout: 30000 });
	const line = r.out.split('\n').find((l) => /^\s*\[(\{|\])/.test(l));
	let list;
	try {
		list = JSON.parse(line);
	} catch {
		return null; // pm2 injoignable
	}
	const p = list.find((x) => x.name === name);
	if (!p) return { absent: true };
	const e = p.pm2_env || {};
	return {
		status: e.status,
		restarts: e.restart_time || 0,
		since: e.pm_uptime || 0,
		memory: (p.monit || {}).memory || 0,
		errLog: e.pm_err_log_path || '',
		outLog: e.pm_out_log_path || '',
		env: { ...e, ...(e.env || {}) },
	};
}

const TS_PREFIX = /^\d{4}-\d\d-\d\d[T ][\d:.]+(Z|[+-]\d\d:?\d\d)?:?\s?/;
// Lignes « titre » d'erreur : on ignore les piles (at ...) et le détail des objets (lignes indentées)
function errorHeadlines(text) {
	return text
		.split(/\r?\n/)
		.map((l) => l.replace(TS_PREFIX, ''))
		.filter((l) => l.trim() && !/^\s/.test(l) && !/^[\]\[{}(),;]/.test(l))
		.map((l) => l.trim());
}

// Redémarre (ou démarre) une appli pm2 et attend « Connecté en tant que » dans ses logs
function restartAndWait(action = 'restart') {
	const before = pm2Info(APP);
	if (!before) return { ok: false, detail: 'pm2 injoignable' };
	if (before.absent) return { ok: false, detail: "Butler n'existe pas dans pm2" };
	const outOff = fileSize(before.outLog);
	const errOff = fileSize(before.errLog);
	const r = run('pm2', [action, APP], { timeout: 60000 });
	if (r.code !== 0) return { ok: false, detail: mask(r.err || r.out).slice(-500) };
	let ready = false;
	for (let i = 0; i < 30 && !ready; i++) {
		sleep(1000);
		ready = before.outLog ? /Connecté en tant que/.test(readFrom(before.outLog, outOff).text) : i >= 8;
	}
	sleep(3000);
	const after = pm2Info(APP) || {};
	const errors = errorHeadlines(readFrom(before.errLog, errOff).text);
	setBaseline();
	return { ok: ready && after.status === 'online', ready, status: after.status, errors };
}

// Après un redémarrage volontaire : la surveillance repart de l'état actuel (pas de fausse alerte)
function setBaseline() {
	const st = loadState();
	const info = pm2Info(APP);
	if (info && !info.absent) {
		st.restarts = info.restarts;
		st.errFile = info.errLog;
		st.errOffset = fileSize(info.errLog);
	}
	saveState(st);
}

function restartReport(res) {
	const lines = [];
	if (res.ok) lines.push('✅ Butler est **en ligne** et connecté à Discord.');
	else if (res.detail) lines.push(`❌ Échec : ${res.detail}`);
	else if (res.status === 'online') lines.push("⚠️ Butler tourne mais ne s'est pas annoncé connecté à Discord dans les 30 s.");
	else lines.push(`❌ Butler n'a pas démarré (état pm2 : **${res.status || 'inconnu'}**).`);
	if (res.errors && res.errors.length) lines.push('Erreurs au démarrage :', codeBlock(res.errors.slice(-10), 900));
	return lines;
}

// ---------- wallet & sauvegardes ----------

function checkWallet(raw) {
	let data;
	try {
		data = JSON.parse(raw);
	} catch (e) {
		return { fatal: `wallet.json illisible (${e.message})` };
	}
	if (!data || typeof data.users !== 'object' || !data.users) return { fatal: 'wallet.json sans la structure { users: {...} }' };
	const ids = Object.keys(data.users);
	let total = 0;
	const warnings = [];
	for (const id of ids) {
		const b = data.users[id] && data.users[id].balance;
		if (typeof b !== 'number' || !Number.isFinite(b)) warnings.push(`compte ${id} : solde invalide (${JSON.stringify(b)})`);
		else if (b < 0) warnings.push(`compte ${id} : solde négatif (${b})`);
		else total += b;
	}
	if (warnings.length > 5) warnings.splice(5, warnings.length, `… et ${warnings.length - 5} autres`);
	return { users: ids.length, total, warnings };
}
function walletNow() {
	if (!fs.existsSync(WALLET)) return { fatal: `wallet.json absent (${WALLET})` };
	return checkWallet(fs.readFileSync(WALLET, 'utf8'));
}
function listBackups() {
	try {
		return fs
			.readdirSync(BACKUP_DIR)
			.filter((f) => /^data-\d{4}-\d\d-\d\d_\d\dh\d\d.*\.tar\.gz$/.test(f))
			.map((f) => ({ name: f, file: path.join(BACKUP_DIR, f), mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
			.sort((a, b) => b.mtime - a.mtime);
	} catch {
		return [];
	}
}
function extractBackup(file) {
	const tmp = fs.mkdtempSync(path.join(BACKUP_DIR, '.tmp-'));
	const r = run('tar', ['-xzf', file, '-C', tmp]);
	if (r.code !== 0) {
		fs.rmSync(tmp, { recursive: true, force: true });
		return { error: `archive illisible : ${r.err.trim()}` };
	}
	const w = path.join(tmp, 'data', 'wallet.json');
	return { tmp, wallet: fs.existsSync(w) ? checkWallet(fs.readFileSync(w, 'utf8')) : { fatal: 'pas de wallet.json dans la sauvegarde' } };
}

// Sauvegarde data/ ; renvoie { ok, lines (résumé), problems (à signaler) }.
// manual = lancée par l'admin : l'état actuel devient la nouvelle référence même s'il a beaucoup changé.
// Une sauvegarde douteuse (wallet illisible ou fortement rétréci) est marquée « -suspect » : elle est gardée,
// mais jamais choisie par « restore derniere / hier / date ».
function doBackup(label, manual = false) {
	const problems = [];
	if (!fs.existsSync(DATA_DIR)) return { ok: false, problems: [`dossier data/ introuvable (${DATA_DIR})`], lines: [] };
	fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
	const st = loadState();
	const w = walletNow();
	const prev = st.lastWallet;
	let suspect = false;
	if (w.fatal) {
		suspect = true;
		problems.push(`🚨 ${w.fatal}. Sauvegarde gardée mais marquée « suspect » : elle ne sera pas restaurée par défaut.`);
	} else {
		if (w.warnings.length) problems.push(`Soldes anormaux :\n- ${w.warnings.join('\n- ')}`);
		if (!manual && prev && prev.users >= 5 && w.users < prev.users * 0.8) {
			suspect = true;
			problems.push(`🚨 Le nombre de comptes est passé de **${prev.users}** à **${w.users}** depuis ${ago(prev.at)}. Wallet vidé ou abîmé ? Les bonnes sauvegardes sont gardées (\`backups\`). Si c'est voulu, lance \`backup\` à la main pour valider ce nouvel état.`);
		}
		if (!manual && prev && prev.total > 1000 && w.total < prev.total * 0.5)
			problems.push(`⚠️ La monnaie en circulation est passée de ${money(prev.total)} à ${money(w.total)} depuis ${ago(prev.at)}. À vérifier.`);
		if (!suspect) st.lastWallet = { users: w.users, total: w.total, at: Date.now() };
	}
	const name = `data-${fileStamp()}${label ? `-${label}` : ''}${suspect ? '-suspect' : ''}.tar.gz`;
	const r = run('tar', ['-czf', path.join(BACKUP_DIR, name), '-C', BUTLER_DIR, 'data']);
	if (r.code !== 0) return { ok: false, problems: [`la sauvegarde a échoué : ${r.err.trim()}`], lines: [] };
	st.lastBackup = { name, at: Date.now() };
	saveState(st);

	// Rotation : au-delà de 14 jours, sauf les 3 plus récentes et la dernière bonne sauvegarde
	const all = listBackups();
	const lastGood = all.find((b) => !/-suspect/.test(b.name));
	for (const b of all.slice(3)) if (b !== lastGood && Date.now() - b.mtime > KEEP_DAYS * DAY_MS) fs.rmSync(b.file, { force: true });

	const lines = [`💾 Sauvegarde \`${name}\` (${size(fileSize(path.join(BACKUP_DIR, name)))})`];
	if (!w.fatal) lines.push(`Wallet : **${w.users}** comptes, ${money(w.total)} en circulation.`);
	return { ok: !suspect, name, lines, problems };
}

// ---------- commandes ----------

function cmdStatus() {
	const lines = ['## 🤖 État de Butler'];
	const info = pm2Info(APP);
	if (!info) lines.push('❌ pm2 injoignable.');
	else if (info.absent) lines.push("❌ Butler n'existe pas dans pm2.");
	else {
		const icon = info.status === 'online' ? '🟢' : '🔴';
		lines.push(`${icon} **${info.status}**${info.status === 'online' ? ` depuis ${duration(Date.now() - info.since)}` : ''} · ${info.restarts} redémarrage(s) au total · ${size(info.memory)} de RAM`);
	}
	const mod = pm2Info(MOD_APP);
	if (mod && !mod.absent) lines.push(`${mod.status === 'online' ? '🟢' : '🔴'} Modération Hermes : **${mod.status}**`);

	const w = walletNow();
	lines.push('', '### 💰 Wallet');
	if (w.fatal) lines.push(`🚨 ${w.fatal}`);
	else {
		lines.push(`${w.users} comptes · ${money(w.total)} en circulation`);
		if (w.warnings.length) lines.push(`⚠️ ${w.warnings.join(' ; ')}`);
	}

	const backups = listBackups();
	lines.push('', '### 💾 Sauvegardes');
	if (!backups.length) lines.push('⚠️ Aucune sauvegarde pour le moment.');
	else lines.push(`Dernière : \`${backups[0].name}\` (${ago(backups[0].mtime)}) · ${backups.length} au total, gardées ${KEEP_DAYS} jours`);

	const st = loadState();
	if (st.lastDeploy) lines.push('', `### 🚀 Dernier déploiement\n${st.lastDeploy.ok ? '✅ réussi' : '❌ échoué'} ${ago(st.lastDeploy.at)}`);
	if (st.pauseUntil > Date.now()) lines.push('', `⏸️ Surveillance en pause encore ${duration(st.pauseUntil - Date.now())}.`);

	const df = run('df', ['-P', HOME]).out.split('\n')[1];
	if (df) {
		const parts = df.trim().split(/\s+/);
		lines.push('', `💽 Disque : ${parts[4]} utilisé (${size(Number(parts[3]) * 1024)} libres)`);
	}
	return lines.join('\n');
}

function cmdLogs(n) {
	const info = pm2Info(APP);
	if (!info || info.absent) return '❌ Butler introuvable dans pm2.';
	n = Math.min(Math.max(Number(n) || 30, 5), 100);
	return [`## 📜 Logs de Butler (${n} dernières lignes)`, '**Sortie normale**', codeBlock(tail(info.outLog, n), 800), '**Erreurs**', codeBlock(tail(info.errLog, n), 800)].join('\n');
}

function cmdRestart() {
	return ['## 🔄 Redémarrage de Butler', ...restartReport(restartAndWait())].join('\n');
}

function cmdDeploy() {
	const st = loadState();
	st.hashes = st.hashes || {};
	const lines = ['## 🚀 Déploiement de Butler'];
	const fail = (msg) => {
		lines.push(msg);
		st.lastDeploy = { ok: false, at: Date.now() };
		saveState({ ...loadState(), lastDeploy: st.lastDeploy });
		return lines.join('\n');
	};

	// 1. Vérification de la syntaxe de tous les fichiers .js (avant de toucher à quoi que ce soit)
	const jsFiles = fs.readdirSync(BUTLER_DIR).filter((f) => f.endsWith('.js'));
	const bad = [];
	for (const f of jsFiles) {
		const r = run(process.execPath, ['--check', path.join(BUTLER_DIR, f)]);
		if (r.code !== 0) bad.push(`${f} :\n${r.err.trim().split('\n').slice(0, 6).join('\n')}`);
	}
	if (bad.length) return fail(`❌ Erreur de syntaxe, **rien n'a été redémarré** (l'ancienne version tourne toujours) :\n${codeBlock(bad, 1500)}`);
	lines.push(`✅ Syntaxe OK (${jsFiles.length} fichiers)`);

	// 2. Sauvegarde des données
	const b = doBackup('avant-deploiement');
	lines.push(b.lines[0] || '⚠️ sauvegarde impossible');
	if (b.problems.length) lines.push(...b.problems);

	// 3. Dépendances
	const firstTime = !st.hashes.deps;
	const deps = hashFiles(DEPS_FILES);
	const noModules = !fs.existsSync(path.join(BUTLER_DIR, 'node_modules', 'discord.js'));
	if (noModules || (!firstTime && deps !== st.hashes.deps)) {
		const hasLock = fs.existsSync(path.join(BUTLER_DIR, 'package-lock.json'));
		const r = run('npm', hasLock ? ['ci', '--no-fund', '--no-audit'] : ['install', '--no-fund', '--no-audit'], { cwd: BUTLER_DIR, timeout: 600000 });
		if (r.code !== 0) return fail(`❌ \`npm ${hasLock ? 'ci' : 'install'}\` a échoué, Butler n'a pas été redémarré :\n${codeBlock(r.err.trim().split('\n').slice(-12), 1200)}`);
		lines.push(`📦 Dépendances réinstallées (\`npm ${hasLock ? 'ci' : 'install'}\`)`);
	} else lines.push('📦 Dépendances inchangées');
	st.hashes.deps = deps;

	// 4. Commandes slash
	const reg = hashFiles(REGISTER_FILES);
	const info = pm2Info(APP) || {};
	if (firstTime) lines.push('📝 Premier déploiement avec ce script : état de référence enregistré (commandes slash non renvoyées).');
	else if (reg !== st.hashes.register) {
		const env = { ...process.env };
		for (const k of ['DISCORD_GUILD_ID', 'DISCORD_CLIENT_ID', 'DISCORD_TOKEN']) if (!env[k] && info.env && info.env[k]) env[k] = String(info.env[k]);
		const r = run('npm', ['run', 'register'], { cwd: BUTLER_DIR, env, timeout: 120000 });
		if (r.code === 0) lines.push('📝 Commandes slash réenregistrées (`npm run register`)');
		else lines.push(`⚠️ \`npm run register\` a échoué (je réessaierai au prochain déploiement) :\n${codeBlock((r.err || r.out).trim().split('\n').slice(-8), 800)}`);
		if (r.code === 0) st.hashes.register = reg;
	} else lines.push('📝 Commandes slash inchangées');
	if (firstTime) st.hashes.register = reg;
	saveState({ ...loadState(), hashes: st.hashes });

	// 5. Redémarrage
	const res = restartAndWait();
	lines.push(...restartReport(res));

	// 6. Modération (même dossier) : redémarrée seulement si son code a changé
	const modHash = hashFiles(MOD_FILES);
	const mod = pm2Info(MOD_APP);
	if (mod && !mod.absent && st.hashes.mod && modHash !== st.hashes.mod) {
		run('pm2', ['restart', MOD_APP]);
		lines.push('🛡️ Modération Hermes redémarrée (code modifié)');
	}
	st.hashes.mod = modHash;

	const now = loadState();
	now.hashes = st.hashes;
	now.lastDeploy = { ok: res.ok, at: Date.now() };
	if (res.ok) {
		// 7. Instantané du code qui marche, pour pouvoir y revenir (rollback)
		fs.mkdirSync(CODE_DIR, { recursive: true, mode: 0o700 });
		const snap = path.join(CODE_DIR, `butler-${fileStamp()}.tar.gz`);
		run('tar', ['-czf', snap, '-C', BUTLER_DIR, '--exclude=./node_modules', '--exclude=./data', '.']);
		const snaps = fs.readdirSync(CODE_DIR).filter((f) => f.endsWith('.tar.gz')).sort().reverse();
		for (const f of snaps.slice(KEEP_CODE)) fs.rmSync(path.join(CODE_DIR, f), { force: true });
		now.goodCode = snap;
		lines.push('', '✅ **Déploiement terminé.**');
	} else {
		lines.push('', now.goodCode ? `❌ **Déploiement raté.** Pour revenir à la version d'avant : \`rollback\` (demande confirmation).` : '❌ **Déploiement raté.** Pas encore de version de secours (elle est créée au premier déploiement réussi).');
	}
	saveState(now);
	return lines.join('\n');
}

function cmdRollback(confirmed) {
	const st = loadState();
	if (!st.goodCode || !fs.existsSync(st.goodCode)) return '❌ Aucune version de secours : elle est créée à chaque déploiement réussi avec `deploy`.';
	// Si le dernier déploiement a réussi, la version de secours est la précédente
	let target = st.goodCode;
	if (st.lastDeploy && st.lastDeploy.ok) {
		const snaps = fs.readdirSync(CODE_DIR).filter((f) => f.endsWith('.tar.gz')).sort().reverse();
		if (snaps.length < 2) return "ℹ️ Le dernier déploiement a réussi et il n'y a pas de version plus ancienne enregistrée.";
		target = path.join(CODE_DIR, snaps[1]);
	}
	const when = path.basename(target).replace(/^butler-|\.tar\.gz$/g, '').replace('_', ' à ');
	if (!confirmed)
		return `## ⏪ Retour arrière (non effectué)\nJe remettrais le code de Butler tel qu'il était au déploiement du **${when}** (le wallet n'est pas touché), puis je redémarrerais Butler.\nPour confirmer : \`rollback --oui\``;

	const depsBefore = hashFiles(DEPS_FILES);
	const r = run('tar', ['-xzf', target, '-C', BUTLER_DIR]);
	if (r.code !== 0) return `❌ Extraction impossible : ${r.err.trim()}`;
	const lines = [`## ⏪ Retour au code du ${when}`];
	if (hashFiles(DEPS_FILES) !== depsBefore) {
		const n = run('npm', ['ci', '--no-fund', '--no-audit'], { cwd: BUTLER_DIR, timeout: 600000 });
		lines.push(n.code === 0 ? '📦 Dépendances réinstallées' : `⚠️ npm ci a échoué :\n${codeBlock(n.err.trim().split('\n').slice(-8), 800)}`);
	}
	lines.push(...restartReport(restartAndWait()));
	const now = loadState();
	now.hashes = { ...(now.hashes || {}), deps: hashFiles(DEPS_FILES) };
	saveState(now);
	return lines.join('\n');
}

function cmdBackup(cron) {
	const res = doBackup('', !cron);
	if (cron) return res.problems.length || !res.ok ? [`## ⚠️ ${ownerMention()}Sauvegarde de Butler`, ...res.lines, ...res.problems].join('\n') : '';
	return ['## 💾 Sauvegarde de Butler', ...res.lines, ...res.problems].join('\n');
}

function cmdBackups() {
	const all = listBackups();
	if (!all.length) return 'Aucune sauvegarde pour le moment.';
	return ['## 💾 Sauvegardes (la plus récente en premier)', ...all.slice(0, 20).map((b) => `- \`${b.name}\` · ${size(fileSize(b.file))} · ${ago(b.mtime)}`), all.length > 20 ? `… et ${all.length - 20} plus anciennes` : '', `Dossier : \`${BACKUP_DIR}\``].filter(Boolean).join('\n');
}

function pickBackup(when) {
	const w = (when || '').trim().toLowerCase();
	const exact = listBackups().find((b) => b.name === w || b.name === `${w}.tar.gz`);
	if (exact) return exact;
	const all = listBackups().filter((b) => !/-avant-restauration|-suspect/.test(b.name));
	if (!all.length) return null;
	if (!w || w === 'derniere' || w === 'dernière') return all[0];
	if (w === 'hier') {
		const y = paris(new Date(Date.now() - DAY_MS)).slice(0, 10);
		return all.find((b) => b.name.startsWith(`data-${y}`)) || null;
	}
	if (/^\d{4}-\d\d-\d\d$/.test(w)) return all.find((b) => b.name.startsWith(`data-${w}`)) || null;
	return null;
}

function cmdRestore(when, confirmed) {
	const b = pickBackup(when);
	if (!b) return `❌ Aucune sauvegarde ne correspond à « ${when || 'derniere'} ». Liste : \`backups\``;
	const ex = extractBackup(b.file);
	if (ex.error) return `❌ ${ex.error}`;
	const cleanup = () => fs.rmSync(ex.tmp, { recursive: true, force: true });
	if (ex.wallet.fatal) {
		cleanup();
		return `❌ Cette sauvegarde est inutilisable : ${ex.wallet.fatal}. Choisis-en une autre (\`backups\`).`;
	}
	const cur = walletNow();
	const curTxt = cur.fatal ? cur.fatal : `${cur.users} comptes, ${money(cur.total)}`;
	if (!confirmed) {
		cleanup();
		return [
			'## ♻️ Restauration (non effectuée)',
			`Sauvegarde : \`${b.name}\` (${ago(b.mtime)}) → **${ex.wallet.users} comptes, ${money(ex.wallet.total)}**`,
			`Actuellement : ${curTxt}`,
			"Tout ce qui a été gagné ou dépensé depuis cette sauvegarde sera **perdu**. L'état actuel est sauvegardé juste avant, Butler est arrêté pendant l'opération.",
			`Pour confirmer : \`restore ${b.name} --oui\``,
		].join('\n');
	}

	const lines = ['## ♻️ Restauration du wallet'];
	const st = loadState();
	st.pauseUntil = Date.now() + 10 * 60000;
	saveState(st);
	const safety = doBackup('avant-restauration');
	lines.push(`${safety.lines[0] || '⚠️ sauvegarde de sécurité impossible'} (état d'avant, au cas où)`);
	run('pm2', ['stop', APP]);
	const old = path.join(BACKUP_DIR, `.remplace-${Date.now()}`);
	try {
		fs.renameSync(DATA_DIR, old);
		fs.renameSync(path.join(ex.tmp, 'data'), DATA_DIR);
	} catch {
		fs.cpSync(path.join(ex.tmp, 'data'), DATA_DIR, { recursive: true, force: true });
	}
	fs.rmSync(old, { recursive: true, force: true });
	cleanup();
	lines.push(`✅ \`${b.name}\` restaurée : ${ex.wallet.users} comptes, ${money(ex.wallet.total)}`);
	lines.push(...restartReport(restartAndWait('start')));
	const now = loadState();
	now.pauseUntil = 0;
	now.lastWallet = { users: ex.wallet.users, total: ex.wallet.total, at: Date.now() };
	saveState(now);
	return lines.join('\n');
}

function cmdPause(minutes) {
	const st = loadState();
	const m = Math.max(0, Number(minutes === undefined ? 30 : minutes) || 0);
	st.pauseUntil = m ? Date.now() + m * 60000 : 0;
	saveState(st);
	return m ? `⏸️ Surveillance de Butler en pause pendant ${m} min (pas d'alerte ni de redémarrage auto).` : '▶️ Surveillance de Butler réactivée.';
}

// Surveillance : ne renvoie rien si tout va bien (aucun message posté)
function cmdWatch() {
	const st = loadState();
	if (st.pauseUntil > Date.now()) return '';
	st.alerted = st.alerted || {};
	const alerts = [];
	const once = (key, everyMs, msg) => {
		if (Date.now() - (st.alerted[key] || 0) >= everyMs) {
			st.alerted[key] = Date.now();
			alerts.push(msg);
		}
	};

	const info = pm2Info(APP);
	if (!info) once('pm2', 3600e3, '❌ pm2 ne répond pas : impossible de vérifier Butler.');
	else if (info.absent) once('absent', 3600e3, "❌ Butler n'existe plus dans pm2 (`pm2 list`).");
	else {
		if (info.status !== 'online' && info.status !== 'launching') {
			saveState(st);
			const res = restartAndWait('restart');
			Object.assign(st, loadState(), { alerted: st.alerted });
			const details = res.errors && res.errors.length ? `\n${codeBlock(res.errors.slice(-8), 800)}` : '';
			if (res.ok) alerts.push(`🔴 Butler était **${info.status}**. Redémarrage automatique : ✅ réussi, il est de nouveau en ligne.${details}`);
			else once('downfail', 30 * 60000, `🔴 Butler est **${info.status}** et le redémarrage automatique a échoué (état : ${res.status || 'inconnu'}). Je réessaie toutes les 5 min.${details}`);
		} else if (typeof st.restarts === 'number' && info.restarts > st.restarts) {
			const n = info.restarts - st.restarts;
			alerts.push(n >= 3 ? `🔁 Butler **plante en boucle** : ${n} redémarrages automatiques en quelques minutes.` : `💥 Butler a planté et pm2 l'a relancé tout seul (${n} fois).`);
		}
		const now = pm2Info(APP) || info;
		st.restarts = now.restarts;

		// Nouvelles erreurs dans le log
		if (st.errFile !== info.errLog || typeof st.errOffset !== 'number') {
			st.errFile = info.errLog;
			st.errOffset = fileSize(info.errLog); // première fois : on ne remonte pas l'historique
		} else {
			const { text, size: newSize } = readFrom(info.errLog, st.errOffset);
			st.errOffset = newSize;
			const groups = new Map();
			for (const l of errorHeadlines(text)) {
				const sig = l.replace(/\d{5,}/g, '#').replace(/\d+/g, 'N').slice(0, 120);
				const g = groups.get(sig) || { line: l, count: 0 };
				g.count++;
				groups.set(sig, g);
			}
			const fresh = [];
			for (const [sig, g] of groups) {
				if (Date.now() - (st.alerted[`err:${sig}`] || 0) < ALERT_REPEAT_MS) continue;
				st.alerted[`err:${sig}`] = Date.now();
				fresh.push(`${g.count > 1 ? `(×${g.count}) ` : ''}${g.line.slice(0, 300)}`);
			}
			if (fresh.length) alerts.push(`⚠️ Nouvelle(s) erreur(s) dans les logs de Butler :\n${codeBlock(fresh.slice(0, 6), 1200)}${fresh.length > 6 ? `\n… et ${fresh.length - 6} autres types` : ''}`);
		}
	}

	// Modération Hermes
	const mod = pm2Info(MOD_APP);
	if (mod && !mod.absent && mod.status !== 'online') {
		run('pm2', ['restart', MOD_APP]);
		once('mod', 3600e3, `🛡️ La modération Hermes était **${mod.status}**, je l'ai relancée.`);
	}

	// Sauvegarde trop vieille (tâche de sauvegarde arrêtée ?)
	const last = listBackups()[0];
	if (!last) once('nobackup', DAY_MS, "💾 Aucune sauvegarde du wallet n'existe encore.");
	else if (Date.now() - last.mtime > 36 * 3600e3) once('oldbackup', DAY_MS, `💾 La dernière sauvegarde du wallet date de ${ago(last.mtime)} : la sauvegarde quotidienne ne tourne plus ?`);

	// Disque presque plein
	const df = run('df', ['-P', HOME]).out.split('\n')[1];
	const used = df ? parseInt(df.trim().split(/\s+/)[4], 10) : 0;
	if (used >= 90) once('disk', DAY_MS, `💽 Disque plein à **${used} %**. Piste : \`pm2 flush\` pour vider les logs.`);

	// Prune des anciennes signatures d'erreurs
	for (const k of Object.keys(st.alerted)) if (Date.now() - st.alerted[k] > 7 * DAY_MS) delete st.alerted[k];
	saveState(st);
	return alerts.length ? [`## ⚠️ ${ownerMention()}Surveillance de Butler`, ...alerts].join('\n') : '';
}

function help() {
	return [
		'## 🛠️ Exploitation de Butler',
		'`status` état · `logs [N]` logs · `restart` redémarrer · `deploy` appliquer les fichiers envoyés',
		'`rollback [--oui]` revenir au dernier code qui marchait · `backup` sauvegarder · `backups` liste',
		'`restore <derniere|hier|AAAA-MM-JJ|fichier> [--oui]` restaurer le wallet · `pause [min]` suspendre la surveillance',
	].join('\n');
}

// ---------- envoi Discord (secours, sans passer par Hermes) ----------

async function postToDiscord(channelId, text) {
	const token = readHermesEnv('DISCORD_BOT_TOKEN');
	if (!token) throw new Error(`DISCORD_BOT_TOKEN introuvable dans ${HERMES_ENV}`);
	const chunks = [];
	let rest = text;
	while (rest.length) {
		let cut = rest.length > 1900 ? rest.lastIndexOf('\n', 1900) : rest.length;
		if (cut < 500) cut = Math.min(1900, rest.length);
		chunks.push(rest.slice(0, cut));
		rest = rest.slice(cut).replace(/^\n/, '');
	}
	for (const content of chunks) {
		const res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
			method: 'POST',
			headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ content, allowed_mentions: { parse: ['users'] } }),
		});
		if (!res.ok) throw new Error(`Discord ${res.status} : ${(await res.text()).slice(0, 200)}`);
	}
}

// ---------- main ----------

async function main() {
	const args = process.argv.slice(2);
	const postIdx = args.indexOf('--post');
	const postTo = postIdx !== -1 ? args.splice(postIdx, 2)[1] : '';
	const confirmed = args.includes('--oui');
	const rest = args.filter((a) => a !== '--oui');
	const [cmd, arg] = rest;

	if (!fs.existsSync(BUTLER_DIR)) {
		console.log(`❌ Dossier de Butler introuvable : ${BUTLER_DIR}`);
		process.exit(1);
	}

	let out;
	switch ((cmd || '').toLowerCase()) {
		case 'status':
		case 'etat':
			out = cmdStatus();
			break;
		case 'logs':
			out = cmdLogs(arg);
			break;
		case 'restart':
			out = cmdRestart();
			break;
		case 'deploy':
			out = cmdDeploy();
			break;
		case 'rollback':
			out = cmdRollback(confirmed);
			break;
		case 'backup':
			out = cmdBackup(arg === '--cron');
			break;
		case 'backups':
			out = cmdBackups();
			break;
		case 'restore':
			out = cmdRestore(arg, confirmed);
			break;
		case 'pause':
			out = cmdPause(arg);
			break;
		case 'watch':
			out = cmdWatch();
			break;
		default:
			out = help();
	}

	if (!out) return;
	if (postTo) await postToDiscord(postTo, out);
	else console.log(out);
}

main().catch((err) => {
	console.log(`❌ Erreur du script butler-ops : ${mask(err && err.stack ? err.stack : err)}`);
	process.exit(1);
});
