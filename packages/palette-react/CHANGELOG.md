# acture-palette-react

## 1.0.3

### Patch Changes

- 452ff37: The package description (what npm shows) matches the palette: parameterized commands through an inline picker chain or a form adapter, not "Phase 1, parameter-free commands only".

## 1.0.2

### Patch Changes

- f5b77e6: Accessibility: the picker chain's text step now has an accessible name (the parameter name), and its validation error is announced (`role="alert"`, `aria-describedby`, `aria-invalid`). Adds `palette.a11y.test.tsx`, which pins the APG combobox roles, `aria-activedescendant` and the focus hand-off between the list, the picker chain and a host form.
- 934d8db: Accessibility: the palette (list and enum picker step) now publishes `aria-activedescendant` for the initially highlighted option (and keeps it on the highlight while filtering). cmdk 1.1.1 only published it once the highlight moved, so a screen reader did not hear the first option until the first arrow key.

## 1.0.1

### Patch Changes

- 5dc511e: Republish to fix the published peer dependency on `acture`.

  The npm-published `1.0.0` of these three consumer packages pins `acture` to
  `1.1.0` **exactly** in `peerDependencies`, so `npm install` fails (ERESOLVE)
  in any app that also has a newer `acture` (e.g. `acture@1.3.0`):

  ```
  peer acture@"1.1.0" from acture-palette-react@1.0.0
  ```

  The source on `main` already declares the correct `^1.0.0` range — it was
  simply never republished after that fix. This patch bump republishes the three
  packages so npm serves the corrected `^1.0.0` peer, and consumers can install
  them alongside any `acture@^1.x` without `--legacy-peer-deps`.

  (`acture-forms-autoform` was already republished with the correct range at
  `1.0.1`, so it is not included here.)
