import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";
import { VSRepoSelect } from "vsrepo";
import { parseMikroOrmSelect } from "./select.parser.js";

interface Comment {
    text: string;
}

interface Post {
    title: string;
    comments: Comment[];
}

interface User {
    name: string;
    age: number;
    posts: Post[];
    address: { street: string; city: string } | null;
}

const scalar = { kind: ReferenceKind.SCALAR };

const commentMeta = { properties: { text: scalar } };
const postMeta = {
    properties: { title: scalar, comments: { kind: ReferenceKind.ONE_TO_MANY, targetMeta: commentMeta } },
};
const addressMeta = { properties: { street: scalar, city: scalar } };
const userMeta = {
    properties: {
        name: scalar,
        age: scalar,
        posts: { kind: ReferenceKind.ONE_TO_MANY, targetMeta: postMeta },
        address: { kind: ReferenceKind.MANY_TO_ONE, targetMeta: addressMeta },
    },
} as unknown as EntityMetadata;

const parse = (select: VSRepoSelect<User>) => parseMikroOrmSelect(select, userMeta);

describe("parseMikroOrmSelect", () => {
    it("should select the scalar fields set to true", () => {
        expect(parse({ name: true, age: true })).toEqual({ fields: ["name", "age"], tree: {} });
    });

    it("should skip fields set to false or undefined", () => {
        expect(parse({ name: true, age: false })).toEqual({ fields: ["name"], tree: {} });
        expect(parse({ name: true, age: undefined })).toEqual({ fields: ["name"], tree: {} });
    });

    it("should bring all the scalar fields of a relation set to true", () => {
        expect(parse({ name: true, address: true, posts: true })).toEqual({
            fields: ["name", "address.*", "posts.*"],
            tree: { address: {}, posts: {} },
        });
    });

    it("should restrict a relation with a nested select", () => {
        expect(parse({ posts: { title: true } })).toEqual({ fields: ["posts.title"], tree: { posts: {} } });
    });

    it("should convert nested selects at any depth", () => {
        expect(parse({ name: true, posts: { title: true, comments: { text: true } } })).toEqual({
            fields: ["name", "posts.title", "posts.comments.text"],
            tree: { posts: { comments: {} } },
        });
    });

    it("should treat a nested select with nothing selected as the whole relation", () => {
        expect(parse({ posts: {} })).toEqual({ fields: ["posts.*"], tree: { posts: {} } });
        expect(parse({ posts: { title: false } })).toEqual({ fields: ["posts.*"], tree: { posts: {} } });
    });

    it("should not load a relation set to false", () => {
        expect(parse({ name: true, posts: false })).toEqual({ fields: ["name"], tree: {} });
    });

    it("should return nothing for an empty select", () => {
        expect(parse({})).toEqual({ fields: [], tree: {} });
    });

    it("should use a nested object as a relation when there is no metadata", () => {
        expect(parseMikroOrmSelect<User>({ name: true, posts: { title: true } })).toEqual({
            fields: ["name", "posts.title"],
            tree: { posts: {} },
        });
    });
});
