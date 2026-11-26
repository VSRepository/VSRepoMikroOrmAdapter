import { VSRepoRelations } from "vsrepo";
import { LoadTree } from "../types/load-tree.type.js";
import { isPlainObject } from "../validators/is-plain-object.validator.js";

/**
 * Converte `relations` na árvore de relations a carregar. Relations com `false` (ou `undefined`) não são
 * carregadas, nem as relations aninhadas delas.
 */
export function parseMikroOrmRelations<T>(relations: VSRepoRelations<T>): LoadTree {
    const tree: LoadTree = {};

    for (const [key, value] of Object.entries(relations)) {
        if (!value) continue;

        tree[key] = isPlainObject(value) ? parseMikroOrmRelations(value) : {};
    }

    return tree;
}

/**
 * Converte a árvore de relations nos caminhos do `populate` do Mikro ORM (ex: `posts` e `posts.comments`),
 * com cada relation antes das suas relations aninhadas.
 */
export function loadTreeToPopulate(tree: LoadTree, prefix = ""): string[] {
    const paths: string[] = [];

    for (const [relation, children] of Object.entries(tree)) {
        paths.push(`${prefix}${relation}`, ...loadTreeToPopulate(children, `${prefix}${relation}.`));
    }

    return paths;
}
