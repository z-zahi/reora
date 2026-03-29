export function Nav(): React.JSX.Element {
  return (
    <nav className="nav">
      <a href="/">Home</a>
      <a href="/about">About</a>
      <a href="/posts/hello-world">Dynamic Post</a>
      <a href="/api" data-native>
        JSON API
      </a>
    </nav>
  );
}
