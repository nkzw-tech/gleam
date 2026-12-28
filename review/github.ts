export function pullRequest(href: string) {
  const match =
    /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/pull\/([1-9]\d{0,9})(?:\/files)?\/?(?:[?#].*)?$/i.exec(
      href,
    );
  if (!match || match[2] === '.' || match[2] === '..') {
    return;
  }
  const [, owner, repo, id] = match;
  return { number: Number(id), owner, repo, url: `https://github.com/${owner}/${repo}/pull/${id}` };
}
