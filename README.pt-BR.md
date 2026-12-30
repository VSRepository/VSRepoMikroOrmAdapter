<div align="center">
  <img src="https://res.cloudinary.com/ddbfifdxd/image/upload/w_200,q_auto,f_auto/v1786386427/VS_logo_TextoAbaixo_yev4tq.png" alt="VSRepository Logo" width="200"/>

  <p style="margin-top: 12px;">
    <img src="https://img.shields.io/npm/v/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm version"/>
    <img src="https://img.shields.io/npm/l/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm license"/>
    <img src="https://img.shields.io/npm/dt/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm downloads"/>
    <img src="https://img.shields.io/badge/inspired%20by-Spring%20Data%20JPA-E6DB33F?style=flat-square" alt="inspired by Spring Data JPA"/>
  </p>
</div>

# VSRepoMikroOrmAdapter

🇺🇸 [Read in English](./README.md)

> 🚧 **Em desenvolvimento.** Esta é a versão inicial do `@vsrepo/mikro-orm-adapter`, feita para o [VSRepository v3](https://github.com/VSRepository/VSRepository), que também está em desenvolvimento. A API ainda pode mudar.

Implementação de `VSRepoAdapter` para o [VSRepository v3](https://github.com/VSRepository/VSRepository) usando o [Mikro ORM 7](https://mikro-orm.io/) (drivers SQL). Traduz toda operação do `VSRepository` em chamadas do Mikro ORM (`EntityManager`, queries nativas e query builder), resolvendo `VSRepoWhere`, `Ordering`, `Pagination`, `select`, `relations` e `relationsOptions` através de parsers dedicados, mapeando os erros do Mikro ORM e dos drivers para `VSRepoAdapterError` e exportando helpers para mesclar campos `Collection`/`Reference`.

---

## Sumário

- [Instalação](#instalação)
- [Uso básico](#uso-básico)
- [Config do construtor](#config-do-construtor)
- [Config global](#config-global)
- [Leitura](#leitura)
    - [`where`](#where)
    - [`select` e `relations`](#select-e-relations)
    - [`relationsOptions`](#relationsoptions)
    - [Soft delete nas relations carregadas](#soft-delete-nas-relations-carregadas)
    - [Ordenação e paginação](#ordenação-e-paginação)
    - [Validação dos métodos dinâmicos](#validação-dos-métodos-dinâmicos)
- [Escrita](#escrita)
    - [Como cada método de escrita funciona](#como-cada-método-de-escrita-funciona)
    - [Atribuindo coleções no update](#atribuindo-coleções-no-update)
    - [Mesclando campos `Collection` e `Reference`](#mesclando-campos-collection-e-reference)
- [Métodos atômicos e de agregação](#métodos-atômicos-e-de-agregação)
- [Limitações por provider](#limitações-por-provider)
- [Transações](#transações)
    - [Transações aninhadas](#transações-aninhadas)
    - [Iniciando uma transação sem uma instância do adapter (`execInTransaction`)](#iniciando-uma-transação-sem-uma-instância-do-adapter-execintransaction)
    - [Trabalhando fora da transação ativa (`detachDbClient`)](#trabalhando-fora-da-transação-ativa-detachdbclient)
    - [Locks no `updateManyReturning` e no `deleteManyReturning`](#locks-no-updatemanyreturning-e-no-deletemanyreturning)
- [`adapterOptions`](#adapteroptions)
- [Erros](#erros)
- [Logging](#logging)
- [Requisitos](#requisitos)
- [Contribuindo](#contribuindo)
- [Segurança](#segurança)

---

## Instalação

```bash
npm install vsrepo@dev @mikro-orm/core @mikro-orm/postgresql @vsrepo/mikro-orm-adapter@dev
```

Troque `@mikro-orm/postgresql` pelo driver do seu banco. O adapter tem o `@mikro-orm/sql` como peer dependency, que todo driver SQL já traz. Enquanto o VSRepository v3 está em desenvolvimento, instale o `vsrepo` e o `@vsrepo/mikro-orm-adapter` com a tag `dev`.

## Uso básico

```typescript
import { VSRepository, VSLogLevel } from "vsrepo";
import { MikroOrmAdapter, MikroOrmTypes } from "@vsrepo/mikro-orm-adapter";
import { orm } from "./orm";
import { User } from "./user.entity";

class UserRepository extends VSRepository<User, number, MikroOrmTypes> {
    constructor() {
        super({
            adapter: new MikroOrmAdapter(orm.em, {
                entity: User,
            }),
        });
    }
}

const userRepository = new UserRepository();

const user = await userRepository.get(1, { relations: { posts: true } }); // pela chave primária
```

- `MikroOrmAdapter` é um alias de `VSRepoMikroOrmAdapter`.
- A chave primária é lida do metadata da entidade, então não existe a opção `pkName`.
- O adapter resolve `em.getContext()` a cada chamada, então com um `RequestContext` (ou qualquer contexto montado com `em.fork()` num `AsyncLocalStorage`) cada chamada usa o EntityManager da requisição atual. Um `db` passado nas `options` de um método sempre tem prioridade (veja [Transações](#transações)).
- `MikroOrmTypes<Em>` amarra os tipos de retorno de `getDbClient()`/`transaction()` do `VSRepository` ao seu `SqlEntityManager` (por padrão, o `SqlEntityManager` do Mikro ORM). Passe o do seu driver para ter a API específica dele: `MikroOrmTypes<PostgreSqlEntityManager>`.

## Config do construtor

```typescript
new MikroOrmAdapter(em, {
    entity: User, // obrigatório — a classe, o nome ou o schema da entidade tratada pelo adapter
    provider: "postgresql", // opcional — detectado pela plataforma do EntityManager quando omitido
    escapeLikeWildcards: false, // opcional — padrão: false
    manyReturningLockMode: LockMode.PESSIMISTIC_WRITE, // opcional — padrão: PESSIMISTIC_WRITE
    logLevel: VSLogLevel.WARN, // opcional — padrão: VSLogLevel.WARN
    contextName: "analytics", // opcional — padrão: o contexto padrão
});
```

Na construção, o adapter lê o metadata da entidade e resolve o provider do banco:

- uma `entity` que o Mikro ORM não conhece (não descoberta) lança o próprio `MetadataError` do Mikro ORM;
- o provider vem de `provider` quando informado; caso contrário é detectado pela plataforma do `EntityManager` (`postgresql`, `mysql`, `sqlite`, `mssql` ou `oracledb`, incluindo MariaDB, libSQL, SQL.js e PGlite). Se a plataforma não for reconhecida (ex.: uma plataforma customizada), a construção lança `NOT_SUPPORTED` — informe `provider` explicitamente nesse caso;
- um `provider` inválido lança `INVALID_ADAPTER_CONFIG`;
- uma entidade com chave primária composta lança `NOT_SUPPORTED` (veja [Chaves primárias compostas](#chaves-primárias-compostas)).

| Opção                   | O que faz                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `escapeLikeWildcards`   | Escapa `%`, `_` e o próprio caractere de escape, `\` (no SQL Server, o `[` em vez da `\`), no valor de `contains`, `startsWith` e `endsWith`, para que sejam comparados literalmente (`contains: "100%"` só acha textos com o caractere `%`). O `like` nunca é escapado; para ele, use o helper exportado `escapeLikePattern` (no SQL Server, `escapeLikePattern(valor, "mssql")`). Veja as [limitações](#limitações-por-provider). |
| `manyReturningLockMode` | Lock mode da query que seleciona as linhas no `updateManyReturning`, no `deleteManyReturning` e nos métodos numéricos `*ManyReturning`. Veja [Locks](#locks-no-updatemanyreturning-e-no-deletemanyreturning). `LockMode.OPTIMISTIC` não é aceito.                                                                                                                                                                                   |
| `logLevel`              | Nível mínimo de log do `VSLogger` do adapter. Veja [Logging](#logging).                                                                                                                                                                                                                                                                                                                                                             |
| `contextName`           | Contexto ao qual o adapter pertence, para aplicações com mais de um banco. Ele define qual [config global](#config-global) é usada e é o `contextName` padrão do repository (veja [Contextos](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.pt-BR.md#contextos)).                                                                                                                                        |

### Chaves primárias compostas

O adapter **não suporta entidades com chave primária composta**, incluindo uma chave primária que é chave estrangeira para uma delas: a construção lança `NOT_SUPPORTED`. Dê à entidade uma chave primária própria e uma restrição de unicidade nas colunas:

```typescript
@Entity()
@Unique({ properties: ["user", "team"] })
class Membership {
    @PrimaryKey()
    id!: number;

    @ManyToOne(() => User)
    user!: User;

    @ManyToOne(() => Team)
    team!: Team;
}
```

Isso vale para a entidade passada ao adapter. Relações many-to-many com a tabela intermediária gerenciada pelo Mikro ORM continuam funcionando, mesmo que essa tabela tenha uma chave composta.

## Config global

`provider`, `escapeLikeWildcards`, `manyReturningLockMode` e `logLevel` podem ser definidos uma vez para todos os adapters, através do `setGlobalConfig` estático:

```typescript
import { LockMode } from "@mikro-orm/core";
import { VSLogLevel } from "vsrepo";
import { MikroOrmAdapter } from "@vsrepo/mikro-orm-adapter";

MikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.INFO, manyReturningLockMode: LockMode.NONE });
```

- Só afeta adapters criados **depois** da chamada, então chame antes de instanciar seus repositórios.
- Cada chamada **substitui** a config global anterior.
- Um valor definido na config do próprio adapter sempre vence o global.
- O segundo argumento, opcional, é o nome de um contexto: `setGlobalConfig(config, "analytics")` só vale para os adapters com `contextName: "analytics"`, que não herdam nada do contexto padrão.

## Leitura

### `where`

O adapter traduz o `VSRepoWhere` em um filtro do Mikro ORM. Todos os operadores do `vsrepo` são suportados, além dos filtros de relação `_some`, `_every`, `_none`, `_with` e `_without`.

```typescript
await userRepository.find({
    name: { startsWith: "ma", ignoreCase: true },
    posts: { _some: { published: true } },
});
```

- `ignoreCase` vale para todos os operadores de texto, comparando `lower(coluna)` com `lower(?)`, então funciona em qualquer banco.

### `select` e `relations`

O `select` vira o `fields` do Mikro ORM, e o `relations` vira `populate`:

```typescript
const user = await userRepository.get(1, {
    relations: { posts: { comments: true } }, // carrega posts e, dentro deles, comments
});

const names = await userRepository.find({}, { select: { id: true, name: true, posts: { title: true } } });
```

- Quando o `select` é informado, o `relations` é ignorado.
- Uma relation com `true` no `select` traz todos os campos escalares dela, e com um `select` aninhado só os selecionados.
- O Mikro ORM sempre traz a chave primária, mesmo que ela não seja selecionada.

### `relationsOptions`

O `relations` (ou `select`) decide **quais** relations são carregadas; o `relationsOptions` decide **quais registros** delas voltam. Cada chave é uma relation e aceita `where`, `order` e `pagination` (os dois últimos só em relations to-many), além de um `relationsOptions` aninhado:

```typescript
const user = await userRepository.get(1, {
    relations: { posts: { comments: true } },
    relationsOptions: {
        posts: {
            where: { published: true },
            order: { createdAt: "desc" },
            pagination: { limit: 10 },
            relationsOptions: { comments: { pagination: { limit: 5 } } },
        },
    },
});
```

Uma relation com opções é carregada por um `em.populate` próprio, depois dos pais:

| `relationsOptions`          | Mikro ORM                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `where`                     | `populateFilter`, ou `where` em uma many-to-many (mesmos operadores do `where` principal) |
| `order`                     | `populateHints.orderBy`                                                                   |
| `pagination`                | `populateHints.limit`/`offset`, aplicado **por registro pai**                             |
| `relationsOptions` aninhado | outro `em.populate`, nos registros da relation                                            |

O que vale saber:

- O `where` filtra os registros **carregados**, não os pais: todo pai continua voltando, só com os registros relacionados que casam. Para filtrar os pais pelas relations deles, use `_some`/`_every`/`_none` no `where` principal.
- Como cada relation com opções é carregada à parte, as opções de uma nunca afetam as outras: um `where`, `order` ou `pagination` aninhado não remove, reordena nem limita os pais.
- As options de uma relation que não está sendo carregada são ignoradas: o `relationsOptions` configura uma relation, não a carrega.

- O Mikro ORM não filtra de novo uma relation que o mesmo `EntityManager` já carregou: uma segunda chamada com outro `where` devolve os registros da primeira. Para carregá-la de novo, passe `adapterOptions: { refresh: true }` (descarta alterações que ainda não passaram pelo `flush`) ou `{ disableIdentityMap: true }`, ou use outro fork.

### Soft delete nas relations carregadas

O `see` do `relationsConfig` e do `relationsOptions` (veja [Soft-delete nas relations carregadas](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.pt-BR.md#soft-delete-nas-relations-carregadas)) chega ao adapter como o `where` da relation, então tudo o que foi dito acima vale para ele, inclusive sobre as relations que o mesmo `EntityManager` já carregou.

- Uma relation to-one com soft delete é carregada como `null` e o pai dela continua voltando. Salvar a entidade carregada com o mesmo `EntityManager` não desvincula os registros escondidos, nem em relations to-one nem em to-many.
- **Com outro `EntityManager`, desvincula.** Salvar uma cópia que tem a relation como `null` (ex.: um registro enviado ao cliente em JSON e recebido de volta em outra requisição) desvincula o registro escondido, ou o remove com `orphanRemoval`. Deixe a relation fora dos dados, ou carregue-a com `see: "all"` antes de editar.
- Atribuir uma lista a uma coleção a substitui (veja [Atribuindo coleções no update](#atribuindo-coleções-no-update)). Se a coleção não tinha sido carregada pelo mesmo `EntityManager`, os registros escondidos que não estão na lista também são desvinculados (ou removidos, com `orphanRemoval`).
- Para alterar uma relation sem perder os registros escondidos, veja [Salvando registros com relations escondidas](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.pt-BR.md#salvando-registros-com-relations-escondidas). No merge de uma `Collection`, use o [`mergeCollection`](#mesclando-campos-collection-e-reference); depois de carregá-la com `see: "all"`, remova itens com `collection.remove(item)`.

Uma entidade é identificada pela classe dela, mesmo quando o adapter recebe o nome ou o schema. Propriedades embedded não têm repository, então o `see` não pode ser aplicado a elas.

### Ordenação e paginação

`order` e `pagination` (`limit`/`offset`) são traduzidos para `orderBy`, `limit` e `offset`. SQLite e MySQL/MariaDB não aceitam `OFFSET` sem `LIMIT`, então o adapter adiciona um `limit` sem limite prático nesses bancos quando só o `offset` é informado.

### Validação dos métodos dinâmicos

O adapter implementa `getEntityFields()`, então o `VSRepository` consegue conferir, quando resolve os métodos dinâmicos, se os campos presentes nos nomes existem (veja `validateDynamicMethods` no `vsrepo`). Ele é montado a partir dos metadados do MikroORM:

- `scalarFields`: colunas, enums, JSON e formulas. Ficam de fora as propriedades com `persist: false` sem formula e as colunas em que um embeddable é achatado (`address_street`).
- `relations`: `m:1` e `1:1` são to-one; `1:m` e `m:n` são to-many. **Propriedades embedded são descritas como relations to-one** (`findByAddressWithCity`), exceto arrays de embeddables, cuja cardinalidade não é checada. Relations com `persist: false` ficam de fora.
- Uma relation to-one não está em `scalarFields`, mas o MikroORM permite filtrá-la direto pela chave, então `findByAuthor(authorId)` é válido (o nome é aceito por ser uma relation). O MikroORM faz o mesmo com coleções (`{ posts: postId }`, `{ tags: [id1, id2] }`) e com o lado inverso de um `1:1`, e todos eles também são aceitos. Para o campo depois de um modificador, os campos escalares da entidade relacionada também incluem as relations dela (exceto embedded), então `findByPassportWithUser(userId)` e `findByAuthorWithTags(tagId)` também são válidos.

## Escrita

### Como cada método de escrita funciona

| Método                                                          | Como escreve                                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `create` / `save` / `saveMany` / `update` / `upsert`            | Pela Unit of Work: `em.create` ou `em.assign` seguido de `flush`, numa transação. Os dados aninhados de relations seguem as regras do próprio Mikro ORM (cascade, tratamento de `Collection`/`Reference`). Valores `undefined` são ignorados no update |
| `delete` / `deleteManyReturning`                                | Pela Unit of Work (`remove` + `flush`), então cascades, orphan removal e hooks de ciclo de vida rodam                                                                                                                                                  |
| `createMany` / `createManyReturning`                            | `INSERT` nativo (query builder / `insertMany`): sem Unit of Work, sem hooks, sem cascade. Só colunas e chaves estrangeiras, não objetos aninhados                                                                                                      |
| `updateMany` / `deleteMany`                                     | `UPDATE`/`DELETE` nativo nas linhas que casam com o `where`: sem Unit of Work, sem hooks, sem cascade                                                                                                                                                  |
| `updateManyReturning`                                           | Seleciona as chaves primárias (com o [lock mode](#locks-no-updatemanyreturning-e-no-deletemanyreturning)), roda um `UPDATE` nativo nelas e relê os registros                                                                                           |
| `incrementManyReturning` e os outros numéricos `*ManyReturning` | Como o `updateManyReturning`, mas o `UPDATE` nativo escreve uma expressão SQL (`coluna = coluna + ?`): sem Unit of Work, sem hooks                                                                                                                     |

Outras coisas que vale saber:

- O `save` procura o registro pela chave primária: se existe, é atualizado, senão é criado. O `upsert(where, create, update)` acha o registro pelo `where` e depois atualiza ou cria pela Unit of Work — **não** é um `INSERT ... ON CONFLICT` nativo, então um insert concorrente entre os dois passos ainda pode falhar com violação de unicidade.
- No update, `undefined` é ignorado; para limpar uma coluna nullable, envie `null`.
- `createManyReturning` não garante que os registros retornados sigam a ordem da entrada.

### Atribuindo coleções no update

No `update`, no `upsert` e no `save` (quando o registro já existe), um campo `1:m` ou `m:n` recebido como **array substitui** a coleção: os itens que não estão no array são removidos (as linhas da tabela pivô são apagadas no `m:n`; no `1:m` a chave estrangeira é limpa, ou o filho é apagado com `orphanRemoval`), e um array vazio (`[]`) a limpa. Para isso, o adapter carrega a coleção antes de atribuí-la, o que custa um `SELECT` extra por campo de coleção nos dados.

Num `1:m` cuja chave estrangeira **não é nullable**, remover um item sem `orphanRemoval: true` falha e nada é gravado (o Mikro ORM se recusa a deixar o filho sem pai). Use `orphanRemoval: true` na coleção, ou `nullable: true` ou `deleteRule: "cascade"` no lado dono.

```typescript
// a sala passa a ter exatamente estas amenidades; [] removeria todas
await roomRepository.update({ id }, { amenities: [wifi, projector] });
```

### Mesclando campos `Collection` e `Reference`

O `VSRepository.merge()`/`combine()` não sabe construir `Collection`, `Reference` nem entidades do Mikro ORM, então para um campo desses tipos ele só aceita `strategy: "custom"` com um `customFn`. O adapter exporta fábricas de `customFn` prontas:

```typescript
import { mergeCollection, mergeReference, replaceScalarReference } from "@vsrepo/mikro-orm-adapter";

const merged = await bookRepository.merge(
    { id: 1 },
    { tags: [{ id: 1, name: "A" }, { id: 3 }, { name: "new" }], author: { name: "Ann 2" } },
    {
        relations: { tags: true, author: true },
        mergeConfig: {
            fields: {
                tags: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) },
                author: { strategy: "custom", customFn: mergeReference() },
            },
        },
    },
);

await bookRepository.save(merged);
```

| Helper                                          | Para                            | O que faz                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mergeCollection({ pk, mergeItem?, create? })`  | `Collection`                    | Como o `"to-many"`: itens casados por `pk` são mesclados (`mergeItem`, ou sobrescrevendo os campos definidos), os que só existem na coleção são mantidos e os novos são adicionados. A coleção precisa estar carregada (peça-a em `relations`), se não lança um erro claro |
| `concatCollection({ deduplicateBy?, create? })` | `Collection`                    | Como o `"concat"`: adiciona os itens do source, sem remover nenhum. Com `deduplicateBy`, itens cujo valor já existe nos itens **carregados** são ignorados. Não exige que a coleção esteja carregada                                                                       |
| `replaceCollection({ create? })`                | `Collection`                    | Troca todos os itens pelos do source (`Collection.set`)                                                                                                                                                                                                                    |
| `mergeReference({ mergeEntity?, create? })`     | `Ref<Entity>`                   | Como o `"to-one"`: uma `Reference` ou uma entidade como source substitui a referência; um parcial da mesma entidade (mesma chave primária, ou sem ela) é mesclado na entidade referenciada; um parcial de outra vira uma nova referência                                   |
| `replaceReference({ create? })`                 | `Ref<Entity>`                   | Troca a referência pelo source (uma `Reference`, uma entidade ou um parcial). Um source só com a chave primária da entidade atual mantém a referência atual                                                                                                                |
| `replaceScalarReference()`                      | `ScalarRef<V>` (`lazy` + `ref`) | Grava o valor do source no wrapper existente, em vez de sobrescrever o wrapper pelo valor cru, o que perderia o carregamento sob demanda                                                                                                                                   |

Como os helpers transformam um objeto comum em entidade (quando não há match):

- um objeto com **só a chave primária** vira uma referência a um registro que já existe (`em.getReference`);
- um objeto com a chave primária de um registro que o `EntityManager` já conhece atualiza esse registro (`em.assign`);
- qualquer outro objeto vira uma entidade **nova** (`em.create`), inserida no próximo `flush`;
- uma instância de entidade é usada como está;
- passe a opção `create` para mudar isso, ex.: `create: data => em.getReference(Tag, data.id)`, ou quando o `EntityManager` não puder ser encontrado a partir da entidade que guarda o campo.

A coleção (ou referência) é alterada no lugar e devolvida, então o próximo `flush` persiste só a diferença. O merge em si não persiste nada.

Uma `Collection` ou `ScalarRef` passada como origem sem estar carregada conta como não informada: o `replaceCollection` e o `replaceScalarReference` mantêm o valor atual.

## Métodos atômicos e de agregação

O adapter implementa os 16 métodos abstratos para os quais `increment`/`decrement`/`multiply`/`divide`, as versões `*Many` e `*ManyReturning` deles, e `sum`/`average`/`min`/`max` do `VSRepository` delegam.

- `incrementOne`/`decrementOne`/`multiplyOne`/`divideOne` escrevem uma expressão SQL (`coluna = coluna + ?`), então a operação é avaliada **no servidor** contra o valor _atual_ da linha, não como um fetch-then-save no cliente.
- `incrementMany`/`decrementMany`/`multiplyMany`/`divideMany` aplicam a mesma expressão em **todo** registro que casa com o `where`, num `UPDATE` nativo, e retornam a contagem de linhas afetadas como um `number` (assim como `createMany`, `updateMany` e `deleteMany`).
- `incrementManyReturning`/`decrementManyReturning`/`multiplyManyReturning`/`divideManyReturning` fazem o mesmo e retornam os **registros atualizados** em vez da contagem (`[]` quando nada casa). Eles seguem o `updateManyReturning`: dentro de uma transação, selecionam as chaves primárias dos registros que casam (com o [lock mode](#locks-no-updatemanyreturning-e-no-deletemanyreturning)), rodam o `UPDATE` nativo exatamente nessas chaves e relêem os registros, respeitando `select`/`relations`/`relationsOptions`. Não há `RETURNING` do banco envolvido, então funcionam igual no MySQL, MariaDB, SQL Server e Oracle.
- `sum`/`average`/`min`/`max` rodam uma query de agregação nos registros que casam com um `where` opcional. Retornam `number | null` — `null` num conjunto vazio, como no SQL.
- O campo precisa mapear para uma única coluna, senão lançam `NOT_SUPPORTED`; um campo desconhecido lança `FIELD_NOT_FOUND`.

```typescript
await productRepository.increment("stock", 10, { id: productId });
await accountRepository.decrement("balance", 50, { id: accountId });
const restocked = await productRepository.incrementManyReturning("stock", 10, { active: true }); // Product[]

const total = await productRepository.sum("price"); // number | null
const avgPrice = await productRepository.average("price", { active: true });
```

## Limitações por provider

O adapter é coberto por testes de integração em PostgreSQL, PGlite, MySQL, MariaDB, SQLite, libSQL, SQL.js, SQL Server e Oracle.

| Recurso                                                         | Funciona em                                | Não funciona em                                                                                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignoreConflicts: true` no `createMany`                         | PostgreSQL, família SQLite, MySQL, MariaDB | SQL Server, Oracle — não existe `ON CONFLICT`/`INSERT IGNORE` neles                                                                                                               |
| `ignoreConflicts: true` no `createManyReturning`                | PostgreSQL, família SQLite                 | MySQL, MariaDB e SQL Server lançam `NOT_SUPPORTED` antes de tocar no banco (sem `RETURNING`, não dá para distinguir as linhas inseridas); o Oracle não tem um comando equivalente |
| `escapeLikeWildcards`                                           | PostgreSQL, MySQL, MariaDB, SQL Server     | Família SQLite, Oracle — a construção lança `NOT_SUPPORTED`: eles precisam da cláusula `ESCAPE`, que o Mikro ORM não tem                                                          |
| Locks `PESSIMISTIC_PARTIAL_WRITE` e `PESSIMISTIC_WRITE_OR_FAIL` | PostgreSQL, PGlite, MySQL, MariaDB         | SQL Server, Oracle. O SQLite ignora qualquer lock                                                                                                                                 |
| `timeoutMs` em transações                                       | todos os bancos, menos o Oracle            | Oracle — o driver dele não respeita o `AbortSignal` que o Mikro ORM usa                                                                                                           |

Sensibilidade à _case_ do `like`, `contains`, `startsWith` e `endsWith` (sem `ignoreCase`): **não** diferencia maiúsculas e minúsculas no SQLite, MySQL, MariaDB e SQL Server com as collations padrão; diferencia no PostgreSQL e no Oracle. Use `ignoreCase: true` para ignorar a caixa em qualquer banco.

Níveis de isolamento aceitos pelo `runInTransaction`:

| Banco                  | `isolationLevel`                                                        |
| ---------------------- | ----------------------------------------------------------------------- |
| PostgreSQL             | `ReadCommitted`, `ReadUncommitted`, `RepeatableRead`, `Serializable`    |
| PGlite                 | `ReadCommitted`, `RepeatableRead`, `Serializable`                       |
| MySQL, MariaDB         | `ReadCommitted`, `ReadUncommitted`, `RepeatableRead`, `Serializable`    |
| SQL Server             | os mesmos quatro (`Snapshot` exige `ALLOW_SNAPSHOT_ISOLATION` no banco) |
| Oracle                 | `ReadCommitted`, `Serializable`                                         |
| SQLite, libSQL, SQL.js | nenhum (um nível de isolamento não é aceito)                            |

No Oracle, um `INSERT` em lote montado pelo Mikro ORM só mantém as colunas da primeira linha, então `createMany`/`createManyReturning` completam as chaves que faltam em cada linha com `DEFAULT` (`NULL` para uma propriedade embedded guardada como JSON) para não perder dados em silêncio.

## Transações

**Todo** método aceita `options.db` (um `EntityManager`) e roda a operação nele, em vez de no do adapter — a diferença está em **como** cada um o trata:

- Os métodos que rodam uma única query rodam direto em `options?.db`: entregue a eles um `EntityManager` de transação e a chamada participa dessa transação.
- Os métodos que escrevem pela Unit of Work ou precisam de mais de uma operação (`save`, `saveMany`, `create`, `update`, `upsert`, `delete`, `updateManyReturning`, `deleteManyReturning`, `createManyReturning`, os atômicos `*One` e `*ManyReturning`) passam pelo `runTransactional`: se `options.db` (ou o `EntityManager` do adapter) já está numa transação, ela é reaproveitada; senão, uma nova é aberta e confirmada no final.

```typescript
import { VSRepoIsolationLevel } from "vsrepo";

await userRepository.transaction(
    async tx => {
        // Toda chamada feita com `{ db: tx }` dentro deste callback compartilha a mesma transação.
        await userRepository.save(user, { db: tx });
        await userRepository.save(otherUsers, { db: tx }); // um array salva vários registros
    },
    { isolationLevel: VSRepoIsolationLevel.SERIALIZABLE, timeoutMs: 5000 },
);
```

### Transações aninhadas

O `runInTransaction` (e o `repository.transaction`) aceita `db`: o `EntityManager` em que a transação é aberta (por padrão, o do adapter). Quando `db` **já é uma transação** — o `tx` de um callback externo —, uma **transação aninhada** é aberta dentro dela, como um savepoint (`SAVEPOINT`):

```typescript
await userRepository.transaction(async tx => {
    await userRepository.save(user, { db: tx });

    try {
        await userRepository.transaction(
            async inner => {
                await auditLogRepository.create({ action: "user.save" }, { db: inner });
                await notificationRepository.create({ userId: user.id }, { db: inner });
            },
            { db: tx },
        );
    } catch {
        // Só a transação aninhada sofreu rollback (até o savepoint): o `user` continua fazendo parte do `tx`.
    }
});
```

- Se o callback aninhado lançar um erro, só as escritas dele sofrem rollback. A transação externa segue aberta e utilizável; se você deixar o erro subir, a externa também sofre rollback.
- Se o callback aninhado terminar, o savepoint é liberado, mas nada é persistido até a transação externa dar commit: se a externa falhar depois, as escritas da aninhada sofrem rollback junto com ela.
- Dá para aninhar quantos níveis precisar, e um `db` que **não** está numa transação simplesmente abre uma transação comum.
- O `isolationLevel` é ignorado numa transação aninhada (um savepoint não consegue mudá-lo), então vale o nível da externa. O `timeoutMs` continua valendo para a aninhada.
- O mesmo vale para o [`execInTransaction`](#iniciando-uma-transação-sem-uma-instância-do-adapter-execintransaction) estático quando ele recebe uma transação.

### Iniciando uma transação sem uma instância do adapter (`execInTransaction`)

O `runInTransaction` (e o `repository.transaction`) é um método de instância — ele abre a transação no `EntityManager` com que o adapter foi criado, a menos que você passe outro em `db`. Quando você não tem uma instância de adapter/repositório à mão, use o `execInTransaction` **estático**, que recebe o `EntityManager` explicitamente (ou uma transação, para aninhar dentro dela).

### Trabalhando fora da transação ativa (`detachDbClient`)

O Mikro ORM propaga a transação ativa pelo contexto assíncrono: o `em.getContext()` retorna o `EntityManager` da transação enquanto há uma aberta, e é isso que o `getDbClient()` retorna e de onde o `em.transactional()` parte. Então dentro de uma transação até o `EntityManager` raiz continua rodando nela, e um `transaction()`/`execInTransaction()` aberto a partir dele vira um savepoint da transação ativa. O `detachDbClient(db)` **estático** retorna um `EntityManager` que ignora esse contexto: um fork que não participa de nenhuma transação, roda suas queries numa conexão própria e não enxerga o que a transação ativa ainda não comitou. Uma transação aberta a partir dele é nova e independente. Ele aceita o `EntityManager` raiz ou um de transação, e o identity map dele começa vazio.

```typescript
await userRepository.transaction(async tx => {
    await userRepository.save(user, { db: tx });

    const detached = VSRepoMikroOrmAdapter.detachDbClient(tx);

    // Comita sozinha, mesmo que `tx` sofra rollback depois, e não enxerga `user` até `tx` comitar.
    await VSRepoMikroOrmAdapter.execInTransaction(detached, async independent => {
        await auditLogRepository.create({ action: "user.save.attempt" }, { db: independent });
    });
});
```

É o que o [`@vsrepo/nestjs`](https://github.com/VSRepository/VSRepositoryNestJS) usa nas propagations `REQUIRES_NEW` e `NOT_SUPPORTED` do `@Transactional`. Em bancos com uma conexão só (SQLite, SQL.js, libSQL, PGlite), uma query rodada nele enquanto uma transação está aberta espera essa transação terminar, então uma transação independente aberta dentro de outra nunca começa.

### Locks no `updateManyReturning` e no `deleteManyReturning`

Esses métodos — e os numéricos `*ManyReturning`, que compartilham o fluxo do `updateManyReturning` — primeiro selecionam os registros que serão atualizados/deletados, dentro de uma transação, e depois agem **nesses mesmos registros pela chave primária** — então uma linha inserida depois da seleção nunca é tocada por engano. O `manyReturningLockMode` decide como essa primeira query trava as linhas:

- `LockMode.PESSIMISTIC_WRITE` (padrão): trava as linhas selecionadas (`FOR UPDATE`), então outras transações não conseguem alterá-las nem removê-las até o fim da transação.
- `LockMode.PESSIMISTIC_WRITE_OR_FAIL`: como o anterior, mas falha na hora se alguma linha já estiver travada.
- `LockMode.PESSIMISTIC_PARTIAL_WRITE`: como o anterior, mas pula as linhas que já estão travadas, que então não são atualizadas/deletadas (nem retornadas pelos métodos `*ManyReturning`).
- `LockMode.NONE`: não trava. Uma linha alterada ou removida por outra transação entre a seleção e o update/delete ainda pode ser atualizada/deletada, ou faltar no resultado.

Bancos sem lock de linha (ex.: SQLite) ignoram o lock. Para garantir que não há problemas de concorrência sem locks, rode o método dentro de um `repository.transaction()` com um nível de isolamento maior e passe `{ db: tx }`.

## `adapterOptions`

Todo método aceita `adapterOptions` nas options: um objeto específico do Mikro ORM que o `VSRepository` repassa intacto ao adapter. Passe `MikroOrmTypes` como terceiro generic do seu repository para tê-lo tipado:

```typescript
class BookRepository extends VSRepository<Book, number, MikroOrmTypes> {}

// Lock otimista: falha com TRANSACTION_CONFLICT se o registro não estiver mais na versão 3
await bookRepository.update(
    { id: 1 },
    { title: "Novo título" },
    { adapterOptions: { lockMode: LockMode.OPTIMISTIC, lockVersion: 3 } },
);

// Desliga o filtro de soft-delete nesta chamada
await bookRepository.find({}, { adapterOptions: { filters: { softDelete: false } } });
```

É um único objeto compartilhado por todos os métodos. Cada método respeita os campos que fazem sentido para ele e ignora o resto, então o `VSRepository` pode enviar o mesmo objeto a todas as queries que um método executa (por exemplo, ao `findMany` e ao `count` de um método `findAndCount*`).

| Campo                                           | O que faz                                                                         | Respeitado por                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lockMode` (pessimista)                         | Trava as linhas lidas (`FOR UPDATE`, ...). Exige transação.                       | `findOne`, `findOneOrThrow`, `findMany`, `update`, `delete`, `upsert`, `save`, `saveMany`, `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne`, `updateManyReturning`, `deleteManyReturning`, `incrementManyReturning`, `decrementManyReturning`, `multiplyManyReturning`, `divideManyReturning` |
| `lockTableAliases`                              | Tabelas travadas pelo `lockMode`, quando há joins.                                | os mesmos do `lockMode`                                                                                                                                                                                                                                                                                 |
| `lockMode: LockMode.OPTIMISTIC` + `lockVersion` | Falha com `TRANSACTION_CONFLICT` se o registro lido não estiver em `lockVersion`. | `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save`, `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne`                                                                                                                                                                           |
| `connectionType`                                | `"read"` roda a query numa réplica de leitura.                                    | `findOne`, `findOneOrThrow`, `findMany`, `count`, `exists`, `sum`, `average`, `min`, `max`                                                                                                                                                                                                              |
| `disableIdentityMap`, `refresh`                 | Não registra as entidades no identity map / recarrega as que já estão nele.       | `findOne`, `findOneOrThrow`, `findMany`                                                                                                                                                                                                                                                                 |
| `filters`                                       | Liga/desliga filtros do Mikro ORM.                                                | todo método que lê ou escreve registros. O registro escrito sempre é devolvido, mesmo que a escrita o faça cair num filtro                                                                                                                                                                              |
| `schema`                                        | Schema em que a query roda.                                                       | todo método que lê ou escreve registros                                                                                                                                                                                                                                                                 |
| `logging`                                       | Opções de log (ex.: `label`) das queries.                                         | todo método que lê ou escreve registros                                                                                                                                                                                                                                                                 |

`runInTransaction` e `query` ignoram o `adapterOptions`.

### Locks

- **Lock otimista.** A entidade precisa de uma propriedade `version`. Nos métodos que leem um registro antes de alterá-lo (`update`, `delete`, `upsert`, `save`, os atômicos `*One`), a checagem roda antes da alteração, então uma versão desatualizada nunca escreve. Sem `lockVersion`, o `OPTIMISTIC` só confere que a entidade tem versão.
- **Lock pessimista.** Exige uma transação aberta; fora dela, a chamada falha com `TRANSACTION_NOT_STARTED`. No `updateManyReturning`, no `deleteManyReturning` e nos métodos numéricos `*ManyReturning`, o `lockMode` sobrescreve o [`manyReturningLockMode`](#locks-no-updatemanyreturning-e-no-deletemanyreturning) na chamada.
- **Combinações inválidas falham antes de tocar no banco:** `lockVersion` sem `lockMode: LockMode.OPTIMISTIC` falha com `INVALID_QUERY`, e `LockMode.OPTIMISTIC` num método que trabalha com mais de um registro (`findMany`, `saveMany`, `updateManyReturning`, `deleteManyReturning`, os numéricos `*ManyReturning`) falha com `NOT_SUPPORTED`.

## Erros

Os erros lançados pelo Mikro ORM e pelos drivers são convertidos em `VSRepoAdapterError`, com um `AdapterErrorCode` estável que não depende do ORM nem do banco. O erro original fica em `originalError`.

Erros que não vêm do Mikro ORM (como um `UnauthorizedException` lançado pelo seu código dentro de uma transação) são devolvidos intactos, e um `VSRepoAdapterError` nunca é embrulhado duas vezes.

## Logging

O adapter usa o `VSLogger` (do `vsrepo`) internamente. Defina o `logLevel` para controlar a verbosidade; o padrão é `VSLogLevel.WARN`.

## Requisitos

- `vsrepo` ^3.0.0-dev.15
- `@mikro-orm/sql` ^7.2.17 (e um driver, como o `@mikro-orm/postgresql`)
- Node.js `>=22`
- Um banco PostgreSQL, MySQL, MariaDB, SQLite, SQL Server ou Oracle

## Contribuindo

Contribuições são bem-vindas — bug reports, features e documentação. Veja o [CONTRIBUTING.pt-BR.md](./CONTRIBUTING.pt-BR.md) para as regras de escopo (este repositório vs. o [core do VSRepository](https://github.com/VSRepository/VSRepository)), como configurar o projeto e como abrir um pull request.

## Segurança

Por favor, não abra uma issue pública para uma vulnerabilidade. Veja o [SECURITY.pt-BR.md](./SECURITY.pt-BR.md) para saber como reportar em privado.
