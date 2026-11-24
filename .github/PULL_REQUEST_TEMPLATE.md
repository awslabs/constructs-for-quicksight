## What and why

Describe the change and the reason for it.

## Checklist

- [ ] Tests: the change comes with a test that fails without it.
- [ ] `yarn build`, `yarn test` and `yarn lint` pass.
- [ ] CHANGELOG.md has a line for the change under Unreleased.
- [ ] API.md is regenerated (`yarn workspace @cfq/core docgen`, `yarn workspace @cfq/cdk docgen`) when a public declaration changed.
- [ ] `yarn scrub-check` is clean.

## License

By submitting this pull request, I agree that my contribution is licensed under the Apache License 2.0 in LICENSE (inbound = outbound).
