import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

// Safe by construction: raw HTML in the Markdown is NOT parsed (no rehype-raw), and the output is additionally passed
// through rehype-sanitize's default (GitHub-style) allow-list, which strips scripts, event handlers and javascript: URLs.
// Links open in a new tab with noopener/nofollow. Images are only rendered from http(s) URLs by the default schema.
const schema = { ...defaultSchema };

export function Markdown({ source }: { source: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, schema]]}
        components={{ a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer nofollow" /> }}
      >{source}</ReactMarkdown>
    </div>
  );
}
