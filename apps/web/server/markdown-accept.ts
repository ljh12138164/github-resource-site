// A wildcard alone must never turn a browser or crawler request into Markdown.
export function prefersMarkdown(accept: string | null) {
  if (!accept || !/text\/markdown/i.test(accept)) return false;
  let markdown = 0;
  let html = 0;
  for (const range of accept.toLowerCase().split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim());
    if (type !== "text/markdown" && type !== "text/html") continue;
    const weight = params.find((part) => /^q\s*=/.test(part));
    const q = weight ? Number(weight.slice(weight.indexOf("=") + 1).trim()) : 1;
    if (!(q >= 0 && q <= 1)) continue;
    if (type === "text/markdown") markdown = Math.max(markdown, q);
    else html = Math.max(html, q);
  }
  return markdown > html;
}
