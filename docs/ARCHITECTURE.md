# Arquitetura do olhy-redis-view

Um processo Node local fala com o Redis; a página React só pede e mostra. Toda
conexão, senha e comando passa pelo servidor local, nunca direto do navegador.

```
 Navegador (React 19)                  Computador (Node 22)                         Redis
┌────────────────────────┐  /api/*   ┌────────────────────────────────┐
│ App.tsx (rota na URL)  │ ────────▶ │ http.ts  rotas + Zod + guardas │
│  ├ keys/   Chaves      │           │  ├ store.ts   connections.json │
│  ├ BenchTab Workbench  │           │  ├ redis.ts   ConnectionManager┼──▶ standalone / Sentinel / Cluster
│  ├ PubSubTab, Monitor  │ ◀── SSE ─ │  │             └ ssh.ts túnel ─┼──▶ (via SSH)
│  ├ server/ Servidor    │           │  ├ keys.ts    SCAN, valores, ops
│  └ AnalysisTab         │ ◀─ poll ─ │  ├ commands.ts Workbench       │
└────────────────────────┘ /api/jobs │  ├ server-info.ts INFO/CONFIG… │
                                     │  ├ jobs.ts    tarefas longas   │
                                     │  └ streams.ts Pub/Sub, MONITOR │
                                     └────────────────────────────────┘
```

## Pastas

| Pasta | Papel |
|---|---|
| `src/server/` | Servidor HTTP, conexões Redis, tarefas longas e fluxos SSE. Roda com `tsx` (sem build). |
| `src/web/` | Interface React. Em dev, servida pelo Vite em modo middleware; em produção, de `dist/web`. |
| `src/shared/` | Contratos Zod (`schema.ts`) e funções puras usadas pelos dois lados: bytes/base64, tokenizador no estilo `redis-cli`, parser de `INFO`, URL `redis://`, formatos de valor. |
| `bin/` | Ponto de entrada do comando `olhy-redis-view`. |

## Decisões

**Binário-seguro de ponta a ponta.** Redis guarda bytes, não texto. Chaves e valores
viajam em base64 (`{ b64, size, truncated }`), o servidor usa `callBuffer` do ioredis e
a interface decide como mostrar (texto, hex, JSON, gzip, MessagePack). Uma chave com
bytes inválidos em UTF-8 pode ser aberta, editada e apagada sem virar `�`.

**Nada de `KEYS`.** A lista usa `SCAN` com orçamento de tempo por requisição e devolve
o cursor para a próxima página. Em Cluster o cursor é composto (`nó:cursor`) e anda
pelos mestres um de cada vez. Redis anterior ao 6 não tem `SCAN … TYPE`: o servidor
detecta e filtra com `TYPE` por chave.

**Conexões reaproveitadas.** `ConnectionManager` guarda um cliente por conexão e banco
(`SELECT` não existe no Workbench: o banco vem da interface) e fecha os parados há 10
minutos. Comandos bloqueantes (`BLPOP`, `XREAD BLOCK`…) e fluxos (Pub/Sub, MONITOR)
usam uma conexão dedicada, para não travar as outras requisições.

**Workbench seguro.** `commands.ts` tokeniza a linha como o `redis-cli`, consulta
`COMMAND INFO` para saber se o comando escreve e:
- recusa comandos que quebrariam a conexão gerenciada (`SUBSCRIBE`, `MONITOR`,
  `SELECT`, `MULTI`, `HELLO`, `AUTH`…), apontando a aba certa;
- devolve `409 CONFIRM` para os perigosos (`FLUSHALL`, `KEYS`, `SHUTDOWN`…) e
  `409 CONFIRM_NAME` para qualquer escrita em produção;
- devolve `403 READ_ONLY` para escrita em conexão somente leitura.

A interface trata esses códigos abrindo o diálogo de confirmação e repetindo a
chamada com `confirmed`/`confirmName`.

**Tarefas longas** (apagar por padrão, exportar, importar, análise de memória) rodam
em `jobs.ts`, em lotes, com progresso consultado por `GET /api/jobs/:id` e
cancelamento. Resultado fica 30 minutos em memória; a exportação vira um download.

**Fluxos ao vivo** (`streams.ts`) usam Server-Sent Events. Mensagens são agrupadas a
cada 150 ms; se o navegador não acompanhar, o excesso é descartado e contado. O
MONITOR para sozinho em 15 minutos.

## Guardas do servidor (`http.ts`)

1. `Host` precisa ser local (contra DNS rebinding).
2. Métodos que mudam algo exigem `Origin` igual ao servidor e `Content-Type:
   application/json`.
3. Corpo e parâmetros passam por Zod; corpo limitado a 8 MB (importação: 512 MB).
4. `writable(t)` barra escrita em conexão somente leitura; `typed(t, nome)` exige o
   nome da conexão em produção.
5. Senhas nunca saem em resposta: o resumo da conexão só diz `hasPassword`.

## Interface

- Rota na URL (`?c=<conexão>&db=<n>&tab=<aba>`): dá para recarregar ou guardar o link.
- Abas carregadas sob demanda (`React.lazy`) e mantidas montadas depois de abertas,
  para não perder o que estava na tela (assinatura, resultado, filtro).
- Lista de chaves virtual (`VirtualList`) e árvore montada a partir do separador da
  conexão (`tree.ts`).
- Estado vindo de requisições usa a "etiqueta" da requisição (`rev`) para descartar
  respostas antigas, sem `setState` síncrono dentro de efeitos.
