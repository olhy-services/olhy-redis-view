# olhy-redis-view

Ver, gerenciar e consultar bancos **Redis** (e compatíveis: Valkey, KeyDB, Dragonfly)
pelo navegador. Um comando sobe um servidor local e abre a interface; nada sai do
seu computador além da conexão com o próprio Redis.

> **English summary:** a local-first, browser-based Redis GUI (keys browser with tree
> view and binary-safe editors for every type, workbench with autocomplete, Pub/Sub,
> MONITOR, server dashboard, slowlog, CONFIG, memory analysis, bulk delete,
> export/import). Runs on `127.0.0.1`, supports standalone, Sentinel, Cluster, TLS and
> SSH tunnels. UI in Brazilian Portuguese. MIT licensed.

```bash
git clone https://github.com/olhy-services/olhy-redis-view.git
cd olhy-redis-view && pnpm install && pnpm build
pnpm start -- redis://127.0.0.1:6379
```

## O que ele faz

**Chaves**
- Lista com `SCAN` (nunca `KEYS`), em páginas, com filtro por padrão e por tipo.
  Digitar `pedido` vira `*pedido*`; um nome exato abre direto a chave.
- Visão em **árvore** pelo separador (`:` por padrão, configurável) ou lista plana,
  com milhares de linhas sem travar (lista virtual).
- Editor para cada tipo: **string, hash, list, set, sorted set, stream** (entradas,
  grupos de consumidores, `XTRIM`) e **RedisJSON**.
- Valores vistos como texto, JSON formatado, hex, base64, **gzip/deflate** e
  **MessagePack**, com detecção automática. Tudo binário-seguro: chave ou valor com
  bytes inválidos em UTF-8 é mostrado e salvo sem corromper.
- TTL, renomear, duplicar (`COPY`), apagar, criar chave com TTL.
- Ações em massa: selecionar várias chaves, apagar uma pasta inteira, **apagar por
  padrão** (com simulação antes, contando quantas seriam apagadas).
- **Exportar** chaves (`DUMP` + TTL em JSON) e **importar** (`RESTORE`) entre
  servidores ou bancos.

**Workbench**
- Editor de comandos com sintaxe do `redis-cli` (aspas, escapes `\x00`), uma linha
  por comando, `Ctrl+Enter` roda tudo ou só o trecho selecionado.
- Autocomplete com a lista de comandos **do próprio servidor** (`COMMAND DOCS`),
  incluindo módulos, e a sintaxe do comando atual embaixo do editor.
- Resultado como texto (igual ao `redis-cli`) ou JSON, histórico por conexão.
- Comandos bloqueantes (`BLPOP`, `XREAD BLOCK`…) rodam numa conexão separada com
  limite de 60 s.

**Pub/Sub e Monitor**
- Assinar canais (`SUBSCRIBE`) e padrões (`PSUBSCRIBE`), ver as mensagens chegando,
  pausar, filtrar, publicar e ver os canais com assinantes.
- `MONITOR` ao vivo com filtro; para sozinho em 15 minutos porque pesa no servidor.

**Servidor**
- Visão geral com gráficos dos últimos 2 minutos: comandos/s, memória, clientes,
  rede e taxa de acerto, mais persistência, replicação e bancos.
- Clientes conectados (com `CLIENT KILL`), slowlog (com reset), `CONFIG GET/SET` e o
  `INFO` completo pesquisável.
- **Análise de memória**: varre com `SCAN` + `MEMORY USAGE` e mostra o que ocupa
  memória por tipo, por prefixo, por faixa de TTL e as maiores chaves.

**Conexões**
- Standalone, **Sentinel** e **Cluster** (navegação por todos os nós mestres).
- Usuário/senha (ACL), **TLS** (CA, certificado de cliente, SNI) e **túnel SSH** (senha
  ou chave).
- Colar uma URL `redis://` ou `rediss://` preenche o formulário.
- Senhas guardadas só no seu computador (`~/.olhy-redis-view/connections.json`,
  permissão `0600`) e nunca devolvidas para o navegador.

**Proteções**
- **Ambiente** por conexão. Em **produção**, toda ação que apaga ou altera em massa
  pede para digitar o nome da conexão.
- **Somente leitura**: bloqueia qualquer escrita, inclusive no Workbench (o servidor
  consulta `COMMAND INFO` para saber se o comando escreve).
- Comandos perigosos (`FLUSHALL`, `FLUSHDB`, `KEYS`, `SHUTDOWN`, `DEBUG`…) sempre
  pedem confirmação.

## Uso

Precisa de Node 22 ou mais novo e pnpm. Depois do `pnpm install && pnpm build`:

```bash
pnpm start                                   # abre a lista de conexões
pnpm start -- redis://:senha@host:6379/0
REDIS_URL=rediss://cache.exemplo.com:6380 pnpm start -- --read-only
```

Para ter o comando `olhy-redis-view` no terminal, rode `pnpm link --global` na pasta.

| Opção | O que faz |
| --- | --- |
| `redis://…` ou `--url` | Abre já com esta conexão. Ela é temporária: não fica salva. |
| `--read-only` | A conexão da URL abre em modo somente leitura. |
| `--port <n>` | Porta da interface (padrão `4800`). |
| `--no-open` | Não abre o navegador sozinho. |

| Variável | O que faz |
| --- | --- |
| `REDIS_URL` | Mesmo que passar a URL na linha de comando. |
| `REDIS_VIEW_HOME` | Pasta onde ficam as conexões salvas (padrão `~/.olhy-redis-view`). |

### Atalhos

| Onde | Tecla | Ação |
| --- | --- | --- |
| Workbench | `Ctrl+Enter` | Rodar tudo ou o trecho selecionado |
| Workbench | `Tab` / `↑` `↓` / `Esc` | Completar comando / escolher / fechar sugestões |
| Editor de valor | `Ctrl+S` | Salvar |
| Diálogos | `Esc` | Fechar |

## Desenvolvimento

```bash
pnpm install
pnpm dev          # servidor + Vite com recarga, http://127.0.0.1:4800
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

Para testar sem mexer em nenhum Redis seu:

```bash
docker run --rm -p 127.0.0.1:6390:6379 redis:7
pnpm dev -- redis://127.0.0.1:6390
```

Como o código está organizado: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Regras visuais: [DESIGN.md](DESIGN.md). Como contribuir: [CONTRIBUTING.md](CONTRIBUTING.md).

## Segurança

O servidor escuta só em `127.0.0.1`, recusa `Host` que não seja local (DNS
rebinding) e só aceita comandos vindos da própria página. Detalhes e como reportar
falhas: [SECURITY.md](SECURITY.md).

## Licença

[MIT](LICENSE)
