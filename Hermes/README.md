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

## Modération : signalement des messages interdits

`Butler/hermes-moderation.js` lit les messages de **tous les salons** avec le bot Hermes et poste un signalement (auteur, salon, mot détecté, extrait, lien) dans `#hermes-interface`, en te mentionnant. Il ne supprime rien et ne passe pas par le LLM (gratuit, instantané). Les messages modifiés sont aussi vérifiés.

- Liste des mots : `Butler/moderation.json` (`interdit` = signalé, `autorise` = jamais signalé). Rechargée toute seule : il suffit de renvoyer le fichier avec FileZilla.
- Variantes détectées automatiquement : accents, majuscules, pluriels/féminins, lettres répétées (`saloooope`), leet (`s4l0pe`), lettres espacées (`f d p`, `f.d.p`). « salopette » ou « batardeau » ne sont pas signalés.
- Lancé sous pm2 (`hermes-moderation`) par `install.sh`. Logs : `pm2 logs hermes-moderation --lines 30`.
- Tester un texte sans Discord : `node ~/ddev/Butler/hermes-moderation.js --test "t'es qu'un f.d.p"`.
- Le bot Hermes doit pouvoir **voir** chaque salon à surveiller (rôle du bot : « Voir le salon » + « Voir les anciens messages »).

## Exploitation de Butler : déploiement, surveillance, sauvegardes

Installé par `install.sh` (script `ops/install-ops.sh`). Tout passe par `~/.hermes/scripts/butler-ops.sh`, utilisable par Hermes **et** par toi en SSH.

**Dans `#hermes-interface`** (agent admin, skill `butler-ops`) : « déploie Butler », « état de Butler », « logs Butler », « redémarre Butler », « sauvegarde le wallet », « liste les sauvegardes », « restaure le wallet d'hier », « annule le déploiement ». Restauration et retour arrière : Hermes montre d'abord le plan et attend ton « oui ».

**Nouvelle façon de mettre Butler à jour** : envoyer les fichiers avec FileZilla dans `ddev/Butler`, puis dire « déploie Butler ». Le script :
1. vérifie la syntaxe de tous les `.js` (en cas d'erreur, il ne redémarre rien : l'ancienne version continue de tourner) ;
2. sauvegarde `data/` ;
3. lance `npm ci` si `package.json` / `package-lock.json` ont changé, et `npm run register` si `register-commands.js` / `helpTopics.js` ont changé ;
4. redémarre Butler et attend « Connecté en tant que… » ;
5. garde une copie du code qui marche, pour `rollback`.

**Automatique, sans IA** (aucun quota LLM consommé), messages dans `#hermes-interface` **seulement en cas de problème** :
- « Surveillance Butler », toutes les 5 min : Butler arrêté ou planté (il est redémarré automatiquement), nouvelles erreurs dans les logs (une même erreur est signalée au plus toutes les 6 h), sauvegarde trop vieille, disque plein à 90 %, modération arrêtée.
- « Sauvegarde Butler », chaque nuit à 4 h (heure de Paris) : copie de `data/` dans `~/backups/butler/`, gardée 14 jours. Une alerte est envoyée si le wallet est illisible, si des soldes sont négatifs, ou si le nombre de comptes chute d'un coup. Une telle sauvegarde est marquée `-suspect` : elle est gardée, mais jamais restaurée par défaut.

En SSH :
```bash
bash ~/.hermes/scripts/butler-ops.sh status       # ou logs, deploy, backups, restore hier, ...
bash ~/.hermes/scripts/butler-ops.sh pause 30     # maintenance : pas d'alerte ni de redémarrage auto pendant 30 min
hermes cron list                                  # les 2 tâches doivent apparaître
```

Si Hermes refuse de créer les tâches sans IA, `install-ops.sh` passe automatiquement par la crontab du VPS (les messages sont alors envoyés directement par le bot Hermes, journal : `~/.butler-ops/cron.log`).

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
