export function publicGitHubRepository(value: string): string | undefined {
  // Only add provenance for a repository root, not release pages, redirects, or arbitrary hosts.
  const match = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/?$/i.exec(value.trim());
  if (!match) return undefined;
  const owner = match[1]!;
  const repository = match[2]!.replace(/\.git$/i, "");
  if (!repository || /^\.{1,2}$/.test(repository)) return undefined;
  return `https://github.com/${owner}/${repository}`;
}

export function indexedLicenseName(value: string): string | undefined {
  const name = value.trim();
  return name && !/^(unknown|other|none|noassertion|unlicensed)$/i.test(name) ? name : undefined;
}
