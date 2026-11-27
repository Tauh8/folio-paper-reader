import papers from "../../../desk/papers.json";
export async function GET(request: Request) {
  const id = new URL(request.url).pathname.split("/").pop();
  const paper = papers.find(
    (p) => p.id === id && p.pdfUrl.startsWith("https://arxiv.org/pdf/"),
  );
  if (!paper) return new Response(null, { status: 404 });
  const res = await fetch(paper.pdfUrl, { signal: request.signal });
  if (!res.ok) return new Response(null, { status: 502 });
  return new Response(res.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Cache-Control": "private, max-age=86400",
    },
  });
}
