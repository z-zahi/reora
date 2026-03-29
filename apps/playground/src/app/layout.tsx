import type React from "react";
import { Nav } from "../components/nav";

export default function RootLayout(props: { children: React.ReactNode }): React.JSX.Element {
  return (
    <main className="shell">
      <header className="hero">
        <p className="eyebrow">reora</p>
        <h1>Bun-native React Server Components</h1>
        <p className="lede">
          Server by default, client boundaries where you ask for them, and a tiny cache/action runtime.
        </p>
        <Nav />
      </header>
      <section className="panel">{props.children}</section>
    </main>
  );
}
