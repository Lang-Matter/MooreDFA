# Wiki source (`wiki/`)

These pages are written for the GitHub wiki of `Agentic-Resources/moore-automata`. They use GitHub wiki
page links (for example `[Reverse Driving](Reverse-Driving)`).

## Why the wiki is not pushed automatically

GitHub wikis are only available for **private** repositories on paid plans (GitHub Pro / Team / Enterprise);
this organization is on the GitHub Free plan. The repository's `has_wiki` setting cannot be enabled through the
API (`PATCH /repos/Agentic-Resources/moore-automata {"has_wiki":true}` leaves `has_wiki: false`), and
`moore-automata.wiki.git` does not exist.

Options to publish it as a true GitHub wiki:
1. Upgrade the `Agentic-Resources` organization to GitHub Team (or the owner to Pro) and enable wikis.
2. Make the repository public (free public repositories have wikis).
3. Keep a separate wiki-enabled documentation repository.

## Publishing when the wiki is available

Run from the repository root after the wiki is enabled:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\publish-wiki.ps1
```

The script checks `has_wiki`, clones `https://github.com/Agentic-Resources/moore-automata.wiki.git`, copies
`wiki/*.md` into it, commits and pushes.

## In-repository page index

- [Home.md](Home.md)
- [Quick-Start-QA.md](Quick-Start-QA.md)
- [Core-Functions-and-UI.md](Core-Functions-and-UI.md)
- [Reverse-Driving.md](Reverse-Driving.md)
- [Multitasking-and-Parallel-Tasks.md](Multitasking-and-Parallel-Tasks.md)
- [Harness-Integration.md](Harness-Integration.md)
- [API-and-CLI-Reference.md](API-and-CLI-Reference.md)
- [SCXML-and-Definitions.md](SCXML-and-Definitions.md)
- [Core-Objects-and-Computational-Theory.md](Core-Objects-and-Computational-Theory.md)
- [Troubleshooting.md](Troubleshooting.md)
- [Roadmap-and-What-to-Change.md](Roadmap-and-What-to-Change.md)
