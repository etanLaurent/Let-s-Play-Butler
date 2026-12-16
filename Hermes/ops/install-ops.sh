#!/usr/bin/env bash
# Installe l'exploitation de Butler par Hermes (appelé par install.sh, peut aussi être lancé seul) :
#   - ~/.hermes/scripts/butler-ops.sh (+ .js)  : déployer, état, logs, redémarrer, sauvegarder, restaurer
#   - ~/.hermes/skills/butler-ops/SKILL.md      : l'agent admin (#hermes-interface) sait s'en servir
#   - 2 tâches planifiées SANS IA (aucun quota LLM) qui postent dans #hermes-interface :
#       « Surveillance Butler » toutes les 5 min (ne poste que s'il y a un problème)
#       « Sauvegarde Butler » chaque nuit à 4 h, heure de Paris (ne poste que s'il y a un problème)
# Usage : bash ~/ddev/Hermes/ops/install-ops.sh
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERMES_DIR="${HERMES_HOME:-$HOME/.hermes}"
SCRIPTS_DIR="$HERMES_DIR/scripts"
SKILL_DIR="$HERMES_DIR/skills/butler-ops"   # agent par défaut uniquement (pas le profil public)
BUTLER_DIR="$(cd "$SRC/../../Butler" 2>/dev/null && pwd || echo "$HOME/ddev/Butler")"
ADMIN_CHANNEL="${ADMIN_CHANNEL:-1579456457487687730}"   # #hermes-interface
WATCH_SCHEDULE="${WATCH_SCHEDULE:-*/5 * * * *}"
BACKUP_SCHEDULE="${BACKUP_SCHEDULE:-0 3 * * *}"          # VPS en UTC : 3 h = 4 h à Paris (hiver)

echo "== Butler : exploitation par Hermes =="

# 1. Chemins absolus de node et pm2 (les tâches planifiées n'ont pas forcément le même PATH que ton SSH)
NODE_BIN="$(command -v node || true)"
PM2_BIN="$(command -v pm2 || true)"
if [ -z "$PM2_BIN" ]; then PM2_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin/pm2 2>/dev/null | sort -V | tail -1 || true)"; fi
if [ -z "$NODE_BIN" ] || [ -z "$PM2_BIN" ]; then
	echo "ERREUR : node ou pm2 introuvable (node='$NODE_BIN', pm2='$PM2_BIN')." >&2
	exit 1
fi
PATH_EXTRA="$(dirname "$NODE_BIN"):$(dirname "$PM2_BIN")"
echo "-> node : $NODE_BIN · pm2 : $PM2_BIN · Butler : $BUTLER_DIR"

# 2. Scripts
mkdir -p "$SCRIPTS_DIR"
cp "$SRC/butler-ops.js" "$SCRIPTS_DIR/butler-ops.js"
cat > "$SCRIPTS_DIR/butler-ops.sh" <<EOF
#!/usr/bin/env bash
# Généré par install-ops.sh : ne pas modifier (relancer install.sh à la place).
export PATH="$PATH_EXTRA:/usr/local/bin:/usr/bin:/bin:\$PATH"
export BUTLER_DIR="\${BUTLER_DIR:-$BUTLER_DIR}"
exec node "$SCRIPTS_DIR/butler-ops.js" "\$@"
EOF
cat > "$SCRIPTS_DIR/butler-watch.sh" <<EOF
#!/usr/bin/env bash
exec bash "$SCRIPTS_DIR/butler-ops.sh" watch "\$@"
EOF
cat > "$SCRIPTS_DIR/butler-backup.sh" <<EOF
#!/usr/bin/env bash
exec bash "$SCRIPTS_DIR/butler-ops.sh" backup --cron "\$@"
EOF
chmod 700 "$SCRIPTS_DIR"/butler-ops.sh "$SCRIPTS_DIR"/butler-watch.sh "$SCRIPTS_DIR"/butler-backup.sh
echo "-> scripts installés dans $SCRIPTS_DIR"

# 3. Skill de l'agent admin
mkdir -p "$SKILL_DIR"
cp "$SRC/SKILL.md" "$SKILL_DIR/SKILL.md"
echo "-> skill installé : $SKILL_DIR/SKILL.md"

# 4. Première sauvegarde + point de départ de la surveillance (sans alerte sur l'historique)
bash "$SCRIPTS_DIR/butler-ops.sh" backup
bash "$SCRIPTS_DIR/butler-ops.sh" watch >/dev/null || true

# 5. Tâches planifiées Hermes sans IA (repli sur la crontab du VPS si Hermes refuse)
crontab_remove() {
	if command -v crontab >/dev/null 2>&1; then
		(crontab -l 2>/dev/null | grep -v '# butler-ops' || true) | crontab -
	fi
}
crontab_add() { # $1 = planning, $2 = script
	mkdir -p "$HOME/.butler-ops"
	(crontab -l 2>/dev/null || true; echo "$1 bash $SCRIPTS_DIR/$2 --post $ADMIN_CHANNEL >> $HOME/.butler-ops/cron.log 2>&1 # butler-ops") | crontab -
}

fallback=0
existing="$(hermes cron list 2>/dev/null || true)"
ensure_cron() { # $1 = nom, $2 = planning, $3 = script
	if grep -qF "$1" <<<"$existing"; then
		echo "-> tâche « $1 » déjà présente"
	elif hermes cron create "$2" --no-agent --script "$3" --deliver "discord:$ADMIN_CHANNEL" --name "$1"; then
		echo "-> tâche « $1 » créée ($2)"
	else
		echo "ATTENTION : Hermes n'a pas pu créer « $1 » : repli sur la crontab du VPS." >&2
		fallback=1
	fi
}
ensure_cron "Surveillance Butler" "$WATCH_SCHEDULE" butler-watch.sh
ensure_cron "Sauvegarde Butler" "$BACKUP_SCHEDULE" butler-backup.sh

crontab_remove
if [ "$fallback" = 1 ]; then
	if command -v crontab >/dev/null 2>&1; then
		crontab_add "$WATCH_SCHEDULE" butler-watch.sh
		crontab_add "$BACKUP_SCHEDULE" butler-backup.sh
		echo "-> crontab du VPS : surveillance + sauvegarde (messages envoyés directement par le bot Hermes)"
	else
		echo "ERREUR : ni tâche Hermes ni crontab disponibles, la surveillance automatique n'est PAS active." >&2
	fi
fi

echo
echo "Exploitation de Butler installée. Essai : bash $SCRIPTS_DIR/butler-ops.sh status"
