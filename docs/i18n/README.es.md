<p align="center">
  <img src="../../assets/banner.svg" alt="stremio-mcp" width="100%">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.he.md">עברית</a> ·
  <b>Español</b> ·
  <a href="README.pt-BR.md">Português</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a>
</p>

# stremio-mcp

Un servidor de [Model Context Protocol](https://modelcontextprotocol.io) para la
aplicación de escritorio de [Stremio](https://www.stremio.com). Permite que un
asistente como Claude encuentre un título, ordene sus streams de torrent por
número de pares (peers) y descargue el mejor al disco mediante el propio
servidor de streaming de Stremio.

> "Descarga His Girl Friday con más peers."

El asistente identifica el título, pide a tus addons todos los streams, elige el
que tiene más pares declarados, inicia la descarga e informa del progreso hasta
que el archivo está en tu carpeta de descargas.

El documento en inglés es la fuente. Si hay diferencias, vale
[la versión en inglés](../../README.md).

## Qué hace

- **Elige por pares.** Cada stream de cada addon se ordena por el número de
  pares que declara el addon. No se recorta la lista de ningún addon.
- **Descarga a un archivo real.** Los bytes vienen del servidor de streaming
  local de Stremio y se guardan en la carpeta que elijas, con el nombre de
  archivo del torrent.
- **Sigue después del chat.** La descarga corre en su propio proceso y continúa
  cuando termina la sesión del asistente.
- **Se reanuda.** Una conexión caída se reintenta desde el último byte. Una
  descarga interrumpida continúa desde su archivo parcial al pedirla de nuevo.
- **No adivina.** Dos películas con el mismo nombre, o streams sin número de
  pares, vuelven como una pregunta y no como una elección silenciosa.
- **Guarda los secretos.** Las URL de los addons llevan tokens de
  configuración. Ninguna URL, token ni clave de cuenta aparece en el resultado
  de una herramienta ni en un mensaje de error.

## Requisitos

- [Stremio](https://www.stremio.com/downloads) de escritorio (o
  [Stremio Service](https://github.com/Stremio/stremio-service)) en ejecución
  en la misma máquina. Su servidor de streaming escucha en
  `http://127.0.0.1:11470`.
- [Node.js](https://nodejs.org) 24 o posterior.
- Al menos un addon de streams: su URL de manifest, o la clave de una cuenta de
  Stremio que tenga addons instalados.

## Inicio rápido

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

**Claude Desktop, Cursor y otros clientes** (`mcpServers` en el archivo de
configuración del cliente):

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

Reinicia el cliente y pregunta: _"¿Está configurado Stremio?"_ El asistente
llama a `stremio_status` y te dice qué falta.

## Configuración

Todo se lee de variables de entorno. Todas son opcionales salvo una fuente de
streams: `STREMIO_ADDONS`, `STREMIO_AUTH_KEY` o ambas.

| Variable                         | Valor por defecto                | Qué define                                                                                |
| -------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| `STREMIO_ADDONS`                 | ninguno                          | URL de manifest de los addons, separadas por comas o saltos de línea. No requiere cuenta. |
| `STREMIO_AUTH_KEY`               | ninguno                          | La clave de tu cuenta de Stremio. Se usan los addons instalados en la cuenta.             |
| `STREMIO_SERVER_URL`             | `http://127.0.0.1:11470`         | Dónde escucha el servidor de streaming de Stremio.                                        |
| `STREMIO_MCP_DOWNLOAD_DIR`       | `~/Downloads/Stremio`            | Dónde se guardan los archivos terminados.                                                 |
| `STREMIO_MCP_STATE_DIR`          | la carpeta de estado del sistema | Archivos de tareas de descarga y registros.                                               |
| `STREMIO_MCP_STALL_TIMEOUT_MS`   | `600000`                         | Una descarga sin bytes nuevos durante este tiempo falla y conserva su archivo parcial.    |
| `STREMIO_MCP_REQUEST_TIMEOUT_MS` | `15000`                          | Tiempo límite de las peticiones al catálogo, a los addons y al servidor.                  |

**Cómo encontrar la clave de tu cuenta.** Inicia sesión en
[web.stremio.com](https://web.stremio.com), abre la consola del navegador y
ejecuta:

```js
JSON.parse(localStorage.getItem("profile")).auth.key;
```

Trata la clave como una contraseña. Usa `STREMIO_ADDONS` cuando puedas: así el
servidor no guarda ninguna credencial de la cuenta.

## Herramientas

| Herramienta               | Qué hace                                                                     | ¿Cambia algo?                     |
| ------------------------- | ---------------------------------------------------------------------------- | --------------------------------- |
| `stremio_search`          | Busca películas o series por nombre, con id de IMDb y año.                   | No                                |
| `stremio_streams`         | Lista los streams de torrent de un título, de más a menos pares.             | No                                |
| `stremio_download`        | Descarga un título: por nombre, por id de IMDb o un torrent exacto.          | Inicia una descarga               |
| `stremio_downloads`       | Informa del progreso: estado, porcentaje, velocidad, tiempo restante, pares. | No                                |
| `stremio_cancel_download` | Detiene una descarga; puede borrar su archivo parcial.                       | Detiene una descarga              |
| `stremio_status`          | Comprueba Stremio, los addons y la carpeta de descargas.                     | No                                |
| `stremio_open`            | Abre la página de un título en la aplicación de Stremio.                     | Cambia la página de la aplicación |

## Qué significa "más peers"

El protocolo de addons de Stremio no tiene un campo para el número de pares. Los
addons que lo conocen lo escriben en la descripción del stream. El servidor lee
estas formas:

| Forma en la descripción                                 | Ejemplo        |
| ------------------------------------------------------- | -------------- |
| Un símbolo de persona, grupo o brote, y un número       | `👤 214`       |
| `Seeders`, `Seeds` o `Peers`, un `:` o `=`, y un número | `Seeders: 214` |
| Un número y después `seeders`, `seeds` o `peers`        | `214 seeders`  |
| `S:` y un número, con un `L:` opcional                  | `S: 214 L: 9`  |

El número es lo que declara el addon, no una medición. Los streams sin número
van al final y, cuando ninguno lo tiene, `stremio_download` no inicia nada y
devuelve la lista.

## Conviene saber

- **Stremio debe estar en ejecución.** El servidor de streaming pertenece a la
  aplicación.
- **Se aplican los límites de velocidad de Stremio.** Se definen en los ajustes
  de la aplicación.
- **Uso responsable.** Este servidor descarga lo que ofrecen tus addons. Eres
  responsable de lo que descargas y de tener derecho a descargarlo donde vives.
- **Sin afiliación.** Es un proyecto independiente. No está afiliado a Stremio,
  ni respaldado ni mantenido por Stremio.

Para la arquitectura, la seguridad y el desarrollo, consulta el
[README en inglés](../../README.md).

## Licencia

[MIT](../../LICENSE)
