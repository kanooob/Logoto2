# Instructions Projet — Logoto

## Règle obligatoire de qualification et de versionnement (SemVer)

À **chaque prompt utilisateur qui modifie le code, la configuration, les textes ou les ressources du projet**, l'assistant IA DOIT :

1. **Qualifier la nature du changement** selon la convention SemVer complète (`MAJEUR.MINEUR.PATCH`) :
   - **Majeur (`X.0.0`)** :
     - Changement cassant dans les commandes slash Discord (renommage, suppression, changement incompatible d'options).
     - Modification incompatible du format de persistance dans les salons Discord (`log-logoto`, format `tz=...;lang=...`, format `{type}-{jour}-{mois}`).
     - Rupture de contrat sur les routes API HTTP, l'authentification Discord OAuth2 ou les permissions requises du bot.
     - Refonte architecturale majeure ou suppression d'une fonctionnalité centrale.
   - **Mineur (`X.Y.0`)** :
     - Ajout d'une nouvelle fonctionnalité rétrocompatible (nouvelle commande, nouvelle option de configuration, nouveau workflow Dashboard, nouvelle intégration).
     - Amélioration fonctionnelle notable sur le bot Discord ou l'interface web sans casser l'existant.
   - **Patch (`X.Y.Z`)** :
     - Correction de bug, correctif de sécurité rétrocompatible.
     - Ajustement visuel mineur, modification de textes/traductions, refactorisation interne sans changement fonctionnel, mise à jour de documentation ou de tooling.
   - **Aucun changement de version** :
     - Uniquement si le prompt est une question informative ou d'analyse qui ne modifie aucun fichier applicatif.

2. **Mettre à jour la version centralisée du bot** avant de terminer la tâche :
   - Exécuter `npm run version:bump -- <major|minor|patch> "<résumé court>"` (ou maintenir strictement synchronisés `package.json` (`"version"`), `src/shared/version.ts` (`BOT_VERSION`) et `CHANGELOG.md`).
   - Vérifier la cohérence avec `npm run version:check`.

3. **Afficher le résultat de la qualification dans la réponse finale** :
   - Indiquer explicitement en fin de réponse la qualification retenue et la transition de version (ex. : `Qualification : Mineur (v2.1.0 -> v2.2.0)`).
