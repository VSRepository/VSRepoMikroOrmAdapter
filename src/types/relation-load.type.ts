/** Como carregar uma relation que tem opções no `relationsOptions` (ou alguma relation dentro dela tem). */
export interface RelationLoad {
    /** Nome da relation. A de um embedded leva o caminho até ela (ex: `address.country`). */
    path: string;
    /** Filtro dos registros carregados, já no formato do Mikro ORM. */
    where?: Record<string, unknown>;
    orderBy?: Record<string, unknown>[];
    /** Limite e offset aplicados **por registro pai**. */
    limit?: number;
    offset?: number;
    /** As relations desta que também têm opções. */
    relations: RelationLoad[];
}
