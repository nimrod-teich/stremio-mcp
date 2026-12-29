<p align="center">
  <img src="../../assets/banner.svg" alt="stremio-mcp" width="100%">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português</a> ·
  <b>Français</b> ·
  <a href="README.de.md">Deutsch</a>
</p>

# stremio-mcp

Un serveur [Model Context Protocol](https://modelcontextprotocol.io) pour
l'application de bureau [Stremio](https://www.stremio.com). Il permet à un
assistant comme Claude de trouver un titre, de classer ses flux torrent par
nombre de pairs (peers) et de télécharger le meilleur sur le disque, en passant
par le serveur de streaming de Stremio lui-même.

> « Télécharge His Girl Friday avec le plus de peers. »

L'assistant identifie le titre, demande tous les flux à vos addons, choisit
celui qui annonce le plus de pairs, lance le téléchargement et rend compte de
l'avancement jusqu'à ce que le fichier soit dans votre dossier de
téléchargements.

> « Qu'est-ce que j'ai laissé en cours, et y a-t-il de nouveaux épisodes des séries que je suis ? »

L'assistant lit votre bibliothèque Stremio : les titres qui ont un point de
reprise, chacun avec sa position, et les épisodes sortis depuis la dernière fois
que vous avez regardé chaque série.

Le document en anglais fait référence. En cas de différence,
[la version anglaise](../../README.md) prévaut.

## Ce qu'il fait

- **Il choisit selon les pairs.** Chaque flux de chaque addon est classé selon
  le nombre de pairs que l'addon annonce. La liste d'aucun addon n'est tronquée.
- **Il télécharge un vrai fichier.** Les octets viennent du serveur de streaming
  local de Stremio et sont écrits dans le dossier de votre choix, sous le nom de
  fichier du torrent.
- **Il continue après la conversation.** Le téléchargement tourne dans son
  propre processus et se poursuit quand la session de l'assistant se termine.
- **Il reprend.** Une connexion coupée est relancée à partir du dernier octet.
  Un téléchargement interrompu reprend depuis son fichier partiel quand on le
  redemande.
- **Il ne devine pas.** Deux films du même nom, ou des flux sans nombre de
  pairs, reviennent sous forme de question et non de choix silencieux.
- **Il connaît votre bibliothèque.** Avec la clé de votre compte, il lit, sans
  jamais le modifier, ce que le compte conserve : état et progression de chaque
  titre, épisodes vus et restants de chaque série, épisodes nouveaux et à
  venir, et totaux de temps de visionnage.
- **Il garde les secrets.** Les URL des addons contiennent des jetons de
  configuration. Aucune URL, aucun jeton ni aucune clé de compte n'apparaît dans
  le résultat d'un outil ou dans un message d'erreur.

## Prérequis

- [Stremio](https://www.stremio.com/downloads) pour ordinateur (ou
  [Stremio Service](https://github.com/Stremio/stremio-service)) lancé sur la
  même machine. Son serveur de streaming écoute sur `http://127.0.0.1:11470`.
- [Node.js](https://nodejs.org) 24 ou plus récent.
- Au moins un addon de flux : l'URL de son manifest, ou la clé d'un compte
  Stremio sur lequel des addons sont installés.

## Démarrage rapide

```bash
git clone https://github.com/nimrod-teich/stremio-mcp.git
cd stremio-mcp
npm ci
npm run build
```

**Claude Code**

```bash
claude mcp add stremio --scope user \
  -e STREMIO_ADDONS=https://your-addon.example/manifest.json \
  -- node /absolute/path/to/stremio-mcp/dist/main.js
```

**Claude Desktop, Cursor et les autres clients** (`mcpServers` dans le fichier
de configuration du client) :

```json
{
  "mcpServers": {
    "stremio": {
      "command": "node",
      "args": ["/absolute/path/to/stremio-mcp/dist/main.js"],
      "env": {
        "STREMIO_ADDONS": "https://your-addon.example/manifest.json"
      }
    }
  }
}
```

Redémarrez le client, puis demandez : _« Stremio est-il configuré ? »_
L'assistant appelle `stremio_status` et vous dit ce qui manque.

## Configuration

Tout est lu dans des variables d'environnement, et toutes sont facultatives. Un
téléchargement par nom a besoin d'une source de flux : `STREMIO_ADDONS`,
`STREMIO_AUTH_KEY`, ou les deux. Les outils de la bibliothèque ont besoin de
`STREMIO_AUTH_KEY`.

| Variable                         | Valeur par défaut            | Ce qu'elle définit                                                                                                                             |
| -------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `STREMIO_ADDONS`                 | aucune                       | Les URL de manifest des addons, séparées par des virgules ou des retours à la ligne. Aucun compte requis.                                      |
| `STREMIO_AUTH_KEY`               | aucune                       | La clé de votre compte Stremio. Les outils de la bibliothèque lisent le compte avec elle, et les addons installés sur le compte sont utilisés. |
| `STREMIO_SERVER_URL`             | `http://127.0.0.1:11470`     | L'adresse du serveur de streaming de Stremio.                                                                                                  |
| `STREMIO_MCP_DOWNLOAD_DIR`       | `~/Downloads/Stremio`        | Le dossier où sont écrits les fichiers terminés.                                                                                               |
| `STREMIO_MCP_STATE_DIR`          | le dossier d'état du système | Les fichiers de tâches de téléchargement et les journaux.                                                                                      |
| `STREMIO_MCP_STALL_TIMEOUT_MS`   | `600000`                     | Un téléchargement sans nouvel octet pendant cette durée échoue et garde son fichier partiel.                                                   |
| `STREMIO_MCP_REQUEST_TIMEOUT_MS` | `15000`                      | Le délai des requêtes vers le catalogue, les addons et le serveur.                                                                             |

**Trouver la clé de votre compte.** Connectez-vous sur
[web.stremio.com](https://web.stremio.com), ouvrez la console du navigateur et
exécutez :

```js
JSON.parse(localStorage.getItem("profile")).auth.key;
```

Traitez cette clé comme un mot de passe. Les outils de la bibliothèque en ont
besoin. Pour télécharger seulement, `STREMIO_ADDONS` suffit, et le serveur ne
détient alors aucun identifiant du compte.

## Outils

| Outil                     | Ce qu'il fait                                                                   | Modifie quelque chose ?         |
| ------------------------- | ------------------------------------------------------------------------------- | ------------------------------- |
| `stremio_search`          | Trouve des films ou des séries par nom, avec l'identifiant IMDb et l'année.     | Non                             |
| `stremio_streams`         | Liste les flux torrent d'un titre, du plus grand nombre de pairs au plus petit. | Non                             |
| `stremio_download`        | Télécharge un titre : par nom, par identifiant IMDb, ou un torrent précis.      | Lance un téléchargement         |
| `stremio_downloads`       | Rend compte de l'avancement : état, pourcentage, vitesse, temps restant, pairs. | Non                             |
| `stremio_cancel_download` | Arrête un téléchargement ; peut supprimer son fichier partiel.                  | Arrête un téléchargement        |
| `stremio_status`          | Vérifie Stremio, les addons et le dossier de téléchargements.                   | Non                             |
| `stremio_open`            | Ouvre la page d'un titre dans l'application Stremio.                            | Change la page de l'application |

### Votre bibliothèque

| Outil                       | Ce à quoi il répond                                                                                                                                       | Clé du compte requise ?                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `stremio_library`           | Ce que le compte conserve et ce qui a été regardé : état, progression, épisode en cours, nombre et temps de visionnage, dernier visionnage, date d'ajout. | Oui                                       |
| `stremio_continue_watching` | Les titres qui ont un point de reprise, selon la règle de la rangée « Continue Watching » de l'application.                                               | Oui                                       |
| `stremio_series_progress`   | Une série, épisode par épisode : sortis, vus et restants par saison, l'épisode en cours, le prochain non vu, la prochaine sortie.                         | Oui                                       |
| `stremio_new_episodes`      | Les épisodes sortis depuis le dernier visionnage de chaque série de la bibliothèque.                                                                      | Oui                                       |
| `stremio_upcoming_episodes` | Le calendrier des sorties des séries de la bibliothèque.                                                                                                  | Oui                                       |
| `stremio_watch_stats`       | Des totaux : titres par type et par état, temps de visionnage, titres les plus regardés, titres par mois.                                                 | Oui                                       |
| `stremio_discover`          | Parcourt le catalogue Cinemeta : populaires, nouveautés d'une année, à la une, par genre.                                                                 | Non ; avec elle, vos titres sont signalés |

Les outils de la bibliothèque ne font que lire : aucun n'ajoute un titre, ne le
marque comme vu ni ne modifie le compte. Stremio conserve un état par titre, pas
un journal des lectures : le temps de visionnage est un total par titre, et
`last_watched` n'est que la dernière fois. Quand les marques d'épisodes vus ne
peuvent pas être alignées sur la liste d'épisodes du catalogue, les décomptes
sont donnés comme inconnus, jamais comme zéro.

## Ce que signifie « le plus de peers »

Le protocole des addons Stremio n'a pas de champ pour le nombre de pairs. Les
addons qui le connaissent l'écrivent dans la description du flux. Le serveur lit
ces formes :

| Forme dans la description                                      | Exemple        |
| -------------------------------------------------------------- | -------------- |
| Un symbole de personne, de groupe ou de pousse, puis un nombre | `👤 214`       |
| `Seeders`, `Seeds` ou `Peers`, un `:` ou `=`, puis un nombre   | `Seeders: 214` |
| Un nombre, puis `seeders`, `seeds` ou `peers`                  | `214 seeders`  |
| `S:` puis un nombre, avec un `L:` facultatif                   | `S: 214 L: 9`  |

Ce nombre est celui que l'addon annonce, pas une mesure. Les flux sans nombre
sont classés en dernier et, quand aucun flux n'en a, `stremio_download` ne lance
rien et renvoie la liste.

## Bon à savoir

- **Stremio doit être lancé.** Le serveur de streaming appartient à
  l'application.
- **Les limites de vitesse de Stremio s'appliquent.** Elles se règlent dans les
  paramètres de l'application.
- **Usage responsable.** Ce serveur télécharge ce que proposent vos addons. Vous
  êtes responsable de ce que vous téléchargez et d'avoir le droit de le
  télécharger là où vous vivez.
- **Aucune affiliation.** C'est un projet indépendant. Il n'est ni affilié à
  Stremio, ni approuvé, ni maintenu par Stremio.

Pour l'architecture, la sécurité et le développement, voir le
[README en anglais](../../README.md).

## Licence

[MIT](../../LICENSE)
