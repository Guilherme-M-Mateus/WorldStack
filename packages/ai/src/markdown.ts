// packages/ai/src/markdown.ts
// Names cannot contain brackets or line breaks.
const TOKEN = /(`+)[^]*?\1|\[\[([^[\]\n]+)\]\]/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Rewrites [[Name]] as [Name](entity:Name) outside code, so a Markdown renderer can show entity links. */
export function linkEntities(md: string): string {
  let fence = '';
  return md
    .split('\n')
    .map((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = '';
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line.replace(TOKEN, (all, _ticks, name?: string) =>
        name === undefined
          ? all
          : `[${name.replace(/[[\]\\]/g, '\\$&')}](entity:${encodeURIComponent(name).replace(/[()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())})`,
      );
    })
    .join('\n');
}
