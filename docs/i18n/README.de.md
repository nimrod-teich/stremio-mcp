<p align="center">
  <img src="../../assets/banner.svg" alt="stremio-mcp" width="100%">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.fr.md">Français</a> ·
  <b>Deutsch</b>
</p>

# stremio-mcp

Ein [Model Context Protocol](https://modelcontextprotocol.io)-Server für die
Desktop-App von [Stremio](https://www.stremio.com). Damit kann ein Assistent wie
Claude einen Titel finden, dessen Torrent-Streams nach der Zahl der Peers
ordnen und den besten über Stremios eigenen Streaming-Server auf die Festplatte
laden.

> „Lade His Girl Friday mit den meisten Peers herunter.“

Der Assistent ermittelt den Titel, fragt deine Addons nach allen Streams, wählt
den mit den meisten gemeldeten Peers, startet den Download und meldet den
Fortschritt, bis die Datei in deinem Download-Ordner liegt.

Das englische Dokument ist die Quelle. Bei Abweichungen gilt
[die englische Fassung](../../README.md).

## Was er tut

- **Wählt nach Peers.** Jeder Stream jedes Addons wird nach der Peer-Zahl
  geordnet, die das Addon meldet. Die Liste keines Addons wird gekürzt.
- **Lädt in eine echte Datei.** Die Bytes kommen von Stremios lokalem
  Streaming-Server und landen in einem Ordner deiner Wahl, unter dem Dateinamen
  des Torrents.
- **Läuft nach dem Chat weiter.** Der Download läuft in einem eigenen Prozess
  und geht weiter, wenn die Sitzung des Assistenten endet.
- **Setzt fort.** Eine abgebrochene Verbindung wird ab dem letzten Byte
  wiederholt. Ein unterbrochener Download läuft von seiner Teildatei weiter,
  wenn er erneut angefordert wird.
- **Rät nicht.** Zwei Filme mit demselben Namen oder Streams ohne Peer-Zahl
  kommen als Frage zurück, nicht als stille Auswahl.
- **Behält Geheimnisse für sich.** Addon-URLs enthalten Konfigurations-Token.
  Keine URL, kein Token und kein Kontoschlüssel erscheint im Ergebnis eines
  Werkzeugs oder in einer Fehlermeldung.

## Voraussetzungen

- [Stremio](https://www.stremio.com/downloads) für den Desktop (oder
  [Stremio Service](https://github.com/Stremio/stremio-service)) läuft auf
  demselben Rechner. Der Streaming-Server lauscht auf `http://127.0.0.1:11470`.
- [Node.js](https://nodejs.org) 24 oder neuer.
- Mindestens ein Stream-Addon: seine Manifest-URL oder der Schlüssel eines
  Stremio-Kontos, in dem Addons installiert sind.

## Schnellstart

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

**Claude Desktop, Cursor und andere Clients** (`mcpServers` in der
Konfigurationsdatei des Clients):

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

Starte den Client neu und frage: _„Ist Stremio eingerichtet?“_ Der Assistent
ruft `stremio_status` auf und sagt dir, was fehlt.

## Konfiguration

Alles wird aus Umgebungsvariablen gelesen. Alle sind optional, bis auf eine
Stream-Quelle: `STREMIO_ADDONS`, `STREMIO_AUTH_KEY` oder beide.

| Variable                         | Standard                       | Was sie festlegt                                                                         |
| -------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| `STREMIO_ADDONS`                 | keiner                         | Manifest-URLs der Addons, getrennt durch Kommas oder Zeilenumbrüche. Kein Konto nötig.   |
| `STREMIO_AUTH_KEY`               | keiner                         | Der Schlüssel deines Stremio-Kontos. Die im Konto installierten Addons werden verwendet. |
| `STREMIO_SERVER_URL`             | `http://127.0.0.1:11470`       | Wo Stremios Streaming-Server lauscht.                                                    |
| `STREMIO_MCP_DOWNLOAD_DIR`       | `~/Downloads/Stremio`          | Wohin fertige Dateien geschrieben werden.                                                |
| `STREMIO_MCP_STATE_DIR`          | der Zustandsordner des Systems | Download-Auftragsdateien und Protokolle.                                                 |
| `STREMIO_MCP_STALL_TIMEOUT_MS`   | `600000`                       | Ein Download ohne neue Bytes über diese Dauer schlägt fehl und behält seine Teildatei.   |
| `STREMIO_MCP_REQUEST_TIMEOUT_MS` | `15000`                        | Zeitlimit für Anfragen an den Katalog, die Addons und den Server.                        |

**So findest du deinen Kontoschlüssel.** Melde dich bei
[web.stremio.com](https://web.stremio.com) an, öffne die Browser-Konsole und
führe aus:

```js
JSON.parse(localStorage.getItem("profile")).auth.key;
```

Behandle den Schlüssel wie ein Passwort. Nutze nach Möglichkeit
`STREMIO_ADDONS`: Dann hält der Server keine Zugangsdaten des Kontos.

## Werkzeuge

| Werkzeug                  | Was es tut                                                                  | Ändert es etwas?            |
| ------------------------- | --------------------------------------------------------------------------- | --------------------------- |
| `stremio_search`          | Findet Filme oder Serien nach Namen, mit IMDb-ID und Jahr.                  | Nein                        |
| `stremio_streams`         | Listet die Torrent-Streams eines Titels, die meisten Peers zuerst.          | Nein                        |
| `stremio_download`        | Lädt einen Titel: nach Namen, nach IMDb-ID oder einen bestimmten Torrent.   | Startet einen Download      |
| `stremio_downloads`       | Meldet den Fortschritt: Zustand, Prozent, Geschwindigkeit, Restzeit, Peers. | Nein                        |
| `stremio_cancel_download` | Stoppt einen Download; kann die Teildatei löschen.                          | Stoppt einen Download       |
| `stremio_status`          | Prüft Stremio, die Addons und den Download-Ordner.                          | Nein                        |
| `stremio_open`            | Öffnet die Seite eines Titels in der Stremio-App.                           | Ändert die Seite in der App |

## Was „die meisten Peers“ bedeutet

Das Addon-Protokoll von Stremio hat kein Feld für eine Peer-Zahl. Addons, die
sie kennen, schreiben sie in die Beschreibung des Streams. Der Server liest
diese Formen:

| Form in der Beschreibung                                          | Beispiel       |
| ----------------------------------------------------------------- | -------------- |
| Ein Symbol für Person, Gruppe oder Spross, dann eine Zahl         | `👤 214`       |
| `Seeders`, `Seeds` oder `Peers`, ein `:` oder `=`, dann eine Zahl | `Seeders: 214` |
| Eine Zahl, dann `seeders`, `seeds` oder `peers`                   | `214 seeders`  |
| `S:` und eine Zahl, mit optionalem `L:`                           | `S: 214 L: 9`  |

Die Zahl ist das, was das Addon meldet, keine Messung. Streams ohne Zahl stehen
am Ende, und wenn kein Stream eine hat, startet `stremio_download` nichts und
gibt die Liste zurück.

## Gut zu wissen

- **Stremio muss laufen.** Der Streaming-Server gehört zur App.
- **Stremios Geschwindigkeitsgrenzen gelten.** Sie werden in den Einstellungen
  der App festgelegt.
- **Verantwortungsvolle Nutzung.** Dieser Server lädt, was deine Addons
  anbieten. Du bist dafür verantwortlich, was du herunterlädst und dass du es an
  deinem Wohnort herunterladen darfst.
- **Keine Verbindung zu Stremio.** Dies ist ein unabhängiges Projekt. Es ist
  weder mit Stremio verbunden noch von Stremio unterstützt oder gepflegt.

Zu Architektur, Sicherheit und Entwicklung siehe das
[englische README](../../README.md).

## Lizenz

[MIT](../../LICENSE)
