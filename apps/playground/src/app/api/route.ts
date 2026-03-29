export async function GET(): Promise<Response> {
  return Response.json({
    name: "reora",
    runtime: "bun",
    features: ["rsc", "server actions", "use cache"],
  });
}
