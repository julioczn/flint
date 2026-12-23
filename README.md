# Flint

Cliente de API para desktop: HTTP, GraphQL, JSON-RPC, gRPC e WebSocket. Irmão do Graphite, com a mesma cara e a mesma ideia de agente e MCP. Uma requisição por vez na tela, sem tabs.

```sh
npm install
npm start        # compila e abre
npm run dev      # com recarga automática
npm test         # testes, sem rede externa
npm run dist:mac # instalador em release/
```

Se o `npm install` não baixar o Electron, rode `node node_modules/electron/install.js`.

## Usar

- **⌘N** cria uma requisição. Cole uma URL ou um comando cURL no campo de endereço. **⌘Enter** envia.
- O seletor à esquerda da URL escolhe o método HTTP ou o protocolo. `ws://` e `grpc://` trocam sozinhos.
- Tudo é salvo enquanto você digita. **⌘K** vai para qualquer requisição ou ambiente; **⌘[** e **⌘]** voltam e avançam.
- Ao renomear, `pasta/nome` move a requisição para a pasta. Também dá para arrastar.
- Importa cURL e arquivos do Postman (collection v2 e ambiente).

**Variáveis**: `{{nome}}` em qualquer campo, com o valor do ambiente ativo. Prontas: `{{$uuid}}`, `{{$timestamp}}`, `{{$isoDate}}`, `{{$randomInt}}`. Em "Guardar da resposta", um caminho como `data.token` vira variável depois de cada envio com sucesso.

**GraphQL**: "Buscar schema" liga o autocomplete. **gRPC**: os métodos vêm da reflection do servidor ou de um `.proto`; uma lista JSON envia várias mensagens.

## GitHub

Collections, ambientes e `.proto` ficam num repositório **privado**, em YAML, um arquivo por requisição. Entre com o login do `gh` ou com um token (Contents: Read and write). A sincronização roda 15 s depois de editar, ao abrir e a cada 10 minutos. Se a mesma requisição mudar dos dois lados no mesmo campo, ficam as duas: a do repositório ganha "(GitHub)" no nome.

**Segredos não vão para o GitHub**: variáveis com cadeado e credenciais digitadas em autenticação, headers, parâmetros e campos com nome de credencial. Ficam cifrados neste computador; cada pessoa preenche os seus. Texto no corpo ou na URL vai como está: ali, use `{{variavel}}`.

## Agentes

- **Assistente** (⌘J): usa a sua chave da Anthropic ou um provedor compatível com OpenAI, inclusive local.
- **MCP**: ligue em "Agentes externos" e cole a configuração no Claude Code, Cursor, VS Code ou Claude Desktop. Só aceita conexões deste computador, com token.

GET, HEAD, OPTIONS e queries GraphQL saem direto. O resto pede a sua aprovação, assim como mudar uma requisição salva ou uma variável, ou levar um segredo a um servidor que você ainda não usou. Agentes não veem o valor dos segredos.

## Código

- `shared/`: modelo, variáveis, segredos e importadores, usados pelos dois lados
- `electron/net/`: protocolos · `electron/ai/`: ferramentas, aprovações, MCP e assistente · `electron/github-sync.cts`
- `src/`: interface em Vue

`FLINT_PROFILE_DIR` usa outro perfil; `FLINT_GITHUB_API` aponta para outra API do GitHub.
