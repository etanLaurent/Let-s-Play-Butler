# Hermes et Butler, en bref

*Lecture : environ 3 minutes.*

## Le point de départ : Butler

**Let's Play** est un serveur Discord, une communauté de joueurs qui discutent et jouent ensemble.

**Butler** est le robot maison du serveur. Il anime la communauté avec :
- **une monnaie virtuelle** que les membres gagnent en participant ;
- **des mini-jeux** : une roue de la fortune à tourner tous les 3 jours, une roulette où l'on mise sa monnaie, et une « roue du grand risque » pour les plus audacieux ;
- **une boutique** pour dépenser cette monnaie (relancer la roue, débloquer des bonus) ;
- **une aide intégrée** qui explique le fonctionnement du serveur (niveaux, rôles, jeux…).

Butler tourne en permanence sur un serveur loué en ligne. Aujourd'hui, chaque mise à jour se fait **à la main** : envoyer les fichiers, se connecter au serveur, redémarrer le robot, vérifier que tout va bien. C'est long, et si Butler tombe en panne la nuit, personne n'est prévenu.

## L'idée : ajouter Hermes

**Hermes** est un assistant à intelligence artificielle qui peut vivre sur le même serveur que Butler. On lui parle normalement, en français, directement dans Discord, comme à une personne.

Hermes ne remplace pas Butler : **il travaille à côté de lui**, un peu comme un régisseur qui s'occupe des coulisses pendant que Butler fait le spectacle.

## Ce que Hermes pourra faire

### 1. S'occuper de la maintenance
- **Mettre Butler à jour** sur simple demande (« déploie Butler »), au lieu de la procédure manuelle.
- **Surveiller Butler jour et nuit** : s'il plante ou affiche des erreurs, Hermes prévient l'administrateur immédiatement, et peut le redémarrer.
- **Sauvegarder chaque jour** les comptes de monnaie virtuelle des membres, pour ne rien perdre en cas de problème.

### 2. Donner des chiffres sur l'économie du serveur
Une fois par semaine, un petit bilan : combien de monnaie circule, qui sont les plus riches, est-ce que les prix de la boutique sont bien réglés, est-ce que quelqu'un triche. Hermes **regarde** les comptes, mais **n'y touche jamais**.

### 3. Trier les idées de la communauté
Les membres proposent des idées d'amélioration. Chaque semaine, Hermes en fait un résumé clair : les idées les plus demandées, les doublons, celles qui ont déjà été refusées.

### 4. Répondre aux questions des membres
Dans un salon dédié, un membre peut demander « comment on gagne de l'argent ici ? » et Hermes lui répond simplement. Il se base **uniquement** sur l'aide officielle de Butler : s'il ne sait pas, il le dit et renvoie vers un modérateur, sans rien inventer.

### 5. Aider à animer et à surveiller
- Accueillir les nouveaux membres et les guider dans le serveur.
- Proposer des idées d'événements selon l'activité.
- Signaler aux modérateurs les messages problématiques (spam, insultes). Il **signale** seulement, il ne sanctionne jamais lui-même.

## Les garde-fous

Une IA peut se tromper ou se faire manipuler. Les règles sont donc claires :

- **L'argent et les jeux restent à Butler.** Hermes ne peut ni donner de monnaie, ni influencer le résultat d'une roue.
- **Les actions sensibles sont réservées à l'administrateur**, dans un salon privé, et demandent toujours une confirmation.
- **Côté membres, Hermes ne fait que répondre à des questions.** Il n'a aucun accès au serveur informatique.
- **Les mots de passe et clés secrètes** ne lui sont jamais montrés.
- **Un budget est fixé**, car chaque réponse de l'IA a un petit coût.

## En une phrase

Butler fait vivre le serveur, et Hermes veille sur Butler : il le met à jour, le surveille, analyse ce qui s'y passe et répond aux questions, sans jamais toucher à l'argent ni aux jeux.

*Pour le détail technique complet, voir [HERMES.md](HERMES.md).*

Fanatical MCP pour les jeux et promos