#!/usr/bin/env bash
# Installe la config "salon public" de Hermes à partir du dossier ~/ddev/Hermes envoyé par FileZilla.
# Usage (sur le VPS) : bash ~/ddev/Hermes/install.sh
# Une sauvegarde horodatée de chaque fichier modifié est faite avant toute écriture.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERMES_DIR="${HERMES_HOME:-$HOME/.hermes}"
PROFILE_DIR="$HERMES_DIR/profiles/public"
BUTLER_DIR="$SRC/../Butler"
STAMP="$(date +%Y%m%d-%H%M%S)"

echo "== Hermes : installation du salon public =="

# 1. Profil "public"
if [ ! -d "$PROFILE_DIR" ]; then
	echo "-> Création du profil public"
	hermes profile create public --clone
fi

# 2. Personnalité (régénérée depuis l'aide de Butler si possible)
if [ -f "$BUTLER_DIR/export-hermes.js" ] && command -v node >/dev/null 2>&1; then
	(cd "$BUTLER_DIR" && node export-hermes.js)
fi
[ -f "$PROFILE_DIR/SOUL.md" ] && cp "$PROFILE_DIR/SOUL.md" "$PROFILE_DIR/SOUL.md.bak-$STAMP"
cp "$SRC/SOUL.md" "$PROFILE_DIR/SOUL.md"
echo "-> SOUL.md installé dans $PROFILE_DIR"

# 3. Trouver un Python qui sait lire le YAML (celui de Hermes de préférence)
PY=""
candidates=()
if command -v hermes >/dev/null 2>&1; then
	shebang="$(head -1 "$(command -v hermes)" | sed 's/^#!//; s/\r$//')"
	case "$shebang" in *python*) candidates+=("${shebang%% *}") ;; esac
fi
candidates+=("$HERMES_DIR/hermes-agent/venv/bin/python" "$HOME/.local/share/uv/tools/hermes-agent/bin/python" python3)
for c in "${candidates[@]}"; do
	if command -v "$c" >/dev/null 2>&1 && "$c" -c "import yaml" >/dev/null 2>&1; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
	echo "ERREUR : aucun Python avec PyYAML trouvé. Essaie : sudo apt install python3-yaml" >&2
	exit 1
fi

# 3b. Serveurs MCP locaux (versions figées), installés hors de ~/ddev pour survivre aux envois FileZilla
MCP_DIR="$HERMES_DIR/mcp-servers"
STEAM_MCP_VERSION="0.18.0"
WIKIPEDIA_MCP_VERSION="2.0.1"
mkdir -p "$MCP_DIR"

# Steam : demande Node >= 22.18
node_ok=0
if command -v node >/dev/null 2>&1; then
	node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' && node_ok=1
fi
if [ "$node_ok" = 1 ]; then
	if [ ! -x "$MCP_DIR/steam/node_modules/.bin/steam-games-mcp" ] || ! grep -q "\"version\": \"$STEAM_MCP_VERSION\"" "$MCP_DIR/steam/node_modules/steam-games-mcp/package.json" 2>/dev/null; then
		echo "-> Installation du MCP Steam $STEAM_MCP_VERSION"
		npm install --prefix "$MCP_DIR/steam" --no-fund --no-audit --omit=dev "steam-games-mcp@$STEAM_MCP_VERSION" \
			|| echo "ATTENTION : installation du MCP Steam échouée." >&2
	fi
else
	echo "ATTENTION : MCP Steam ignoré, il faut Node 22.18 ou plus (actuel : $(node -v 2>/dev/null || echo absent))." >&2
fi

# Wikipédia : environnement Python dédié (uv si présent, sinon venv)
if [ ! -x "$MCP_DIR/wikipedia/bin/wikipedia-mcp" ] || ! "$MCP_DIR/wikipedia/bin/python" -c "import importlib.metadata as m,sys;sys.exit(m.version('wikipedia-mcp')!='$WIKIPEDIA_MCP_VERSION')" 2>/dev/null; then
	echo "-> Installation du MCP Wikipédia $WIKIPEDIA_MCP_VERSION"
	rm -rf "$MCP_DIR/wikipedia"
	# Python embarqué par Hermes (récent, avec venv) en priorité, sinon python3 du système s'il est >= 3.10
	PYBASE="$(ls -d "$HERMES_DIR"/tools/python-3*/bin/python3 2>/dev/null | sort -V | tail -1 || true)"
	if [ -z "$PYBASE" ] && command -v python3 >/dev/null 2>&1 && python3 -c 'import sys;sys.exit(sys.version_info<(3,10))'; then
		PYBASE="python3"
	fi
	if [ -n "$PYBASE" ] && "$PYBASE" -m venv "$MCP_DIR/wikipedia" 2>/dev/null; then
		echo "   (Python utilisé : $PYBASE)"
		"$MCP_DIR/wikipedia/bin/python" -m pip install -q "wikipedia-mcp==$WIKIPEDIA_MCP_VERSION" \
			|| echo "ATTENTION : installation du MCP Wikipédia échouée." >&2
	elif command -v uv >/dev/null 2>&1; then
		rm -rf "$MCP_DIR/wikipedia"
		uv venv -q "$MCP_DIR/wikipedia" && uv pip install -q --python "$MCP_DIR/wikipedia/bin/python" "wikipedia-mcp==$WIKIPEDIA_MCP_VERSION" \
			|| echo "ATTENTION : installation du MCP Wikipédia échouée." >&2
	elif python3 -m venv "$MCP_DIR/wikipedia" 2>/dev/null; then
		"$MCP_DIR/wikipedia/bin/pip" install -q "wikipedia-mcp==$WIKIPEDIA_MCP_VERSION" \
			|| echo "ATTENTION : installation du MCP Wikipédia échouée." >&2
	else
		echo "ATTENTION : MCP Wikipédia ignoré (ni uv ni python3-venv). Essaie : sudo apt install python3-venv" >&2
	fi
fi

# 4. Fusion des configs (ajoute sans supprimer ce qui existe)
for f in "$HERMES_DIR/config.yaml" "$HERMES_DIR/.env" "$PROFILE_DIR/config.yaml"; do
	[ -f "$f" ] && cp "$f" "$f.bak-$STAMP"
done

BUTLER_ABS="$(cd "$BUTLER_DIR" 2>/dev/null && pwd || echo "$BUTLER_DIR")"
"$PY" - "$SRC" "$HERMES_DIR" "$PROFILE_DIR" "$MCP_DIR" "$BUTLER_ABS" <<'PYEOF'
import os, sys, yaml

src, hermes_dir, profile_dir, mcp_dir, butler_dir = sys.argv[1:6]

def load_fragment(path):
    with open(path, encoding='utf-8') as fh:
        text = fh.read().replace('__MCP_DIR__', mcp_dir).replace('__BUTLER_DIR__', butler_dir).replace('__HERMES_DIR__', hermes_dir)
        data = yaml.safe_load(text) or {}
    # Un serveur MCP local dont le programme n'a pas pu être installé n'est pas ajouté
    servers = data.get('mcp_servers') or {}
    for name in list(servers):
        cmd = servers[name].get('command')
        script = next((a for a in servers[name].get('args') or [] if str(a).endswith('.js')), None)
        missing = [p for p in (cmd, script) if p and os.path.isabs(p) and not os.path.exists(p)]
        if missing:
            print(f'-> MCP {name} non ajouté (fichier absent : {missing[0]})')
            del servers[name]
    return data

def as_list(value):
    if isinstance(value, list):
        return [str(x) for x in value]
    if value is None:
        return []
    return [s.strip() for s in str(value).split(',') if s.strip()]

def merge(dst, add):
    for key, value in add.items():
        cur = dst.get(key)
        if isinstance(value, dict):
            if not isinstance(cur, dict):
                cur = dst[key] = {}
            merge(cur, value)
        elif isinstance(value, list) and key == 'profile_routes':
            names = {r.get('name') for r in value}
            dst[key] = [r for r in (cur or []) if r.get('name') not in names] + value
        elif isinstance(value, list):
            out = as_list(cur)
            out += [str(v) for v in value if str(v) not in out]
            dst[key] = out
        else:
            dst[key] = value

def merge_yaml(target, fragment):
    data = {}
    if os.path.exists(target):
        with open(target, encoding='utf-8') as fh:
            data = yaml.safe_load(fh) or {}
    merge(data, load_fragment(fragment))
    with open(target, 'w', encoding='utf-8') as fh:
        yaml.safe_dump(data, fh, sort_keys=False, allow_unicode=True)
    print('-> fusionné :', target)

LIST_VARS = {'DISCORD_ALLOWED_CHANNELS', 'DISCORD_FREE_RESPONSE_CHANNELS', 'DISCORD_NO_THREAD_CHANNELS', 'DISCORD_ALLOWED_ROLES'}

def merge_env(target, fragment):
    wanted = {}
    with open(fragment, encoding='utf-8') as fh:
        for line in fh:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                k, v = line.split('=', 1)
                wanted[k.strip()] = v.strip()
    lines = []
    if os.path.exists(target):
        with open(target, encoding='utf-8') as fh:
            lines = fh.read().splitlines()
    for i, line in enumerate(lines):
        k = line.split('=', 1)[0].strip()
        if k in wanted and not line.lstrip().startswith('#'):
            v = wanted.pop(k)
            if k in LIST_VARS:
                vals = as_list(line.split('=', 1)[1])
                vals += [x for x in as_list(v) if x not in vals]
                v = ','.join(vals)
            lines[i] = f'{k}={v}'
    if wanted:
        lines.append('')
        lines.append('# Salon public Hermes (ajouté par install.sh)')
        lines += [f'{k}={v}' for k, v in wanted.items()]
    with open(target, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(lines) + '\n')
    os.chmod(target, 0o600)
    print('-> fusionné :', target)

merge_yaml(os.path.join(hermes_dir, 'config.yaml'), os.path.join(src, 'config.default.yaml'))
merge_env(os.path.join(hermes_dir, '.env'), os.path.join(src, 'env.example'))
merge_yaml(os.path.join(profile_dir, 'config.yaml'), os.path.join(src, 'config.public.yaml'))
PYEOF

# 5. Le profil public ne doit avoir aucune clé de bot à lui (il passe par le bot principal)
if grep -q '^DISCORD_BOT_TOKEN=.\+' "$PROFILE_DIR/.env" 2>/dev/null; then
	echo "ATTENTION : $PROFILE_DIR/.env contient un DISCORD_BOT_TOKEN. Supprime cette ligne (même bot = conflit)." >&2
fi

echo
for srv in fanatical steam wikipedia butler_stats; do
	echo "-> Test du serveur MCP $srv (agent public)"
	hermes -p public mcp test "$srv" || echo "ATTENTION : le test MCP $srv a échoué (voir ci-dessus)." >&2
done
echo "-> Test du serveur MCP butler_stats (agent admin)"
hermes mcp test butler_stats || echo "ATTENTION : le test MCP butler_stats (admin) a échoué." >&2

echo
# 6. Modération : signalement des messages interdits (process pm2 séparé, même bot Hermes)
if [ -f "$BUTLER_ABS/hermes-moderation.js" ] && command -v pm2 >/dev/null 2>&1; then
	if [ ! -d "$BUTLER_ABS/node_modules/discord.js" ]; then
		echo "-> Installation des dépendances de Butler (discord.js)"
		(cd "$BUTLER_ABS" && npm install --no-fund --no-audit --omit=dev)
	fi
	if pm2 describe hermes-moderation >/dev/null 2>&1; then
		echo "-> Redémarrage de la modération (pm2 : hermes-moderation)"
		pm2 restart hermes-moderation
	else
		echo "-> Démarrage de la modération (pm2 : hermes-moderation)"
		pm2 start "$BUTLER_ABS/hermes-moderation.js" --name hermes-moderation
	fi
	pm2 save >/dev/null
else
	echo "ATTENTION : modération non lancée (hermes-moderation.js ou pm2 introuvable)." >&2
fi

echo
# 7. Exploitation de Butler : déploiement / état / logs / sauvegardes (skill admin + tâches sans IA)
if [ -f "$SRC/ops/install-ops.sh" ]; then
	bash "$SRC/ops/install-ops.sh" || echo "ATTENTION : installation de l'exploitation de Butler incomplète (voir ci-dessus)." >&2
fi

echo
echo "-> Redémarrage du gateway"
hermes gateway restart
hermes gateway status || true

echo
echo "Terminé. Sauvegardes : *.bak-$STAMP"
echo "Vérifie que l'agent public n'a aucun outil : hermes -p public tools"
