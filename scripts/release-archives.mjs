// Only promote immutable artifacts from successful main pushes of this exact commit.
export function releaseArchives(api, repository, sha) {
  const { workflow_runs: runs } = api(
    `workflows/push.yml/runs?head_sha=${sha}&branch=main&event=push&status=success`,
  );
  const run = runs.find(
    (entry) =>
      entry.head_repository?.full_name === repository &&
      entry.head_sha === sha &&
      entry.head_branch === 'main' &&
      entry.event === 'push' &&
      entry.conclusion === 'success',
  );
  if (!Number.isSafeInteger(run?.id)) {
    throw new Error(`Wait for push CI to pass on main at ${sha} before releasing.`);
  }
  const { artifacts } = api(`runs/${run.id}/artifacts`);
  function archive(target) {
    const matches = artifacts.filter(
      (item) => item.name === target + '-build' && item.expired === false,
    );
    if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id)) {
      throw new Error(`Expected one valid ${target} archive. Rerun push CI for ${sha}.`);
    }
    return matches[0].id;
  }
  return { cli: archive('cli'), desktop: archive('desktop'), run: run.id };
}
