# Changelog

## [2.5.0] - 2027-01-01 (Mineur)

- SEO complet : images OG 1200x630 FR/EN, canonical et redirection 301 vers /fr, injection SSR par page, JSON-LD enrichi, page 404 bilingue et découpage du bundle

## [2.4.6] - 2026-12-26 (Patch)

- Ajout des permissions AttachFiles et PinMessages aux liens d'invitation du bot (2251800619043888)

## [2.4.5] - 2026-12-19 (Patch)

- Réécriture des textes (site, bot, documentation, pages légales, messages d'erreur) et suppression des commentaires inutiles

## [2.4.4] - 2026-12-18 (Patch)

- Résolution dist/ via import.meta.url, fallback port 10000 en production et gestion d'erreurs Discord au démarrage

## [2.4.3] - 2026-12-18 (Patch)

- Force le mode production pour dist/server.js afin d'éviter le lancement de Vite sur Render sans NODE_ENV

## [2.4.2] - 2026-12-18 (Patch)

- Ajout de .bun-version (1.4.5) pour le déploiement Render avec bun.lock v2

## [2.4.1] - 2026-12-18 (Patch)

- Retrait de la permission Administrator des liens d'invitation du bot (805325872)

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
