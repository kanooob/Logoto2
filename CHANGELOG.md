# Changelog

## [2.4.0] - 2026-12-10 (Mineur)

- Refonte upload dashboard avec sous-menu, masquage des liens, suppression Lixiod et upload depuis /settings

## [2.3.1] - 2026-12-10 (Patch)

- Remplacement du fallback Gemini par des API dédiées gratuites (Sightengine et Hugging Face Falconsai NSFW) en complément d'omni-moderation-latest

## [2.3.0] - 2026-12-10 (Mineur)

- Limite stricte à 8 Mo sur les uploads d'images et ajout de la modération automatique gratuite (omni-moderation-latest / Gemini)

## [2.2.0] - 2026-12-10 (Mineur)

- Ajout de l'hébergeur d'images tiers Lixiod (data.lixiod.fr.eu.org) via LIXIOD_API_KEY

## [2.1.1] - 2026-12-01 (Patch)

- Sécurisation OAuth2/SSRF/Express et corrections de logique

## [2.1.0] - 2026-11-30 (Mineur)

- Ajout de la gouvernance SemVer (`AGENTS.md`), centralisation de la version dans `src/shared/version.ts` avec script `version:bump`, et affichage synchronisé dans le pied de page du site web et les footers Discord `/about` et `/settings`.

## [2.0.0] - 2026-01-01 (Majeur)

- Version initiale Logoto v2 sans base de données avec configuration par salons Discord, planificateur à minuit, et dashboard web OAuth2.
