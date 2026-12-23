<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Flint logo">
</p>

<h1 align="center">Flint</h1>

<p align="center">
  Cliente de API gratuito e aberto para HTTP, GraphQL, JSON-RPC, gRPC, WebSocket e Socket.IO.<br>
  Uma requisição por vez, com assistente de AI e servidor MCP. Irmão do <a href="https://github.com/julioczn/graphite">Graphite</a>.
</p>

<p align="center">
  <a href="https://github.com/julioczn/flint/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/julioczn/flint/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-555"></a>
</p>

<p align="center">
  <a href="https://github.com/julioczn/flint/releases/latest">Baixar</a> ·
  <a href="README.md">English</a>
</p>

![Flint](docs/assets/screenshots/http.png)

## Instalar

Baixe a versão mais recente em **[Releases](https://github.com/julioczn/flint/releases/latest)**. O Flint ainda não se
atualiza sozinho: para atualizar, instale a versão nova por cima.

- **macOS**: abra o `-arm64.dmg` (Apple Silicon) ou o `-x64.dmg` (Intel) e arraste para Aplicativos. O app não é
  notarizado: na primeira vez, use **Ajustes do Sistema → Privacidade e Segurança → Abrir Mesmo Assim** ou rode
  `xattr -dr com.apple.quarantine /Applications/Flint.app`.
- **Windows** (x64, 10 ou 11): `Flint-Setup-<versão>.exe`, sem precisar de administrador, ou o `-win-x64.zip` portátil.
  Ainda sem assinatura: se o SmartScreen barrar, clique em **Mais informações → Executar assim mesmo**.
- **Linux** (x64): `.deb`, `.rpm`, `.pacman` ou o `.AppImage` portátil. O pacote se chama `flint-apiclient`, e o comando
  é `flint`. Os segredos são cifrados com o chaveiro do sistema (GNOME Keyring, KWallet); sem ele, ficam só ofuscados.

## Compilar

Precisa do Node.js 22.18+.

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
- Importa o que o Insomnia, o Bruno, o Yaak e o Thunder Client guardam no computador (acha sozinho), a sua conta do
  Postman ou arquivos: Postman, Insomnia, Bruno, Yaak, Hoppscotch, Thunder Client, OpenAPI/Swagger, HAR e `.http`.
  Scripts e testes não são importados. O menu da collection exporta para o Postman ou como pasta YAML, sem os segredos.

**Variáveis**: `{{nome}}` em qualquer campo, com o valor do ambiente ativo. Prontas: `{{$uuid}}`, `{{$timestamp}}`, `{{$isoDate}}`, `{{$randomInt}}`. Em "Capturar", um caminho como `data.token` vira variável depois de cada envio com sucesso.

**Testes**: na aba "Testes", confira status, tempo, header, corpo ou um valor do JSON, sem código. "Rodar a collection…", no menu dela, envia tudo em sequência, na ordem da lista.

**Autenticação**: Bearer, Basic, API key e OAuth 2 (client credentials, login pelo navegador com PKCE e senha). O token é guardado cifrado e renovado sozinho.

**Rede** (ícone do globo): cookies, proxy (o do sistema ou outro), autoridade própria e certificado de cliente por servidor.

**Resposta**: filtre o JSON com caminhos como `items[*].name`, `..email` ou `items[?(@.price > 10)]`. Em Opções, copie a requisição como cURL, JavaScript, Python ou Go.

**GraphQL**: "Buscar schema" liga o autocomplete. **gRPC**: os métodos vêm da reflection do servidor ou de um `.proto`; uma lista JSON envia várias mensagens.

**Socket.IO** (servidores 3 e 4): o caminho da URL é o namespace, o token vai na aba Handshake e uma lista JSON envia vários argumentos.

## GitHub

Collections, ambientes e `.proto` ficam num repositório **privado**, em YAML, um arquivo por requisição. Entre com o login do `gh` ou com um token (Contents: Read and write). A sincronização roda 15 s depois de editar, ao abrir e a cada 10 minutos. Se a mesma requisição mudar dos dois lados no mesmo campo, ficam as duas: a do repositório ganha "(GitHub)" no nome.

**Segredos não vão para o GitHub**: variáveis com cadeado e credenciais digitadas em autenticação, headers, parâmetros e campos com nome de credencial. Ficam cifrados neste computador; cada pessoa preenche os seus. Texto no corpo ou na URL vai como está: ali, use `{{variavel}}`.

## Linha de comando

O `flint-cli.mjs`, anexado a cada release, roda o repositório sincronizado ou uma pasta exportada e confere os testes. Só precisa do Node.js 22+.

```sh
node flint-cli.mjs run ./minha-api --env produção --junit resultado.xml
```

Sai com 1 se algo falhar. Os segredos não estão nos arquivos: passe cada um por `--var nome=valor` ou na variável de ambiente `FLINT_VAR_<NOME>`. WebSocket e Socket.IO são pulados, e o login OAuth pelo navegador não funciona ali. Veja as outras opções em `--help`.

## Agentes

![Um agente pede aprovação](docs/assets/screenshots/approval.png)

- **Assistente** (⌘J): usa a sua chave da Anthropic ou um provedor compatível com OpenAI, inclusive local.
- **MCP**: ligue em "Agentes externos" e cole a configuração no Claude Code, Cursor, VS Code ou Claude Desktop. Só aceita conexões deste computador, com token.

GET, HEAD, OPTIONS e queries GraphQL saem direto. O resto pede a sua aprovação, assim como mudar uma requisição salva ou uma variável, ou levar um segredo a um servidor que você ainda não usou. Agentes não veem o valor dos segredos.

## Código

- `shared/`: modelo, variáveis, segredos e importadores, usados pelos dois lados
- `electron/net/`: protocolos · `electron/ai/`: ferramentas, aprovações, MCP e assistente · `electron/github-sync.cts`
- `src/`: interface em Vue

`FLINT_PROFILE_DIR` usa outro perfil; `FLINT_GITHUB_API` aponta para outra API do GitHub.

Para contribuir, veja [CONTRIBUTING.md](CONTRIBUTING.md). Falhas de segurança: [SECURITY.md](SECURITY.md). Licença [MIT](LICENSE).
