# Segurança

## Versões com suporte

Só a branch `main` recebe correções.

## Como reportar

Não abra issue pública para falha de segurança. Use o
[reporte privado do GitHub](https://github.com/olhy-services/olhy-redis-view/security/advisories/new).
Responderemos em até 5 dias úteis.

Inclua: o que um atacante consegue fazer, os passos para reproduzir e a versão
(commit) testada.

## Modelo de ameaça

O olhy-redis-view guarda credenciais de bancos e executa qualquer comando Redis em
nome de quem usa. Por isso ele é pensado para rodar **só no computador de quem usa**:

- O servidor escuta em `127.0.0.1`.
- Requisições com `Host` diferente de `localhost`/`127.0.0.1`/`[::1]` são recusadas
  (proteção contra DNS rebinding).
- `POST`/`PUT`/`DELETE` só são aceitos com `Origin` igual ao servidor e corpo
  `application/json`, então um site aberto em outra aba não consegue mandar comandos.
- A página é servida com Content-Security-Policy restrita.
- Toda entrada é validada com Zod; chaves e valores trafegam em base64.
- Senhas, senhas do Sentinel e do SSH ficam em `connections.json` (permissão `0600`,
  pasta `0700`) e **nunca** voltam para o navegador; a interface só sabe se existe
  uma senha salva.
- Conexões marcadas como somente leitura são bloqueadas **no servidor**, não só na
  interface.

As senhas ficam em texto no arquivo local, como no `~/.redis-cli` ou nos clientes
desktop. Quem já tem acesso ao seu usuário no computador está fora do escopo.
