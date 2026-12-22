# Security policy

Report a vulnerability privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Please do not open a public issue.

Fixes go into the latest commit on `main`, the latest version of the self-hosting image, and the hosted
service at almondtransfer.app. Older versions of the image get none: update to the latest.

Some limits are part of the design and are documented in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md):
for example, a compromised server could serve altered JavaScript. Reports that go beyond those limits are
welcome, and so are reports that show the documentation understates them.
