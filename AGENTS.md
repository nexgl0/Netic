# Netic Workspace Rules

## Auto-Sync Verified Fixes to GitHub (`nexgl0/Netic`)

Whenever any bugfix, UI adjustment, smart contract update, or feature change is completed and verified in this repository:

1. **Verify First**: Run the relevant build/test commands (`npm.cmd run build -w @epb/web`, `npm.cmd run test -w @epb/solver`, `npm.cmd run test -w @epb/sdk`, or `npm.cmd run test -w @epb/contracts`) to ensure zero regressions.
2. **Secret Safety Check**: Never stage or commit `.env`, `.env.local`, or any private key / token. Confirm `git status --short` contains no secret files.
3. **Auto-Commit & Push**: Automatically stage changes (`git add -A`), create a concise conventional commit (`fix: ...`, `feat: ...`, `chore: ...`), and push straight to `origin main` (`https://github.com/nexgl0/Netic`) without waiting to be asked again.
4. **Report Commit Hash**: Mention the pushed commit hash briefly in the final response.
