# Releasing

The origin is `git.jb.codes/jb/pi-roam-terminal-wake`; [`codecorsair/pi-roam-terminal-wake`](https://github.com/codecorsair/pi-roam-terminal-wake) on GitHub is its push mirror. Commit and push to Gitea only.

1. Bump `package.json` and `plugin.json` (keep them equal). Push to `main`.
2. Gitea CI (`.gitea/workflows/ci.yml`) tests and packs. If npm lacks the version, it pushes the tag `v<version>`.
3. The mirror carries the tag to GitHub, where `.github/workflows/publish.yml` builds it again and stages it on npm through trusted publishing.
4. Approve the staged package on npmjs.com with 2FA.

If staging fails, fix the cause and rerun the GitHub run. If the tag itself is wrong, delete it on Gitea and push again. A manual run of **Publish** builds and packs without staging.

## One-time npm setup

A trusted publisher can only be set up for a package that exists, so publish the first version by hand, from a clean `main`:

```sh
bash scripts/check.sh /tmp/terminal-wake-pack
npm publish /tmp/terminal-wake-pack/*.tgz --access=public
```

For each package this repository publishes, its trusted publisher on npmjs.com is: GitHub Actions, user `codecorsair`, repository `pi-roam-terminal-wake`, workflow `publish.yml`, no environment, **stage only**. npm expects a first publish within two days of setting it up.
