# Changelog

All notable changes to this project will be documented in this file.

(Português) Todas as mudanças notáveis neste projeto serão documentadas neste arquivo.

---

## [Unreleased]

### Changed

- **Breaking:** creating an adapter for an entity with a composite primary key now throws `NOT_SUPPORTED`. It was never supported, but it wasn't refused either: only the first column was used, so `updateManyReturning` and, on MySQL and MariaDB, `updateMany` and `deleteMany` could **silently change or delete the wrong records**. Give the entity a primary key of its own and a unique constraint on the columns
- The `customFn` returned by the merge helpers (`mergeCollection`, `concatCollection`, `replaceCollection`, `mergeReference`, `replaceReference` and `replaceScalarReference`) now accepts an `undefined` `target` in its type
- `vsrepo` peer dependency updated to `^3.0.0-dev.15`
- `@mikro-orm/sql` peer dependency updated to `^7.2.17`

### Fixed

- `save` with a `null` primary key now creates the record. It failed or, with a global filter enabled, could **silently overwrite an unrelated record**
- `save` with a primary key that is a foreign key now accepts the relation as an object or entity: `{ user: { id: 1 } }` finds the existing record instead of failing, and a new nested user creates the record instead of possibly **overwriting the one of another user**
- `create` with a primary key that is a foreign key, given as an object or entity, now inserts a record that was only referenced (`getReference`), instead of returning success without writing it, and refuses a duplicate of a loaded record with `UNIQUE_CONSTRAINT_VIOLATION`
- `not` with operators (e.g. `{ id: { not: { in: [1] } } }`) on the primary key of a relation now compares the table of the relation. It compared the one of the root entity, so it returned wrong records and `updateMany` and `deleteMany` could **change or delete the wrong ones**
- On MySQL and MariaDB, `updateMany`, `deleteMany` and the numeric `*Many` methods now apply Mikro ORM's global filters to the relations of the `where`, when it has `ignoreCase` or a to-many filter. Without them, records outside of the filter were **changed or deleted**
- `updateMany`, `deleteMany` and the numeric `*Many` methods no longer fail with an ambiguous column when `ignoreCase` is used on an entity whose global filter needs a join
- On MariaDB, bulk writes with `ignoreCase` or a to-many filter no longer rely on a subquery that the server optimizes incorrectly when the primary key is converted in SQL, which made them affect the whole table

## [Unreleased] (Português)

### Alterado

- **Breaking:** criar um adapter para uma entidade com chave primária composta agora lança `NOT_SUPPORTED`. Isso nunca foi suportado, mas também não era recusado: só a primeira coluna era usada, então o `updateManyReturning` e, no MySQL e no MariaDB, o `updateMany` e o `deleteMany` podiam **alterar ou apagar os registros errados em silêncio**. Dê à entidade uma chave primária própria e uma restrição de unicidade nas colunas
- A `customFn` retornada pelos helpers de merge (`mergeCollection`, `concatCollection`, `replaceCollection`, `mergeReference`, `replaceReference` e `replaceScalarReference`) agora aceita `target` `undefined` no tipo
- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.15`
- A peer dependency `@mikro-orm/sql` foi atualizada para a `^7.2.17`

### Corrigido

- O `save` com chave primária `null` agora cria o registro. Antes ele falhava ou, com um filtro global ativo, podia **sobrescrever em silêncio um registro sem relação nenhuma**
- O `save` com chave primária que é chave estrangeira agora aceita a relação como objeto ou entidade: `{ user: { id: 1 } }` acha o registro existente em vez de falhar, e um usuário novo aninhado cria o registro em vez de poder **sobrescrever o de outro usuário**
- O `create` com chave primária que é chave estrangeira, passada como objeto ou entidade, agora insere um registro que só tinha sido referenciado (`getReference`), em vez de devolver sucesso sem gravar, e recusa o duplicado de um registro carregado com `UNIQUE_CONSTRAINT_VIOLATION`
- O `not` com operadores (ex.: `{ id: { not: { in: [1] } } }`) na chave primária de uma relação agora compara a tabela da relação. Antes ele comparava a da entidade raiz, então devolvia registros errados, e o `updateMany` e o `deleteMany` podiam **alterar ou apagar os errados**
- No MySQL e no MariaDB, o `updateMany`, o `deleteMany` e os métodos numéricos `*Many` agora aplicam os filtros globais do Mikro ORM às relações do `where`, quando ele tem `ignoreCase` ou um filtro to-many. Sem eles, registros fora do filtro eram **alterados ou apagados**
- O `updateMany`, o `deleteMany` e os métodos numéricos `*Many` não falham mais com coluna ambígua quando o `ignoreCase` é usado em uma entidade cujo filtro global precisa de um join
- No MariaDB, as escritas em massa com `ignoreCase` ou um filtro to-many não dependem mais de uma subquery que o servidor otimiza errado quando a chave primária é convertida em SQL, o que fazia elas atingirem a tabela toda

---

## [0.2.1] - 2026-12-27

### Changed

- **Breaking:** `updateMany` and `updateManyReturning` now throw `NOT_SUPPORTED` when the data has a many-to-many relation, before writing anything. Mikro ORM's `nativeUpdate` only writes it when the `where` is a single primary key: with any other filter, `updateMany` could delete the links of the matching records and then fail. Use `update` or `save` instead
- `sum`, `average`, `min` and `max` now apply the Mikro ORM filters, both the ones enabled by default and the ones in `adapterOptions.filters`, as `count` already did. **The totals change for entities with a default filter.** To keep the previous result, pass `adapterOptions: { filters: false }`
- `updateMany` and `updateManyReturning` now ignore `undefined`, also inside embedded properties, as `update` already did. Before, it wrote `NULL`. To clear a column, send `null`

### Fixed

- `save`, `update` and `upsert` with an entity read from the database no longer throw `Collection<...> not initialized` when it has a collection that is not loaded: the collection is left as it is
- `save`, `update` and `upsert` no longer throw when the entity has a `ScalarReference` (`lazy` with `ref: true`). A loaded one has its value written, and one that is not loaded is left as it is
- `save`, `update` and `upsert` with an entity that has the inverse side of a `1:1` no longer undo the link when used with `select`, `relations` or the `db` of another `EntityManager`. Before, the foreign key on the other side was **silently set to `null`**, or the call failed when it wasn't nullable
- `incrementOne`, `decrementOne`, `multiplyOne` and `divideOne` no longer discard a change to the same field that was not flushed yet. Before, this only worked with `select` or `relations`
- `sum`, `average`, `min` and `max` now include new entities that were not flushed yet, following the `flushMode`, as `count` already did

## [0.2.1] - 2026-12-27 (Português)

### Alterado

- **Breaking:** `updateMany` e `updateManyReturning` agora lançam `NOT_SUPPORTED` quando os dados têm uma relação many-to-many, antes de gravar qualquer coisa. O `nativeUpdate` do Mikro ORM só a grava quando o `where` é uma única chave primária: com qualquer outro filtro, o `updateMany` podia apagar os vínculos dos registros encontrados e depois falhar. Use `update` ou `save`
- `sum`, `average`, `min` e `max` agora aplicam os filtros do Mikro ORM, tanto os ligados por padrão quanto os do `adapterOptions.filters`, como o `count` já fazia. **Os totais mudam para entidades com um filtro padrão.** Para manter o resultado anterior, passe `adapterOptions: { filters: false }`
- `updateMany` e `updateManyReturning` agora ignoram `undefined`, inclusive dentro de propriedades embedded, como o `update` já fazia. Antes, gravavam `NULL`. Para limpar uma coluna, envie `null`

### Corrigido

- `save`, `update` e `upsert` com uma entidade lida do banco não lançam mais `Collection<...> not initialized` quando ela tem uma coleção não carregada: a coleção fica como está
- `save`, `update` e `upsert` não lançam mais erro quando a entidade tem uma `ScalarReference` (`lazy` com `ref: true`). A carregada tem o valor gravado, e a não carregada fica como está
- `save`, `update` e `upsert` com uma entidade que tem o lado inverso de um `1:1` não desfazem mais o vínculo quando usados com `select`, `relations` ou o `db` de outro `EntityManager`. Antes, a chave estrangeira do outro lado **virava `null` sem avisar**, ou a chamada falhava quando ela não aceitava `null`
- `incrementOne`, `decrementOne`, `multiplyOne` e `divideOne` não descartam mais uma alteração no mesmo campo que ainda não passou pelo `flush`. Antes, isso só funcionava com `select` ou `relations`
- `sum`, `average`, `min` e `max` agora incluem entidades novas que ainda não passaram pelo `flush`, seguindo o `flushMode`, como o `count` já fazia

---

## [0.2.0] - 2026-12-26

### Changed

- **Breaking:** creating an adapter with `escapeLikeWildcards: true` on SQLite or Oracle now throws `NOT_SUPPORTED`. The option never worked on them: a filter with `%`, `_` or `\` silently gave the wrong result. If it comes from `setGlobalConfig`, set `escapeLikeWildcards: false` in the config of those adapters
- `vsrepo` peer dependency updated to `^3.0.0-dev.14`

### Fixed

- `escapeLikeWildcards` now works on SQL Server, escaping `%`, `_` and `[` with brackets. The `escapeLikePattern` helper does the same with `"mssql"` as the new optional second argument
- `_with` with a filter that matches `null`, such as `{ author: { _with: { deletedAt: null } } }`, no longer matches the records without the relation
- An empty `NOT`, such as `{ NOT: {} }` or `{ NOT: { name: undefined } }`, no longer filters out every record: it is ignored, as in the other adapters
- An `OR` with only empty items, such as `{ OR: [{ name: undefined }] }`, now matches nothing, like `OR: []`. Before, it matched every record, even in `deleteMany` and `updateMany`
- `ignoreCase` now applies to every text operator: `equals`, `not`, `in`, `notIn`, `gt`, `gte`, `lt` and `lte`. Before, only `contains`, `startsWith`, `endsWith` and `like` followed it, so a method such as `findByNameIgnoreCase` was still case-sensitive
- `ignoreCase` no longer throws in `updateMany`, `deleteMany` and the atomic `*Many` methods
- `updateMany`, `deleteMany` and the atomic `*Many` methods no longer throw on MySQL (error 1093, `You can't specify target table`) with `_some`, `_every` or `_none`
- A `NOT` directly inside another one, within a relation filter, no longer generates an invalid SQL

## [0.2.0] - 2026-12-26 (Português)

### Alterado

- **Breaking:** criar um adapter com `escapeLikeWildcards: true` no SQLite ou Oracle agora lança `NOT_SUPPORTED`. A opção nunca funcionou neles: um filtro com `%`, `_` ou `\` dava o resultado errado sem avisar. Se ela vem do `setGlobalConfig`, defina `escapeLikeWildcards: false` na config desses adapters
- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.14`

### Corrigido

- `escapeLikeWildcards` agora funciona no SQL Server, escapando `%`, `_` e `[` com colchetes. O helper `escapeLikePattern` faz o mesmo com `"mssql"` no novo segundo argumento, opcional
- `_with` com um filtro que aceita `null`, como `{ author: { _with: { deletedAt: null } } }`, não traz mais os registros sem a relação
- Um `NOT` vazio, como `{ NOT: {} }` ou `{ NOT: { name: undefined } }`, não exclui mais todos os registros: ele é ignorado, como nos outros adapters
- Um `OR` só com itens vazios, como `{ OR: [{ name: undefined }] }`, agora não bate com nada, como o `OR: []`. Antes, batia com todos os registros, até no `deleteMany` e no `updateMany`
- `ignoreCase` agora vale para todos os operadores de texto: `equals`, `not`, `in`, `notIn`, `gt`, `gte`, `lt` e `lte`. Antes, só `contains`, `startsWith`, `endsWith` e `like` o seguiam, então um método como `findByNameIgnoreCase` ainda diferenciava maiúsculas de minúsculas
- `ignoreCase` não lança mais erro no `updateMany`, no `deleteMany` e nos métodos atômicos `*Many`
- `updateMany`, `deleteMany` e os métodos atômicos `*Many` não lançam mais erro no MySQL (erro 1093, `You can't specify target table`) com `_some`, `_every` ou `_none`
- Um `NOT` diretamente dentro de outro, em um filtro de relação, não gera mais um SQL inválido

---

## [0.1.5] - 2026-12-24

### Added

- **Soft delete in loaded relations.** Implements `getEntityReference()`, now required by the `vsrepo` contract, and reports the `entityReference` of each relation in `getEntityFields()`, so the `see` of `relationsConfig` and `relationsOptions` works. The entity is identified by its class, whether the adapter receives the class, the name or the schema; embedded properties have no reference
- **Contexts.** `contextName` option in the adapter config, returned by `getContextName()` and used by the repository when it doesn't have its own, and optional second argument in `setGlobalConfig(config, contextName?)`, with one global config per context

### Changed

- `vsrepo` peer dependency updated to `^3.0.0-dev.13`

### Documentation

- Documented that Mikro ORM doesn't filter again a relation already loaded by the same `EntityManager`, and how to load it again

---

## [0.1.5] - 2026-12-24 (Português)

### Adicionado

- **Soft delete nas relations carregadas.** Implementa o `getEntityReference()`, agora obrigatório no contrato do `vsrepo`, e informa o `entityReference` de cada relation no `getEntityFields()`, para que o `see` do `relationsConfig` e do `relationsOptions` funcione. A entidade é identificada pela classe dela, quer o adapter receba a classe, o nome ou o schema; propriedades embedded não têm referência
- **Contextos.** Option `contextName` na config do adapter, retornada pelo `getContextName()` e usada pelo repository quando ele não tem um próprio, e segundo argumento opcional no `setGlobalConfig(config, contextName?)`, com uma config global por contexto

### Alterado

- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.13`

### Documentação

- Documentado que o Mikro ORM não filtra de novo uma relation já carregada pelo mesmo `EntityManager`, e como carregá-la de novo

---

## [0.1.4] - 2026-12-22

### Added

- **`detachDbClient()`.** Implements the optional static hook of the `vsrepo` contract: it returns a fork of the given `EntityManager` (the root one or a transaction one) that ignores Mikro ORM's `TransactionContext` and `RequestContext`, so it takes part in no transaction, runs its queries on a connection of its own and can't see what the active transaction hasn't committed, and a transaction opened from it (with `execInTransaction` or `runInTransaction({ db })`) is a new, independent one instead of a save point of the active transaction. Its identity map starts empty. It is what fixes the `REQUIRES_NEW` and `NOT_SUPPORTED` propagations of `@vsrepo/nestjs`, which used to run inside the active transaction (as a save point, and in it, respectively) because Mikro ORM propagates the transaction through the async context: `getDbClient()` returns `em.getContext()`, which is the active transaction, and `em.transactional()` starts from it

### Changed

- `vsrepo` peer dependency updated to `^3.0.0-dev.12`

---

## [0.1.4] - 2026-12-22 (Português)

### Adicionado

- **`detachDbClient()`.** Implementa o hook estático opcional do contrato do `vsrepo`: retorna um fork do `EntityManager` recebido (o raiz ou um de transação) que ignora o `TransactionContext` e o `RequestContext` do Mikro ORM, então ele não participa de nenhuma transação, roda suas queries numa conexão própria e não enxerga o que a transação ativa ainda não comitou, e uma transação aberta a partir dele (com `execInTransaction` ou `runInTransaction({ db })`) é nova e independente, em vez de um savepoint da transação ativa. O identity map dele começa vazio. É o que corrige as propagations `REQUIRES_NEW` e `NOT_SUPPORTED` do `@vsrepo/nestjs`, que rodavam dentro da transação ativa (como savepoint e nela mesma, respectivamente) porque o Mikro ORM propaga a transação pelo contexto assíncrono: o `getDbClient()` retorna o `em.getContext()`, que é a transação ativa, e o `em.transactional()` parte dela

### Alterado

- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.12`

---

## [0.1.3] - 2026-12-20

### Added

- **Numeric `*ManyReturning` methods.** `incrementManyReturning`, `decrementManyReturning`, `multiplyManyReturning` and `divideManyReturning` apply the same server-side SQL expression as their `*Many` counterparts (`column = column + ?`) to every record matching `where` and return the updated records instead of the count of affected rows (`[]` when nothing matches), following the `vsrepo` `3.0.0-dev.11` contract. They share the `updateManyReturning` flow: inside a transaction, the primary keys of the matching records are selected (with `manyReturningLockMode`, overridable per call through `adapterOptions.lockMode`), a native `UPDATE` runs on exactly those keys and the records are re-read with `refresh`, honoring `select`/`relations`/`relationsOptions` and returning the same instances the `EntityManager` already had. No database `RETURNING` is involved, so they work the same on MySQL, MariaDB, SQL Server and Oracle. `LockMode.OPTIMISTIC` in `adapterOptions` is rejected with `NOT_SUPPORTED`, like in the other methods that work on more than one record

- **`getEntityFields()`.** Describes the entity from MikroORM's metadata so `vsrepo` can validate the field names of dynamic methods when it resolves them: scalar columns (enums, JSON and formulas included) in `scalarFields`; relations by name with their cardinality (`m:1` and `1:1` are to-one, `1:m` and `m:n` are to-many) and, lazily, the scalar fields of the related entity. Embedded properties are described as to-one relations (arrays of embeddables have no cardinality). To-one relations stay out of `scalarFields`, since a name like `findByAuthor(authorId)` is accepted because it is a relation, but the fields of a related entity also list its relations (embedded properties aside; MikroORM filters every kind by key, collections and the inverse side of a `1:1` included), so `findByPassportWithUser(userId)` and `findByAuthorWithTags(tagId)` validate too

### Changed

- `vsrepo` peer dependency updated to `^3.0.0-dev.11`
- `@mikro-orm/sql` peer dependency updated to `^7.2.16`

---

## [0.1.3] - 2026-12-20 (Português)

### Adicionado

- **Métodos numéricos `*ManyReturning`.** `incrementManyReturning`, `decrementManyReturning`, `multiplyManyReturning` e `divideManyReturning` aplicam a mesma expressão SQL no servidor das versões `*Many` (`coluna = coluna + ?`) em todo registro que casa com o `where` e retornam os registros atualizados em vez da contagem de linhas afetadas (`[]` quando nada casa), seguindo o contrato do `vsrepo` `3.0.0-dev.11`. Eles compartilham o fluxo do `updateManyReturning`: dentro de uma transação, as chaves primárias dos registros que casam são selecionadas (com o `manyReturningLockMode`, sobrescrevível por chamada via `adapterOptions.lockMode`), um `UPDATE` nativo roda exatamente nessas chaves e os registros são relidos com `refresh`, respeitando `select`/`relations`/`relationsOptions` e retornando as mesmas instâncias que o `EntityManager` já tinha. Não há `RETURNING` do banco envolvido, então funcionam igual no MySQL, MariaDB, SQL Server e Oracle. `LockMode.OPTIMISTIC` no `adapterOptions` é rejeitado com `NOT_SUPPORTED`, como nos outros métodos que trabalham com mais de um registro

- **`getEntityFields()`.** Descreve a entidade a partir dos metadados do MikroORM para o `vsrepo` validar os nomes de campos dos métodos dinâmicos quando os resolve: colunas escalares (enums, JSON e formulas incluídos) em `scalarFields`; relations por nome com sua cardinalidade (`m:1` e `1:1` são to-one, `1:m` e `m:n` são to-many) e, de forma lazy, os campos escalares da entidade relacionada. Propriedades embedded são descritas como relations to-one (arrays de embeddables não têm cardinalidade). Relations to-one ficam fora de `scalarFields`, já que um nome como `findByAuthor(authorId)` é aceito por ser uma relation, mas os campos de uma entidade relacionada também listam as relations dela (exceto embedded; o MikroORM filtra todos os tipos pela chave, inclusive coleções e o lado inverso de um `1:1`), então `findByPassportWithUser(userId)` e `findByAuthorWithTags(tagId)` também validam

### Alterado

- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.11`
- A peer dependency `@mikro-orm/sql` foi atualizada para a `^7.2.16`

---

## [0.1.2] - 2026-12-13

### Changed

- **Breaking: the `*Many` write methods now return `number`.** `createMany`, `updateMany`, `deleteMany`, `incrementMany`, `decrementMany`, `multiplyMany` and `divideMany` return the count of affected rows directly, instead of a `CountResult` (`{ count }`), following the `vsrepo` `3.0.0-dev.10` contract (`CountResult` is no longer imported)
- `vsrepo` peer dependency updated to `^3.0.0-dev.10`
- `@mikro-orm/sql` peer dependency updated to `^7.2.13`

### Fixed

- **`create` with a primary key already loaded in the `EntityManager`.** Calling `create` twice with the same id in the same `EntityManager` (or after loading that record) used to succeed silently: Mikro ORM's `em.create` merged the data into the managed entity, no `INSERT` ran, and the returned entity differed from the database. It now fails with `UNIQUE_CONSTRAINT_VIOLATION`, like it already did with `select`/`relations` or from a new `EntityManager`. The same check runs before the `create` of `upsert` when the `where` finds nothing (before, an `upsert` whose `create` carried an id already loaded returned success without writing). Uninitialized references are handled separately (next item)
- **`create`, `upsert` and `save` over a record that only exists as an uninitialized reference (`em.getReference`).** Mikro ORM reused the reference and only had its primary key as the snapshot, so the `flush` ran an `UPDATE` that matched no row: the call returned success and nothing was written (with a `version` column, it failed with an optimistic lock error). The reference is now written as a new record: it is the same instance that whoever referenced it still holds, it runs the create hooks and defaults, and it sets the version. If the row already exists, the `INSERT` fails with `UNIQUE_CONSTRAINT_VIOLATION`

---

## [0.1.2] - 2026-12-13 (Português)

### Alterado

- **Breaking: os métodos de escrita `*Many` agora retornam `number`.** `createMany`, `updateMany`, `deleteMany`, `incrementMany`, `decrementMany`, `multiplyMany` e `divideMany` retornam a contagem de linhas afetadas diretamente, em vez de um `CountResult` (`{ count }`), seguindo o contrato do `vsrepo` `3.0.0-dev.10` (o `CountResult` não é mais importado)
- A peer dependency `vsrepo` foi atualizada para a `^3.0.0-dev.10`
- A peer dependency `@mikro-orm/sql` foi atualizada para a `^7.2.13`

### Corrigido

- **`create` com uma chave primária já carregada no `EntityManager`.** Chamar `create` duas vezes com o mesmo id no mesmo `EntityManager` (ou depois de carregar esse registro) passava em silêncio: o `em.create` do Mikro ORM fazia merge dos dados na entidade gerida, nenhum `INSERT` rodava e a entidade devolvida ficava diferente do banco. Agora falha com `UNIQUE_CONSTRAINT_VIOLATION`, como já acontecia com `select`/`relations` ou a partir de um `EntityManager` novo. A mesma checagem roda antes do `create` do `upsert` quando o `where` não acha nada (antes, um `upsert` cujo `create` trazia um id já carregado devolvia sucesso sem gravar). Referências não inicializadas são tratadas à parte (item seguinte)
- **`create`, `upsert` e `save` sobre um registro que só existe como referência não inicializada (`em.getReference`).** O Mikro ORM reaproveitava a referência e só tinha a chave primária como snapshot, então o `flush` rodava um `UPDATE` que não achava linha: a chamada devolvia sucesso e nada era gravado (com coluna de `version`, falhava com erro de lock otimista). Agora a referência é gravada como registro novo: é a mesma instância que quem a referenciou continua segurando, roda os hooks e defaults de criação e define a versão. Se a linha já existir, o `INSERT` falha com `UNIQUE_CONSTRAINT_VIOLATION`

---

## [0.1.1] - 2026-12-07

### Added

- **`adapterOptions` (`MikroOrmAdapterOptions`).** Mikro ORM options forwarded by `VSRepository` to the adapter, typed through `MikroOrmTypes`: `lockMode`, `lockVersion`, `lockTableAliases`, `connectionType`, `filters`, `schema`, `disableIdentityMap`, `refresh` and `logging`. Each method honors the fields that make sense for it and ignores the rest (see the README)
- **Optimistic lock.** `lockMode: LockMode.OPTIMISTIC` with `lockVersion` makes `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save` and the atomic `*One` methods fail with `TRANSACTION_CONFLICT` when the loaded record isn't at the expected version, before changing anything. The version column is loaded even when `select` doesn't ask for it
- **Pessimistic lock.** `lockMode` and `lockTableAliases` reach the query of the reads and of the methods that load a record before changing it; in `updateManyReturning` and `deleteManyReturning`, `lockMode` overrides `manyReturningLockMode` for the call
- **Validation of lock combinations.** `lockVersion` without `LockMode.OPTIMISTIC` fails with `INVALID_QUERY`, and `LockMode.OPTIMISTIC` in `findMany`, `saveMany`, `updateManyReturning` and `deleteManyReturning` fails with `NOT_SUPPORTED`, before any query runs
- `filters`, `schema` and `logging` also reach the native operations (`updateMany`, `deleteMany`, the atomic `*Many`), the inserts, `count`, and the re-read of the written records, so a record found with a filter turned off is read back with the same filter

### Changed

- **Nested transactions.** `runInTransaction` now honors `options.db`, and `execInTransaction` is documented for it: when `db` is already a transaction, a nested transaction (save point) is opened inside it. An error in the nested callback rolls back only the save point, and a nested transaction that finished is still rolled back if the outer one fails. `isolationLevel` is ignored in a nested transaction (the outer level applies), and `timeoutMs` still applies
- `vsrepo` peer dependency updated to `3.0.0-dev.9`, which forwards `adapterOptions` to every call it makes to the adapter

### Fixed

- **Collections received as an array on `update`, `upsert` and `save`.** The adapter now loads a `1:m` or `m:n` collection before assigning an array to it (one extra `SELECT` per collection field in the data). Before, Mikro ORM's `Collection.set()` had no current state to compare against: an empty array (`[]`) did nothing, so the old rows (pivot rows, or children) stayed in the database, and items given as objects of records that already exist failed with a unique constraint violation. Now the array replaces the collection, and `[]` clears it. To-one relations are not affected

---

## [0.1.1] - 2026-12-07 (Português)

### Adicionado

- **`adapterOptions` (`MikroOrmAdapterOptions`).** Options do Mikro ORM repassadas pelo `VSRepository` ao adapter, tipadas pelo `MikroOrmTypes`: `lockMode`, `lockVersion`, `lockTableAliases`, `connectionType`, `filters`, `schema`, `disableIdentityMap`, `refresh` e `logging`. Cada método respeita os campos que fazem sentido para ele e ignora o resto (veja o README)
- **Lock otimista.** `lockMode: LockMode.OPTIMISTIC` com `lockVersion` faz `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save` e os atômicos `*One` falharem com `TRANSACTION_CONFLICT` quando o registro lido não está na versão esperada, antes de alterar qualquer coisa. A coluna de versão é lida mesmo que o `select` não a peça
- **Lock pessimista.** `lockMode` e `lockTableAliases` chegam à query das leituras e dos métodos que leem um registro antes de alterá-lo; no `updateManyReturning` e no `deleteManyReturning`, o `lockMode` sobrescreve o `manyReturningLockMode` na chamada
- **Validação das combinações de lock.** `lockVersion` sem `LockMode.OPTIMISTIC` falha com `INVALID_QUERY`, e `LockMode.OPTIMISTIC` em `findMany`, `saveMany`, `updateManyReturning` e `deleteManyReturning` falha com `NOT_SUPPORTED`, antes de qualquer query rodar
- `filters`, `schema` e `logging` também chegam às operações nativas (`updateMany`, `deleteMany`, os atômicos `*Many`), aos inserts, ao `count` e à releitura dos registros escritos, então um registro encontrado com um filtro desligado é relido com o mesmo filtro

### Alterado

- **Transações aninhadas.** O `runInTransaction` passa a respeitar `options.db`, e o `execInTransaction` também aninha: quando `db` já é uma transação, uma transação aninhada (savepoint) é aberta dentro dela. Um erro no callback aninhado desfaz só o savepoint, e uma aninhada que terminou ainda sofre rollback se a externa falhar. O `isolationLevel` é ignorado numa aninhada (vale o nível da externa), e o `timeoutMs` continua valendo
- A peer dependency `vsrepo` foi atualizada para a `3.0.0-dev.9`, que repassa o `adapterOptions` a toda chamada que faz ao adapter

### Corrigido

- **Coleções recebidas como array no `update`, `upsert` e `save`.** O adapter agora carrega uma coleção `1:m` ou `m:n` antes de atribuir um array a ela (um `SELECT` extra por campo de coleção nos dados). Antes, o `Collection.set()` do Mikro ORM não tinha o estado atual para comparar: um array vazio (`[]`) não fazia nada, então as linhas antigas (da tabela pivô, ou os filhos) continuavam no banco, e itens passados como objetos de registros que já existem falhavam com violação de unicidade. Agora o array substitui a coleção, e `[]` a limpa. As relações to-one não são afetadas

---

## [0.1.0] - 2026-11-29

First version of `@vsrepo/mikro-orm-adapter`: a `VSRepoAdapter` for [VSRepository v3](https://github.com/VSRepository/VSRepository) (`vsrepo` `^3.0.0-dev.8`) backed by Mikro ORM 7 (`@mikro-orm/sql` `^7.2.12`).

### Added

- **`VSRepoMikroOrmAdapter` (alias `MikroOrmAdapter`).** Implements the whole `VSRepoAdapter` contract on top of an `EntityManager`: `findOne`, `findOneOrThrow`, `findMany`, `count`, `exists`, `create`, `createMany`, `createManyReturning`, `save`, `saveMany`, `update`, `updateMany`, `updateManyReturning`, `upsert`, `delete`, `deleteMany`, `deleteManyReturning`, the raw `query` and `getDbClient`. It resolves `em.getContext()` on every call, so it works with a `RequestContext`, and every method accepts `options.db` to run on another `EntityManager` or on a transaction
- **`MikroOrmTypes<Em>`**, which ties `VSRepository`'s `getDbClient()`/`transaction()` return types to your `SqlEntityManager`
- **Parsers for `where`, `order` and `pagination`.** `VSRepoWhere` is translated to a Mikro ORM filter with every operator of `vsrepo` (`equals`, `not`, `in`, `notIn`, `gt`, `gte`, `lt`, `lte`, `between`, `contains`, `startsWith`, `endsWith`, `like`, `ignoreCase`) and the relation filters `_some`, `_every`, `_none`, `_with` and `_without`. `ignoreCase` is built with `lower()`, so it works in every database. When only `offset` is given, SQLite and MySQL/MariaDB (which reject an `OFFSET` without `LIMIT`) get an unbounded `limit`
- **`escapeLikeWildcards` option and `escapeLikePattern` helper.** The option escapes `%`, `_` and `\` in `contains`, `startsWith` and `endsWith`; the helper does the same by hand for a `like` pattern. The escape character is `\`, so it only works as expected on PostgreSQL, MySQL and MariaDB
- **`select`, `relations` and `relationsOptions` support.** `select` becomes `fields`, `relations` becomes `populate`, and `relationsOptions` filters, orders and paginates the related records (`populateFilter`, `populateOrderBy` and `populateHints`, with the pagination applied per parent record). When a relation has a `where`, the relations are loaded with the `select-in` strategy, so the filter doesn't share the `JOIN` of the main `where`. `createManyReturning`, `updateManyReturning` and `deleteManyReturning` apply them when they re-read the records
- **Atomic and aggregation methods.** `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne` and their `Many` counterparts write a SQL expression, so they are evaluated server-side against the current value of the row; `sum`, `average`, `min` and `max` run an aggregate query and return `number | null`
- **Transactions.** `runInTransaction` and the static `execInTransaction` with `isolationLevel` and `timeoutMs` (an `AbortSignal` that surfaces as a `TIMEOUT` error). Methods that write through the Unit of Work or need more than one operation reuse the transaction of `options.db` (or of the adapter's `EntityManager`) when there is one, instead of opening a nested one
- **`manyReturningLockMode` option.** Lock mode of the query that selects the rows in `updateManyReturning` and `deleteManyReturning` (default `LockMode.PESSIMISTIC_WRITE`; `LockMode.OPTIMISTIC` isn't accepted)
- **`ignoreConflicts`** in `createMany` and `createManyReturning` (`INSERT ... ON CONFLICT DO NOTHING`). In `createManyReturning` it returns only the rows that were actually inserted, and is rejected upfront with `NOT_SUPPORTED` on databases without `RETURNING` (MySQL, MariaDB and SQL Server), instead of returning rows that weren't created
- **Error mapping.** `mapMikroOrmError` converts Mikro ORM and driver errors (constraint violations, deadlocks, lock timeouts, missing tables/columns, invalid queries, connection and permission failures, optimistic lock conflicts, metadata and transaction-state errors) into `VSRepoAdapterError` with a stable `AdapterErrorCode`. Errors that don't come from Mikro ORM (such as an `UnauthorizedException` thrown inside a transaction) pass through untouched
- **Provider detection.** The provider (`postgresql`, `mysql`, `sqlite`, `mssql` or `oracledb`) is detected from the platform of the `EntityManager`, or set with the `provider` option; an unknown platform throws `NOT_SUPPORTED`. `getPlaceholder` returns `?` for every index
- **Global config.** `setGlobalConfig` sets defaults for `provider`, `escapeLikeWildcards`, `manyReturningLockMode` and `logLevel` for every adapter created afterwards; the config of each adapter wins over it
- **Logging.** The adapter uses `VSLogger`: it logs an `INFO` line on construction and a `DEBUG` line with the resolved arguments in the data operations. `logLevel` (default `VSLogLevel.WARN`) can be set per adapter or globally
- **Merge helpers for `Collection` and `Reference` fields.** `mergeCollection`, `concatCollection`, `replaceCollection`, `mergeReference`, `replaceReference` and `replaceScalarReference` are ready-made `customFn`s for `VSRepository.merge()`/`combine()`, whose `mergeConfig` only accepts `strategy: "custom"` for `CollectionLike`/`ReferenceLike` fields. They are generic in the type of the field, change the collection/reference in place, and create the entities of new plain objects through the `EntityManager` (an object with only the primary key becomes a reference to an existing record), or through the `create` option
- **Oracle batch insert fix.** The Mikro ORM query builder only keeps the columns of the first row of a batch `INSERT` on Oracle, so `createMany` and `createManyReturning` fill the missing keys of the other rows with `DEFAULT` to avoid silently losing data
- **Integration tests** that run the same scenarios on PostgreSQL, PGlite, MySQL, MariaDB, SQLite, libSQL, SQL.js, SQL Server and Oracle, asserting the right outcome for what each database can't do

---

## [0.1.0] - 2026-11-29 (Português)

Primeira versão do `@vsrepo/mikro-orm-adapter`: um `VSRepoAdapter` para o [VSRepository v3](https://github.com/VSRepository/VSRepository) (`vsrepo` `^3.0.0-dev.8`) usando o Mikro ORM 7 (`@mikro-orm/sql` `^7.2.12`).

### Adicionado

- **`VSRepoMikroOrmAdapter` (alias `MikroOrmAdapter`).** Implementa todo o contrato do `VSRepoAdapter` em cima de um `EntityManager`: `findOne`, `findOneOrThrow`, `findMany`, `count`, `exists`, `create`, `createMany`, `createManyReturning`, `save`, `saveMany`, `update`, `updateMany`, `updateManyReturning`, `upsert`, `delete`, `deleteMany`, `deleteManyReturning`, a `query` crua e o `getDbClient`. Ele resolve `em.getContext()` a cada chamada, então funciona com um `RequestContext`, e todo método aceita `options.db` para rodar em outro `EntityManager` ou numa transação
- **`MikroOrmTypes<Em>`**, que amarra os tipos de retorno de `getDbClient()`/`transaction()` do `VSRepository` ao seu `SqlEntityManager`
- **Parsers de `where`, `order` e `pagination`.** O `VSRepoWhere` é traduzido para um filtro do Mikro ORM com todos os operadores do `vsrepo` (`equals`, `not`, `in`, `notIn`, `gt`, `gte`, `lt`, `lte`, `between`, `contains`, `startsWith`, `endsWith`, `like`, `ignoreCase`) e os filtros de relação `_some`, `_every`, `_none`, `_with` e `_without`. O `ignoreCase` é feito com `lower()`, então funciona em qualquer banco. Quando só o `offset` é informado, o SQLite e o MySQL/MariaDB (que rejeitam `OFFSET` sem `LIMIT`) recebem um `limit` sem limite prático
- **Opção `escapeLikeWildcards` e helper `escapeLikePattern`.** A opção escapa `%`, `_` e `\` no `contains`, `startsWith` e `endsWith`; o helper faz o mesmo manualmente para um padrão de `like`. O caractere de escape é `\`, então só funciona como esperado no PostgreSQL, MySQL e MariaDB
- **Suporte a `select`, `relations` e `relationsOptions`.** O `select` vira `fields`, o `relations` vira `populate`, e o `relationsOptions` filtra, ordena e pagina os registros relacionados (`populateFilter`, `populateOrderBy` e `populateHints`, com a paginação aplicada por registro pai). Quando uma relation tem `where`, as relations são carregadas com a estratégia `select-in`, para que o filtro não divida o `JOIN` do `where` principal. `createManyReturning`, `updateManyReturning` e `deleteManyReturning` os aplicam quando relêem os registros
- **Métodos atômicos e de agregação.** `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne` e as versões `Many` escrevem uma expressão SQL, então são avaliados no servidor contra o valor atual da linha; `sum`, `average`, `min` e `max` rodam uma query de agregação e retornam `number | null`
- **Transações.** `runInTransaction` e o `execInTransaction` estático, com `isolationLevel` e `timeoutMs` (um `AbortSignal` que aparece como erro `TIMEOUT`). Os métodos que escrevem pela Unit of Work ou precisam de mais de uma operação reaproveitam a transação do `options.db` (ou do `EntityManager` do adapter) quando há uma, em vez de abrir uma aninhada
- **Opção `manyReturningLockMode`.** Lock mode da query que seleciona as linhas no `updateManyReturning` e no `deleteManyReturning` (padrão `LockMode.PESSIMISTIC_WRITE`; `LockMode.OPTIMISTIC` não é aceito)
- **`ignoreConflicts`** no `createMany` e no `createManyReturning` (`INSERT ... ON CONFLICT DO NOTHING`). No `createManyReturning` ele retorna só as linhas que foram realmente inseridas, e é rejeitado de antemão com `NOT_SUPPORTED` nos bancos sem `RETURNING` (MySQL, MariaDB e SQL Server), em vez de retornar linhas que não foram criadas
- **Mapeamento de erros.** O `mapMikroOrmError` converte os erros do Mikro ORM e dos drivers (violações de constraint, deadlocks, timeouts de lock, tabelas/colunas inexistentes, queries inválidas, falhas de conexão e de permissão, conflitos de optimistic lock, erros de metadata e de estado de transação) em `VSRepoAdapterError` com um `AdapterErrorCode` estável. Erros que não vêm do Mikro ORM (como um `UnauthorizedException` lançado dentro de uma transaction) seguem intactos
- **Detecção do provider.** O provider (`postgresql`, `mysql`, `sqlite`, `mssql` ou `oracledb`) é detectado pela plataforma do `EntityManager`, ou definido pela opção `provider`; uma plataforma desconhecida lança `NOT_SUPPORTED`. O `getPlaceholder` retorna `?` para qualquer índice
- **Config global.** O `setGlobalConfig` define padrões de `provider`, `escapeLikeWildcards`, `manyReturningLockMode` e `logLevel` para todo adapter criado depois; a config de cada adapter vence a global
- **Logging.** O adapter usa o `VSLogger`: loga uma linha `INFO` na construção e uma linha `DEBUG` com os argumentos resolvidos nas operações de dados. O `logLevel` (padrão `VSLogLevel.WARN`) pode ser definido por adapter ou globalmente
- **Helpers de merge para campos `Collection` e `Reference`.** `mergeCollection`, `concatCollection`, `replaceCollection`, `mergeReference`, `replaceReference` e `replaceScalarReference` são `customFn`s prontas para o `VSRepository.merge()`/`combine()`, cujo `mergeConfig` só aceita `strategy: "custom"` em campos `CollectionLike`/`ReferenceLike`. Elas são genéricas no tipo do campo, alteram a coleção/referência no lugar e criam as entidades dos objetos novos pelo `EntityManager` (um objeto só com a chave primária vira uma referência a um registro existente), ou pela opção `create`
- **Correção do insert em lote no Oracle.** O query builder do Mikro ORM só mantém as colunas da primeira linha de um `INSERT` em lote no Oracle, então `createMany` e `createManyReturning` completam as chaves que faltam nas outras linhas com `DEFAULT` para não perder dados em silêncio
- **Testes de integração** que rodam os mesmos cenários em PostgreSQL, PGlite, MySQL, MariaDB, SQLite, libSQL, SQL.js, SQL Server e Oracle, verificando o resultado certo para o que cada banco não consegue fazer
