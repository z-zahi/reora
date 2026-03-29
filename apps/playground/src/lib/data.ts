import { cacheLife, cacheTag } from "reora/cache";

export async function getHighlights(): Promise<Array<{ slug: string; title: string; summary: string }>> {
  'use cache'
  cacheLife(300);
  cacheTag("highlights");
  return [
    {
      slug: "hello-world",
      title: "Hello World",
      summary: "A cached server read rendered through the Flight endpoint and hydrated client shell.",
    },
    {
      slug: "bun-rsc",
      title: "Bun + RSC",
      summary: "The compiler builds client bundles and server manifests with Bun only.",
    },
  ];
}

export async function getPostById(id: string): Promise<{ title: string; summary: string }> {
  'use cache'
  cacheLife(300);
  cacheTag(`post:${id}`);
  return {
    title: `Post ${id}`,
    summary: `This post was resolved on the server for route param "${id}".`,
  };
}
