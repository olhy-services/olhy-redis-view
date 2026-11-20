# Como contribuir

Obrigado pelo interesse! Issues e pull requests são bem-vindos.

## Preparar o ambiente

```bash
git clone https://github.com/olhy-services/olhy-redis-view.git
cd olhy-redis-view
pnpm install   # Node 22+ (veja .nvmrc)
pnpm dev       # http://127.0.0.1:4800, recarrega ao salvar
```

Para testar, suba um Redis descartável (não use o seu de trabalho):

```bash
docker run --rm -p 127.0.0.1:6390:6379 redis:7
pnpm dev -- redis://127.0.0.1:6390
```

Para Cluster, Sentinel e módulos (RedisJSON) use as imagens `redis/redis-stack` ou
`bitnami/redis-cluster`.

## Antes de abrir o PR

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

O CI roda esses quatro comandos e precisa passar.

## Regras do código

- **TypeScript estrito, sem `any` e sem forçar tipo** (`as X`, `!`, `@ts-ignore`).
  Só `as const` é aceito. Dado de fora (rede, respostas do Redis, JSON de
  arquivo de importação) entra como `unknown` e passa por Zod.
- **Contratos em `src/shared/schema.ts`.** Rota nova tem schema de entrada e de
  saída; não escreva interface à mão duplicando um schema.
- **Binário-seguro:** chave e valor trafegam em base64 e o servidor usa
  `callBuffer`. Nunca converta para string no meio do caminho.
- **Nada de `KEYS`:** listagem e tarefas em massa usam `SCAN` com orçamento de tempo,
  em Cluster por nó mestre.
- **Escrita passa por `writable()`/`typed()`** em `http.ts` (somente leitura e
  confirmação de produção). Ação nova que apaga ou altera em massa também.
- **Parsers puros** (`src/shared`) vêm com teste em `shared.test.ts`.
- **Interface:** siga o [DESIGN.md](DESIGN.md). Textos e erros em português do Brasil.

## Commits

Mensagens curtas no imperativo, descrevendo o efeito. Exemplos:
`corrige TTL perdido ao renomear`, `adiciona visualização de bitmap`.

Ao contribuir, você concorda que seu código seja distribuído sob a [licença MIT](LICENSE).
