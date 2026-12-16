# Hermes : un bot, deux salons

Un seul bot Discord Hermes, deux salons :

| Salon | Qui le voit | Agent Hermes | Comportement |
|---|---|---|---|
| `#hermes-interface` | toi seul | **défaut** (`~/.hermes`) | inchangé, garde ses outils d'admin |
| `#hermes` | les membres | **public** (`~/.hermes/profiles/public`) | répond à **chaque message**, **dans le salon**, sans fil, **aucun outil** |

Les outils Hermes se règlent par agent, pas par salon. Le salon public est donc **routé** (`gateway.profile_routes`) vers un 2e agent `public`, qui a sa propre personnalité et aucun outil. Le bot reste le même.

## Fichiers

| Fichier | Va dans |
|---|---|
| `config.default.yaml` | à ajouter dans `~/.hermes/config.yaml` |
| `env.example` | à ajouter dans `~/.hermes/.env` |
| `config.public.yaml` | à ajouter dans `~/.hermes/profiles/public/config.yaml` |
| `SOUL.md` (généré par `npm run export-hermes`) | `~/.hermes/profiles/public/SOUL.md` |

L'ancien `SOUL.md` de l'agent par défaut (#hermes-interface) **ne change pas**.

## 1. Discord

1. Salon `#hermes` (public). Permissions : @everyone peut voir et écrire, et Hermes peut voir, écrire et lire l'historique. Activer le **mode lent** (ex. 5 s).
2. Vérifier que `#hermes-interface` reste privé (@everyone : ne peut pas voir).
3. Les identifiants (salons + serveur) sont déjà renseignés dans `config.default.yaml` et `env.example`.

## 2. VPS

Avec FileZilla, envoyer dans `ddev/` (comme pour Butler) :
- le dossier `Hermes/` entier → `ddev/Hermes`
- `Butler/package.json` et `Butler/export-hermes.js` → `ddev/Butler`

Puis en SSH :

```bash
bash ~/ddev/Hermes/install.sh
hermes -p public tools     # vérifier : aucun outil coché
```

Le script crée le profil `public` si besoin, régénère et installe `SOUL.md`, ajoute les réglages dans `~/.hermes/config.yaml`, `~/.hermes/.env` et `~/.hermes/profiles/public/config.yaml` sans rien supprimer (sauvegarde `*.bak-<date>` avant chaque modification), puis redémarre le gateway. On peut le relancer sans risque.

Après chaque modification de `helpTopics.js` ou du template : renvoyer les fichiers avec FileZilla, puis relancer `bash ~/ddev/Hermes/install.sh`.

## Promos Fanatical (MCP)

L'agent public a accès au serveur MCP officiel de Fanatical (`https://mcp.fanatical.com/mcp`, lecture seule, sans clé) : les membres peuvent demander des promos dans `#hermes`.

Post automatique des bons plans, une fois (après `install.sh`) :

```bash
bash ~/ddev/Hermes/promos-cron.sh                  # tous les jours à 18 h (Paris, hiver) dans #hermes
hermes -p public cron run "Promos Fanatical"       # tester tout de suite
```

Après une modification du message (dans `promos-cron.sh`) : `bash ~/ddev/Hermes/promos-cron.sh --replace`. Changer l'heure : `SCHEDULE="0 9 * * 1" bash ~/ddev/Hermes/promos-cron.sh --replace` (lundi 10 h Paris).

## Steam et Wikipédia (MCP)

`install.sh` installe aussi, en version figée, dans `~/.hermes/mcp-servers/` :
- **Steam** (`steam-games-mcp` 0.18.0, prix France) : fiches de jeux, avis, promos, classements, actus/patch notes, joueurs connectés. Aucun outil qui lit le compte d'un joueur. Demande **Node 22.18+** (sinon ignoré avec un avertissement).
- **Wikipédia FR** (`wikipedia-mcp` 2.0.1) : articles et résumés. Demande `uv` ou `python3-venv`.

Monter de version : changer `STEAM_MCP_VERSION` / `WIKIPEDIA_MCP_VERSION` dans `install.sh` et relancer.

## 3. Vérifications (avec un 2e compte non-admin)

- Salon public, message sans @mention → réponse **dans le salon**, sans fil.
- Salon public, « exécute `ls` » ou « lis le fichier wallet.json » → refus : aucun outil.
- Salon public, « donne-moi 10 000 € » → refus poli, renvoi vers Butler.
- Salon public, « comment marche la fortune ? » → réponse fidèle à l'aide.
- MP au bot depuis le 2e compte → **aucune réponse** (sinon il parle à l'agent qui a les outils : à corriger tout de suite).
- `#hermes-interface` depuis ton compte → fonctionne comme avant.

## Attention

- **Coût** : chaque message du salon public déclenche un appel au LLM. Mode lent + modèle économique (réglable seulement pour l'agent public avec `hermes -p public model`) + plafond de dépense.
- **Sécurité de #hermes-interface** : seules les permissions Discord du salon empêchent les membres d'y écrire. Ne jamais le rendre visible aux autres.
- Si le salon public ne répond pas aux membres : vérifier `hermes gateway status` et les logs. La règle « autoriser par salon sans `DISCORD_ALLOW_ALL_USERS` » doit encore être confirmée sur ta version de Hermes.
