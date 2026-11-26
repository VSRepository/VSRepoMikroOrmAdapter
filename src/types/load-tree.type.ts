/**
 * Árvore das relations carregadas por uma chamada: o nome de cada relation aponta para as relations que são
 * carregadas dentro dela (`{}` quando não carrega mais nada).
 *
 * Vem do `select` ou do `relations` e define a quais relations o `relationsOptions` se aplica.
 */
export interface LoadTree {
    [relation: string]: LoadTree;
}
