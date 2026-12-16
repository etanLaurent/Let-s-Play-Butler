#!/usr/bin/env bash
# Chaîne de modèles 100 % GRATUITE, avec des fournisseurs indépendants (quotas séparés) :
#   Google Gemini (free tier) -> Groq (gpt-oss-120b) -> NVIDIA -> 1 seul modèle OpenRouter ":free"
# Usage (sur le VPS) : bash ~/ddev/Hermes/free-models.sh
#   Remplacer une clé mal collée : bash ~/ddev/Hermes/free-models.sh --reset GROQ_API_KEY
# - demande les clés (saisie masquée, rien ne s'affiche), Entrée = passer ce fournisseur
# - écrit les clés dans ~/.hermes/.env ET ~/.hermes/profiles/public/.env
# - remplace la liste fallback_providers des DEUX agents (admin et public), avec sauvegarde
# - le modèle PRINCIPAL des deux agents (Gemini) se choisit ensuite avec `hermes model` et `hermes -p public model`
set -euo pipefail

HERMES_DIR="${HERMES_HOME:-$HOME/.hermes}"
PUBLIC_DIR="$HERMES_DIR/profiles/public"
STAMP="$(date +%Y%m%d-%H%M%S)"
ENV_FILES=("$HERMES_DIR/.env" "$PUBLIC_DIR/.env")

# Modèles (vérifiés au moment de l'écriture ; si `fallback check --live` en refuse un, change-le ici)
GROQ_MODEL="${GROQ_MODEL:-openai/gpt-oss-120b}"   # llama-3.3-70b-versatile arrêté le 16/08/2026
NVIDIA_MODEL="${NVIDIA_MODEL:-meta/llama-3.3-70b-instruct}"

# --reset NOM : efface cette clé des deux .env pour pouvoir la ressaisir
if [ "${1:-}" = "--reset" ] && [ -n "${2:-}" ]; then
	for f in "${ENV_FILES[@]}"; do
		[ -f "$f" ] && cp "$f" "$f.bak-$STAMP" && sed -i "/^$2=/d" "$f"
	done
	echo "-> $2 effacée, ressaisis-la ci-dessous."
fi

has_key() { grep -q "^$1=." "$HERMES_DIR/.env" 2>/dev/null; }

ask_key() { # NOM  description  url
	local name="$1" label="$2" url="$3" key
	if has_key "$name"; then
		echo "-> $label : clé déjà présente"
	else
		echo
		echo "$label : clé gratuite sur $url"
		read -rsp "   Colle la clé (Entrée pour passer) : " key; echo
		[ -z "$key" ] && { echo "   (passé)"; return; }
		for f in "${ENV_FILES[@]}"; do
			[ -f "$f" ] && cp "$f" "$f.bak-$STAMP"
			printf '%s=%s\n' "$name" "$key" >> "$f"
			chmod 600 "$f"
		done
		echo "   -> enregistrée"
	fi
	# Le profil public doit aussi l'avoir
	if ! grep -q "^$name=." "$PUBLIC_DIR/.env" 2>/dev/null && has_key "$name"; then
		grep "^$name=" "$HERMES_DIR/.env" | tail -1 >> "$PUBLIC_DIR/.env"
	fi
}

echo "== Modèles gratuits pour Hermes =="
ask_key GEMINI_API_KEY "Google Gemini (AI Studio, sans carte bancaire)" "https://aistudio.google.com/apikey"
ask_key GROQ_API_KEY   "Groq"                                           "https://console.groq.com/keys"
ask_key NVIDIA_API_KEY "NVIDIA"                                         "https://build.nvidia.com (menu : API Keys)"

# Python capable de lire le YAML (celui de Hermes en priorité)
PY=""
for c in "$(ls -d "$HERMES_DIR"/tools/python-3*/bin/python3 2>/dev/null | sort -V | tail -1 || true)" python3; do
	[ -n "$c" ] && command -v "$c" >/dev/null 2>&1 && "$c" -c "import yaml" 2>/dev/null && { PY="$c"; break; }
done
[ -z "$PY" ] && { echo "ERREUR : pas de Python avec PyYAML." >&2; exit 1; }

for cfg in "$HERMES_DIR/config.yaml" "$PUBLIC_DIR/config.yaml"; do
	[ -f "$cfg" ] && cp "$cfg" "$cfg.bak-$STAMP"
done

"$PY" - "$HERMES_DIR" "$PUBLIC_DIR" "$GROQ_MODEL" "$NVIDIA_MODEL" <<'PYEOF'
import os, sys, yaml
hermes_dir, public_dir, groq_model, nvidia_model = sys.argv[1:5]

def keys(env):
    out = set()
    try:
        for line in open(env, encoding='utf-8'):
            if '=' in line and not line.lstrip().startswith('#') and line.split('=', 1)[1].strip():
                out.add(line.split('=', 1)[0].strip())
    except FileNotFoundError:
        pass
    return out

def chain(cfg_path, env_path, is_public):
    have = keys(env_path)
    cfg = {}
    if os.path.exists(cfg_path):
        cfg = yaml.safe_load(open(cfg_path, encoding='utf-8')) or {}
    old = cfg.get('fallback_providers') or []
    new = []
    # Gemini est le modèle principal des deux agents : les secours sont les autres fournisseurs gratuits.
    # 1) Nous, compte gratuit (`hermes auth upgrade`) : il faut un modèle « :free ».
    #    (nous/welcome ne sert qu'aux utilisateurs SANS compte.) solar-mini est confirmé gratuit avec un compte (autre choix : NOUS_MODEL=...).
    new.append({'provider': 'nous', 'model': os.environ.get('NOUS_MODEL', 'upstage/solar-mini-4-5:free')})
    if 'GROQ_API_KEY' in have:
        new.append({'provider': 'custom', 'model': groq_model,
                    'base_url': 'https://api.groq.com/openai/v1', 'key_env': 'GROQ_API_KEY'})
    if 'NVIDIA_API_KEY' in have:
        new.append({'provider': 'nvidia', 'model': nvidia_model})
    # Un seul OpenRouter gratuit, en dernier recours
    free = [e for e in old if isinstance(e, dict) and e.get('provider') == 'openrouter' and ':free' in str(e.get('model', ''))]
    if free:
        new.append(free[0])
    removed = [e for e in old if e not in new]
    cfg['fallback_providers'] = new
    with open(cfg_path, 'w', encoding='utf-8') as fh:
        yaml.safe_dump(cfg, fh, sort_keys=False, allow_unicode=True)
    name = 'public (#hermes)' if is_public else 'admin (#hermes-interface)'
    print(f'\n-> Secours de l\'agent {name} :')
    for i, e in enumerate(new, 1):
        print(f'   {i}. {e["provider"]} / {e["model"]}')
    for e in removed:
        print(f'   retiré : {e.get("provider")} / {e.get("model")}')

chain(os.path.join(hermes_dir, 'config.yaml'), os.path.join(hermes_dir, '.env'), False)
chain(os.path.join(public_dir, 'config.yaml'), os.path.join(public_dir, '.env'), True)
PYEOF

echo
echo "-> Vérification en direct des secours (une petite requête par modèle)"
hermes fallback check --live || echo "ATTENTION : un secours admin ne répond pas (voir ci-dessus)." >&2
hermes -p public fallback check --live || echo "ATTENTION : un secours public ne répond pas (voir ci-dessus)." >&2

echo
echo "Dernière étape, le modèle PRINCIPAL (gratuit) des deux agents :"
echo "   hermes model                -> Google Gemini -> un modèle « flash »   (#hermes-interface)"
echo "   hermes -p public model      -> Google Gemini -> un modèle « flash »   (#hermes)"
echo "puis : hermes gateway restart"
echo "Sauvegardes : *.bak-$STAMP"
