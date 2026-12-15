- Each change writes its changelog bullets in its own file in `changelog.d/`, so PRs no longer
  conflict in `CHANGELOG.md`. `scripts/release.sh` gathers the files into the release's section and
  deletes them.
