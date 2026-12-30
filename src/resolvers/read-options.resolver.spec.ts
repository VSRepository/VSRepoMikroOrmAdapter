import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";
import { resolveMikroOrmReadOptions } from "./read-options.resolver.js";

interface Post {
    title: string;
    published: boolean;
}

interface User {
    name: string;
    posts: Post[];
}

const scalar = { kind: ReferenceKind.SCALAR };
const postMeta = {
    primaryKeys: ["id"],
    properties: { title: { ...scalar, fieldNames: ["title"] }, published: scalar },
};
const userMeta = {
    primaryKeys: ["id"],
    properties: { name: scalar, posts: { kind: ReferenceKind.ONE_TO_MANY, targetMeta: postMeta } },
} as unknown as EntityMetadata;

const resolve = (input: Parameters<typeof resolveMikroOrmReadOptions<User>>[0]) =>
    resolveMikroOrmReadOptions<User>(input, userMeta);

describe("resolveMikroOrmReadOptions", () => {
    it("should return undefined when there is nothing to load", () => {
        expect(resolve(undefined)).toBeUndefined();
        expect(resolve({})).toBeUndefined();
        expect(resolve({ select: {} })).toBeUndefined();
        expect(resolve({ select: { name: false } })).toBeUndefined();
        expect(resolve({ relations: {} })).toBeUndefined();
        expect(resolve({ relations: { posts: false } })).toBeUndefined();
        expect(resolve({ relationsOptions: { posts: { where: { published: true } } } })).toBeUndefined();
    });

    it("should resolve a select of scalar fields into fields only", () => {
        expect(resolve({ select: { name: true } })).toEqual({ fields: ["name"] });
    });

    it("should resolve relations into populate", () => {
        expect(resolve({ relations: { posts: true } })).toEqual({ populate: ["posts"] });
    });

    it("should resolve a select with relations into fields and populate", () => {
        expect(resolve({ select: { name: true, posts: { title: true } } })).toEqual({
            fields: ["name", "posts.title"],
            populate: ["posts"],
        });
    });

    it("should ignore relations when select is given", () => {
        expect(resolve({ select: { name: true }, relations: { posts: true } })).toEqual({ fields: ["name"] });
    });

    it("should add the relationsOptions of the loaded relations", () => {
        expect(
            resolve({
                relations: { posts: true },
                relationsOptions: {
                    posts: { where: { published: true }, order: { title: "asc" }, pagination: { limit: 1 } },
                },
            }),
        ).toEqual({
            populate: ["posts"],
            relationLoads: [
                { path: "posts", where: { published: true }, orderBy: [{ title: "asc" }], limit: 1, relations: [] },
            ],
        });
    });
});
