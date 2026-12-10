# AGENTS.md

## Wersjonowanie

**Każda zmiana w tym pakiecie podbija wersję** w `package.json` (i `package-lock.json`)
zgodnie z semver:

- **PATCH** (`0.0.x`) — poprawki: bugfixy, build, dokumentacja, testy.
- **MINOR** (`0.x.0`) — nowe funkcje wstecznie zgodne (np. nowe opcje API).
- **MAJOR** (`x.0.0`) — zmiany łamiące (usunięte/zmienione pola, sygnatury, domyślne zachowanie).

Bump idzie w osobnym commicie (`chore: version X.Y.Z`), a po pushu na `main`
tworzony jest tag `vX.Y.Z` na tym commicie.