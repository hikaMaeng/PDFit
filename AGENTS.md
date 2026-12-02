# PDFit workspace rules

Read `AGENTS.local.md` when present for this checkout's paths, deployment settings, and edition-specific instructions.

## Finishing a feature

A feature is complete only after you have verified it, committed and pushed it, deployed it, and removed its temporary resources. Carry out these steps as part of the feature request, without asking the user to approve each step.

1. Run the feature tests, update the documentation and test report, and verify UI changes in a browser.
2. Commit the feature to its owning repository. Integrate it into the intended delivery branch and push that branch to its upstream. Verify that the remote branch contains the commit before removing any working copy.
3. Deploy the pushed revision to the affected service using the repository deployment command. For Free, run `npm run deploy:standalone`. Verify Docker health, the published endpoint, and the changed behavior.
4. Remove temporary test and build containers created for the feature. Identify each container by its name, Compose project and mounts. Preserve live services and persistent volumes.
5. Remove the feature's temporary worktrees and its merged local and remote feature branches. Before removal, verify the repository, absolute worktree path, branch, commit, and clean status. Check that the upstream delivery branch contains the changes and that no other session is using the worktree or branch. Preserve the main checkout and any unmerged or uncommitted work.

Run independent checks in parallel. Report the pushed commit and branch, the deployment and verification results, and which containers, worktrees, and branches you removed. Record zero when none qualify. If a required step fails, resolve it or report the specific blocker and leave the feature open.
