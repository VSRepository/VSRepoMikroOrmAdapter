import { VSRepoRelations } from "vsrepo";
import { loadTreeToPopulate, parseMikroOrmRelations } from "./relations.parser.js";

interface Comment {
    text: string;
}

interface Post {
    title: string;
    comments: Comment[];
}

interface User {
    name: string;
    posts: Post[];
    address: { street: string } | null;
}

describe("parseMikroOrmRelations", () => {
    it("should convert true into a leaf and nested objects into children", () => {
        const relations: VSRepoRelations<User> = { address: true, posts: { comments: true } };

        expect(parseMikroOrmRelations(relations)).toEqual({ address: {}, posts: { comments: {} } });
    });

    it("should skip false and undefined relations, with their children", () => {
        const relations: VSRepoRelations<User> = { address: false, posts: undefined };

        expect(parseMikroOrmRelations(relations)).toEqual({});
    });

    it("should skip a nested relation set to false", () => {
        const relations: VSRepoRelations<User> = { posts: { comments: false } };

        expect(parseMikroOrmRelations(relations)).toEqual({ posts: {} });
    });
});

describe("loadTreeToPopulate", () => {
    it("should list every relation path, parents first", () => {
        expect(loadTreeToPopulate({ address: {}, posts: { comments: {} } })).toEqual([
            "address",
            "posts",
            "posts.comments",
        ]);
    });

    it("should return an empty list for an empty tree", () => {
        expect(loadTreeToPopulate({})).toEqual([]);
    });
});
