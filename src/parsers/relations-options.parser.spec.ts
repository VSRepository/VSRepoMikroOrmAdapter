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
        expect(parse({ posts: {} })).toEqual({});
        expect(parse({ posts: {} }, {})).toEqual({});
    });

    it("should convert the where of a relation into a { relation: filter } record", () => {
        const result = parse(
            { address: {}, posts: {} },
            { address: { where: { street: "a" } }, posts: { where: { published: true } } },
        );

        expect(result.populateFilter).toEqual({ address: { street: "a" }, posts: { published: true } });
    });

    it("should use only the where of the loaded relations", () => {
        const result = parse(
            { address: {} },
            { address: { where: { street: "a" } }, posts: { where: { published: true } } },
        );

        expect(result.populateFilter).toEqual({ address: { street: "a" } });
        expect(result.populateHints).toBeUndefined();
    });

    it("should nest the filter of a relation inside its parent", () => {
        const result = parse(
            { posts: { comments: {} } },
            {
                posts: {
                    where: { published: true },
                    relationsOptions: { comments: { where: { approved: true } } },
                },
            },
        );

        expect(result.populateFilter).toEqual({ posts: { published: true, comments: { approved: true } } });
    });

    it("should nest the filter of a relation whose parent has no where", () => {
        const result = parse(
            { posts: { comments: {} } },
            { posts: { relationsOptions: { comments: { where: { approved: true } } } } },
        );

        expect(result.populateFilter).toEqual({ posts: { comments: { approved: true } } });
    });

    it("should convert the order, lowercasing the directions", () => {
        const result = parse({ posts: {} }, { posts: { order: { title: "DESC" } } });

        expect(result.populateOrderBy).toEqual({ posts: { title: "desc" } });
    });

    it("should merge an array of orderings into one object", () => {
        const result = parse({ posts: {} }, { posts: { order: [{ title: "asc" }, { published: "desc" }] } });

        expect(result.populateOrderBy).toEqual({ posts: { title: "asc", published: "desc" } });
    });

    it("should order a relation by its primary key when only its relations are ordered", () => {
        const result = parse(
            { posts: { comments: {} } },
            { posts: { relationsOptions: { comments: { order: { text: "desc" } } } } },
        );

        expect(result.populateOrderBy).toEqual({ posts: { id: "asc", comments: { text: "desc" } } });
    });

    it("should keep the order of a relation when its relations are ordered too", () => {
        const result = parse(
            { posts: { comments: {} } },
            {
                posts: {
                    order: { title: "desc" },
                    relationsOptions: { comments: { order: { text: "desc" } } },
                },
            },
        );

        expect(result.populateOrderBy).toEqual({ posts: { title: "desc", comments: { text: "desc" } } });
    });

    it("should convert the pagination into per-parent hints by relation path", () => {
        const result = parse(
            { posts: { comments: {} } },
            {
                posts: {
                    pagination: { limit: 5, offset: 2 },
                    relationsOptions: { comments: { pagination: { limit: 1 } } },
                },
            },
        );

        expect(result.populateHints).toEqual({ posts: { limit: 5, offset: 2 }, "posts.comments": { limit: 1 } });
    });

    it("should use an unbounded limit for a per-parent offset without limit", () => {
        const result = parse({ posts: {} }, { posts: { pagination: { offset: 3 } } });

        expect(result.populateHints).toEqual({ posts: { limit: UNBOUNDED_LIMIT, offset: 3 } });
    });

    it("should keep limit 0", () => {
        const result = parse({ posts: {} }, { posts: { pagination: { limit: 0 } } });

        expect(result.populateHints).toEqual({ posts: { limit: 0 } });
    });

    describe("when the where of a relation filters a relation that is loaded with its own where", () => {
        it("should move the where into a $and so the key is free for the filter of the load", () => {
            const result = parse(
                { posts: { comments: {} } },
                {
                    posts: {
                        where: { comments: { _some: { approved: false } } },
                        relationsOptions: { comments: { where: { approved: true } } },
                    },
                },
            );

            expect(result.populateFilter).toEqual({
                posts: { $and: [{ comments: { $some: { approved: false } } }], comments: { approved: true } },
            });
        });

        it("should keep the rest of the where inside the $and", () => {
            const result = parse(
                { posts: { comments: {} } },
                {
                    posts: {
                        where: { published: true, comments: { _none: { text: "a" } } },
                        relationsOptions: { comments: { where: { approved: true } } },
                    },
                },
            );

            expect(result.populateFilter).toEqual({
                posts: {
                    $and: [{ published: true, comments: { $none: { text: "a" } } }],
                    comments: { approved: true },
                },
            });
        });

        it("should detect the relation inside OR, NOT and AND", () => {
            const where = { OR: [{ published: true }, { comments: { _some: {} } }] };
            const relationsOptions = { comments: { where: { approved: true } } };

            const result = parse({ posts: { comments: {} } }, { posts: { where, relationsOptions } });

            expect(result.populateFilter).toEqual({
                posts: {
                    $and: [{ $or: [{ published: true }, { comments: { $some: {} } }] }],
                    comments: { approved: true },
                },
            });

            const not = parse(
                { posts: { comments: {} } },
                { posts: { where: { NOT: { comments: { _some: {} } } }, relationsOptions } },
            );
            const and = parse(
                { posts: { comments: {} } },
                { posts: { where: { AND: [{ comments: { _some: {} } }] }, relationsOptions } },
            );

            expect(Object.keys(not.populateFilter!.posts as object).sort()).toEqual(["$and", "comments"]);
            expect(Object.keys(and.populateFilter!.posts as object).sort()).toEqual(["$and", "comments"]);
        });

        it("should keep the plain format when the where does not filter the loaded relation", () => {
            const result = parse(
                { posts: { comments: {} } },
                {
                    posts: {
                        where: { published: true },
                        relationsOptions: { comments: { where: { approved: true } } },
                    },
                },
            );

            expect(result.populateFilter).toEqual({ posts: { published: true, comments: { approved: true } } });
        });

        it("should keep the plain format when the loaded relation has no where", () => {
            const result = parse(
                { posts: { comments: {} } },
                {
                    posts: {
                        where: { comments: { _some: { approved: false } } },
                        relationsOptions: { comments: { order: { text: "asc" } } },
                    },
                },
            );

            expect(result.populateFilter).toEqual({ posts: { comments: { $some: { approved: false } } } });
        });
    });
});
