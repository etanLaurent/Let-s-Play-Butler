#!/usr/bin/env bash
# Crée la tâche planifiée qui poste les bons plans Fanatical dans #hermes.
# Usage (sur le VPS) :
#   bash ~/ddev/Hermes/promos-cron.sh              -> crée la tâche si elle n'existe pas
#   bash ~/ddev/Hermes/promos-cron.sh --replace    -> supprime l'ancienne et la recrée (après une modif du message)
# Heure du VPS = UTC : "0 17 * * *" = tous les jours à 18 h (heure de Paris, en hiver).
set -euo pipefail

NAME="Promos Fanatical"
SCHEDULE="${SCHEDULE:-0 17 * * *}"
CHANNEL_ID="${CHANNEL_ID:-1582333662282911844}"   # #hermes (salon public)

PROMPT=$(cat <<'EOF'
Poste les bons plans jeux PC du jour pour le serveur Discord Let's Play.

1. Appelle search_products avec region "FR", type "game", min_discount 50, min_steam_review_score 8, sort "discount", limit 15.
2. Choisis les 5 jeux les plus intéressants : jeux connus ou très bien notés en priorité, variété de genres, pas deux éditions du même jeu.
3. Écris UN message Discord en français, ton posé de joueur connaisseur (pas niais, un seul emoji, celui du titre), en Markdown Discord, exactement sur ce modèle :

## 🎮 Les bons plans Fanatical du jour
Une ou deux phrases d'intro (ex. quelle grosse promo est en cours).

### <name>
~~<full_price> €~~ → **<price> €** · **-<discount_percent> %**
Une phrase qui dit de quoi parle le jeu et pour qui il est fait (genre, solo/coop), d'après tags_slugs et short_description.
[Voir l'offre](<url>)

(un bloc ### par jeu, 5 jeux)

-# Prix Fanatical France, valables jusqu'au <valid_until converti en date JJ/MM, heure de Paris>.

Règles :
- Le lien est TOUJOURS masqué : [Voir l'offre](<url>) avec les chevrons, url = champ url de l'outil copié tel quel. Aucune URL visible.
- Prix au format français (1,99 €).
- N'invente aucun prix, aucune réduction, aucune date : uniquement les données de l'outil.
- Si l'outil ne répond pas ou ne renvoie rien, écris seulement : « Pas de bons plans Fanatical aujourd'hui, rendez-vous demain. »
EOF
)

existing="$(hermes -p public cron list 2>/dev/null | grep "$NAME" || true)"
if [ -n "$existing" ]; then
	if [ "${1:-}" != "--replace" ]; then
		echo "La tâche « $NAME » existe déjà. Pour la recréer avec le nouveau message :"
		echo "  bash $0 --replace"
		exit 0
	fi
	# L'ID de la tâche : premier mot de la ligne qui contient son nom (format de `cron list`)
	id="$(echo "$existing" | head -1 | grep -oE '[A-Za-z0-9_-]{6,}' | head -1)"
	echo "-> Suppression de l'ancienne tâche ($id)"
	if ! hermes -p public cron remove "$id"; then
		echo "Suppression automatique impossible. Fais-la à la main :" >&2
		hermes -p public cron list >&2
		echo "  hermes -p public cron remove <ID>   puis relance ce script" >&2
		exit 1
	fi
fi

hermes -p public cron create "$SCHEDULE" "$PROMPT" --name "$NAME" --deliver "discord:$CHANNEL_ID"
echo
hermes -p public cron list
echo
echo "Pour tester tout de suite : hermes -p public cron run <ID affiché ci-dessus>"
