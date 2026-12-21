// packages/ui/src/markdown.tsx
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { linkEntities } from '@worldstack/ai';
import type { Context } from './workspace.js';

// Everything else is dropped: following a link inside the webview would leave the app.
const SAFE = /^(entity|rule|https?):/i;

/** A chat message as Markdown. Raw HTML stays text (no rehype-raw); images are not loaded. */
export function ChatMarkdown({ ctx, text, openRule }: { ctx: Context; text: string; openRule?: (id: string) => void }) {
  const components: Components = {
    a({ href = '', children }) {
      if (href.startsWith('entity:')) {
        const name = decodeURIComponent(href.slice(7));
        const target = ctx.entries.find((e) => e.name === name);
        return target ? <button className="link" data-entity={target.id} draggable onClick={() => ctx.visit(target.id)}>{children}</button> : <>{children}</>;
      }
      if (href.startsWith('rule:'))
        return <button className="cite" title="Show the source" onClick={() => openRule?.(href.slice(5))}>{children}</button>;
      if (!href) return <>{children}</>;
      return (
        <span className="web-link">
          {children}
          {children !== href && <small> {href}</small>}{' '}
          <button title="Copy link" onClick={() => void navigator.clipboard.writeText(href)}>Copy link</button>
        </span>
      );
    },
    img: ({ alt }) => <>{alt}</>,
    table: ({ children }) => <div className="scroll"><table>{children}</table></div>,
    pre: ({ children }) => <pre className="scroll">{children}</pre>,
  };
  return (
    <div className="md">
      <Markdown remarkPlugins={[remarkGfm]} components={components} urlTransform={(url) => (SAFE.test(url) ? url : '')}>
        {linkEntities(text)}
      </Markdown>
    </div>
  );
}
