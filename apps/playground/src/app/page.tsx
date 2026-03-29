import { CounterCard } from "../components/counter-card";
import { getHighlights } from "../lib/data";

export default async function HomePage(): Promise<React.JSX.Element> {
  const highlights = await getHighlights();

  return (
    <div className="stack">
      <div className="card-grid">
        {highlights.map(item => (
          <article className="card" key={item.slug}>
            <h2>{item.title}</h2>
            <p>{item.summary}</p>
            <a href={`/posts/${item.slug}`}>Open post</a>
          </article>
        ))}
      </div>
      <CounterCard />
    </div>
  );
}
