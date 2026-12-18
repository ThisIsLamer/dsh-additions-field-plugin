# Changelog

## 1.0.0

- Initial release.
- Settings page (Settings → Additional fields) and Plugins row page for
  managing extra request-body fields: name, JSON value, optional model
  targeting, optional endpoint URL substrings; live validation, reserved-key
  and duplicate checks.
- Host fetch tap adding the configured fields to matching
  chat/completions POST requests (outside the harness origin, fail-open,
  never overriding existing body keys).
- Per-chat toggle in the composer's model menu, recorded through the
  `/fields` command into the session log (projection-folded, fork-safe);
  no pin means every matching field is on.
- English and Russian locales for the UI and command text.
