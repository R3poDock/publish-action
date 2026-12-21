# RepoDock Publish Action

Upload packages and publish releases to a [RepoDock](https://github.com/R3poDock) repository from GitHub Actions.

## Usage

```yaml
name: Publish to RepoDock
on:
  push:
    tags: ['v*']

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Publish packages
        uses: R3poDock/publish-action@v1
        with:
          token: ${{ secrets.REPODOCK_TOKEN }}
          repository: my-org/my-repo
          files: dist/*.deb
          channel: stable
```

## Inputs

| Input             | Required | Default                             | Description                                                |
| ----------------- | -------- | ----------------------------------- | ---------------------------------------------------------- |
| `token`           | Yes      | —                                   | RepoDock API token (`rdk_...`)                             |
| `repository`      | Yes      | —                                   | Target repository in `<org-slug>/<repo-slug>` format       |
| `files`           | Yes      | —                                   | Newline or space-separated file paths or glob patterns     |
| `api-url`         | No       | `https://api-repodock.baguse.my.id` | RepoDock API base URL                                      |
| `channel`         | No       | —                                   | Target distribution or channel name                        |
| `changelog`       | No       | —                                   | Release changelog / notes (Markdown)                       |
| `changelog-file`  | No       | —                                   | Path to a file containing release changelog / notes        |
| `publish-release` | No       | `true`                              | Publish repository release metadata after uploads complete |
| `retries`         | No       | `3`                                 | Retry attempts for transient `429`/`5xx` or network errors |

## Outputs

| Output           | Description                                             |
| ---------------- | ------------------------------------------------------- |
| `uploaded-count` | Number of package files uploaded                        |
| `release-id`     | Published release ID (when `publish-release` is `true`) |
