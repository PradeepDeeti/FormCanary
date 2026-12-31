# Security reporting

Treat real network traffic, email addresses and screenshots of personal accounts as sensitive. Reproduce issues with the included demo and invented addresses only.

Use the repository’s private vulnerability reporting option if the maintainer has enabled it. Otherwise open a public issue asking for a private reporting channel without posting technical details or user data.

Include the extension version, browser version, steps with synthetic data, expected behavior and observed behavior in the private report. Never include cookies, access tokens, raw browsing logs or recordings from real sessions.

## Maintainer checks

Review every change to the manifest, site permissions, request processing and extension messages. Test granting and revoking permissions in a fresh profile and run both the offline tests and the browser check before publishing a release. Keep the package free of remote code, telemetry and real user data.
