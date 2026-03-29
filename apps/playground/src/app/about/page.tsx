


export default function AboutPage() {

  console.log("Rendering about page");

  
  return (
    <article className="article">
      <h2>About This asd</h2>
      <p>
        This route is a plain server component. It shares the root layout and
        renders with the same Bun runtime request pipeline as the home page.
      </p>
      <p>
        The interesting pieces are the client boundary on the counter card,
        file-level server actions, and cache-backed data reads.
      </p>
      <button>Test Server Action</button>
    </article>
  );
}
