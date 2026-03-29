import { getPostById } from "../../../lib/data";

export default async function PostPage(props: {
  params: {
    id: string;
  };
}): Promise<React.JSX.Element> {
  const post = await getPostById(props.params.id);
  return (
    <article className="article">
      <p className="eyebrow">Post</p>
      <h2>{post.title}</h2>
      <p>{post.summary}</p>
      <p>Cache tags on this fetch use the post id so actions can revalidate them.</p>
    </article>
  );
}
