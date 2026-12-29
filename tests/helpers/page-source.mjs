import { readFileSync } from 'node:fs';

// Inspect the actual controller composition, independent of file placement.
export function readPageSource() {
  return ['page-services.js', 'candidate-pages.js', 'job-pages.js', 'v1-pages.js']
    .map(file => readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf8')).join('\n');
}

export function extractPageFunction(name) {
  const source = readPageSource();
  const start = source.search(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
  if (start < 0) throw Error(`missing page function: ${name}`);
  const lineEnd = source.indexOf('\n', start);
  if (source.slice(start, lineEnd).trimEnd().endsWith('}')) return source.slice(start, lineEnd);
  const rest = source.slice(lineEnd), end = rest.search(/^  }\n/m);
  if (end < 0) throw Error(`missing function boundary: ${name}`);
  return source.slice(start, lineEnd + end + 4);
}
