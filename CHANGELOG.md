# Changelog

## 1.2.0

- Subagent support: the model can grant additional fields to the teammates
  it spawns. A system-prompt section lists the configured fields (live), and
  the `additional_fields` tool writes a teammate's pin through the stock
  `/fields` command — lead-only writes, teammate self-reads, the lead chat's
  own fields stay user-controlled. A teammate's own pin overrides the
  inherited lead value, as before.

## 1.1.0

- Fields are now OFF by default: nothing is sent to any provider until the
  chat enables fields through the model menu or `/fields on`. `/fields on`
  pins the `all` token, so fields configured later are covered too.
- Same-named fields stack: several entries sharing one name deep-merge into
  a single request value (later entries winning key conflicts; a non-object
  value replaces the accumulated one). The model menu shows one row per
  distinct name, toggling all of its entries together.
- README: added the resulting-request curl example.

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
