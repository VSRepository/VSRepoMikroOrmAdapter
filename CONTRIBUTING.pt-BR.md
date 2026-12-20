# Contribuindo com o VSRepoMikroOrmAdapter

🇧🇷 Português | [🇺🇸 English](./CONTRIBUTING.md)

Contribuições são muito bem-vindas — bug reports, features e documentação. Este repositório é o **adapter do Mikro ORM 7** (`@vsrepo/mikro-orm-adapter`) para o [VSRepository](https://github.com/VSRepository/VSRepository); saber a qual metade a sua mudança pertence é o caminho mais rápido para ela ser aceita.

## Escopo: este adapter vs. o core

| Sua mudança pertence a…                                             | Quando                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **este repositório (`@vsrepo/mikro-orm-adapter`)**                  | Qualquer coisa específica do Mikro ORM: traduzir `VSRepoWhere`, `Ordering`, `Pagination`, `select`/`relations` para chamadas do `EntityManager`, native queries e query builder, locks, os helpers de merge de `Collection`/`Reference`, mapear erros do Mikro ORM e dos drivers, limitações por provider. |
| **[core (`vsrepo`)](https://github.com/VSRepository/VSRepository)** | A classe do repository, os decorators `@DynamicMethod`/`@QueryMethod`, o motor de parsing de nomes, os query builders, soft-delete, logging e o próprio contrato `VSRepoAdapter`.                                                                                                                          |

Se um comportamento é igual para qualquer ORM, ele provavelmente pertence ao core. Na dúvida, abra uma issue aqui e a gente resolve.

## Reportando um bug

Abra uma **Issue** usando o [formulário de bug report](https://github.com/VSRepository/VSRepoMikroOrmAdapter/issues/new?template=bug_report.yml), que pede:

1. Versões do `vsrepo`, do adapter, do Mikro ORM, do driver e do Node.js, e o banco de dados.
2. O que você esperava e o que aconteceu.
3. Uma reprodução mínima: as entidades, o repository e a chamada que se comporta mal.
4. O erro completo, incluindo a stack e qualquer `VSRepoAdapterError`/`AdapterErrorCode`.

## Pedindo uma feature

Abra uma **Issue** com o [formulário de feature request](https://github.com/VSRepository/VSRepoMikroOrmAdapter/issues/new?template=feature_request.yml), descrevendo o caso de uso. Confira antes o [escopo](#escopo-este-adapter-vs-o-core).

## Enviando um pull request

1. Faça um **fork** do projeto e clone o seu fork.
2. **Crie uma branch** a partir da `main`, com o nome da mudança.
3. **Faça a mudança.** Mantenha o histórico de commits legível — [Conventional Commits](https://www.conventionalcommits.org/), com a descrição escrita em português, como o resto do histórico.
4. **Rode o gate local**: `bun run full-validation` (typecheck + lint + format:check + testes unitários). Se a mudança mexe no comportamento com o banco, rode também os testes de integração dos bancos afetados (veja [Testes de integração](#testes-de-integração)).
5. Faça o **push** da branch e abra um **Pull Request** para a `main`.

Uma boa descrição de PR responde:

- **O que** mudou e **por quê** — o problema, não só o diff.
- **Como** você verificou — quais testes foram adicionados, o que você rodou e em quais bancos.
- **Se quebra alguma coisa** — um tipo de retorno alterado, uma option renomeada, uma validação que agora lança erro onde antes não lançava.
- **Os dois idiomas** — se você mexeu no README, as versões em inglês e em português mudam juntas, no mesmo PR.
- **Uma entrada no `CHANGELOG.md`**, se a mudança é visível para quem usa (seções em inglês e em português). Mudanças só de documentação e internas não precisam.

## Revisão

Todo PR roda a suíte completa de CI antes de poder ser mergeado, e todo PR recebe uma revisão.

## Código de conduta

Seja respeitoso e assuma boa-fé. Revisões são sobre o código, não sobre quem o escreveu. Assédio ou ataques pessoais de qualquer tipo não são tolerados em issues, PRs ou discussões.

## Reportando um problema de segurança

Por favor, não abra uma issue pública para uma vulnerabilidade. Reporte em privado, como descrito na [política de segurança](./SECURITY.pt-BR.md).

---

## Configurando o ambiente

| Ferramenta | Versão |
| ---------- | ------ |
| Node.js    | 22+    |
| Bun        | latest |
| TypeScript | 7.x    |

```bash
bun install
```

## Scripts

| Script                     | O que faz                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `bun run full-validation`  | `typecheck` + `lint` + `format:check` + `test` — o gate a rodar antes de abrir um PR.                  |
| `bun run build`            | `clean` + `tsc -p tsconfig.build.json` — compila `src/` em `dist/`.                                    |
| `bun run test`             | `vitest run` — roda todo `src/**/*.spec.ts` uma vez (testes unitários, não precisam de banco).         |
| `bun run test:cov`         | O mesmo, com relatório de cobertura. O `test:watch` roda em modo watch.                                |
| `bun run typecheck`        | `tsc --noEmit` — validação de tipos.                                                                   |
| `bun run lint`             | `oxlint --type-aware src/ test/` (o `lint:fix` aplica as correções seguras).                           |
| `bun run format:check`     | Prettier em modo de checagem sobre `src/**/*.ts` e `test/**/*.ts` (o `format` escreve).                |
| `bun run format:docs`      | Prettier sobre os `*.md` da raiz — rode depois de editar a documentação (o `format:docs:check` checa). |
| `bun run test:integration` | Testes de integração contra bancos reais (veja abaixo).                                                |

Os demais scripts (`test:integration:<banco>`, `prepack`, ...) estão no [`package.json`](./package.json).

## Testes de integração

Os testes unitários ficam ao lado do código, como arquivos `*.spec.ts` em `src/`, e não precisam de banco. Os testes de integração ficam em `test/<banco>/` e compartilham uma suíte (`test/shared/adapter-integration.suite.ts`), então um comportamento é verificado da mesma forma em todos os bancos. Cada banco declara suas `capabilities` (por exemplo, se tem `RETURNING`), e é assim que a suíte sabe o que esperar dele.

- **SQLite, sql.js, libSQL e PGlite** rodam em memória e não precisam de nada — sempre rodam.
- **PostgreSQL, MySQL, MariaDB, SQL Server e Oracle** precisam de um servidor rodando. Uma suíte cujas variáveis não estão definidas é pulada, então você só precisa dos bancos em que realmente quer testar.

Para rodá-los:

1. Copie o `.env.example` para `.env` e preencha as variáveis de conexão dos bancos que você tem rodando.
2. Rode os testes:

    ```bash
    bun run test:integration:sqlite
    bun run test:integration:postgres
    # também: :sqljs, :libsql, :pglite, :mysql, :mariadb, :mssql, :oracledb — ou `bun run test:integration` para todos
    ```

O CI roda a matriz completa no seu pull request, então você não precisa de todos os bancos localmente. Cubra os que a sua mudança pode afetar — o comportamento que difere entre eles está documentado em [Limitações por provider](./README.pt-BR.md#limitações-por-provider).

## Estrutura do repositório

```text
src/
  index.ts                  # ponto de entrada público
  mikro-orm.adapter.ts      # o adapter: implementa o contrato VSRepoAdapter em cima do Mikro ORM 7
  parsers/                  # parsers de where, order-by, pagination, select, relations e relations-options
  resolvers/                # options do adapter/de leitura, isolation level, resolução de provider, mapeamento de erros do Mikro ORM
  validators/               # validadores de valores
  types/                    # tipos públicos e internos
  utils/                    # campos da entidade, helpers de merge, escape de LIKE, populate, helper de transaction
  **/*.spec.ts              # Vitest — testes unitários ficam ao lado do código que cobrem
test/
  <banco>/                  # testes de integração por banco
  shared/                   # a suíte compartilhada por todos os bancos
```

O `src/index.ts` é a única superfície pública: tudo que não é re-exportado por ele é interno.

## Convenções

- **Formatação** — Prettier (veja o [.prettierrc](./.prettierrc)).
- **Lint** — oxlint (veja o [.oxlintrc.json](./.oxlintrc.json)).
- **Commits** — [Conventional Commits](https://www.conventionalcommits.org/), com a descrição escrita em português: `feat:`, `fix(scope):`, `docs:`, `test:`, `build:`, `ci:`, `style:`, `chore:`, e `version: X.Y.Z` para o bump de release.
- **Docs** — o README e o CHANGELOG existem em inglês e em português, e mudar um é mudar os dois.

## CI

O `.github/workflows/ci.yml` roda em todo push e pull request para a `main`, com `concurrency` cancelando qualquer execução em andamento para a mesma ref.

| Job                    | Roda                                                                                | Depende de     |
| ---------------------- | ----------------------------------------------------------------------------------- | -------------- |
| `lint`                 | Typecheck, `bun run lint` e `bun run format:check`                                  | —              |
| `test`                 | Testes unitários no Node 22, 24 e 26                                                | —              |
| `integration`          | Testes de integração de SQLite, sql.js, libSQL, PGlite, PostgreSQL, MySQL e MariaDB | `lint`, `test` |
| `integration-mssql`    | Testes de integração do SQL Server (isolado: a imagem é pesada e lenta)             | `lint`, `test` |
| `integration-oracledb` | Testes de integração do Oracle (isolado pelo mesmo motivo)                          | `lint`, `test` |
| `build`                | `bun run build`, depois sobe o `dist/` como artefato                                | todos os acima |
