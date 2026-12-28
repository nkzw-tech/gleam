import { parser } from '@lezer/markdown';

// Keep the author's Markdown, including whitespace inside code blocks. Only
// strip quote markers through the selected depth, leaving nested quotes intact.
export function quoteBodies(source: string) {
  const bodies: Array<string> = [];
  let depth = 0;
  parser.parse(source).iterate({
    enter({ from, name, to }) {
      if (name !== 'Blockquote') {
        return;
      }
      depth++;
      let body = source.slice(from, to);
      for (let i = 0; i < depth; i++) {
        body = body.replaceAll(/^[ \t]*> ?/gm, '');
      }
      bodies.push(body);
    },
    leave({ name }) {
      if (name === 'Blockquote') {
        depth--;
      }
    },
  });
  return bodies;
}
