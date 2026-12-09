# GitHub upload status and safe paths

Direct `github.com:443` is unreachable from this host; SSH has no key; no
GitHub token is configured. A third-party proxy push is not used (policy: it
would expose the repository and credentials to an unlisted relay).

Local branch: `round4-fixes`, HEAD `cbfe4a9` (plus any later local commits).
A full bundle is at `D:/fishfish/fishfish-round4-fixes.bundle`.

## Option A — push from your machine

```bash
cd D:/fishfish/claude-track/site
git push -u origin round4-fixes
```

## Option B — let me upload via the direct GitHub API

1. Create a fine-grained PAT for `estrella15236/fishfish` with
   **Contents: Read and write**.
2. Save it (not in git) to `D:/fishfish/.github_token`, or set `GITHUB_TOKEN`.
3. Tell me it is ready; `site/tools/push_branch_via_github_api.py` will create
   one commit on top of `main` with the full local branch tree via
   `api.github.com` (no third-party relay). Local history is preserved.

Do not paste the token into chat or commit it. The script never prints it.
