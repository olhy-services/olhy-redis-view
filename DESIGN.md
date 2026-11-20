# DESIGN.md — olhy-redis-view

Ferramenta de trabalho diário: densa, neutra, o dado é o protagonista.

- **Tokens** em `src/web/styles.css` (`:root`, tema escuro via `prefers-color-scheme`).
  Nada de cor solta em componente.
- **`--primary`** só na ação principal da tela (Rodar, Assinar, Analisar, Salvar).
  Nunca decorativo.
- **Vermelho (`--danger`)** só em ação que apaga/derruba e em erro. Apagar fica no fim
  da barra, longe das ações comuns.
- **Status** sempre com cor + texto: ponto verde "Ouvindo"/"Gravando", badge de
  ambiente e "somente leitura" no topo.
- **`--series-1`/`--series-2`** só em gráficos e barras de proporção.
- **`--mono`** para chaves, valores, comandos, endereços e parâmetros.
- Nada de gradiente, sombra colorida, blur, ícone decorativo ou animação gratuita. A
  única transição é a barra de progresso, que representa trabalho real.
- Ícone só ao lado de texto ou com `aria-label`/`title` quando sozinho.
- Confirmações em `<dialog>` próprio (nunca `window.confirm`); em produção, digitar o
  nome da conexão.
- Textos em português do Brasil, diretos, dizendo o efeito ("Apagar 300 chaves"), não o
  mecanismo.
