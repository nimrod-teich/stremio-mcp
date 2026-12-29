<p align="center">
  <img src="../../assets/banner.svg" alt="stremio-mcp" width="100%">
</p>

<p align="center">
  <a href="../../README.md">English</a> ·
  <a href="README.he.md">עברית</a> ·
  <a href="README.es.md">Español</a> ·
  <b>Português</b> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a>
</p>

# stremio-mcp

Um servidor de [Model Context Protocol](https://modelcontextprotocol.io) para o
aplicativo de desktop do [Stremio](https://www.stremio.com). Ele permite que um
assistente como o Claude encontre um título, ordene os streams de torrent pelo
número de pares (peers) e baixe o melhor para o disco usando o próprio servidor
de streaming do Stremio.

> "Baixe His Girl Friday com mais peers."

O assistente identifica o título, pede todos os streams aos seus addons, escolhe
o que tem mais pares informados, inicia o download e informa o progresso até o
arquivo estar na sua pasta de downloads.

> "O que eu deixei pela metade, e tem episódio novo de alguma série que eu acompanho?"

O assistente lê a sua biblioteca do Stremio: os títulos com um ponto de onde
continuar, cada um com a sua posição, e os episódios lançados desde a última
vez que você assistiu a cada série.

O documento em inglês é a fonte. Se houver diferenças, vale
[a versão em inglês](../../README.md).

## O que ele faz

- **Escolhe por pares.** Cada stream de cada addon é ordenado pelo número de
  pares que o addon informa. A lista de nenhum addon é cortada.
- **Baixa para um arquivo de verdade.** Os bytes vêm do servidor de streaming
  local do Stremio e são gravados na pasta que você escolher, com o nome de
  arquivo do torrent.
- **Continua depois da conversa.** O download roda em um processo próprio e
  continua quando a sessão do assistente termina.
- **Retoma.** Uma conexão perdida é repetida a partir do último byte. Um
  download interrompido continua do arquivo parcial quando pedido de novo.
- **Não adivinha.** Dois filmes com o mesmo nome, ou streams sem número de
  pares, voltam como uma pergunta, não como uma escolha silenciosa.
- **Conhece a sua biblioteca.** Com a chave da sua conta ele lê, e nunca
  altera, o que a conta guarda: status e progresso de cada título, episódios
  assistidos e restantes de cada série, episódios novos e futuros, e totais de
  tempo assistido.
- **Guarda os segredos.** As URLs dos addons carregam tokens de configuração.
  Nenhuma URL, token ou chave de conta aparece no resultado de uma ferramenta
  nem em uma mensagem de erro.

## Requisitos

- [Stremio](https://www.stremio.com/downloads) para desktop (ou
  [Stremio Service](https://github.com/Stremio/stremio-service)) em execução na
  mesma máquina. O servidor de streaming escuta em `http://127.0.0.1:11470`.
- [Node.js](https://nodejs.org) 24 ou mais recente.
- Pelo menos um addon de streams: a URL do manifest, ou a chave de uma conta do
  Stremio com addons instalados.

## Início rápido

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

**Claude Desktop, Cursor e outros clientes** (`mcpServers` no arquivo de
configuração do cliente):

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

Reinicie o cliente e pergunte: _"O Stremio está configurado?"_ O assistente
chama `stremio_status` e diz o que falta.

## Configuração

Tudo é lido de variáveis de ambiente, e todas são opcionais. Um download por
nome precisa de uma fonte de streams: `STREMIO_ADDONS`, `STREMIO_AUTH_KEY` ou
ambas. As ferramentas da biblioteca precisam de `STREMIO_AUTH_KEY`.

| Variável                         | Padrão                       | O que define                                                                                                                    |
| -------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `STREMIO_ADDONS`                 | nenhum                       | URLs de manifest dos addons, separadas por vírgulas ou quebras de linha. Não precisa de conta.                                  |
| `STREMIO_AUTH_KEY`               | nenhum                       | A chave da sua conta do Stremio. As ferramentas da biblioteca leem a conta com ela, e são usados os addons instalados na conta. |
| `STREMIO_SERVER_URL`             | `http://127.0.0.1:11470`     | Onde o servidor de streaming do Stremio escuta.                                                                                 |
| `STREMIO_MCP_DOWNLOAD_DIR`       | `~/Downloads/Stremio`        | Onde os arquivos concluídos são gravados.                                                                                       |
| `STREMIO_MCP_STATE_DIR`          | a pasta de estado do sistema | Arquivos de tarefas de download e logs.                                                                                         |
| `STREMIO_MCP_STALL_TIMEOUT_MS`   | `600000`                     | Um download sem bytes novos por esse tempo falha e mantém o arquivo parcial.                                                    |
| `STREMIO_MCP_REQUEST_TIMEOUT_MS` | `15000`                      | Tempo limite das requisições ao catálogo, aos addons e ao servidor.                                                             |

**Como encontrar a chave da sua conta.** Entre em
[web.stremio.com](https://web.stremio.com), abra o console do navegador e
execute:

```js
JSON.parse(localStorage.getItem("profile")).auth.key;
```

Trate a chave como uma senha. As ferramentas da biblioteca precisam dela. Só
para baixar, `STREMIO_ADDONS` basta, e assim o servidor não guarda nenhuma
credencial da conta.

## Ferramentas

| Ferramenta                | O que faz                                                                    | Muda alguma coisa?          |
| ------------------------- | ---------------------------------------------------------------------------- | --------------------------- |
| `stremio_search`          | Encontra filmes ou séries pelo nome, com id do IMDb e ano.                   | Não                         |
| `stremio_streams`         | Lista os streams de torrent de um título, do maior número de pares ao menor. | Não                         |
| `stremio_download`        | Baixa um título: pelo nome, pelo id do IMDb ou um torrent exato.             | Inicia um download          |
| `stremio_downloads`       | Informa o progresso: estado, percentual, velocidade, tempo restante, pares.  | Não                         |
| `stremio_cancel_download` | Para um download; pode apagar o arquivo parcial.                             | Para um download            |
| `stremio_status`          | Verifica o Stremio, os addons e a pasta de downloads.                        | Não                         |
| `stremio_open`            | Abre a página de um título no aplicativo do Stremio.                         | Muda a página do aplicativo |

### A sua biblioteca

| Ferramenta                  | O que responde                                                                                                                                           | Precisa da chave da conta?            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `stremio_library`           | O que a conta guarda e o que foi assistido: status, progresso, episódio atual, vezes e tempo assistido, última vez, data de inclusão.                    | Sim                                   |
| `stremio_continue_watching` | Os títulos com um ponto de onde continuar, pela regra da fileira "Continue Watching" do aplicativo.                                                      | Sim                                   |
| `stremio_series_progress`   | Uma série, episódio por episódio: lançados, assistidos e restantes por temporada, o episódio pela metade, o próximo não assistido, o próximo lançamento. | Sim                                   |
| `stremio_new_episodes`      | Episódios lançados desde a última vez que cada série da biblioteca foi assistida.                                                                        | Sim                                   |
| `stremio_upcoming_episodes` | O calendário de lançamentos das séries da biblioteca.                                                                                                    | Sim                                   |
| `stremio_watch_stats`       | Totais: títulos por tipo e status, tempo assistido, os títulos com mais tempo, títulos por mês.                                                          | Sim                                   |
| `stremio_discover`          | Percorre o catálogo Cinemeta: populares, novidades de um ano, destaques, por gênero.                                                                     | Não; com ela, marca o que você já tem |

As ferramentas da biblioteca só leem: nenhuma adiciona um título, marca como
assistido ou altera a conta. O Stremio guarda um estado por título, não um
registro de reproduções: o tempo assistido é um total por título, e
`last_watched` é só a última vez. Quando as marcas de episódios assistidos não
se encaixam na lista de episódios do catálogo, as contagens são informadas como
desconhecidas, nunca como zero.

## O que significa "mais peers"

O protocolo de addons do Stremio não tem um campo para o número de pares. Os
addons que conhecem esse número o escrevem na descrição do stream. O servidor lê
estas formas:

| Forma na descrição                                        | Exemplo        |
| --------------------------------------------------------- | -------------- |
| Um símbolo de pessoa, grupo ou broto, e um número         | `👤 214`       |
| `Seeders`, `Seeds` ou `Peers`, um `:` ou `=`, e um número | `Seeders: 214` |
| Um número e depois `seeders`, `seeds` ou `peers`          | `214 seeders`  |
| `S:` e um número, com um `L:` opcional                    | `S: 214 L: 9`  |

O número é o que o addon informa, não uma medição. Streams sem número ficam no
fim e, quando nenhum tem número, `stremio_download` não inicia nada e devolve a
lista.

## Bom saber

- **O Stremio precisa estar em execução.** O servidor de streaming pertence ao
  aplicativo.
- **Os limites de velocidade do Stremio se aplicam.** Eles são definidos nas
  configurações do aplicativo.
- **Uso responsável.** Este servidor baixa o que os seus addons oferecem. Você é
  responsável pelo que baixa e por ter o direito de baixar onde mora.
- **Sem afiliação.** É um projeto independente. Não é afiliado ao Stremio, nem
  endossado ou mantido pelo Stremio.

Para a arquitetura, a segurança e o desenvolvimento, veja o
[README em inglês](../../README.md).

## Licença

[MIT](../../LICENSE)
