import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";
import { VSRepoRelationsOptions } from "vsrepo";
import { LoadTree } from "../types/load-tree.type.js";
import { parseMikroOrmRelationsOptions } from "./relations-options.parser.js";
import { UNBOUNDED_LIMIT } from "./pagination.parser.js";

interface Comment {
    text: string;
    approved: boolean;
}

interface Post {
    title: string;
    published: boolean;
    comments: Comment[];
}

interface User {
    name: string;
    posts: Post[];
    address: { street: string } | null;
}

const scalar = { kind: ReferenceKind.SCALAR };

const commentMeta = {
    primaryKeys: ["id"],
    properties: { text: { ...scalar, fieldNames: ["text"] }, approved: scalar },
};
const postMeta = {
    primaryKeys: ["id"],
    properties: {
        title: scalar,
        published: scalar,
        comments: { kind: ReferenceKind.ONE_TO_MANY, targetMeta: commentMeta },
    },
};
const addressMeta = { primaryKeys: ["id"], properties: { street: { ...scalar, fieldNames: ["street"] } } };
const userMeta = {
    primaryKeys: ["id"],
    properties: {
        name: scalar,
        posts: { kind: ReferenceKind.ONE_TO_MANY, targetMeta: postMeta },
        address: { kind: ReferenceKind.MANY_TO_ONE, targetMeta: addressMeta },
    },
} as unknown as EntityMetadata;

const parse = (tree: LoadTree, options?: VSRepoRelationsOptions<User>) =>
    parseMikroOrmRelationsOptions<User>(tree, options, userMeta);

describe("parseMikroOrmRelationsOptions", () => {
    it("should return nothing without options", () => {
        expect(parse({ posts: {} })).toEqual([]);
        expect(parse({ posts: {} }, {})).toEqual([]);
        expect(parse({ posts: {} }, { posts: {} })).toEqual([]);
        expect(parse({ posts: { comments: {} } }, { posts: { relationsOptions: { comments: {} } } })).toEqual([]);
    });

    it("should convert the options of each relation", () => {
        expect(
            parse(
                { address: {}, posts: {} },
                {
                    address: { where: { street: "a" } },
                    posts: {
                        where: { published: true },
                        order: { title: "DESC" },
                        pagination: { limit: 5, offset: 2 },
                    },
                },
            ),
        ).toEqual([
            { path: "address", where: { street: "a" }, relations: [] },
            {
                path: "posts",
                where: { published: true },
                orderBy: [{ title: "desc" }],
                limit: 5,
                offset: 2,
                relations: [],
            },
        ]);
    });

    it("should use only the options of the loaded relations", () => {
        expect(
            parse({ address: {} }, { address: { where: { street: "a" } }, posts: { where: { published: true } } }),
        ).toEqual([{ path: "address", where: { street: "a" }, relations: [] }]);
    });

    it("should keep the options of a nested relation apart from the ones of its parent", () => {
        const nested = { comments: { where: { approved: true } } };
        const comments = { path: "comments", where: { approved: true }, relations: [] };

        expect(parse({ posts: { comments: {} } }, { posts: { relationsOptions: nested } })).toEqual([
            { path: "posts", relations: [comments] },
        ]);
        expect(
            parse(
                { posts: { comments: {} } },
                { posts: { where: { comments: { _some: { approved: false } } }, relationsOptions: nested } },
            ),
        ).toEqual([{ path: "posts", where: { comments: { $some: { approved: false } } }, relations: [comments] }]);
    });

    it("should keep a where that only has raw keys (ignoreCase)", () => {
        const [load] = parse({ address: {} }, { address: { where: { street: { equals: "A", ignoreCase: true } } } });

        expect(Reflect.ownKeys(load!.where!)).toHaveLength(1);
    });

    it("should ignore an empty where", () => {
        expect(parse({ posts: {} }, { posts: { where: {} } })).toEqual([]);
    });

    it("should keep the list of orderings as it is", () => {
        const order = [{ title: "asc" }, { published: "desc" }] as const;

        expect(parse({ posts: {} }, { posts: { order: [...order] } })[0]!.orderBy).toEqual(order);
    });

    it("should use an unbounded limit for an offset without limit", () => {
        expect(parse({ posts: {} }, { posts: { pagination: { offset: 3 } } })).toEqual([
            { path: "posts", limit: UNBOUNDED_LIMIT, offset: 3, relations: [] },
        ]);
    });

    it("should keep limit 0", () => {
        expect(parse({ posts: {} }, { posts: { pagination: { limit: 0 } } })).toEqual([
            { path: "posts", limit: 0, relations: [] },
        ]);
    });
});
